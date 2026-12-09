// createPool-actions.ts — DUAL-LANE submit for creating a simple (constant-product)
// pool via CreatePool (tag 7). Both lanes drive the pure builder in createPool.ts,
// which the on-chain proof verifies on both
// lanes. The seed moves from the creator's own token accounts into the vaults
// INSIDE CreatePool, so there is no funding step that can succeed
// while creation fails.
//
//   • Solana lane — ONE transaction the connected wallet signs: create the two
//     (empty) vault ATAs idempotently + CreatePool. Either the whole thing lands
//     or nothing moves.
//   • EVM lane — separate EVM transactions by design: bootstrap the external_auth
//     PDA with lamports (gas→SOL) for the account rents, create the empty vault
//     ATAs via the HELPER, then ONE CreatePool via CPI (PDA auto-signed as payer
//     and as the seed-transfer authority). The seed never leaves the user's PDA
//     before that last call.
//
// Both lanes check whether the pool already exists BEFORE asking for a
// signature, in EITHER mint order (the address is seeded with the order the mints
// are given, so SOL/USDC and USDC/SOL are two addresses for one pair), and say so
// plainly (POOL_EXISTS_MESSAGE) — a courtesy, not the safety mechanism: the
// program refuses a duplicate before any asset moves. The Solana lane wraps plain
// SOL in the SAME transaction when a seed side is SOL. The EVM lane checks the
// whole sequence (tokens + gas of every step) before the first prompt.
//
// RPC / program / chain-id all come from the active ChainConfig (multi-chain).

