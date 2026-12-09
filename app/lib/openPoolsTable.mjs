// openPoolsTable.mjs: how the Pools table holds the pools anyone created (open pools), apart from React so node --test pins it.
// The default list is the configured pools plus the listed open pools (one /api/pools?open=1 answer, counted in the headline). "Show all" appends the unlisted
// open pools a page at a time (?all=1&limit&offset), best TVL first as the server sends them, in no total. An open pool is keyed by its swapState.
import { filterEntries, simpleEntry, sortEntries } from "./poolsTable.mjs";
import { listingTvlInfo } from "./tvlFigure.mjs";
import { isCreatedBy } from "./creatorMatch.mjs";

/** Unlisted pools asked for per page of Show all. */
export const UNLISTED_PAGE = 50;

/** The pools list: with the open-pools switch on for the wallet, the listed open pools join it. */
export const openPoolsUrl = (chainId, open) => `/api/pools?chain=${encodeURIComponent(chainId)}${open ? "&open=1" : ""}`;

/** One page of the unlisted pools. The answer repeats the listed rows before them; mergeUnlisted drops those. */
export const unlistedUrl = (chainId, offset, limit = UNLISTED_PAGE) => `/api/pools?chain=${encodeURIComponent(chainId)}&open=1&all=1&limit=${limit}&offset=${offset}`;

/** One open pool by its address (a pool that is not listed is not in the default list): one query, no paging. */
export const poolLookupUrl = (chainId, address) => `/api/pools?chain=${encodeURIComponent(chainId)}&open=1&pool=${encodeURIComponent(address)}`;

/** Every open pool one creator made, listed or not (the My pools view): one query. */
export const creatorUrl = (chainId, creator) => `/api/pools?chain=${encodeURIComponent(chainId)}&open=1&creator=${encodeURIComponent(creator)}`;

export const isOpenRow = (r) => Boolean(r) && r.source === "open";
export const isUnlistedRow = (r) => isOpenRow(r) && r.listed === false;

/** The key of a pool on its page and in its link: an open pool's swapState (its poolId is a negative stand-in), a configured pool's poolId. */
export const poolKeyOf = (r) => (isOpenRow(r) ? r.swapState : String(r.poolId));
export const poolHref = (r) => `/pools/${poolKeyOf(r)}`;

/**
 * The unlisted pools held after an answer. `offset` 0 starts the list again; a later page appends. Only unlisted open rows are kept (the answer also carries the
 * configured and listed rows), and a pool seen twice (the list moved between pages) is kept once. The paging follows the SERVER: `next` is the offset after the page
 * it served (offset + limit), not the count of rows held, so a list that is reordered between pages (the TVL is rewritten every minute) cannot make a page of rows
 * already held ask the same offset again. `more` says the server counts rows past `next`, and this answer returned some and moved the offset on, so it can never loop.
 * @param {{ rows: any[], total: number | null, next?: number }} prev
 * @param {any} body the /api/pools answer
 * @param {number} offset the offset that was asked
 * @returns {{ rows: any[], total: number | null, next: number, more: boolean }}
 */
export function mergeUnlisted(prev, body, offset) {
  const block = body && body.unlisted;
  const base = offset === 0 ? [] : prev.rows;
  if (!block) return { rows: base, total: offset === 0 ? null : prev.total, next: offset, more: false };
  const seen = new Set(base.map((r) => r.swapState));
  const rows = [...base];
  for (const r of Array.isArray(body.pools) ? body.pools : []) {
    if (!isUnlistedRow(r) || seen.has(r.swapState)) continue;
    seen.add(r.swapState);
    rows.push(r);
  }
  const total = Number.isFinite(Number(block.total)) ? Number(block.total) : prev.total;
  const served = Number(block.offset), size = Number(block.limit);
  const next = Number.isFinite(served) && Number.isFinite(size) ? served + size : offset + Math.max(0, Number(block.returned) || 0);
  return { rows, total, next, more: total != null && next < total && next > offset && Number(block.returned) > 0 };
}

/** Show all as the address says it ("?all=1"). */
export const showAllFromSearch = (search) => new URLSearchParams(search).get("all") === "1";

/** The query string (no "?") with Show all set or cleared, the other parameters kept. */
export function searchWithShowAll(search, on) {
  const p = new URLSearchParams(search);
  p.delete("all");
  if (on) p.set("all", "1");
  return p.toString();
}

/**
 * A table entry for an unlisted pool: its TVL is the listing's PRICED value (null without a price, shown as a dash), marked partial with the unpriced token named when one side has
 * no price (`sidePrice(row, "A" | "B")` says which prices the screen holds). It is in no total (counted: false).
 */
export function unlistedEntry(row, sidePrice = () => null) {
  const info = listingTvlInfo(row, sidePrice);
  return {
    ...simpleEntry(row, info ? info.usd : null, undefined),
    partial: info?.partial ?? false, unpriced: info?.unpriced ?? null,
    reason: row.listing?.reason ?? null,
  };
}

/**
 * The two parts of the table: the main rows (configured, concentrated and listed open pools), filtered and sorted as the person chose, and, with Show all on, the
 * unlisted rows after them in the server's order, filtered by the same search. `main` is what the headline totals count; the unlisted rows never are.
 */
export function tableSections(entries, unlistedRows, { query, sort, showAll, sidePrice }) {
  return {
    main: sortEntries(filterEntries(entries, query), sort),
    unlisted: showAll ? filterEntries(unlistedRows.map((r) => unlistedEntry(r, sidePrice)), query) : [],
  };
}

/**
 * The My pools view: only the open pools the wallet created. `entries` are the table's rows (the listed ones are among them, with their numbers); `creatorRows` are the
 * server's rows for that creator (the unlisted ones come from here, in the server's order). Each row's creator is checked again against the wallet: the answer is not
 * trusted for it. Filtered and sorted like the table.
 */
export function mySections(entries, creatorRows, ids, { query, sort, sidePrice }) {
  const mine = entries.filter((e) => e.kind === "simple" && isCreatedBy(e.ref, ids));
  const unlisted = creatorRows.filter((r) => isUnlistedRow(r) && isCreatedBy(r, ids)).map((r) => unlistedEntry(r, sidePrice));
  return { main: sortEntries(filterEntries(mine, query), sort), unlisted: filterEntries(unlisted, query) };
}
