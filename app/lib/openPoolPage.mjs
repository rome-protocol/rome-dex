// openPoolPage.mjs: what the page of an open pool (/pools/<swapState>) shows, from the pool's /api/pools row. Apart from React so node --test pins it.
// A pool anyone created is keyed by its swapState; there is no analytics history for it yet, so the page says so instead of drawing empty charts.
import { shortMint } from "./tokenMeta.mjs";
import { tokenTag, needsSwapAnyway, labelSymbol } from "./tokenLabel.mjs";
import { lookalikeOf } from "./priceByMint.mjs";
import { whyNotTradeable } from "./poolBook.mjs";
import { isOpenRow } from "./openPoolsTable.mjs";

export const NO_HISTORY_TEXT = "No history yet";

/** The open pool a key (a swapState) names among the rows of /api/pools, or undefined. A configured pool is not one. */
export function findOpenRow(rows, key) {
  return Array.isArray(rows) ? rows.find((r) => isOpenRow(r) && r.swapState === key) : undefined;
}

/**
 * The header and the figures of the page.
 * @param {any} row the open pool's row
 * @param {{ reserveA: bigint, reserveB: bigint } | null} live the pool read from the chain (an unlisted pool has no reserves in the list), or null
 */
export function openPoolView(row, live) {
  const reserves = row.reserveA != null && row.reserveB != null
    ? { a: String(row.reserveA), b: String(row.reserveB) }
    : live ? { a: live.reserveA.toString(), b: live.reserveB.toString() } : null;
  return {
    key: row.swapState,
    title: row.pairName,
    listed: row.listed !== false,
    indexing: row.indexing === true,
    tagA: tokenTag(row.tokenA),
    tagB: tokenTag(row.tokenB),
    creator: row.creator ?? null,
    creatorShort: row.creator ? shortMint(row.creator) : null,
    fee: row.tier,
    reserves,
    // The listing's USD figure: null when no side can be priced (shown as a dash).
    tvlUsd: typeof row.listing?.tvlUsd === "number" ? row.listing.tvlUsd : null,
    reason: row.listing?.reason ?? null,
    history: NO_HISTORY_TEXT,
  };
}

/** Why the inline trade cannot be shown for this pool (Token-2022, tokens not read yet, another program), or null when it can. */
export const tradeWhy = (row, dexProgram) => whyNotTradeable(row, dexProgram);

/** The pool as the inline trade panel (components/TradeMyPool.tsx) takes it: a simple pool in its own mint order, named by its swapState. */
export function myPoolOf(row) {
  return {
    kind: "simple", pool: row.swapState, program: row.program, mintA: row.mintA, mintB: row.mintB, symbolA: row.symbolA, symbolB: row.symbolB,
    decimalsA: row.decimalsA, decimalsB: row.decimalsB, vaultA: row.vaultA ?? "", vaultB: row.vaultB ?? "", feeBps: row.bps, tier: row.tier, createdSig: "", createdAt: 0,
  };
}

/** The inline trade asks for "Swap anyway": the pool is not listed, or a token of it carries a tag (a listed pool can hold a look-alike). The swap card asks the same. */
export const needsReview = (row) => row.listed === false || needsSwapAnyway([row.tokenA, row.tokenB]);

/**
 * The review before an Add: null/undefined when none is needed (a listed pool of verified tokens), else the facts the review shows. The rule is the swap's
 * (`needsReview`). With no row (the pool is not in the book yet) the pool is not listed and nothing is known of its tokens.
 * @returns {import("../components/TradeMyPool").OpenReview | undefined} { unlisted, and the facts of the two tokens }
 */
export function addReviewOf(row) {
  const review = (a, b, unlisted) => ({ tokenA: a, tokenB: b, unlisted });
  if (!row) return review(null, null, true);
  return needsReview(row) ? review(row.tokenA ?? null, row.tokenB ?? null, row.listed === false) : undefined;
}

/**
 * The review of a trade on a pool of "Pools you created" (the device list: made here, or added with Find a pool). `rows`: the pool list (null: not read yet);
 * `lookup`: the by-address read of the pool (useUnlistedPool), asked only when the list lacks it. A configured pool keeps the plain path (no review). An open pool, listed or
 * not, is reviewed by the same rule as everywhere (`addReviewOf`). Until both reads answer the state is "loading": no swap goes ahead unreviewed. A pool the book does not hold
 * (not indexed yet, or the lookup failed) gets the safe review: not listed, no token facts.
 * @returns {{ state: "loading" | "ready", row: any | null, review: import("../components/TradeMyPool").OpenReview | undefined }}
 */
