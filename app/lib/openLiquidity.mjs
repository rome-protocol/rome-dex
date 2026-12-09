// openLiquidity.mjs: add and remove liquidity on a pool anyone created (an "open pool"). Pure builders, apart from React and the network, so node --test pins them.
// The pool is PINNED: `openPoolOf` derives its config from the entry the person looked at, and every builder here takes that config as is. Nothing looks a pool up
// by (pair, tier), so no await can swap another pool in. The LP math is not here: it is the screen's own (liqCheck.mjs), over the reserves `liveReserves` reads
// with the program's virtual lock (every LP computation counts the mint supply plus MINIMUM_LP_SUPPLY).
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { resolvePoolAddresses, TOKEN_PROGRAM } from "./poolPda.mjs";
import { decodeSwapV2, lpOwnedReserves } from "./swapState.mjs";
import { buildDepositMetas, buildWithdrawMetas } from "./dexMetas.mjs";
import { depositPrepIxs, payoutPrepIxs } from "./solPrep.ts";

/** The LP units the program counts in every LP computation but never mints (program MINIMUM_LP_SUPPLY, the virtual lock set at CreatePool). */
export const MINIMUM_LP_SUPPLY = 1_000n;

const u64le = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
/** Deposit (tag 2): the LP to mint, and the most of each token it may take. */
export const depositData = (lp, maxA, maxB) => Buffer.concat([Buffer.from([2]), u64le(lp), u64le(maxA), u64le(maxB)]);
/** Withdraw (tag 3): the LP to burn, and the least of each token it must return. */
export const withdrawData = (lp, minA, minB) => Buffer.concat([Buffer.from([3]), u64le(lp), u64le(minA), u64le(minB)]);

/**
 * The pinned pool config of an open pool, from its entry (a "Pools you created" record, or a pool row through openPoolPage.myPoolOf). Every account is derived from
 * (program, mint A, mint B in the pool's own order, fee); an entry whose pool address (or stored vaults) is not what that derivation gives is refused.
 * @param {{ pool: string, program: string, mintA: string, mintB: string, symbolA: string, symbolB: string, decimalsA: number, decimalsB: number, vaultA?: string, vaultB?: string, feeBps: number, tier: string }} entry
 * @returns {import("./walletActions").Pool}
 */
export function openPoolOf(entry) {
  const r = resolvePoolAddresses(entry.program, entry.mintA, entry.mintB, entry.feeBps, TOKEN_PROGRAM, TOKEN_PROGRAM);
  const stored = (v, derived) => !v || v === derived;
  if (r.pool !== entry.pool || !stored(entry.vaultA, r.vaultA) || !stored(entry.vaultB, r.vaultB)) throw new Error("This pool's address does not match its tokens and fee.");
  const pk = (s) => new PublicKey(s);
  return {
    program: pk(entry.program), swapState: pk(r.pool), authority: pk(r.authority), mintA: pk(entry.mintA), mintB: pk(entry.mintB),
    vaultA: pk(r.vaultA), vaultB: pk(r.vaultB), poolMint: pk(r.lpMint),
    symbolA: entry.symbolA, symbolB: entry.symbolB, decimalsA: entry.decimalsA, decimalsB: entry.decimalsB,
    pairId: `${entry.symbolA}-${entry.symbolB}`, pairName: `${entry.symbolA} / ${entry.symbolB}`, poolId: 0, tier: entry.tier, bps: entry.feeBps,
  };
}

const TOKEN_AMOUNT_OFFSET = 64;
const MINT_SUPPLY_OFFSET = 36;
const readU64 = (data, off) => (data && data.length >= off + 8 ? Buffer.from(data.buffer, data.byteOffset, data.byteLength).readBigUInt64LE(off) : null);

/**
 * The reserves and LP supply the screen works from, out of the four accounts of a pool as they were read: vault A, vault B, the pool state, the LP mint.
 * Reserves are the vault balances less the accrued protocol fees (what the LPs own); the LP supply is the mint supply plus the virtual lock. An account that is
 * missing or does not decode throws: a failed read is never a pool with nothing in it.
 * @param {{ vaultA: Uint8Array | null, vaultB: Uint8Array | null, state: Uint8Array | null, mint: Uint8Array | null }} a
 * @returns {{ rA: bigint, rB: bigint, lpS: bigint }}
 */
