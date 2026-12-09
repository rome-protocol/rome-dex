"use client";

// CLMM position actions — Solana lane (⑤b). Open a concentrated position over a
// chosen price band, then increase / decrease / collect / close it. The
// connected Solana wallet is the position owner and signs over its own token
// accounts (the authority-agnostic seam). Instruction bytes + account layouts
// mirror the proven on-chain flow exactly. Pool accounts + endpoints come from the
// active chain's clmm config (clmmConfig(chain)).

import {
  Connection, PublicKey, TransactionInstruction, SystemProgram,
} from "@solana/web3.js";
import {
  getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { getActiveSolWallet } from "./solWallet";
import { signAndSendSolana } from "./solTx";
import { clmmConfig, fetchClmmPool, fetchConfiguredPoolWithTicks, type ClmmConfigFlat, type ClmmPoolState } from "./clmm";
import type { ChainConfig } from "./chains/types";
import { decodePosition, decodeTickArray, tickArrayStartIndex, type ClmmPosition } from "./clmm-quote";
import { nativePrepIxs, payoutPrepIxs, isNativeMint } from "./solPrep";
import { ataBalanceOrStop } from "./balances";
import { earnedFees, edgeTicks } from "./clmmView.mjs";
import { buildSetPriceIx } from "./clmm-create";

type TickGrowth = { feeGrowthOutside0: bigint; feeGrowthOutside1: bigint };

// ── encoders (mirror clmm/src/instruction.rs) ───────────────────────────────
const u64 = (v: bigint): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };
const u128 = (v: bigint): Buffer => { const b = Buffer.alloc(16); b.writeBigUInt64LE(v & 0xffffffffffffffffn, 0); b.writeBigUInt64LE(v >> 64n, 8); return b; };
const i32 = (v: number): Buffer => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };

const openPositionData = (lower: number, upper: number, bump: number): Buffer =>
  Buffer.concat([Buffer.from([2]), i32(lower), i32(upper), Buffer.from([bump])]);
const increaseData = (liq: bigint, max0: bigint, max1: bigint): Buffer =>
  Buffer.concat([Buffer.from([3]), u128(liq), u64(max0), u64(max1)]);
const decreaseData = (liq: bigint, min0: bigint, min1: bigint): Buffer =>
  Buffer.concat([Buffer.from([4]), u128(liq), u64(min0), u64(min1)]);
const collectData = (): Buffer => Buffer.from([5]);
const closePositionData = (): Buffer => Buffer.from([6]);

const acc = (pubkey: PublicKey, isSigner: boolean, isWritable: boolean) => ({ pubkey, isSigner, isWritable });

// Resolve the flat clmm config for a chain, or throw when absent.
function cfgOf(chain: ChainConfig): ClmmConfigFlat {
  const c = clmmConfig(chain);
  if (!c) throw new Error("no clmm on this chain");
  return c;
}

export function positionPda(chain: ChainConfig, owner: PublicKey, lower: number, upper: number, cfgIn?: ClmmConfigFlat): [PublicKey, number] {
  const cfg = cfgIn ?? cfgOf(chain);
  return PublicKey.findProgramAddressSync(
    [Buffer.from("position"), new PublicKey(cfg.pool).toBuffer(), owner.toBuffer(), i32(lower), i32(upper)],
    new PublicKey(cfg.program),
  );
}

/** The tick-array account for a bound's spacing window, from config; null if
 *  the bound falls outside the pool's initialized arrays (UI disables that). */
export function tickArrayFor(chain: ChainConfig, tick: number, cfgIn?: ClmmConfigFlat): PublicKey | null {
  const cfg = cfgIn ?? cfgOf(chain);
  const start = tickArrayStartIndex(tick, cfg.tickSpacing);
  const key = cfg.tickArrays[String(start)];
  return key ? new PublicKey(key) : null;
}

const ata = (owner: PublicKey, mint: PublicKey): PublicKey => getAssociatedTokenAddressSync(mint, owner, true);

// ── submit (mirror walletActions.solanaSwap: wallet SIGNS, app submits to Rome) ──
async function sendSolana(chain: ChainConfig, ixs: TransactionInstruction[], feePayer: PublicKey, onSign?: () => void, onStillConfirming?: (signature: string) => void): Promise<string> {
  if (!getActiveSolWallet()) throw new Error("Solana wallet not connected");
  // CLMM math runs well past 200K CU at real-price ticks; the v1 transport
  // simulates the exact swap first and requests the measured need + 20%.
  return signAndSendSolana({ solanaRpc: chain.solanaRpc, cluster: chain.solanaCluster, feePayer, ixs, onSign, onStillConfirming });
}

