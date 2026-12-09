import { test } from "node:test";
import assert from "node:assert/strict";
import { createPriceResolver } from "./priceResolve.mjs";

const entry = (price) => ({ price, decimals: 8, updatedAt: 1, stale: false, source: "t" });
const FEEDS = {};
// A fake upstream that counts its calls and answers every asked symbol, each held until `release()` when `gated`.
function upstream({ gated = false } = {}) {
  const calls = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const fetchPrices = async (symbols) => {
    calls.push([...symbols]);
    if (gated) await gate;
    return Object.fromEntries(symbols.map((s, i) => [s, entry(100 + i)]));
  };
  return { fetchPrices, calls, release };
}
const mk = (u, extra = {}) => createPriceResolver({ fetchPrices: u.fetchPrices, ttlMs: 15_000, timeoutMs: 1_000, ...extra });

test("50 concurrent misses on one key cause one upstream read and share one answer", async () => {
  const u = upstream({ gated: true });
  const resolve = mk(u);
  const calls = Array.from({ length: 50 }, () => resolve(["SOL", "ETH"], "1", "evm", FEEDS, "sol"));
  assert.equal(u.calls.length, 1);
  u.release();
  const answers = await Promise.all(calls);
  assert.equal(u.calls.length, 1);
  for (const a of answers) assert.deepEqual(a, answers[0]);
  assert.ok(answers[0].SOL && answers[0].ETH);
});

test("the same symbols in another order, or listed twice, share one read", async () => {
  const u = upstream({ gated: true });
  const resolve = mk(u);
  const calls = [resolve(["ETH", "SOL"], "1", "e", FEEDS, "s"), resolve(["SOL", "ETH"], "1", "e", FEEDS, "s"), resolve(["SOL", "ETH", "SOL"], "1", "e", FEEDS, "s")];
  assert.equal(u.calls.length, 1);
  u.release();
  const [a, b, c] = await Promise.all(calls);
  assert.deepEqual(a, b);
  assert.deepEqual(a, c);
  assert.deepEqual(Object.keys(c).sort(), ["ETH", "SOL"]);
});

test("another chain, or another set of symbols, is a read of its own", async () => {
  const u = upstream();
  const resolve = mk(u);
  await Promise.all([resolve(["SOL"], "1", "e", FEEDS, "s"), resolve(["SOL"], "2", "e", FEEDS, "s"), resolve(["ETH"], "1", "e", FEEDS, "s")]);
  assert.equal(u.calls.length, 3);
});

test("an entry inside the TTL is served from the cache; one past it is read again", async () => {
  const u = upstream();
  let t = 1_000;
  const resolve = mk(u, { now: () => t });
  await resolve(["SOL"], "1", "e", FEEDS, "s");
  t += 14_999;
  await resolve(["SOL"], "1", "e", FEEDS, "s");
  assert.equal(u.calls.length, 1, "inside the TTL");
  t += 1;
  await resolve(["SOL"], "1", "e", FEEDS, "s");
  assert.equal(u.calls.length, 2, "at the TTL");
});

test("only the missing symbols go upstream", async () => {
  const u = upstream();
  const resolve = mk(u);
  await resolve(["SOL"], "1", "e", FEEDS, "s");
  const out = await resolve(["SOL", "ETH"], "1", "e", FEEDS, "s");
  assert.deepEqual(u.calls, [["SOL"], ["ETH"]]);
  assert.ok(out.SOL && out.ETH);
});

