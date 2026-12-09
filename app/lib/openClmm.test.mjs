// open CLMM pools on the screens: the pure parts (rows, table entries, My pools, the pinned pool of the panels, the review). No React, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isClmmRow, clmmListedUrl, clmmUnlistedUrl, clmmCreatorUrl, clmmLookupUrl, clmmHref, clmmMyPoolOf, clmmWhy, openClmmEntry, clmmMineSections, mergeUnlistedEntries, clmmReview, indexingState,
} from "./openClmm.mjs";
import { isCreatedBy } from "./creatorMatch.mjs";
import { listingProgress } from "./listingProgress.mjs";
import { simpleEntry, sortEntries } from "./poolsTable.mjs";

const CREATOR = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const facts = (symbol, over = {}) => ({
  mint: `${symbol}mint`, symbol, name: null, decimals: 6, verified: true, lookalikeOf: null, configured: false,
  tokenProgram:
    "Tok",
  ...over,
});
const row = (over = {}) => ({
  kind: "clmm", source: "open", pool: "PoolAddr1", swapState: "PoolAddr1", program: "CLMM", pairId: "a-b", pairName: "AAA / BBB",
  mintA: "mintA", mintB: "mintB", vaultA: "vA", vaultB: "vB", decimalsA: 6, decimalsB: 9, symbolA: "AAA", symbolB: "BBB",
  tokenA: facts("AAA"), tokenB: facts("BBB"), feePips: 3000, tickSpacing: 64, bps: 30, tier: "0.30%", listed: true, routable: true, creator: CREATOR,
  listing: { status: "listed", reason: null, tvlUsd: 5000, floorUsd: 1000 }, ...over,
});
const unlisted = (over = {}) => row({ listed: false, pool: "PoolAddr2", swapState: "PoolAddr2", listing: { status: "unlisted", reason: "priced value below the floor", tvlUsd: 40, floorUsd: 1000 }, ...over });
const noPrice = () => null;

test("urls: listed, a page of unlisted, a creator's pools, a lookup of addresses", () => {
  assert.equal(clmmListedUrl("200010"), "/api/clmm-pools?chain=200010&open=1");
  assert.equal(clmmUnlistedUrl("200010", 50, 50), "/api/clmm-pools?chain=200010&open=1&all=1&limit=50&offset=50");
  assert.equal(clmmCreatorUrl("200010", CREATOR), `/api/clmm-pools?chain=200010&open=1&creator=${CREATOR}`);
  assert.equal(clmmLookupUrl("200010", ["a", "b"]), "/api/clmm-pools?chain=200010&open=1&pools=a,b");
});

test("a concentrated open row is told from a simple one; the pool page is the range screen with the pool preselected", () => {
  assert.equal(isClmmRow(row()), true);
  assert.equal(isClmmRow({ source: "open", swapState: "x" }), false);
  assert.equal(isClmmRow(null), false);
  assert.equal(clmmHref(row()), "/clmm?pool=PoolAddr1");
});

test("the pinned pool of the panels: a concentrated MyPool in the pool's own mint order, named by its address, with fee in bps and the tier label", () => {
  const p = clmmMyPoolOf(row());
  assert.deepEqual(p, {
    kind: "clmm", pool: "PoolAddr1", program: "CLMM", mintA: "mintA", mintB: "mintB", symbolA: "AAA", symbolB: "BBB", decimalsA: 6, decimalsB: 9,
    vaultA: "vA", vaultB: "vB", feeBps: 30, tier: "0.30%", createdSig: "", createdAt: 0,
  });
});

test("clmmWhy: null when the pool can be traded and provided; a token that is not read yet says so (decimals unknown)", () => {
  assert.equal(clmmWhy(row()), null);
  assert.match(clmmWhy(row({ decimalsA: null })), /not read/i);
  assert.match(clmmWhy(row({ decimalsB: null })), /not read/i);
});

test("table entry of a listed pool: concentrated, counted in the totals, TVL from the listing; one priced side is partial and names the other", () => {
  const e = openClmmEntry(row(), (r, side) => (side === "A" ? 1 : 150));
  assert.equal(e.kind, "clmm"); assert.equal(e.counted, true); assert.equal(e.tvl, 5000); assert.equal(e.partial, false);
  assert.equal(e.key, "ocPoolAddr1"); assert.equal(e.name, "AAA / BBB"); assert.equal(e.bps, 30); assert.equal(e.ref.pool, "PoolAddr1");
  const p = openClmmEntry(row(), (r, side) => (side === "A" ? 1 : null));
  assert.equal(p.partial, true); assert.equal(p.unpriced, "BBB");
});