import { ethers } from "ethers";
import { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import {
  getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { evmPdaFor, evmSigner } from "./walletActions";
import { ataBalanceOrStop } from "./balances";
import { nativePrepIxs, isNativeMint } from "./solPrep";
import { parseHuman } from "./amounts.mjs";
import { existingInEitherOrder, checkCreateSequence, notEnoughSolForRentText, evmTopUpLamports } from "./createCheck.mjs";
import { precheckEvmCreate, readCreateBalances, readCreateConfig, feeDueFor, type CreateCall } from "./createPrecheck";
import { BALANCE_NOT_READ_TEXT } from "./swapCheck.mjs";
import { resolveGas } from "./gas";
import { sendAndConfirm } from "./txWait.mjs";
import { getActiveSolWallet } from "./solWallet";
import { signAndSendSolana } from "./solTx";
import {
  CREATE_FEE_TIERS, resolveCreatePool, buildCreatePoolIx, sortMints,
  buildEvmCreatePoolCalls, BOOTSTRAP_LAMPORTS, POOL_EXISTS_MESSAGE,
} from "./createPool";
import { classifyPoolAccount } from "./swapState.mjs";
import type { ChainConfig } from "./chains/types";

/** What a create tells the screen as it goes. onPlan: every step's label, before the first prompt (so the strip names
 *  what each prompt does). onStep: step i is starting. onSetupLanded: a setup transaction (not the create itself) landed,
 *  so a later failure can say so instead of claiming nothing happened. */
export interface CreateHooks { onPlan?: (labels: string[], feeText?: string) => void; onStep?: (i: number) => void; onSetupLanded?: () => void; }

/** Human text -> raw (commas allowed); 0n when it is not a number. */
export function toRaw(human: string, decimals: number): bigint {
  return parseHuman(human, decimals) ?? 0n;
}

export interface CreateSimpleParams {
  mintA: string; mintB: string; decimalsA: number; decimalsB: number;
  feeBps: number; seedAHuman: string; seedBHuman: string;
  /** For the texts only (balance and fee reasons); the mint is the identity. */
  symbolA?: string; symbolB?: string;
  /** The creation fee (lamports) the person was shown; sent as the CreatePool max. Absent: the fee read at the click. */
  shownFeeLamports?: bigint | null;
}
export interface CreateResult {
  pool: string;
  signatures: string[];
  // Everything the "my pools" registry needs to list + read the new pool live. vaultA/vaultB are for the
  // pool's own order (`canonicalCreateParams` of what was passed): mint A < mint B.
  vaultA: string; vaultB: string;
}

/** The create params with the pair in the program's order (mint A < mint B bytewise): the mints, decimals, symbols
 *  and seed amounts move together. The screen may show the pair in any order (USDC/SOL); the pool is always seeded
 *  sorted, so CreatePool is never refused for the order and every address, vault and registry entry follows it. */
export function canonicalCreateParams(p: CreateSimpleParams): CreateSimpleParams {
  if (!sortMints(new PublicKey(p.mintA), new PublicKey(p.mintB)).swapped) return p;
  return {
    ...p,
    mintA: p.mintB, mintB: p.mintA, decimalsA: p.decimalsB, decimalsB: p.decimalsA,
    seedAHuman: p.seedBHuman, seedBHuman: p.seedAHuman, symbolA: p.symbolB, symbolB: p.symbolA,
  };
}

function tierFees(feeBps: number) {
  const t = CREATE_FEE_TIERS.find((x) => x.feeBps === feeBps);
  if (!t) throw new Error(`unknown fee tier: ${feeBps} bps`);
  return t.fees;
}

/** The pool a create would duplicate: it sits at the address of this pair in one of the two mint orders. */
export interface ExistingPool { pool: string; mintA: string; mintB: string }

/** Is there already a pool (or something else) at either address of this pair at this fee? An initialized dex pool in
 *  EITHER order is an existing pool; an empty system-owned shell someone pre-funded is NOT a pool (the program adopts it,
 *  so the create proceeds). Returns null when neither address is taken. Throws when the read fails (never "no pool"). */
export async function findExistingSimple(chain: ChainConfig, mintA: string, mintB: string, feeBps: number): Promise<{ exists: ExistingPool } | { foreign: string } | null> {
  const program = new PublicKey(chain.dex.dexProgram);
  const a = new PublicKey(mintA), b = new PublicKey(mintB);
  const ab = resolveCreatePool(program, a, b, feeBps, { exactOrder: true }).pool, ba = resolveCreatePool(program, b, a, feeBps, { exactOrder: true }).pool;
  const infos = await new Connection(chain.solanaRpc, "confirmed").getMultipleAccountsInfo([ab, ba]);
  const verdicts = infos.map((info) => classifyPoolAccount(
    info ? { owner: info.owner.toBytes(), data: new Uint8Array(info.data), lamports: BigInt(info.lamports) } : null,
    program.toBytes(),
  ));
  const r = existingInEitherOrder(verdicts);
  if (!r) return null;
  if ("foreign" in r) return { foreign: r.foreign };
  return r.exists === "AB" ? { exists: { pool: ab.toBase58(), mintA, mintB } } : { exists: { pool: ba.toBase58(), mintA: mintB, mintB: mintA } };
}

/** Refuse (with honest copy) when this pair already has a pool in either order, or something foreign sits at an address. */
async function assertPairAbsent(chain: ChainConfig, p: CreateSimpleParams): Promise<void> {
  const r = await findExistingSimple(chain, p.mintA, p.mintB, p.feeBps);
  if (r && "exists" in r) throw new Error(POOL_EXISTS_MESSAGE);
  if (r) throw new Error(`This pool address can't be used: ${r.foreign}.`);
}

const guide = (reason: string) => new Error(`GUIDE: ${reason}`);
const FEE_NOT_READ_TEXT = "Couldn't read the creation fee. Try again in a moment.";
export const FEE_CHANGED_TEXT = "The pool creation fee changed since you reviewed it. Check the new fee and try again.";

/** The CreatePool max: the fee the person was shown; a fresh read above it stops the create before any prompt. */
export function createFeeMax(shown: bigint | null | undefined, fresh: bigint): bigint {
  if (shown == null) return fresh;
  if (fresh > shown) throw guide(FEE_CHANGED_TEXT);
  return shown;
}

// ── Solana lane ──────────────────────────────────────────────────────────────
async function signSendSolana(chain: ChainConfig, ixs: TransactionInstruction[], feePayer: PublicKey): Promise<string> {
  if (!getActiveSolWallet()) throw new Error("Connect a Solana wallet.");
  // ONE v1 transaction (lib/solTx.ts): the wallet signs the 0x81 wire, the app submits.
  return signAndSendSolana({ solanaRpc: chain.solanaRpc, cluster: chain.solanaCluster, feePayer, ixs });
}

/** The Solana-lane create as ONE transaction's instructions (pure — the harness
 *  submits these same instructions with a fresh keypair). When a seed side is SOL (the native mint) the wSOL
 *  account is made and the shortfall is wrapped from plain SOL first, in the same transaction (`wsolBalance` = what
 *  the wSOL account already holds). */
export function buildSolanaCreatePoolIxs(program: PublicKey, owner: PublicKey, mintA: PublicKey, mintB: PublicKey, feeBps: number, seedA: bigint, seedB: bigint, wsolBalance = 0n, maxCreateFeeLamports?: bigint) {
  const r = resolveCreatePool(program, mintA, mintB, feeBps);
  const sourceA = getAssociatedTokenAddressSync(mintA, owner, true, TOKEN_PROGRAM_ID);
  const sourceB = getAssociatedTokenAddressSync(mintB, owner, true, TOKEN_PROGRAM_ID);
  // A SOL side: ensure + wrap the shortfall before CreatePool, and close the wSOL account after it (the rent and any leftover come back as SOL).
  const native = isNativeMint(mintA) ? { mint: mintA, needed: seedA } : isNativeMint(mintB) ? { mint: mintB, needed: seedB } : null;
  const { pre: wrap, post: unwrap } = native
    ? nativePrepIxs({ owner, ensure: [native.mint], spend: [{ mint: native.mint, needed: native.needed, balance: wsolBalance }] })
    : { pre: [], post: [] };
  const ixs = [
    ...wrap,
    createAssociatedTokenAccountIdempotentInstruction(owner, r.vaultA, r.authority, mintA, TOKEN_PROGRAM_ID),
    createAssociatedTokenAccountIdempotentInstruction(owner, r.vaultB, r.authority, mintB, TOKEN_PROGRAM_ID),
    buildCreatePoolIx({ program, payer: owner, mintA, mintB, feeBps, fees: tierFees(feeBps), sourceA, sourceB, seedA, seedB, maxCreateFeeLamports, ...r }),
    ...unwrap,
  ];
  return { ixs, resolved: r };
}

export async function createSimplePoolSolana(chain: ChainConfig, creator: string, params: CreateSimpleParams, hooks: CreateHooks = {}): Promise<CreateResult> {
  const p = canonicalCreateParams(params);
  const program = new PublicKey(chain.dex.dexProgram);
  const owner = new PublicKey(creator);
  const mintA = new PublicKey(p.mintA), mintB = new PublicKey(p.mintB);
  if (mintA.equals(mintB)) throw new Error("Pick two different tokens.");
  const seedA = toRaw(p.seedAHuman, p.decimalsA), seedB = toRaw(p.seedBHuman, p.decimalsB);
  if (seedA <= 0n || seedB <= 0n) throw new Error("Enter a starting amount for both tokens.");
  await assertPairAbsent(chain, p);

  // What the wallet can put in (plain SOL counts for a SOL side), read fresh: a shortfall stops here, before a signature.
  const bal = await readCreateBalances({ chain, lane: "solana", solana: creator, mintA: p.mintA, mintB: p.mintB });
  if (bal.spendA == null || bal.spendB == null) throw guide(BALANCE_NOT_READ_TEXT);
  if (bal.feeDue == null) throw guide(FEE_NOT_READ_TEXT);
  const maxFee = createFeeMax(p.shownFeeLamports, bal.feeDue);
  const check = checkCreateSequence({
    inputs: [{ symbol: p.symbolA ?? "token A", decimals: p.decimalsA, balance: bal.spendA, spend: seedA }, { symbol: p.symbolB ?? "token B", decimals: p.decimalsB, balance: bal.spendB, spend: seedB }],
    gas: { symbol: "", decimals: 0, balance: 0n, steps: [] },
  });
  if (!check.ok) throw guide(check.reason);
  if (bal.rentShort) throw guide(notEnoughSolForRentText(bal.rentShort, bal.feeDue));
  const native = isNativeMint(mintA) ? mintA : isNativeMint(mintB) ? mintB : null;
  const wsol = native ? await ataBalanceOrStop(chain.solanaRpc, getAssociatedTokenAddressSync(native, owner)) : 0n;
  const { ixs, resolved: r } = buildSolanaCreatePoolIxs(program, owner, mintA, mintB, p.feeBps, seedA, seedB, wsol, maxFee);

  // ONE transaction: wrap plain SOL when a side is SOL, empty vault ATAs (idempotent) + CreatePool, which moves the
  // seed from the creator's accounts and opens the pool — all or nothing.
  hooks.onPlan?.([native ? "Wrap your SOL, create the pool and add your starting amounts" : "Create the pool and add your starting amounts"]);
  hooks.onStep?.(0);
  const sig = await signSendSolana(chain, ixs, owner);
  return { pool: r.pool.toBase58(), signatures: [sig], vaultA: r.vaultA.toBase58(), vaultB: r.vaultB.toBase58() };
}

// ── EVM lane ─────────────────────────────────────────────────────────────────
async function sendEvm(chain: ChainConfig, eoa: string, to: string, data: string, topUp = false): Promise<string> {
  if (!window.ethereum) throw new Error("EVM wallet not available");
  const signer = await evmSigner(chain);
  const g = await resolveGas({ from: eoa, to, data, topUp }, chain.evmRpc);
  return sendAndConfirm(signer, { to, data, type: 2, value: 0n, ...g }, chain.evmRpc);
}

/** What each prompt of the EVM create does, in the person's words (the builder's labels repeat for the two vaults). */
function evmLabels(p: CreateSimpleParams, calls: { label: string }[], needVaultA: boolean, feeDue: bigint): string[] {
  let vaultsSeen = 0;
  return calls.map((c) => {
    if (c.label === "Prepare your account") return feeDue > 0n ? "Move some gas into your account to pay the creation fee and the rent of the new accounts" : "Move some gas into your account to pay the rent of the new accounts";
    if (c.label === "Set up the pool's vaults") {
      const isA = needVaultA && vaultsSeen === 0;
      vaultsSeen++;
      return `Set up the pool's ${(isA ? p.symbolA : p.symbolB) ?? (isA ? "first" : "second")} vault`;
    }
    return "Create the pool and add your starting amounts";
  });
}

export async function createSimplePoolEvm(chain: ChainConfig, eoa: string, params: CreateSimpleParams, hooks: CreateHooks = {}): Promise<CreateResult> {
  const p = canonicalCreateParams(params);
  const program = new PublicKey(chain.dex.dexProgram);
  const owner = evmPdaFor(eoa, chain.romeEvmProgramId); // external_auth PDA — CreatePool payer + seed source owner
  const mintA = new PublicKey(p.mintA), mintB = new PublicKey(p.mintB);
  if (mintA.equals(mintB)) throw new Error("Pick two different tokens.");
  const seedA = toRaw(p.seedAHuman, p.decimalsA), seedB = toRaw(p.seedBHuman, p.decimalsB);
  if (seedA <= 0n || seedB <= 0n) throw new Error("Enter a starting amount for both tokens.");
  const r = resolveCreatePool(program, mintA, mintB, p.feeBps);
  const conn = new Connection(chain.solanaRpc, "confirmed");
  // The EVM lane cannot be one transaction, so the existence check is what
  // catches the common case before the first gas is spent.
  await assertPairAbsent(chain, p);

  // The pure builder encodes the whole sequence (bootstrap → empty vaults →
  // CreatePool with the seed moving inside it); this file only signs + sends.
  // Same bytes as the on-chain proof.
  const needVaultA = !(await conn.getAccountInfo(r.vaultA)), needVaultB = !(await conn.getAccountInfo(r.vaultB));
  // The creation fee is paid by the external_auth PDA, from the same top-up as the rents: rents + fee - what it holds.
  const feeDue = feeDueFor(await readCreateConfig(chain), owner);
  if (feeDue == null) throw guide(FEE_NOT_READ_TEXT);
  const maxFee = createFeeMax(p.shownFeeLamports, feeDue);
  const { calls } = buildEvmCreatePoolCalls({
    program, owner, mintA, mintB, feeBps: p.feeBps, fees: tierFees(p.feeBps), seedA, seedB,
    topUpLamports: evmTopUpLamports({ have: BigInt(await conn.getBalance(owner)), bootstrap: BOOTSTRAP_LAMPORTS, feeDue }),
    needVaultA, needVaultB, maxCreateFeeLamports: maxFee,
  });
  const labels = evmLabels(p, calls, needVaultA, feeDue);

  // Before the FIRST prompt: the tokens and the network fee of EVERY step (bootstrap, vaults, create), so a shortfall
  // is found now and not after the setup transactions have landed.
  const setup: CreateCall[] = calls.slice(0, -1);
  const pre = await precheckEvmCreate({
    chain, eoa, setup, first: calls[calls.length - 1], cpiSteps: 1, feeLamports: feeDue,
    inputs: [
      { symbol: p.symbolA ?? "token A", decimals: p.decimalsA, mint: p.mintA, spend: seedA },
      { symbol: p.symbolB ?? "token B", decimals: p.decimalsB, mint: p.mintB, spend: seedB },
    ],
  });
  if (!pre.ok) throw guide(pre.reason);

  hooks.onPlan?.(labels, pre.feeText);
  const hashes: string[] = [];
  for (const [i, call] of calls.entries()) {
    hooks.onStep?.(i);
    hashes.push(await sendEvm(chain, eoa, call.to, call.data, call.topUp));
    if (i < calls.length - 1) hooks.onSetupLanded?.();
  }
  return { pool: r.pool.toBase58(), signatures: hashes, vaultA: r.vaultA.toBase58(), vaultB: r.vaultB.toBase58() };
}
