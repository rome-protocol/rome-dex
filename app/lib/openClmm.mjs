// openClmm.mjs: concentrated pools anyone created, on the screens. Apart from React so node --test pins it. A row is what /api/clmm-pools serves (lib/server/openClmmBook.mjs): the
// names of a simple open pool's row (mintA / mintB, symbolA / symbolB, tokenA / tokenB, tier, bps, listing, creator, swapState = the pool address) plus kind "clmm", feePips, tickSpacing
// and the two vaults, so the tags, the listing text and the "Created by you" match work on it unchanged. The page and the panels of such a pool are the range screen (/clmm) and the
// inline trade, both pointed at THAT pool.
import { filterEntries, sortEntries } from "./poolsTable.mjs";
import { listingTvlInfo } from "./tvlFigure.mjs";
import { isCreatedBy } from "./creatorMatch.mjs";
import { pairLabel } from "./pairName.mjs";
import { addReviewOf } from "./openPoolPage.mjs";

const q = (chainId) => `/api/clmm-pools?chain=${encodeURIComponent(chainId)}&open=1`;
/** The listed concentrated open pools. */
export const clmmListedUrl = (chainId) => q(chainId);
/** One page of the unlisted ones (Show all). The answer repeats the listed rows before them. */
export const clmmUnlistedUrl = (chainId, offset, limit) => `${q(chainId)}&all=1&limit=${limit}&offset=${offset}`;
/** Every concentrated pool one creator made, listed or not. */
export const clmmCreatorUrl = (chainId, creator) => `${q(chainId)}&creator=${encodeURIComponent(creator)}`;
/** The pools at these addresses (at most 20), listed or not: a page of one pool, the Positions page's pools. */
export const clmmLookupUrl = (chainId, addresses) => `${q(chainId)}&pools=${addresses.map(encodeURIComponent).join(",")}`;

export const isClmmRow = (r) => Boolean(r) && r.kind === "clmm" && r.source === "open";
/** The pool's page: the range screen with the pool preselected (it resolves the pool from the book). */
export const clmmHref = (r) => `/clmm?pool=${r.pool}`;

/** The pool as the inline trade and the range screen take it: a concentrated MyPool in the pool's own mint order, named by its address. */
export function clmmMyPoolOf(row) {
  return {
    kind: "clmm", pool: row.pool, program: row.program, mintA: row.mintA, mintB: row.mintB, symbolA: row.symbolA, symbolB: row.symbolB,
    decimalsA: row.decimalsA, decimalsB: row.decimalsB, vaultA: row.vaultA, vaultB: row.vaultB, feeBps: row.bps, tier: row.tier, createdSig: "", createdAt: 0,
  };
}

/** Why the panels cannot be shown for this pool, or null: a token the indexer has not read yet has no decimals. */
export const clmmWhy = (row) => (row.decimalsA == null || row.decimalsB == null ? "Tokens not read yet" : null);

/**
 * A Pools table entry for an open concentrated pool. The TVL is the listing's PRICED value; a pool with one priced side is partial and names the other. Unlisted rows are in no total.
 * @param {any} row
 * @param {(row: any, side: "A" | "B") => number | null | undefined} [sidePrice] the screen's price of a side of the row (null: none)
 */
export function openClmmEntry(row, sidePrice = () => null) {
  const info = listingTvlInfo(row, sidePrice);
  return {
    key: `oc${row.pool}`, kind: "clmm", a: row.symbolA, b: row.symbolB, name: pairLabel(row.symbolA, row.symbolB), bps: row.bps,
    tvl: info ? info.usd : null, vol: null, apr: null, ref: row, counted: row.listed !== false,
    partial: info?.partial ?? false, unpriced: info?.unpriced ?? null, reason: row.listing?.reason ?? null,
  };
}

/**
 * The My pools view for concentrated pools: the wallet's listed pools from the table's entries, the unlisted ones from the creator's rows. Each row's creator is checked against the
 * wallet again. Filtered and sorted like the table.
 */
export function clmmMineSections(entries, creatorRows, ids, { query, sort, sidePrice }) {
  const mine = entries.filter((e) => e.kind === "clmm" && isClmmRow(e.ref) && isCreatedBy(e.ref, ids));
  const unlisted = creatorRows.filter((r) => isClmmRow(r) && r.listed === false && isCreatedBy(r, ids)).map((r) => openClmmEntry(r, sidePrice));
  return { main: sortEntries(filterEntries(mine, query), sort), unlisted: filterEntries(unlisted, query) };
}

/** Show all: the unlisted simple and concentrated entries as one list, best TVL first (a missing TVL last), filtered by the search. */
export function mergeUnlistedEntries(simple, clmm, query) {
  return filterEntries(sortEntries([...simple, ...clmm], { key: "tvl", dir: "desc" }), query);
}

/** The review before a swap or an add on a concentrated pool (the rule of every open pool: not listed, or a tagged token). `row` null: not in the book yet, so unlisted with no token facts. */
export const clmmReview = (row) => addReviewOf(row);

/** A pool read from the chain that the book does not hold yet is "Indexing…" until the indexer has it; "unknown" while either read is out or the pool is not on chain. */
export function indexingState({ row, done, onChain }) {
  if (row) return "indexed";
  return done && onChain ? "indexing" : "unknown";
}