test("table entry of an unlisted pool: in no total, with the listing reason, and a dash for TVL when no side is priced", () => {
  const e = openClmmEntry(unlisted(), noPrice);
  assert.equal(e.counted, false); assert.equal(e.reason, "priced value below the floor"); assert.equal(e.tvl, 40);
  const none = openClmmEntry(unlisted({ listing: { status: "unlisted", reason: "no USD price for either token", tvlUsd: null, floorUsd: 1000 } }), noPrice);
  assert.equal(none.tvl, null);
  assert.ok(listingProgress(unlisted()) !== undefined);
});

test("created by you: the served creator is compared with the wallet's ids (the same rule as simple pools)", () => {
  assert.equal(isCreatedBy(row(), [CREATOR]), true);
  assert.equal(isCreatedBy(row({ creator: null }), [CREATOR]), false);
  assert.equal(isCreatedBy(row(), ["someone else"]), false);
});

test("My pools: listed concentrated pools of the wallet from the table, unlisted ones from the creator's rows, nothing of another creator's", () => {
  const entries = [simpleEntry({ source: "config", poolId: 30, symbolA: "X", symbolB: "Y", bps: 30 }, 1, undefined), openClmmEntry(row(), noPrice), openClmmEntry(row({ pool: "Other", swapState: "Other", creator: "someone else" }), noPrice)];
  const rows = [row(), unlisted(), unlisted({ pool: "Theirs", swapState: "Theirs", creator: "someone else" })];
  const s = clmmMineSections(entries, rows, [CREATOR], { query: "", sort: { key: "tvl", dir: "desc" }, sidePrice: noPrice });
  assert.deepEqual(s.main.map((e) => e.ref.pool), ["PoolAddr1"]);
  assert.deepEqual(s.unlisted.map((e) => e.ref.pool), ["PoolAddr2"]);
  const filtered = clmmMineSections(entries, rows, [CREATOR], { query: "zzz", sort: null, sidePrice: noPrice });
  assert.equal(filtered.main.length + filtered.unlisted.length, 0);
});

test("Show all: the unlisted simple and concentrated entries are one list, best TVL first, a missing TVL last, filtered by the search", () => {
  const simple = [{ key: "s1", kind: "simple", a: "S", b: "T", name: "S / T", bps: 30, tvl: 100, counted: false }, { key: "s2", kind: "simple", a: "U", b: "V", name: "U / V", bps: 30, tvl: null, counted: false }];
  const clmm = [openClmmEntry(unlisted({ listing: { status: "unlisted", reason: "r", tvlUsd: 500, floorUsd: 1 } }), noPrice), openClmmEntry(unlisted({ pool: "P3", swapState: "P3", listing: { status: "unlisted", reason: "r", tvlUsd: 20, floorUsd: 1 } }), noPrice)];
  const all = mergeUnlistedEntries(simple, clmm, "");
  assert.deepEqual(all.map((e) => e.tvl), [500, 100, 20, null]);
  assert.deepEqual(mergeUnlistedEntries(simple, clmm, "concentrated").map((e) => e.kind), ["clmm", "clmm"]);
  assert.deepEqual(sortEntries(all, { key: "tvl", dir: "desc" }).map((e) => e.tvl), [500, 100, 20, null]);
});

test("the review before a swap or an add: none for a listed pool of verified tokens; unlisted, or a tagged token, gets the facts", () => {
  assert.equal(clmmReview(row()), undefined);
  const u = clmmReview(unlisted());
  assert.equal(u.unlisted, true); assert.equal(u.tokenA.symbol, "AAA");
  const tagged = clmmReview(row({ tokenB: facts("BBB", { verified: false }) }));
  assert.equal(tagged.unlisted, false); assert.equal(tagged.tokenB.verified, false);
  const look = clmmReview(row({ tokenA: facts("AAA", { lookalikeOf: "x" }) }));
  assert.ok(look);
  // a pool the book does not hold (not indexed yet) is reviewed as unlisted with no token facts
  const none = clmmReview(null);
  assert.equal(none.unlisted, true);
  assert.equal(none.tokenA, null);
  assert.equal(none.tokenB, null);
});

test("indexing: a pool found on chain that the book does not hold yet reads as Indexing…, one the book holds does not", () => {
  assert.equal(indexingState({ row: null, done: true, onChain: true }), "indexing");
  assert.equal(indexingState({ row: row(), done: true, onChain: true }), "indexed");
  assert.equal(indexingState({ row: null, done: false, onChain: true }), "unknown");
  assert.equal(indexingState({ row: null, done: true, onChain: false }), "unknown");
});
