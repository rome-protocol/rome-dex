// poolsTable.mjs — the Pools table's pure logic: one list for simple and
// concentrated rows, the header totals over that same list, and column sorting.

import { pairLabel } from "./pairName.mjs";

/** One table entry. `ref` is whatever the row view needs (the pool or its config). */
export function simpleEntry(p, tvl, a) {
  // counted: false for an unlisted open pool (shown under "Show all" only): it is in no headline total until it is listed.
  // An open pool's poolId is a negative stand-in: it is keyed by its swapState.
  return { key: p.source === "open" ? `o${p.swapState}` : `s${p.poolId}`, kind: "simple", a: p.symbolA, b: p.symbolB, name: pairLabel(p.symbolA, p.symbolB), bps: p.bps, tvl, vol: a?.volumeUsd24h ?? null, apr: a?.aprPct ?? null, ref: p, counted: p.listed !== false };
}
export function clmmEntry(c, tvl) {
  return { key: `c${c.pool}`, kind: "clmm", a: c.symbol0, b: c.symbol1, name: pairLabel(c.symbol0, c.symbol1), bps: c.feePips / 100, tvl, vol: null, apr: null, ref: c };
}

/** The header figures, over the rows the table shows (simple and concentrated), except the unlisted open pools (`counted: false`), which are in no total. */
export function poolTotals(all) {
  const entries = all.filter((e) => e.counted !== false);
  const known = entries.filter((e) => e.tvl != null);
  return {
    tvl: known.reduce((s, e) => s + e.tvl, 0),
    anyTvl: known.length > 0,
    // the total is the sum of PRICED values: partial when any counted pool has an unpriced token
    partial: known.some((e) => e.partial === true),
    // listed pools whose value is unknown (no price): the total above leaves them out
    unknown: entries.length - known.length,
    count: entries.length,
    pairs: new Set(entries.map((e) => [e.a, e.b].sort().join("/"))).size,
  };
}

/** The plain note under a total that leaves pools out ("2 pools without a price not counted"); null when none are left out. */
export function unpricedNote(n) {
  return n > 0 ? `${n} ${n === 1 ? "pool" : "pools"} without a price not counted` : null;
}

/** The first click on a column: names A to Z, numbers biggest first. */
export function firstDir(key) {
  return key === "name" ? "asc" : "desc";
}

/** The sort after a click on `key`: a new column starts at its first direction, the same column flips. */
export function nextSort(cur, key) {
  if (cur && cur.key === key) return { key, dir: cur.dir === "asc" ? "desc" : "asc" };
  return { key, dir: firstDir(key) };
}

/** Entries sorted by `sort` ({key, dir}); a missing value ("—") goes last in either direction. No sort keeps the order given. */
export function sortEntries(entries, sort) {
  if (!sort) return entries;
  const sign = sort.dir === "asc" ? 1 : -1;
  return entries
    .map((e, i) => ({ e, i }))
    .sort((x, y) => {
      const u = x.e[sort.key], v = y.e[sort.key];
      if (u == null && v == null) return x.i - y.i;
      if (u == null) return 1;
      if (v == null) return -1;
      const c = typeof u === "string" ? u.localeCompare(v) : u - v;
      return c !== 0 ? sign * c : x.i - y.i;
    })
    .map((x) => x.e);
}

const KEYS = ["name", "bps", "tvl", "vol", "apr"];
export const DEFAULT_SORT = { key: "tvl", dir: "desc" };

/** The table's sort and search from the address ("?sort=vol&dir=asc&q=sol"); the default is TVL, biggest first. */
export function tableFromSearch(search) {
  const q = new URLSearchParams(search);
  const key = q.get("sort");
  const sort = KEYS.includes(key) ? { key, dir: q.get("dir") === "asc" ? "asc" : q.get("dir") === "desc" ? "desc" : firstDir(key) } : DEFAULT_SORT;
  return { sort, q: q.get("q") ?? "" };
}

/** The query string (no "?") for a sort and a search, keeping the other parameters of `search`; the default sort and an empty search leave it clean. */
export function searchForTable(search, { sort, q }) {
  const p = new URLSearchParams(search);
  p.delete("sort"); p.delete("dir"); p.delete("q");
  if (sort && !(sort.key === DEFAULT_SORT.key && sort.dir === DEFAULT_SORT.dir)) { p.set("sort", sort.key); p.set("dir", sort.dir); }
  if (q && q.trim()) p.set("q", q.trim());
  return p.toString();
}

/** The entries whose pair text holds every word of `q` (any order, case ignored; a slash is ignored). An empty search keeps them all. */
export function filterEntries(entries, q) {
  const words = String(q ?? "").toLowerCase().split(/[\s/]+/).filter(Boolean);
  if (!words.length) return entries;
  return entries.filter((e) => {
    const text = `${e.a} ${e.b} ${e.name} ${e.kind === "clmm" ? "concentrated" : ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}
