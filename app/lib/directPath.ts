// directPath.ts — the EVM lane. The wallet calls the dex program straight through
// the CPI precompile (walletActions evmSwap / evmDeposit / evmWithdraw): one Solana
// leg, no SPL approval, no router contract. Token accounts the instruction needs are
// created first, each one small HELPER create_ata tx (ensureAtaExists below), only
// for accounts that do not exist yet. The decision logic is pure and tested:
// directPlan.mjs.
"use client";

import { ethers } from "ethers";
import { Connection, PublicKey } from "@solana/web3.js";
import { ataFor, evmDeposit, evmPdaFor, evmSigner, evmSwap, evmWithdraw, poolForTier, type Pool } from "./walletActions";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { isTokenAccount, planDirect, requiredMints } from "./directPlan.mjs";
import { resolveGas } from "./gas";
import { sendAndConfirm, markSetup } from "./txWait.mjs";
import { requireEvmProvider } from "./evmWallet";
import type { ChainConfig } from "./chains/types";

const HELPER_ADDRESS = "0xff00000000000000000000000000000000000009";
const HELPER_IFACE = new ethers.Interface([
  "function create_ata(address user, bytes32 mint)",
]);
const b32 = (pk: PublicKey) => "0x" + Buffer.from(pk.toBuffer()).toString("hex");
const connFor = (chain: ChainConfig) => new Connection(chain.solanaRpc, "confirmed");

async function sendViaEvm(chain: ChainConfig, eoa: string, to: string, data: string, priorityFeeGwei?: number, setup = false): Promise<string> {
  const signer = await evmSigner(chain);
  const { maxFeePerGas, maxPriorityFeePerGas, gasLimit } = await resolveGas({ from: eoa, to, data, priorityFeeGwei }, chain.evmRpc);
  try {
    return await sendAndConfirm(signer, { to, data, type: 2, maxFeePerGas, maxPriorityFeePerGas, gasLimit, value: 0n }, chain.evmRpc);
  } catch (e) {
    // A setup step (a token account) that is still confirming is not the action itself.
    throw setup ? markSetup(e) : e;
  }
}

/**
 * Ensure the caller's ATA for `mint` exists (owned by their external_auth PDA),
 * creating it via the HELPER precompile directly. No-op (null) when the ATA already
 * exists; otherwise the create_ata tx hash.
 */
export async function ensureAtaExists(
  chain: ChainConfig, eoa: string, mint: PublicKey, priorityFeeGwei?: number,
): Promise<string | null> {
  const userPda = evmPdaFor(eoa, chain.romeEvmProgramId);
  const ata = await ataFor(userPda, mint);
  // Present only when the token program owns it (a lamport-funded system account is not one).
  if (isTokenAccount(await connFor(chain).getAccountInfo(ata), TOKEN_PROGRAM_ID)) return null;
  const call = createAtaCall(eoa, mint);
  return sendViaEvm(chain, eoa, call.to, call.data, priorityFeeGwei, true);
}

/** The literal HELPER create_ata call (to + calldata) the app sends. */
export const createAtaCall = (eoa: string, mint: PublicKey) =>
  ({ to: HELPER_ADDRESS, data: HELPER_IFACE.encodeFunctionData("create_ata", [eoa, b32(mint)]) });

export type DirectOp = "swap" | "add" | "remove";
/** prepare → account-setup prompt(s) about to open; prepared → they landed;
 *  sign → the main prompt is about to open; sign2 → the second withdrawal's prompt (a remove over two LP accounts). */
export type DirectStage = "prepare" | "prepared" | "sign" | "sign2";

/** Mints (base58) whose token account is missing for this op, from a real read. */
export async function missingAtas(
  chain: ChainConfig, eoa: string, op: DirectOp, dir: "AtoB" | "BtoA", tier?: string, pairId?: string, expectSwapState?: string, pinned?: Pool,
): Promise<string[]> {
  // `pinned`: the pool the person reviewed (an open pool's config), used as is: no lookup by (pair, tier).
  const pool = pinned ?? poolForTier(chain, tier, pairId, undefined, expectSwapState);
  const pda = evmPdaFor(eoa, chain.romeEvmProgramId);
  const wanted = requiredMints(op, dir, pool);
  const atas = await Promise.all(wanted.map((m) => ataFor(pda, new PublicKey(m))));
  const infos = await new Connection(chain.solanaRpc, "confirmed").getMultipleAccountsInfo(atas);
  const existing = wanted.filter((_, i) => isTokenAccount(infos[i], TOKEN_PROGRAM_ID));
  return planDirect({ op, dir, pool, existing }).create;
}

