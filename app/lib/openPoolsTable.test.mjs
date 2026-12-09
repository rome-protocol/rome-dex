import test from "node:test";
import assert from "node:assert/strict";
import { creatorUrl, mySections, poolLookupUrl, showAllFromSearch, searchWithShowAll, UNLISTED_PAGE, isUnlistedRow, unlistedUrl, openPoolsUrl, mergeUnlisted, unlistedEntry, tableSections, poolHref, poolKeyOf, isOpenRow } from "./openPoolsTable.mjs";
import { simpleEntry, poolTotals } from "./poolsTable.mjs";

const SOL = "So11111111111111111111111111111111111111112";
const row = (n, over = {}) => ({
  pairId: `M${n}-${SOL}`, pairName: `M${n} / SOL`, poolId: -n, tier: "0.30%", bps: 30, program: "P", swapState: `S${n}`, mintA: `M${n}`, mintB: SOL,
  symbolA: `M${n}`, symbolB: "SOL", source: "open", listed: false, reserveA: null, reserveB: null,
  listing: { status: "unlisted", reason: "token not verified", tvlUsd: null }, ...over,
});
const listedRow = (n, over = {}) => row(n, { listed: true, reserveA: "1", reserveB: "1", listing: { status: "listed", reason: null, tvlUsd: 9000 }, ...over });
const configRow = { pairId: "USDC-SOL", pairName: "USDC / SOL", poolId: 3, tier: "0.30%", bps: 30, swapState: "CFG", symbolA: "USDC", symbolB: "SOL", source: "config", listed: true };

test("urls: the default list asks for listed open pools; Show all pages the unlisted ones", () => {
  assert.equal(openPoolsUrl("200010", false), "/api/pools?chain=200010");
  assert.equal(openPoolsUrl("200010", true), "/api/pools?chain=200010&open=1");
  assert.equal(unlistedUrl("200010", 0), `/api/pools?chain=200010&open=1&all=1&limit=${UNLISTED_PAGE}&offset=0`);
  assert.equal(unlistedUrl("2 0", 100, 25), "/api/pools?chain=2%200&open=1&all=1&limit=25&offset=100");
});

test("row kinds: only an open row with listed:false is unlisted; the key of an open row is its swapState", () => {
  assert.equal(isUnlistedRow(row(1)), true);
  assert.equal(isUnlistedRow(listedRow(1)), false);
  assert.equal(isUnlistedRow(configRow), false);
  assert.equal(isOpenRow(listedRow(1)), true);
  assert.equal(isOpenRow(configRow), false);
  assert.equal(poolKeyOf(listedRow(4)), "S4");
  assert.equal(poolKeyOf(configRow), "3");
  assert.equal(poolHref(listedRow(4)), "/pools/S4");
  assert.equal(poolHref(configRow), "/pools/3");
});

test("mergeUnlisted: the first page replaces; a later page appends; the listed rows that every page repeats are dropped; a pool seen twice is kept once", () => {
  const p0 = { ok: true, pools: [configRow, listedRow(9), row(1), row(2)], unlisted: { total: 5, limit: 2, offset: 0, returned: 2 } };
  let s = mergeUnlisted({ rows: [row(7)], total: null }, p0, 0);
  assert.deepEqual(s.rows.map((r) => r.swapState), ["S1", "S2"]);
  assert.equal(s.total, 5);
  assert.equal(s.more, true);
  const p1 = { ok: true, pools: [configRow, listedRow(9), row(2), row(3)], unlisted: { total: 5, limit: 2, offset: 2, returned: 2 } };
  s = mergeUnlisted(s, p1, 2);
  assert.deepEqual(s.rows.map((r) => r.swapState), ["S1", "S2", "S3"]);
  assert.equal(s.more, true); // 3 of 5 held
  const p2 = { ok: true, pools: [row(4), row(5)], unlisted: { total: 5, limit: 2, offset: 4, returned: 2 } };
  s = mergeUnlisted(s, p2, 4);
  assert.equal(s.rows.length, 5);
  assert.equal(s.more, false);
});