const liqAccounts = (cfg: ClmmConfigFlat, owner: PublicKey, position: PublicKey, taLower: PublicKey, taUpper: PublicKey) => [
  acc(new PublicKey(cfg.pool), false, true), acc(position, false, true), acc(owner, true, false),
  acc(ata(owner, new PublicKey(cfg.mint0)), false, true), acc(ata(owner, new PublicKey(cfg.mint1)), false, true),
  acc(new PublicKey(cfg.vault0), false, true), acc(new PublicKey(cfg.vault1), false, true), acc(TOKEN_PROGRAM_ID, false, false),
  acc(taLower, false, true), acc(taUpper, false, true),
];

export interface OpenParams {
  owner: PublicKey; tickLower: number; tickUpper: number;
  liquidity: bigint; amount0Max: bigint; amount1Max: bigint;
  /** The preview's price while no position holds liquidity (depositSetPrice): SetPrice goes first in the same transaction. */
  setPrice?: bigint | null;
  onSign?: () => void;
  /** Called with the signature when 20 s pass without a result; the wait goes on and may still end in success. */
  onConfirming?: (signature: string) => void;
}

/** The SOL side of the pool on the Solana lane: the owner's wSOL account (plain SOL is wrapped into it, and what is left
 *  after is handed back), or null when neither token is SOL. */
function nativeSide(cfg: ClmmConfigFlat, owner: PublicKey): { which: 0 | 1; ata: PublicKey } | null {
  const m0 = new PublicKey(cfg.mint0), m1 = new PublicKey(cfg.mint1);
  if (isNativeMint(m0)) return { which: 0, ata: ata(owner, m0) };
  if (isNativeMint(m1)) return { which: 1, ata: ata(owner, m1) };
  return null;
}

/** Open a position over the band AND deposit into it, in one transaction signed once (OpenPosition + IncreaseLiquidity).
 *  Plain SOL is wrapped inside the same transaction, so a wallet that holds SOL and not wSOL can open a SOL band; a band the
 *  wallet already holds is added to instead of opened again. */
export async function openPosition(chain: ChainConfig, p: OpenParams, cfgIn?: ClmmConfigFlat): Promise<{ signature: string; position: string }> {
  const cfg = cfgIn ?? cfgOf(chain);
  const program = new PublicKey(cfg.program), pool = new PublicKey(cfg.pool);
  const taLower = tickArrayFor(chain, p.tickLower, cfg), taUpper = tickArrayFor(chain, p.tickUpper, cfg);
  if (!taLower || !taUpper) throw new Error("Chosen band is outside the pool's active range");
  const [position, bump] = positionPda(chain, p.owner, p.tickLower, p.tickUpper, cfg);
  const held = await readPosition(chain, p.owner, p.tickLower, p.tickUpper, cfg).catch(() => null);
  // Idempotent: ensure the owner's token ATAs exist (fresh wallet); wrap the SOL the deposit may take; the wSOL account is closed after.
  const { pre, post: unwrap } = await depositPrep(chain, p.owner, cfg, p.amount0Max, p.amount1Max);
  const ixs: TransactionInstruction[] = p.setPrice != null ? [buildSetPriceIx({ program, poolPda: pool, sqrtPrice: p.setPrice })] : [];
  ixs.push(...pre);
  if (!held?.isInitialized) {
    ixs.push(new TransactionInstruction({
      programId: program,
      keys: [acc(pool, false, false), acc(position, false, true), acc(p.owner, false, false), acc(p.owner, true, true), acc(SystemProgram.programId, false, false)],
      data: openPositionData(p.tickLower, p.tickUpper, bump),
    }));
  }
  ixs.push(new TransactionInstruction({
    programId: program,
    keys: liqAccounts(cfg, p.owner, position, taLower, taUpper),
    data: increaseData(p.liquidity, p.amount0Max, p.amount1Max),
  }), ...unwrap);
  const signature = await sendSolana(chain, ixs, p.owner, p.onSign, p.onConfirming);
  return { signature, position: position.toBase58() };
}

/** What a deposit into the pool needs: both accounts ensured, plain SOL wrapped up to its max on the SOL side (the one balance read), and the
 *  wSOL account closed after, so the unused part comes back as plain SOL. Returns the instructions to put before and after. */
async function depositPrep(chain: ChainConfig, owner: PublicKey, cfg: ClmmConfigFlat, max0: bigint, max1: bigint): Promise<{ pre: TransactionInstruction[]; post: TransactionInstruction[] }> {
  const m0 = new PublicKey(cfg.mint0), m1 = new PublicKey(cfg.mint1);
  const sol = nativeSide(cfg, owner);
  const wsolBefore = sol ? await ataBalanceOrStop(chain.solanaRpc, sol.ata) : null;
  return nativePrepIxs({ owner, ensure: [m0, m1], spend: [{ mint: m0, needed: max0, balance: sol?.which === 0 ? wsolBefore : null }, { mint: m1, needed: max1, balance: sol?.which === 1 ? wsolBefore : null }] });
}

