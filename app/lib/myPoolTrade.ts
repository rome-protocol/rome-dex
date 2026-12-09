// myPoolTrade.ts — trade a SIMPLE (constant-product) pool YOU created, from the
// /pools "Pools you created" list. The main swap card is static (PAIRS +
// server-side /api/tiers) and can't see a device-local pool, so we trade a created
// pool directly: quote client-side (the byte-faithful lib/quote.ts mirror over
// live reserves) and execute by its explicit accounts — Solana direct Swap ix, or
// EVM DIRECT-CPI. All accounts
// are the deterministic CreatePool PDAs re-derived from the two mints + fee.
//
// CLMM created pools are NOT handled here (tick-array swap path is separate).

import { ethers } from "ethers";
import {
  Connection, PublicKey, Transaction, TransactionInstruction,
} from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { swapPrepIxs, isNativeMint } from "./solPrep";
import { ataBalanceOrStop } from "./balances";
import { isTokenAccount } from "./directPlan.mjs";
import { precheckEvmCalls } from "./swapPrecheck";
import {
  CPI_PRECOMPILE, evmPdaFor, evmSigner, buildSwapAccounts, buildEvmCalldata, type Pool,
} from "./walletActions";
import { resolveGas } from "./gas";
import { sendAndConfirm, markSetup } from "./txWait.mjs";
import { getActiveSolWallet } from "./solWallet";
import { signAndSendSolana } from "./solTx";
import { quoteExactIn, spotPrice } from "./quote";
import { CREATE_FEE_TIERS, resolveCreatePool } from "./createPool";
import { readMyPoolState, type MyPool } from "./myPools";
import type { ChainConfig } from "./chains/types";

const HELPER = "0xff00000000000000000000000000000000000009";
const HELPER_IFACE = new ethers.Interface(["function create_ata(address user, bytes32 mint)"]);
const u64 = (v: bigint): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };
const swapData = (amountIn: bigint, minOut: bigint): Buffer =>
  Buffer.concat([Buffer.from([1]), u64(amountIn), u64(minOut)]);
const b32 = (pk: PublicKey): string => "0x" + Buffer.from(pk.toBuffer()).toString("hex");

/** Reconstruct the full Pool config for a created SIMPLE pool from its registry
 *  entry (all accounts are deterministic CreatePool PDAs). */
export function poolConfigFor(entry: MyPool): Pool {
  const program = new PublicKey(entry.program);
  const mintA = new PublicKey(entry.mintA), mintB = new PublicKey(entry.mintB);
  // The entry is in the pool's own seed order (a pool made before the sorted-mints rule may be higher-mint-first).
  const r = resolveCreatePool(program, mintA, mintB, entry.feeBps, { exactOrder: true });
  return {
    program, swapState: r.pool, authority: r.authority,
    mintA, mintB, vaultA: r.vaultA, vaultB: r.vaultB,
    poolMint: r.lpMint,
    symbolA: entry.symbolA, symbolB: entry.symbolB,
    decimalsA: entry.decimalsA, decimalsB: entry.decimalsB,
    // Identity fields the Pool type carries but buildSwapAccounts doesn't read.
    pairId: `${entry.symbolA}-${entry.symbolB}`, pairName: `${entry.symbolA} / ${entry.symbolB}`,
    poolId: 0, tier: entry.tier, bps: entry.feeBps,
  };
}

const feesFor = (bps: number) => (CREATE_FEE_TIERS.find((t) => t.feeBps === bps) ?? CREATE_FEE_TIERS[1]).fees;

export interface TradeQuote {
  amountOut: bigint; minOut: bigint; price: number; spot: number;
  /** CLMM only: true when the quoted path crossed the on-chain crossings cap
   *  or hit a price limit, so `amountOut` is a partial fill, not the full
   *  requested `amountIn`. Undefined for simple pools (no cap applies). */
  partial?: boolean;
  amountInRemaining?: bigint;
}

/** Quote a swap on a created pool from live reserves. dir "AtoB" sells token A. */
export async function quoteMyPool(chain: ChainConfig, entry: MyPool, dir: "AtoB" | "BtoA", amountIn: bigint, slippageBps = 50): Promise<TradeQuote> {
  const { reserveA, reserveB, fees: storedFees } = await readMyPoolState(entry, chain.solanaRpc);
  const [reserveIn, reserveOut] = dir === "AtoB" ? [reserveA, reserveB] : [reserveB, reserveA];
  // Price with the split the pool STORES (what the swap charges); the tier
  // table is only the fallback for an undecodable state read.
  const q = quoteExactIn({ amountIn, reserveIn, reserveOut, fees: storedFees ?? feesFor(entry.feeBps) });
  const minOut = (q.amountOut * BigInt(10_000 - slippageBps)) / 10_000n;
  return { amountOut: q.amountOut, minOut, price: q.price, spot: spotPrice({ reserveIn, reserveOut }) };
}


