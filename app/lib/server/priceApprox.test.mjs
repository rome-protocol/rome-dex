import test from "node:test";
import assert from "node:assert/strict";
import { withPoolPrices } from "./priceApprox.mjs";
import { poolSetChain, FIX } from "../fixtures/poolSetChain.mjs";

const cfg = { chainId: "200010", evmRpc: "r", solanaRpc: "s", oracle: { feeds: {} } };
const entry = (price) => ({ price, decimals: 8, updatedAt: 5, stale: false, source: "pyth" });
const oracleOf = { SOL: entry(100), USDC: entry(1) };
const resolve = async (list) => Object.fromEntries(list.map((s) => [s, oracleOf[s] ?? null]));
const pools = [{ symbolA: "tROME", symbolB: "SOL", reserveA: 1_000_000_000_000n, reserveB: 10_000_000_000n, decimalsA: 9, decimalsB: 9 }];

test("an oracle-priced symbol is returned as the oracle gave it; a feed-less one is priced from the pool and marked source pool", async () => {
  const out = await withPoolPrices(resolve, () => pools)(["SOL", "tROME"], cfg);
  assert.deepEqual(out.SOL, entry(100));
  assert.equal(out.tROME.price, 1);
  assert.equal(out.tROME.source, "pool");
  assert.equal(out.tROME.updatedAt, 5);
});

test("a symbol no pool can price stays null, and an unreadable pool list changes nothing", async () => {
  const out = await withPoolPrices(resolve, () => pools)(["mSOL"], cfg);
  assert.equal(out.mSOL, null);
  const none = await withPoolPrices(resolve, () => [])(["tROME"], cfg);
  assert.equal(none.tROME, null);
});

test("the pool is not asked for when every symbol has an oracle price", async () => {
  let asked = 0;
  await withPoolPrices(resolve, () => { asked++; return pools; })(["SOL", "USDC"], cfg);
  assert.equal(asked, 0);
});

// ---- the named pool (chains.yaml pricing.poolPrices): oracle first, then the named pool, then the deepest-pool estimate ----

const setCfg = { ...poolSetChain(), evmRpc: "r", solanaRpc: "s" };
const setOracle = { SOL: entry(100), USDC: entry(1) };
const setResolve = (extra = {}) => async (list) => Object.fromEntries(list.map((s) => [s, { ...setOracle, ...extra }[s] ?? null]));
// ROME / USDC (the named pool): $2 each, $2000 deep. ROME / SOL (any other pool): $1 each, $5000 deep, so the generic rule would pick it.
const namedPool = { swapState: FIX.namedPool, symbolA: "ROME", symbolB: "USDC", reserveA: 1_000_000_000_000n, reserveB: 2_000_000_000n, decimalsA: 9, decimalsB: 6 };
const deepPool = { swapState: FIX.deepPool, symbolA: "ROME", symbolB: "SOL", reserveA: 5_000_000_000_000n, reserveB: 50_000_000_000n, decimalsA: 9, decimalsB: 9 };

test("a token with a named pool is priced from that pool and marked pool-set, not from the deeper pool", async () => {
  const out = await withPoolPrices(setResolve(), () => [deepPool, namedPool])(["ROME", "SOL"], setCfg);
  assert.equal(out.ROME.price, 2);
  assert.equal(out.ROME.source, "pool-set");
  assert.equal(out.ROME.updatedAt, 5);
  assert.deepEqual(out.SOL, entry(100));
});

test("the oracle wins over the named pool: a feed for the token returns the oracle entry untouched", async () => {
  const romeFeed = entry(7);
  const out = await withPoolPrices(setResolve({ ROME: romeFeed }), () => [deepPool, namedPool])(["ROME"], setCfg);
  assert.deepEqual(out.ROME, romeFeed);
});

test("a named pool below minDepthUsd is not used: the token falls back to the generic deepest-pool estimate (source pool)", async () => {
  const thin = { ...namedPool, reserveB: 500_000_000n }; // $500 deep, floor $1000
  const out = await withPoolPrices(setResolve(), () => [deepPool, thin])(["ROME"], setCfg);
  assert.equal(out.ROME.source, "pool");
  assert.equal(out.ROME.price, 1);
});

test("without a rule only the generic estimate applies, and a pool that is not the named one never prices the token as pool-set", async () => {
  const noRule = { ...setCfg, pricing: undefined };
  const out = await withPoolPrices(setResolve(), () => [deepPool, namedPool])(["ROME"], noRule);
  assert.equal(out.ROME.source, "pool");
  const unreadable = await withPoolPrices(setResolve(), () => [deepPool])(["ROME"], setCfg);
  assert.equal(unreadable.ROME.source, "pool"); // the named pool has no reserves now: the deepest other pool still gives the estimate
});