export function liveReserves({ vaultA, vaultB, state, mint }) {
  const decoded = state ? decodeSwapV2(state) : null;
  const balA = readU64(vaultA, TOKEN_AMOUNT_OFFSET), balB = readU64(vaultB, TOKEN_AMOUNT_OFFSET), minted = readU64(mint, MINT_SUPPLY_OFFSET);
  if (!decoded || !decoded.isInitialized || balA === null || balB === null || minted === null) throw new Error("pool not read");
  const { reserveA, reserveB } = lpOwnedReserves({ vaultA: balA, vaultB: balB, feesA: decoded.protocolFeesA, feesB: decoded.protocolFeesB });
  return { rA: reserveA, rB: reserveB, lpS: minted + MINIMUM_LP_SUPPLY };
}

const ata = (mint, owner) => getAssociatedTokenAddressSync(mint, owner, true, TOKEN_PROGRAM_ID);

/** The deposit instruction's accounts and data for `owner` (the Solana wallet, or the EVM user's external_auth PDA) on a pinned pool. */
export function evmDepositInvoke({ pool, owner, lp, maxA, maxB }) {
  const accounts = buildDepositMetas(owner, ata(pool.mintA, owner), ata(pool.mintB, owner), ata(pool.poolMint, owner), pool, TOKEN_PROGRAM_ID);
  return { accounts, data: depositData(lp, maxA, maxB) };
}
/**
 * The withdraw instruction's accounts and data for `owner` on a pinned pool. `source` is the LP token account that is burned from (owned by `owner`): the owner's LP ATA
 * unless given (the creator's seed LP sits in the pool's creation account, lib/lpHolding.mjs).
 */
export function evmWithdrawInvoke({ pool, owner, lp, minA, minB, source }) {
  const lpAccount = source ? new PublicKey(source) : ata(pool.poolMint, owner);
  const accounts = buildWithdrawMetas(owner, lpAccount, ata(pool.mintA, owner), ata(pool.mintB, owner), pool, TOKEN_PROGRAM_ID);
  return { accounts, data: withdrawData(lp, minA, minB) };
}
/** One withdraw invoke per slice ({ source, lp, minA, minB }, lib/lpHolding.mjs splitWithdrawal), in order. */
export function withdrawInvokes({ pool, owner, slices }) {
  return slices.map((s) => evmWithdrawInvoke({ pool, owner, lp: s.lp, minA: s.minA, minB: s.minB, source: s.source }));
}

/**
 * The Solana lane's whole add transaction: ensure the A, B and LP accounts, wrap plain SOL up to the native side's max (`balA` / `balB` are the wSOL balances read
 * before; null for a side that is not SOL), the deposit, and the close of the wSOL account after (always: the unused excess comes back as plain SOL).
 */
export function solanaDepositIxs({ pool, authority, lp, maxA, maxB, balA, balB }) {
  const { accounts, data } = evmDepositInvoke({ pool, owner: authority, lp, maxA, maxB });
  const { pre, post } = depositPrepIxs({ owner: authority, mintA: pool.mintA, mintB: pool.mintB, mintLp: pool.poolMint, maxA, maxB, balA, balB });
  return [...pre, new TransactionInstruction({ programId: pool.program, keys: accounts, data }), ...post];
}

/**
 * The Solana lane's whole remove transaction: ensure the accounts the tokens land in, the withdraw (one per LP account when `slices` is given: the wallet's ATA and the
 * creation account, lib/lpHolding.mjs), and the wSOL close once at the end when a side is SOL.
 */
export function solanaWithdrawIxs({ pool, authority, lp, minA, minB, slices }) {
  const calls = withdrawInvokes({ pool, owner: authority, slices: slices ?? [{ lp, minA, minB }] });
  const { pre, post } = payoutPrepIxs(authority, [pool.mintA, pool.mintB]);
  return [...pre, ...calls.map(({ accounts, data }) => new TransactionInstruction({ programId: pool.program, keys: accounts, data })), ...post];
}