export function entryReview({ rows, lookup, key }) {
  if (!Array.isArray(rows)) return { state: "loading", row: null, review: undefined };
  const inList = rows.find((r) => r.swapState === key);
  if (inList && !isOpenRow(inList)) return { state: "ready", row: null, review: undefined };
  const row = inList ?? lookup.row;
  if (row) return { state: "ready", row, review: addReviewOf(row) };
  if (!lookup.done && !lookup.error) return { state: "loading", row: null, review: undefined };
  return { state: "ready", row: null, review: addReviewOf(null) };
}

/**
 * The facts of one token of a concentrated pool of the device list, for its review and its tags. The device entry knows the mint, symbol and decimals; the token service's
 * /api/token answer (`api`: symbol, name, verified, lookalikeOf; null when it cannot be read) says whether the token is verified. A mint the chain's config names is verified and
 * carries no tag. Any other is Unverified unless the service verifies it; its look-alike mark is the service's, else the symbol rule's (lib/priceByMint.mjs), so the tag does not
 * depend on that read. A look-alike's symbol carries its short address, as in the pools list.
 * @param {{ mint: string, symbol: string, decimals: number, configured: Map<string, string>, api: { symbol?: string, name?: string | null, verified?: boolean, lookalikeOf?: string | null } | null }} a
 */
export function clmmTokenFacts({ mint, symbol, decimals, configured, api }) {
  const base = { mint, name: api?.name ?? null, decimals }; // the token's program is not read here: the review needs none
  if (configured.has(mint)) return { ...base, symbol: configured.get(mint), verified: true, lookalikeOf: null, configured: true };
  const own = api?.symbol || symbol;
  const look = api?.lookalikeOf ?? lookalikeOf(own, mint, configured);
  return { ...base, symbol: labelSymbol(own, mint, look), verified: api?.verified === true, lookalikeOf: look ?? null, configured: false };
}

/**
 * The review of a trade on a CONCENTRATED pool of "Pools you created". Anyone can create one and Find a pool adds any initialized one at its canonical address, whatever its
 * mints, so only a pool the chain's config names (`configured`) keeps the plain path. Any other is not listed: the swap asks for "Swap anyway" with each token's facts (`a`, `b`:
 * clmmTokenFacts, undefined while they are read: then "loading", so no swap goes ahead unreviewed). `listingUnknown`: the book never answered (a failed lookup): the review says the
 * listing could not be checked, never "Not listed". `row` carries the two tokens for the tags on the device-list row.
 * @returns {{ state: "loading" | "ready", row: any | null, review: import("../components/TradeMyPool").OpenReview | undefined }}
 */
export function clmmEntryReview({ configured, a, b, listingUnknown = false }) {
  if (configured) return { state: "ready", row: null, review: undefined };
  if (!a || !b) return { state: "loading", row: null, review: undefined };
  return { state: "ready", row: { tokenA: a, tokenB: b }, review: listingUnknown ? { tokenA: a, tokenB: b, unlisted: false, listingUnknown: true } : { tokenA: a, tokenB: b, unlisted: true } };
}

/** Why Add and Remove are not shown for this pool (Token-2022, tokens not read yet, another program), or null. No row: a pool made through the app, classic. */
export const liquidityWhy = (row, dexProgram) => (row ? tradeWhy(row, dexProgram) : null);

/** The page reads the reserves from the chain only for a pool with none in the list that can be traded: the reader is classic SPL, a Token-2022 pool would show 0. */
export const wantsLiveRead = (row, dexProgram) => (row.reserveA == null || row.reserveB == null) && Boolean(row.vaultA) && Boolean(row.vaultB) && tradeWhy(row, dexProgram) === null;

/** The row the pool page shows: the one found, else the last one found for this pool while a new search runs (the page, and a send on it, stay), never after the search ended without it. */
export function shownOpenRow({ found, held, key, done }) {
  if (found) return found;
  return held && held.swapState === key && !done ? held : undefined;
}

/**
 * What the pool page says about the by-address lookup. `shown` is the row on screen (shownOpenRow); `done` is a SUCCESSFUL answer (found or not); `error` is a read that failed.
 * `onChain` is the page's own read of the pool on chain, asked only after the lookup answered without it: "pending", "found", "none" (a successful empty read) or "failed".
 * "row": show the pool (a failed read keeps the held row). "failed": no row and a read failed: "Couldn't read this pool." with Try again. "loading": no row, no answer yet.
 * "chain": the lookup has no row but the pool is on chain (not indexed yet): show it as "Indexing…". "missing": a successful empty lookup AND a successful empty on-chain read:
 * the only case the page says the pool does not exist.
 */
export function lookupState({ shown, done, error, onChain }) {
  if (shown) return "row";
  if (error) return "failed";
  if (!done) return "loading";
  if (onChain === "found") return "chain";
  if (onChain === "none") return "missing";
  return onChain === "failed" ? "failed" : "loading";
}