test("mergeUnlisted: an answer with nothing returned ends the paging, even when the total says more (no loop)", () => {
  const s = mergeUnlisted({ rows: [row(1)], total: null }, { ok: true, pools: [], unlisted: { total: 9, limit: 50, offset: 1, returned: 0 } }, 1);
  assert.equal(s.more, false);
});

test("mergeUnlisted: a body without the unlisted block (the switch is off) holds nothing", () => {
  const s = mergeUnlisted({ rows: [], total: null }, { ok: true, pools: [configRow] }, 0);
  assert.deepEqual(s.rows, []);
  assert.equal(s.more, false);
});

test("unlistedEntry: TVL is the listing's USD figure or null; it is in no total; the key is the swapState", () => {
  const e = unlistedEntry(row(1, { listing: { status: "unlisted", reason: "TVL below the floor", tvlUsd: 12.5 } }));
  assert.equal(e.key, "oS1");
  assert.equal(e.tvl, 12.5);
  assert.equal(e.counted, false);
  assert.equal(e.vol, null);
  assert.equal(e.reason, "TVL below the floor");
  assert.equal(unlistedEntry(row(2)).tvl, null);
});

test("simpleEntry: an open row is keyed by its swapState, so two open pools never share a key", () => {
  assert.equal(simpleEntry(listedRow(1), 5).key, "oS1");
  assert.equal(simpleEntry(configRow, 5).key, "s3");
});

test("tableSections: Show all off gives no unlisted rows; on gives them in the server's order (best TVL first), after the sorted main rows; the search filters both", () => {
  const main = [simpleEntry(configRow, 100), simpleEntry(listedRow(9), 9000)];
  const un = [row(1, { listing: { status: "unlisted", reason: "x", tvlUsd: 50 } }), row(2)];
  const off = tableSections(main, un, { query: "", sort: { key: "tvl", dir: "desc" }, showAll: false });
  assert.deepEqual(off.unlisted, []);
  assert.deepEqual(off.main.map((e) => e.key), ["oS9", "s3"]);
  const on = tableSections(main, un, { query: "", sort: { key: "tvl", dir: "desc" }, showAll: true });
  assert.deepEqual(on.unlisted.map((e) => e.key), ["oS1", "oS2"]);
  const q = tableSections(main, un, { query: "m2", sort: { key: "tvl", dir: "desc" }, showAll: true });
  assert.deepEqual(q.main, []);
  assert.deepEqual(q.unlisted.map((e) => e.key), ["oS2"]);
});

test("Show all is kept in the address as ?all=1, with the other parameters left alone", () => {
  assert.equal(showAllFromSearch(""), false);
  assert.equal(showAllFromSearch("?all=1"), true);
  assert.equal(showAllFromSearch("?sort=tvl&all=1"), true);
  assert.equal(showAllFromSearch("?all=0"), false);
  assert.equal(searchWithShowAll("sort=apr", true), "sort=apr&all=1");
  assert.equal(searchWithShowAll("sort=apr&all=1", false), "sort=apr");
  assert.equal(searchWithShowAll("", false), "");
});

test("the headline: unlisted entries change no total, even when they are handed to poolTotals", () => {
  const listed = [simpleEntry(configRow, 100), simpleEntry(listedRow(9), 9000)];
  const before = poolTotals(listed);
  const after = poolTotals([...listed, unlistedEntry(row(1, { listing: { status: "unlisted", reason: "x", tvlUsd: 1e9 } })), unlistedEntry(row(2))]);
  assert.deepEqual(after, before);
  assert.equal(before.count, 2);
  assert.equal(before.tvl, 9100);
});

test("mergeUnlisted: the paging advances by the page the server served, not by the rows held, so a list that moves between pages cannot ask the same offset forever", () => {
  // order A B C, then A C B: page 1 (limit 2) is A B, page 2 (offset 2) comes back with B only: already held.
  const A = row(1), B = row(2), C = row(3);
  let s = mergeUnlisted({ rows: [], total: null }, { ok: true, pools: [A, B], unlisted: { total: 3, limit: 2, offset: 0, returned: 2 } }, 0);
  assert.equal(s.next, 2);
  assert.equal(s.more, true);
  s = mergeUnlisted(s, { ok: true, pools: [B], unlisted: { total: 3, limit: 2, offset: 2, returned: 1 } }, s.next);
  assert.deepEqual(s.rows.map((r) => r.swapState), ["S1", "S2"]);
  assert.equal(s.next, 4);
  assert.equal(s.more, false); // the old cursor (rows held = 2) asked offset 2 again and again
  void C;
});