/** Called after each setup transaction (a created token account) is confirmed, so a later failure can say the setup went through. */
export interface TradeOpts { onSetupLanded?: () => void }

/** Execute the swap on a created pool. Returns the tx signature/hash. */
export async function tradeMyPool(chain: ChainConfig, entry: MyPool, lane: "solana" | "evm", walletAddr: string, dir: "AtoB" | "BtoA", amountIn: bigint, minOut: bigint, opts: TradeOpts = {}): Promise<string> {
  // The pool is the one reviewed (the entry's own pinned accounts): no lookup in a book can reach another pool.
  const pool = poolConfigFor(entry);
  const [srcMint, dstMint] = dir === "AtoB" ? [pool.mintA, pool.mintB] : [pool.mintB, pool.mintA];
  const conn = new Connection(chain.solanaRpc, "confirmed");

  if (lane === "solana") {
    const sol = getActiveSolWallet();
    if (!sol) throw new Error("Connect a Solana wallet.");
    const user = new PublicKey(walletAddr);
    const srcAta = getAssociatedTokenAddressSync(srcMint, user, true, TOKEN_PROGRAM_ID);
    const dstAta = getAssociatedTokenAddressSync(dstMint, user, true, TOKEN_PROGRAM_ID);
    // As the swap card (solanaSwap): ensure the destination account, wrap plain SOL for a native input sized to the amount in, and close the wSOL account after a native input or output.
    const { pre, post } = swapPrepIxs({
      owner: user, srcMint, dstMint, spend: amountIn,
      srcBalance: isNativeMint(srcMint) ? await ataBalanceOrStop(chain.solanaRpc, srcAta) : null,
    });
    const swap = new TransactionInstruction({ programId: pool.program, keys: buildSwapAccounts(dir, user, srcAta, dstAta, pool), data: swapData(amountIn, minOut) });
    return signAndSendSolana({ solanaRpc: chain.solanaRpc, cluster: chain.solanaCluster, feePayer: user, ixs: [...pre, swap, ...post] });
  }

  // EVM: direct-CPI (owner = external_auth PDA, Rome auto-signs).
  if (!window.ethereum) throw new Error("EVM wallet not available");
  const owner = evmPdaFor(walletAddr, chain.romeEvmProgramId);
  const srcAta = getAssociatedTokenAddressSync(srcMint, owner, true, TOKEN_PROGRAM_ID);
  const dstAta = getAssociatedTokenAddressSync(dstMint, owner, true, TOKEN_PROGRAM_ID);
  const calldata = buildEvmCalldata(buildSwapAccounts(dir, owner, srcAta, dstAta, pool), swapData(amountIn, minOut), pool.program);
  const createDst = { to: HELPER, data: HELPER_IFACE.encodeFunctionData("create_ata", [walletAddr, b32(dstMint)]) };
  const dstMissing = !isTokenAccount(await conn.getAccountInfo(dstAta), TOKEN_PROGRAM_ID);

  // As the swap card: before the first wallet prompt, check that the token and the gas pay for the whole sequence (setup, then the swap).
  const [symIn, decIn] = dir === "AtoB" ? [entry.symbolA, entry.decimalsA] : [entry.symbolB, entry.decimalsB];
  const check = await precheckEvmCalls({
    chain, eoa: walletAddr, srcAta, spend: amountIn, inputSymbol: symIn, inputDecimals: decIn,
    setup: async () => (dstMissing ? [createDst] : []), main: async () => ({ to: CPI_PRECOMPILE, data: calldata }),
  });
  if (!check.ok) throw new Error(`GUIDE: ${check.reason}`);

  const signer = await evmSigner(chain);
  const send = async (to: string, data: string) => {
    const g = await resolveGas({ from: walletAddr, to, data }, chain.evmRpc);
    return sendAndConfirm(signer, { to, data, type: 2, value: 0n, ...g }, chain.evmRpc);
  };
  if (dstMissing) {
    await send(createDst.to, createDst.data).catch((e) => { throw markSetup(e); });
    opts.onSetupLanded?.(); // the failure text says an account setup went through when the swap then fails or is cancelled
  }
  return send(CPI_PRECOMPILE, calldata);
}
