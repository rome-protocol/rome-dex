import { test } from "node:test";
import assert from "node:assert/strict";
import { simpleEntry, clmmEntry, poolTotals, unpricedNote, nextSort, sortEntries, tableFromSearch, searchForTable, filterEntries, DEFAULT_SORT } from "./poolsTable.mjs";

const simple = (id, a, b, bps) => ({ poolId: id, symbolA: a, symbolB: b, bps });
const clmm = (pool, s0, s1, feePips) => ({ pool, symbol0: s0, symbol1: s1, feePips });

const rows = [
  simpleEntry(simple(1, "USDC", "SOL", 5), 700, { volumeUsd24h: 100, aprPct: 12 }),
  simpleEntry(simple(2, "USDC", "SOL", 30), 330, { volumeUsd24h: 7000, aprPct: 5 }),
  simpleEntry(simple(3, "USDC", "ETH", 100), null, undefined),
  clmmEntry(clmm("P1", "SOL", "USDC", 3000), 440),
  clmmEntry(clmm("P2", "SOL", "mSOL", 500), null),
];

test("totals cover simple and concentrated rows", () => {
  const t = poolTotals(rows);
  assert.equal(t.count, 5);
  assert.equal(t.tvl, 700 + 330 + 440);
  assert.equal(t.anyTvl, true);
  assert.equal(t.pairs, 3); // USDC/SOL (simple and concentrated, either order), USDC/ETH, SOL/mSOL
});

test("totals count the listed pools whose value is unknown, so a partial total can say so", () => {
  assert.equal(poolTotals(rows).unknown, 2); // the unpriced simple pool and the unpriced concentrated one
  assert.equal(poolTotals([rows[0], rows[3]]).unknown, 0);
  assert.equal(poolTotals([]).unknown, 0);
});

test("the note under a partial total is plain words, singular and plural", () => {
  assert.equal(unpricedNote(0), null);
  assert.equal(unpricedNote(1), "1 pool without a price not counted");
  assert.equal(unpricedNote(2), "2 pools without a price not counted");
});

test("pairs ignore the order of the two tokens", () => {
  const t = poolTotals([simpleEntry(simple(1, "USDC", "SOL", 5), 1, undefined), clmmEntry(clmm("P", "SOL", "USDC", 3000), 1)]);
  assert.equal(t.pairs, 1);
});

test("no known TVL anywhere is no total, not zero", () => {
  const t = poolTotals([simpleEntry(simple(1, "A", "B", 5), null, undefined)]);
  assert.equal(t.anyTvl, false);
  assert.equal(poolTotals([]).count, 0);
});

test("a concentrated fee is read in basis points", () => {
  assert.equal(clmmEntry(clmm("P", "A", "B", 3000), 1).bps, 30);
  assert.equal(clmmEntry(clmm("P", "A", "B", 500), 1).bps, 5);
});

test("the first click starts names A to Z and numbers biggest first; the same column flips", () => {
  assert.deepEqual(nextSort(null, "name"), { key: "name", dir: "asc" });
  assert.deepEqual(nextSort(null, "tvl"), { key: "tvl", dir: "desc" });
  assert.deepEqual(nextSort({ key: "tvl", dir: "desc" }, "tvl"), { key: "tvl", dir: "asc" });
  assert.deepEqual(nextSort({ key: "tvl", dir: "asc" }, "vol"), { key: "vol", dir: "desc" });
});

test("sorting by TVL puts missing values last in both directions", () => {
  assert.deepEqual(sortEntries(rows, { key: "tvl", dir: "desc" }).map((e) => e.key), ["s1", "cP1", "s2", "s3", "cP2"]);
  assert.deepEqual(sortEntries(rows, { key: "tvl", dir: "asc" }).map((e) => e.key), ["s2", "cP1", "s1", "s3", "cP2"]);
});

test("sorting by volume and APR leaves concentrated rows (no figure) last", () => {
  assert.deepEqual(sortEntries(rows, { key: "vol", dir: "desc" }).map((e) => e.key), ["s2", "s1", "s3", "cP1", "cP2"]);
  assert.deepEqual(sortEntries(rows, { key: "apr", dir: "asc" }).map((e) => e.key), ["s2", "s1", "s3", "cP1", "cP2"]);
});

test("sorting by name and fee", () => {
  assert.deepEqual(sortEntries(rows, { key: "name", dir: "asc" }).map((e) => e.name), ["ETH / USDC", "mSOL / SOL", "SOL / USDC", "SOL / USDC", "SOL / USDC"]);
  assert.deepEqual(sortEntries(rows, { key: "bps", dir: "desc" }).map((e) => e.bps), [100, 30, 30, 5, 5]);
});

test("no sort keeps the given order and never mutates it", () => {
  const before = rows.map((e) => e.key);
  assert.equal(sortEntries(rows, null), rows);
  sortEntries(rows, { key: "tvl", dir: "asc" });
  assert.deepEqual(rows.map((e) => e.key), before);
});

test("one pair name for the same market in both kinds of row: the quote token last", () => {
  assert.equal(simpleEntry(simple(1, "USDC", "SOL", 5), 1, undefined).name, "SOL / USDC");
  assert.equal(clmmEntry(clmm("P", "SOL", "USDC", 3000), 1).name, "SOL / USDC");
});

test("the table opens on TVL, biggest first, and keeps sort and search in the address", () => {
  assert.deepEqual(tableFromSearch(""), { sort: DEFAULT_SORT, q: "" });
  assert.deepEqual(tableFromSearch("?sort=vol&dir=asc&q=sol"), { sort: { key: "vol", dir: "asc" }, q: "sol" });
  assert.deepEqual(tableFromSearch("?sort=nonsense"), { sort: DEFAULT_SORT, q: "" });
  assert.equal(searchForTable("", { sort: DEFAULT_SORT, q: "" }), "");
  assert.equal(searchForTable("", { sort: { key: "apr", dir: "desc" }, q: " sol " }), "sort=apr&dir=desc&q=sol");
  assert.equal(searchForTable("?other=1&sort=apr", { sort: DEFAULT_SORT, q: "" }), "other=1");
});

test("search finds a pair by any of its words, in any order", () => {
  assert.deepEqual(filterEntries(rows, "usdc sol").map((e) => e.key), ["s1", "s2", "cP1"]);
  assert.deepEqual(filterEntries(rows, "msol").map((e) => e.key), ["cP2"]);
  assert.deepEqual(filterEntries(rows, "SOL / USDC").map((e) => e.key), ["s1", "s2", "cP1"]);
  assert.deepEqual(filterEntries(rows, "concentrated").map((e) => e.key), ["cP1", "cP2"]);
  assert.equal(filterEntries(rows, "  "), rows);
  assert.deepEqual(filterEntries(rows, "zzz"), []);
});