/** Accounts a payout lands in must exist, and SOL that arrives as wSOL goes back to the wallet as plain SOL (the wSOL account is closed
 *  at the end): the same rule as the pool page's withdraw. Returns the instructions to put before and after. */
function payoutPrep(owner: PublicKey, cfg: ClmmConfigFlat): { pre: TransactionInstruction[]; post: TransactionInstruction[] } {
  return payoutPrepIxs(owner, [new PublicKey(cfg.mint0), new PublicKey(cfg.mint1)]);
}

export interface ModifyParams {
  owner: PublicKey; tickLower: number; tickUpper: number;
  liquidity: bigint; amount0Bound: bigint; amount1Bound: bigint;
  onSign?: () => void;
}

export async function increaseLiquidity(chain: ChainConfig, p: ModifyParams, cfgIn?: ClmmConfigFlat): Promise<string> {
  const cfg = cfgIn ?? cfgOf(chain);
  const taLower = tickArrayFor(chain, p.tickLower, cfg)!, taUpper = tickArrayFor(chain, p.tickUpper, cfg)!;
  const [position] = positionPda(chain, p.owner, p.tickLower, p.tickUpper, cfg);
  const { pre, post } = await depositPrep(chain, p.owner, cfg, p.amount0Bound, p.amount1Bound);
  return sendSolana(chain, [...pre, new TransactionInstruction({
    programId: new PublicKey(cfg.program), keys: liqAccounts(cfg, p.owner, position, taLower, taUpper),
    data: increaseData(p.liquidity, p.amount0Bound, p.amount1Bound),
  }), ...post], p.owner, p.onSign);
}

export async function decreaseLiquidity(chain: ChainConfig, p: ModifyParams, cfgIn?: ClmmConfigFlat): Promise<string> {
  const cfg = cfgIn ?? cfgOf(chain);
  const taLower = tickArrayFor(chain, p.tickLower, cfg)!, taUpper = tickArrayFor(chain, p.tickUpper, cfg)!;
  const [position] = positionPda(chain, p.owner, p.tickLower, p.tickUpper, cfg);
  const { pre, post } = payoutPrep(p.owner, cfg);
  return sendSolana(chain, [...pre, new TransactionInstruction({
    programId: new PublicKey(cfg.program), keys: liqAccounts(cfg, p.owner, position, taLower, taUpper),
    data: decreaseData(p.liquidity, p.amount0Bound, p.amount1Bound),
  }), ...post], p.owner, p.onSign);
}

/** Collect fees. The program only credits earned fees to a position when its liquidity changes, so a plain Collect pays
 *  nothing on a position that is earning. A decrease of 0 liquidity first brings the fees up to date; both go in one
 *  transaction. (`poke` false: a position with no liquidity left has nothing to bring up to date.) */
export async function collectFees(chain: ChainConfig, owner: PublicKey, tickLower: number, tickUpper: number, onSign?: () => void, cfgIn?: ClmmConfigFlat, poke = true): Promise<string> {
  const cfg = cfgIn ?? cfgOf(chain);
  const [position] = positionPda(chain, owner, tickLower, tickUpper, cfg);
  const { pre, post } = payoutPrep(owner, cfg);
  const ixs = [...pre];
  if (poke) {
    const taLower = tickArrayFor(chain, tickLower, cfg), taUpper = tickArrayFor(chain, tickUpper, cfg);
    if (!taLower || !taUpper) throw new Error("This position's band is outside the pool's active range");
    ixs.push(new TransactionInstruction({ programId: new PublicKey(cfg.program), keys: liqAccounts(cfg, owner, position, taLower, taUpper), data: decreaseData(0n, 0n, 0n) }));
  }
  ixs.push(new TransactionInstruction({
    programId: new PublicKey(cfg.program),
    keys: [acc(new PublicKey(cfg.pool), false, false), acc(position, false, true), acc(owner, true, false), acc(ata(owner, new PublicKey(cfg.mint0)), false, true), acc(ata(owner, new PublicKey(cfg.mint1)), false, true), acc(new PublicKey(cfg.vault0), false, true), acc(new PublicKey(cfg.vault1), false, true), acc(TOKEN_PROGRAM_ID, false, false)],
    data: collectData(),
  }), ...post);
  return sendSolana(chain, ixs, owner, onSign);
}

/** Withdraw everything, collect what is owed and close the position: ONE transaction, one signature, so nothing is left half-done
 *  (all three steps happen or none does). `liquidity` 0: the position is already empty, so only collect and close. */