test("mergeUnlisted: a page that holds only rows already held still moves on while the server has more", () => {
  const rows = [row(1), row(2)];
  const s = mergeUnlisted({ rows, total: 9, next: 2 }, { ok: true, pools: [row(2), row(1)], unlisted: { total: 9, limit: 2, offset: 2, returned: 2 } }, 2);
  assert.equal(s.rows.length, 2);
  assert.equal(s.next, 4);
  assert.equal(s.more, true);
});

test("mergeUnlisted: the offset the server clamps cannot loop (the next offset must be past the one asked)", () => {
  const s = mergeUnlisted({ rows: [row(1)], total: 20000, next: 10050 }, { ok: true, pools: [row(1)], unlisted: { total: 20000, limit: 50, offset: 10000, returned: 50 } }, 10050);
  assert.equal(s.more, false);
});

test("creatorUrl: every open pool one creator made, listed or not, in one query", () => {
  assert.equal(creatorUrl("200010", "Cre8or"), "/api/pools?chain=200010&open=1&creator=Cre8or");
  assert.equal(creatorUrl("2 0", "a/b"), "/api/pools?chain=2%200&open=1&creator=a%2Fb");
});

test("unlistedEntry: the priced value, with the partial marker and the unpriced token named from the prices the screen holds", () => {
  const r = row(1, { symbolA: "FOO", listing: { status: "unlisted", reason: "x", tvlUsd: 840 } });
  const side = (row2, s) => (s === "B" ? 93 : null);
  const e = unlistedEntry(r, side);
  assert.equal(e.tvl, 840);
  assert.equal(e.partial, true);
  assert.equal(e.unpriced, "FOO");
  const plain = unlistedEntry(r);
  assert.equal(plain.tvl, 840);
  assert.equal(plain.partial, false);
});

test("mySections: the wallet's own pools, listed (from the main rows) and unlisted (from the creator's rows), however the table is on", () => {
  const ME = "Me1";
  const main = [simpleEntry(configRow, 100), simpleEntry(listedRow(9), 9000), simpleEntry(listedRow(8, { creator: ME }), 800), simpleEntry(listedRow(7, { creator: "Other" }), 700)];
  const theirs = [row(1, { creator: ME }), row(2, { creator: "Other" }), listedRow(8, { creator: ME }), row(3, { creator: ME, listing: { status: "unlisted", reason: "x", tvlUsd: 50 } })];
  const s = mySections(main, theirs, [ME], { query: "", sort: { key: "tvl", dir: "desc" } });
  assert.deepEqual(s.main.map((e) => e.key), ["oS8"]);
  // the unlisted ones, in the server's order; a row that is listed (it is a main row) or not the wallet's (never trust the answer alone) is dropped
  assert.deepEqual(s.unlisted.map((e) => e.key), ["oS1", "oS3"]);
  assert.equal(s.unlisted[0].counted, false);
  const q = mySections(main, theirs, [ME], { query: "m3", sort: { key: "tvl", dir: "desc" } });
  assert.deepEqual(q.unlisted.map((e) => e.key), ["oS3"]);
  assert.deepEqual(mySections(main, theirs, [], { query: "", sort: { key: "tvl", dir: "desc" } }), { main: [], unlisted: [] });
});

test("poolLookupUrl: one open pool by its address, one query (no scan of the pages)", () => {
  assert.equal(poolLookupUrl("200010", "Pool111"), "/api/pools?chain=200010&open=1&pool=Pool111");
  assert.equal(poolLookupUrl("2 0", "a/b"), "/api/pools?chain=2%200&open=1&pool=a%2Fb");
});
