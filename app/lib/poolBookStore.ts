// poolBookStore.ts: the browser's copy of the pools list that anyone's open pools join (the rows of /api/pools while the open-pools switch is on for this wallet),
// one slot per chain. lib/walletActions.ts reads it (tiersOf, pairsOf, poolForTier) so the swap card, the market list and both lanes' builders see the same pools.
// Empty while the switch is off or before the first answer: the builders then see only the chain's configured pools, exactly as before.

import { bookEntries } from "./poolBook.mjs";

// The facts a pool says about one token (/api/pools tokenA / tokenB).
export interface TokenFacts {
  mint: string; symbol: string; name: string | null; decimals: number | null; tokenProgram: string | null;
  verified: boolean; lookalikeOf: string | null; configured: boolean;
}
// A tier as the builders read it: the fields of a configured tier plus where it came from.
export interface BookTier {
  pairId: string; pairName: string; poolId: number; tier: string; bps: number; program: string; swapState: string; authority: string;
  mintA: string; mintB: string; vaultA: string; vaultB: string; poolMint: string; decimalsA: number; decimalsB: number; symbolA: string; symbolB: string;
  source: "open"; listed: boolean; tokenA: TokenFacts | null; tokenB: TokenFacts | null;
}
export interface BookEntry { tier: BookTier; why: string | null }
/** What the store holds for a chain: the open pools of the last answer, and how many unlisted pools exist beyond those returned (Show all). */
export interface BookSlot { entries: BookEntry[]; unlisted: { total: number; returned: number } | null }

const EMPTY: BookSlot = { entries: [], unlisted: null };
const slots = new Map<string, BookSlot>();
const listeners = new Set<() => void>();
let version = 0;
let showAll = false;

const bump = () => { version++; listeners.forEach((l) => l()); };
export const subscribeBook = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const bookVersion = () => version;

/**
 * Replaces a chain's book with the open pools of a /api/pools answer. An answer with the same pools changes nothing (no re-render): the entries hold only what
 * routing and the labels read, so TVL moving about once a minute is not a change. `dexProgram` is the chain's DEX program (a row naming another is not tradeable).
 */
export function setBook(chainId: string, rows: unknown, unlisted: { total: number; returned: number } | null = null, dexProgram?: string) {
  const next: BookSlot = { entries: bookEntries(rows, dexProgram) as BookEntry[], unlisted };
  if (JSON.stringify(next) === JSON.stringify(slots.get(chainId) ?? EMPTY)) return;
  slots.set(chainId, next);
  bump();
}

/** Forgets a chain's book (the switch went off for this wallet). */
export function clearBook(chainId: string) {
  if (!slots.has(chainId)) return;
  slots.delete(chainId);
  bump();
}

export const bookOf = (chainId: string | undefined): BookSlot => (chainId ? slots.get(chainId) : undefined) ?? EMPTY;

/** The open pools the builders can route: every tradeable one in the book. A pool that cannot be traded (Token-2022, not read yet) is left out. */
export const bookTiersOf = (chainId: string | undefined): BookTier[] => bookOf(chainId).entries.filter((e) => e.why === null).map((e) => e.tier);

export const showAllWanted = () => showAll;
export function setShowAllWanted(on: boolean) {
  if (showAll === on) return;
  showAll = on;
  bump();
}

/** For tests: forget everything. */
export function resetBook() { slots.clear(); showAll = false; bump(); }