test("a failed read gives the stale value (null when there is none), caches nothing, and the next call reads again", async () => {
  let fail = false, t = 0, reads = 0;
  const fetchPrices = async (symbols) => {
    reads += 1;
    if (fail) throw new Error("upstream down");
    return Object.fromEntries(symbols.map((s) => [s, entry(5)]));
  };
  const resolve = createPriceResolver({ fetchPrices, ttlMs: 1_000, timeoutMs: 1_000, now: () => t });
  fail = true;
  assert.deepEqual(await resolve(["SOL"], "1", "e", FEEDS, "s"), { SOL: null }, "nothing cached: null");
  assert.equal(reads, 1);
  assert.deepEqual(await resolve(["SOL"], "1", "e", FEEDS, "s"), { SOL: null });
  assert.equal(reads, 2, "the failure was not remembered");
  fail = false;
  assert.deepEqual(await resolve(["SOL"], "1", "e", FEEDS, "s"), { SOL: entry(5) });
  assert.equal(reads, 3);
  fail = true;
  t = 5_000; // past the TTL
  assert.deepEqual(await resolve(["SOL"], "1", "e", FEEDS, "s"), { SOL: entry(5) }, "stale value served");
  assert.equal(reads, 4);
  assert.deepEqual(await resolve(["SOL"], "1", "e", FEEDS, "s"), { SOL: entry(5) }, "and not cached again: read again");
  assert.equal(reads, 5);
});

test("a read that takes longer than the timeout falls back like a failure", async () => {
  const fetchPrices = () => new Promise(() => {}); // never answers
  const resolve = createPriceResolver({ fetchPrices, ttlMs: 1_000, timeoutMs: 20 });
  assert.deepEqual(await resolve(["SOL"], "1", "e", FEEDS, "s"), { SOL: null });
});

test("a symbol the upstream does not price is cached as null", async () => {
  let reads = 0;
  const resolve = createPriceResolver({ fetchPrices: async () => { reads += 1; return {}; }, ttlMs: 1_000, timeoutMs: 1_000 });
  assert.deepEqual(await resolve(["XYZ"], "1", "e", FEEDS, "s"), { XYZ: null });
  assert.deepEqual(await resolve(["XYZ"], "1", "e", FEEDS, "s"), { XYZ: null });
  assert.equal(reads, 1);
});

test("a single odd name with a comma never shares a read with the same names listed separately", async () => {
  const u = upstream({ gated: true });
  const resolve = mk(u);
  const odd = resolve(["ETH,SOL"], "1", "e", FEEDS, "s");
  const normal = resolve(["ETH", "SOL"], "1", "e", FEEDS, "s");
  assert.equal(u.calls.length, 2);
  u.release();
  const [, b] = await Promise.all([odd, normal]);
  assert.ok(b.ETH && b.SOL);
});

test("the cache never holds more than maxEntries: the oldest go first, and a dropped symbol is read again", async () => {
  const u = upstream();
  const resolve = mk(u, { maxEntries: 3 });
  for (const s of ["A", "B", "C", "D", "E"]) await resolve([s], "1", "e", FEEDS, "s");
  assert.equal(u.calls.length, 5);
  await resolve(["E"], "1", "e", FEEDS, "s");
  await resolve(["D"], "1", "e", FEEDS, "s");
  await resolve(["C"], "1", "e", FEEDS, "s");
  assert.equal(u.calls.length, 5, "the three newest are still cached");
  await resolve(["A"], "1", "e", FEEDS, "s");
  assert.equal(u.calls.length, 6, "the oldest was dropped");
});

test("one read of many symbols is held to maxEntries too", async () => {
  const u = upstream();
  const resolve = mk(u, { maxEntries: 2 });
  await resolve(["A", "B", "C", "D"], "1", "e", FEEDS, "s");
  assert.equal(u.calls.length, 1);
  await resolve(["C", "D"], "1", "e", FEEDS, "s");
  assert.equal(u.calls.length, 1, "the last two are cached");
  await resolve(["A"], "1", "e", FEEDS, "s");
  assert.equal(u.calls.length, 2);
});

test("the chain's Pyth shard goes to the upstream read", async () => {
  let seen;
  const resolve = createPriceResolver({ fetchPrices: async (symbols, _e, _f, _s, shard) => { seen = shard; return Object.fromEntries(symbols.map((s) => [s, entry(1)])); }, ttlMs: 1_000, timeoutMs: 1_000 });
  await resolve(["SOL"], "1", "e", FEEDS, "s", 1);
  assert.equal(seen, 1);
});