export async function withdrawAndClose(chain: ChainConfig, p: ModifyParams, cfgIn?: ClmmConfigFlat): Promise<string> {
  const cfg = cfgIn ?? cfgOf(chain);
  const taLower = tickArrayFor(chain, p.tickLower, cfg), taUpper = tickArrayFor(chain, p.tickUpper, cfg);
  if (!taLower || !taUpper) throw new Error("This position's band is outside the pool's active range");
  const [position] = positionPda(chain, p.owner, p.tickLower, p.tickUpper, cfg);
  const program = new PublicKey(cfg.program);
  const { pre, post } = payoutPrep(p.owner, cfg);
  const ixs = [...pre];
  if (p.liquidity > 0n) {
    ixs.push(new TransactionInstruction({ programId: program, keys: liqAccounts(cfg, p.owner, position, taLower, taUpper), data: decreaseData(p.liquidity, p.amount0Bound, p.amount1Bound) }));
  }
  ixs.push(new TransactionInstruction({
    programId: program,
    keys: [acc(new PublicKey(cfg.pool), false, false), acc(position, false, true), acc(p.owner, true, false), acc(ata(p.owner, new PublicKey(cfg.mint0)), false, true), acc(ata(p.owner, new PublicKey(cfg.mint1)), false, true), acc(new PublicKey(cfg.vault0), false, true), acc(new PublicKey(cfg.vault1), false, true), acc(TOKEN_PROGRAM_ID, false, false)],
    data: collectData(),
  }), new TransactionInstruction({
    programId: program, keys: [acc(position, false, true), acc(p.owner, true, true)], data: closePositionData(),
  }), ...post);
  return sendSolana(chain, ixs, p.owner, p.onSign);
}

export async function closePosition(chain: ChainConfig, owner: PublicKey, tickLower: number, tickUpper: number, onSign?: () => void, cfgIn?: ClmmConfigFlat): Promise<string> {
  const cfg = cfgIn ?? cfgOf(chain);
  const [position] = positionPda(chain, owner, tickLower, tickUpper, cfg);
  return sendSolana(chain, [new TransactionInstruction({
    programId: new PublicKey(cfg.program), keys: [acc(position, false, true), acc(owner, true, true)], data: closePositionData(),
  })], owner, onSign);
}

/** Read a position account (or null if it doesn't exist). For a position with liquidity it also takes the pool and the two
 *  boundary ticks from one site snapshot (a device pool: from the chain) and sets earned0 / earned1: what Collect would pay now (the owed figure alone stays 0 while it earns).
 *  A failed second read leaves the owed figure in place. */
export async function readPosition(chain: ChainConfig, owner: PublicKey, tickLower: number, tickUpper: number, cfgIn?: ClmmConfigFlat): Promise<ClmmPosition | null> {
  const [position] = positionPda(chain, owner, tickLower, tickUpper, cfgIn);
  const conn = new Connection(chain.solanaRpc, "confirmed");
  const info = await conn.getAccountInfo(position);
  if (!info) return null;
  const st = decodePosition(info.data);
  st.earned0 = st.tokensOwed0; st.earned1 = st.tokensOwed1;
  if (!st.isInitialized || st.liquidity <= 0n) return st;
  try {
    const cfg = cfgIn ?? cfgOf(chain);
    const taL = tickArrayFor(chain, st.tickLower, cfg), taU = tickArrayFor(chain, st.tickUpper, cfg);
    if (!taL || !taU) return st;
    // A configured pool and the band's two edge ticks come from ONE site snapshot; a device pool is read from the chain.
    const snap = await fetchConfiguredPoolWithTicks(chain, cfg);
    let pool: ClmmPoolState, lower: TickGrowth | null, upper: TickGrowth | null;
    if (snap) {
      pool = snap.pool;
      const edges = edgeTicks(snap.tickArrays, cfg.tickSpacing, st.tickLower, st.tickUpper);
      if (!edges) return st;
      ({ lower, upper } = edges);
    } else {
      const [p, infos] = await Promise.all([fetchClmmPool(chain, cfg), conn.getMultipleAccountsInfo([taL, taU])]);
      if (!infos[0] || !infos[1]) return st;
      const tickIn = (arrData: Buffer | Uint8Array, tick: number) => {
        const arr = decodeTickArray(arrData);
        const t = arr.ticks[(tick - arr.startTickIndex) / cfg.tickSpacing];
        return t ? { feeGrowthOutside0: t.feeGrowthOutside0, feeGrowthOutside1: t.feeGrowthOutside1 } : null;
      };
      pool = p; lower = tickIn(infos[0].data, st.tickLower); upper = tickIn(infos[1].data, st.tickUpper);
    }
    if (!lower || !upper) return st;
    const e = earnedFees(pool, st, lower, upper);
    st.earned0 = e.fee0; st.earned1 = e.fee1;
  } catch { /* keep the owed figure */ }
  return st;
}