/** The setup transactions the direct path will send for this op (one create_ata call per missing account), from a real read. */
export async function directSetupCalls(
  chain: ChainConfig, eoa: string, op: DirectOp, dir: "AtoB" | "BtoA", tier?: string, pairId?: string, expectSwapState?: string, pinned?: Pool,
): Promise<{ to: string; data: string }[]> {
  const missing = await missingAtas(chain, eoa, op, dir, tier, pairId, expectSwapState, pinned);
  return missing.map((m) => createAtaCall(eoa, new PublicKey(m)));
}

async function prepare(
  chain: ChainConfig, eoa: string, op: DirectOp, dir: "AtoB" | "BtoA",
  tier: string | undefined, pairId: string | undefined, tip: number | undefined,
  onStage?: (s: DirectStage) => void, onSetupLanded?: () => void, expectSwapState?: string, pinned?: Pool,
) {
  const missing = await missingAtas(chain, eoa, op, dir, tier, pairId, expectSwapState, pinned);
  if (missing.length) {
    onStage?.("prepare");
    for (const m of missing) {
      // A hash back means the create_ata landed (null: the account was there already).
      if (await ensureAtaExists(chain, eoa, new PublicKey(m), tip)) onSetupLanded?.();
    }
    onStage?.("prepared");
  }
  onStage?.("sign");
}

interface Base { chain: ChainConfig; eoa: string; tier?: string; pairId?: string; priorityFeeGwei?: number;
  /** The pool the person reviewed (base58 swapState): every lookup of the pool in this flow must find that pool, else nothing is sent. */
  expectSwapState?: string; onStage?: (s: DirectStage) => void;
  /** Called after each setup transaction (a created token account) is confirmed on the chain. */
  onSetupLanded?: () => void }

export interface DirectSwapParams extends Base {
  dir: "AtoB" | "BtoA"; mode: "exactIn" | "exactOut";
  amountIn?: bigint; minOut?: bigint; amountOut?: bigint; maxIn?: bigint;
}
export async function directSwap(p: DirectSwapParams): Promise<string> {
  await prepare(p.chain, p.eoa, "swap", p.dir, p.tier, p.pairId, p.priorityFeeGwei, p.onStage, p.onSetupLanded, p.expectSwapState);
  return evmSwap({ chain: p.chain, eoa: p.eoa, dir: p.dir, mode: p.mode, tier: p.tier, pairId: p.pairId, expectSwapState: p.expectSwapState,
    amountIn: p.amountIn, minOut: p.minOut, amountOut: p.amountOut, maxIn: p.maxIn, priorityFeeGwei: p.priorityFeeGwei });
}

/** `pool`: the pinned pool of an open pool (lib/openLiquidity.mjs openPoolOf); without it the pool is looked up by (pair, tier). */
export interface DirectLiquidityParams extends Base { lp: bigint; a: bigint; b: bigint; pool?: Pool }
export async function directAddLiquidity(p: DirectLiquidityParams): Promise<string> {
  await prepare(p.chain, p.eoa, "add", "AtoB", p.tier, p.pairId, p.priorityFeeGwei, p.onStage, p.onSetupLanded, undefined, p.pool);
  return evmDeposit({ chain: p.chain, eoa: p.eoa, pool: p.pool, tier: p.tier, pairId: p.pairId, lp: p.lp, maxA: p.a, maxB: p.b, priorityFeeGwei: p.priorityFeeGwei });
}
/**
 * `slices`: one withdrawal per LP account (the wallet's LP ATA, then the pool's creation account that holds the creator's seed LP: lib/lpHolding.mjs splitWithdrawal).
 * The CPI precompile runs one invoke per EVM transaction, so each slice is its own send, in order, after the one account setup; stage "sign2" fires before the second prompt
 * and `onSliceLanded(i)` after each slice that is not the last (so a failure of the next one can say the earlier one went through). Returns the last hash.
 */
export interface DirectRemoveParams extends DirectLiquidityParams {
  slices?: { source: string; lp: bigint; minA: bigint; minB: bigint }[];
  onSliceLanded?: (index: number) => void;
}
export async function directRemoveLiquidity(p: DirectRemoveParams): Promise<string> {
  await prepare(p.chain, p.eoa, "remove", "AtoB", p.tier, p.pairId, p.priorityFeeGwei, p.onStage, p.onSetupLanded, undefined, p.pool);
  const slices = p.slices ?? [{ source: undefined, lp: p.lp, minA: p.a, minB: p.b }];
  let hash = "";
  for (let i = 0; i < slices.length; i++) {
    if (i > 0) p.onStage?.("sign2");
    const s = slices[i];
    hash = await evmWithdraw({ chain: p.chain, eoa: p.eoa, pool: p.pool, tier: p.tier, pairId: p.pairId, lp: s.lp, minA: s.minA, minB: s.minB, source: s.source, priorityFeeGwei: p.priorityFeeGwei });
    if (i < slices.length - 1) p.onSliceLanded?.(i);
  }
  return hash;
}
