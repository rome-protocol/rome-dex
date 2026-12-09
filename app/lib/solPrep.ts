// solPrep.ts — Solana-lane in-flow account preparation.
// Standing rule: creation is part of the flow, never a separate step; a
// brand-new wallet (no ATAs, plain SOL only) must succeed. The EVM lane
// creates missing ATAs first (lib/directPath.ts); these builders do the same for
// the Solana lane by prepending ixs to the swap/deposit/withdraw tx that
// the Solana wallet signs. All idempotent — safe when accounts already exist.

import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import {
  NATIVE_MINT,
  createAssociatedTokenAccountIdempotentInstruction,
  createSyncNativeInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { closeWsolIfNativeIxs } from "./solUnwrap.mjs";

/**
 * Idempotent ATA creation for each (deduped) mint, payer = the user.
 * CreateIdempotent no-ops on-chain when the ATA already exists, so these
 * always ride along at ~0 marginal cost for returning users.
 */
export function ensureAtaIxs(owner: PublicKey, mints: PublicKey[]): TransactionInstruction[] {
  const seen = new Set<string>();
  const ixs: TransactionInstruction[] = [];
  for (const mint of mints) {
    if (seen.has(mint.toBase58())) continue;
    seen.add(mint.toBase58());
    const ata = getAssociatedTokenAddressSync(mint, owner);
    ixs.push(createAssociatedTokenAccountIdempotentInstruction(owner, ata, owner, mint));
  }
  return ixs;
}

/**
 * Fund the user's wSOL ATA from plain SOL when the pool side is native SOL:
 * transfer exactly the shortfall + SyncNative. Empty when the existing wSOL
 * balance already covers `needed`. The wSOL ATA itself must be ensured first
 * (ensureAtaIxs with NATIVE_MINT).
 */
export function wrapSolIxs(owner: PublicKey, needed: bigint, currentWsol: bigint): TransactionInstruction[] {
  if (currentWsol >= needed) return [];
  const wsolAta = getAssociatedTokenAddressSync(NATIVE_MINT, owner);
  return [
    SystemProgram.transfer({ fromPubkey: owner, toPubkey: wsolAta, lamports: needed - currentWsol }),
    createSyncNativeInstruction(wsolAta),
  ];
}

/** Is this mint native SOL (wSOL)? */
export function isNativeMint(mint: PublicKey): boolean {
  return mint.equals(NATIVE_MINT);
}

/**
 * The prep and clean-up of one Solana-lane transaction that may touch native SOL, shared by every path (swap, deposit, withdraw, CLMM):
 * ensure each account in `ensure` (idempotent), wrap plain SOL for each `spend` whose mint is native (the shortfall of `needed` over
 * `balance`; a null balance counts as 0), and, when ANY mint touched is native, one CloseAccount of the wSOL account in `post`.
 * The close is unconditional (not tied to a balance before): it returns the leftover of the wrap, the rent and any SOL output as plain SOL
 * (solUnwrap.mjs). `pre` goes before the program instruction(s), `post` after them, and the close is the last instruction.
 */
export function nativePrepIxs(p: { owner: PublicKey; ensure: PublicKey[]; spend?: { mint: PublicKey; needed: bigint; balance: bigint | null }[] }): { pre: TransactionInstruction[]; post: TransactionInstruction[] } {
  const spend = p.spend ?? [];
  const pre = ensureAtaIxs(p.owner, p.ensure);
  for (const s of spend) if (isNativeMint(s.mint)) pre.push(...wrapSolIxs(p.owner, s.needed, s.balance ?? 0n));
  const post = closeWsolIfNativeIxs(p.owner, [...p.ensure, ...spend.map((s) => s.mint)]);
  return { pre, post };
}

/** One swap: ensure the destination account (and the source one too when it is wSOL), wrap plain SOL for a native input sized to `spend`,
 *  and close the wSOL account after a native input or output. `srcBalance` is the wSOL balance read before the swap (null when not native or not read). */
export function swapPrepIxs(p: { owner: PublicKey; srcMint: PublicKey; dstMint: PublicKey; spend: bigint; srcBalance: bigint | null }): { pre: TransactionInstruction[]; post: TransactionInstruction[] } {
  const srcNative = isNativeMint(p.srcMint);
  return nativePrepIxs({
    owner: p.owner, ensure: srcNative ? [p.srcMint, p.dstMint] : [p.dstMint],
    spend: srcNative ? [{ mint: p.srcMint, needed: p.spend, balance: p.srcBalance }] : [],
  });
}

/** A deposit: ensure the A, B and LP accounts, wrap the native side up to its max, close the wSOL account after (the excess the deposit did not take). */
export function depositPrepIxs(p: { owner: PublicKey; mintA: PublicKey; mintB: PublicKey; mintLp: PublicKey; maxA: bigint; maxB: bigint; balA: bigint | null; balB: bigint | null }): { pre: TransactionInstruction[]; post: TransactionInstruction[] } {
  return nativePrepIxs({
    owner: p.owner, ensure: [p.mintA, p.mintB, p.mintLp],
    spend: [{ mint: p.mintA, needed: p.maxA, balance: p.balA }, { mint: p.mintB, needed: p.maxB, balance: p.balB }],
  });
}

/** A payout (withdraw, CLMM decrease / collect / close): ensure the accounts the tokens land in, close the wSOL account after when a side is SOL. */
export function payoutPrepIxs(owner: PublicKey, mints: PublicKey[]): { pre: TransactionInstruction[]; post: TransactionInstruction[] } {
  return nativePrepIxs({ owner, ensure: mints });
}
