import test from "node:test";
import assert from "node:assert/strict";
import { approxPrices, priceAViaPool, poolSetRules, poolSetPrice, countsAsPriced, withPoolSetPrices } from "./poolPrice.mjs";
import { shapeAnalytics } from "./server/analyticsQuery.mjs";
import { poolSetChain, FIX } from "./fixtures/poolSetChain.mjs";
import { withMintKeys, configuredMintSymbols } from "./priceByMint.mjs";
import { poolTvl } from "./poolTvl.mjs";

const oracle = { SOL: 100, USDC: 1, ETH: 3000, tROME: null };
// 1000 tROME against 10 SOL: 0.01 SOL each = $1.00
const deepSol = { symbolA: "tROME", symbolB: "SOL", reserveA: 1_000_000_000_000n, reserveB: 10_000_000_000n, decimalsA: 9, decimalsB: 9 };
// 1000 tROME against 500 USDC: $0.50 each, a thinner pool ($500 deep)
const thinUsdc = { symbolA: "tROME", symbolB: "USDC", reserveA: 1_000_000_000_000n, reserveB: 500_000_000n, decimalsA: 9, decimalsB: 6 };

test("a token with no feed is priced from the pool: rate x the oracle price of the other side", () => {
  const r = approxPrices({ symbols: ["tROME"], oracle, pools: [deepSol] });
  assert.equal(r.tROME.price, 1);
  assert.equal(r.tROME.via, "SOL");
});

test("the deepest pool wins when two pools pair the token with priced tokens, whatever the order", () => {
  assert.equal(approxPrices({ symbols: ["tROME"], oracle, pools: [thinUsdc, deepSol] }).tROME.price, 1);
  assert.equal(approxPrices({ symbols: ["tROME"], oracle, pools: [deepSol, thinUsdc] }).tROME.price, 1);
});

test("the token can be either side of the pool", () => {
  const solRome = { symbolA: "SOL", symbolB: "tROME", reserveA: 10_000_000_000n, reserveB: 1_000_000_000_000n, decimalsA: 9, decimalsB: 9 };
  assert.equal(approxPrices({ symbols: ["tROME"], oracle, pools: [solRome] }).tROME.price, 1);
});

test("an oracle-priced token is left alone; no priced partner, or an empty pool, gives null", () => {
  const r = approxPrices({ symbols: ["SOL", "tROME", "mSOL"], oracle, pools: [{ ...deepSol, reserveB: 0n }, thinUsdc] });
  assert.equal("SOL" in r, false);
  assert.equal(r.mSOL, null);
  assert.equal(r.tROME.price, 0.5); // the SOL pool is empty, so the USDC pool is the only one
});

test("priceAViaPool needs a price and reserves", () => {
  assert.equal(priceAViaPool({ reserveA: 0n, reserveB: 1n, decimalsA: 6, decimalsB: 6 }, 1), null);
  assert.equal(priceAViaPool({ reserveA: 1n, reserveB: 1n, decimalsA: 6, decimalsB: 6 }, 0), null);
});

// ---- a token priced from one named pool (chains.yaml pricing.poolPrices) ----

const rule = poolSetRules(poolSetChain())[0];
// 1000 ROME against 2000 USDC: $2 each, the priced side is $2000 deep
const named = { reserveA: 1_000_000_000_000n, reserveB: 2_000_000_000n };

test("poolSetRules: each rule of the chain, with the token symbol, the oracle-priced partner symbol and the pool's decimals", () => {
  assert.deepEqual(rule, { mint: FIX.rome, symbol: "ROME", partner: "USDC", pool: FIX.namedPool, minDepthUsd: 1000, mintA: FIX.rome, decimalsA: 9, decimalsB: 6 });
  assert.deepEqual(poolSetRules({ dex: { tiers: [] } }), []);
});

test("poolSetPrice: the named pool's spot rate x the partner's oracle price, either side of the pool", () => {
  assert.equal(poolSetPrice(rule, named, 1), 2);
  const flipped = { ...rule, mintA: FIX.usdc, decimalsA: 6, decimalsB: 9 };
  assert.equal(poolSetPrice(flipped, { reserveA: named.reserveB, reserveB: named.reserveA }, 1), 2);
});

test("poolSetPrice: the priced side must be at least minDepthUsd deep (the floor itself is allowed), else no price", () => {
  assert.equal(poolSetPrice(rule, { reserveA: 1_000_000_000_000n, reserveB: 999_000_000n }, 1), null);
  assert.equal(poolSetPrice(rule, { reserveA: 1_000_000_000_000n, reserveB: 1_000_000_000n }, 1), 1);
  assert.equal(poolSetPrice(rule, named, 0.4), null); // the partner's price counts in the depth: 2000 USDC at $0.4 is $800
});

test("poolSetPrice: no partner price, or an empty pool, gives no price", () => {
  assert.equal(poolSetPrice(rule, named, null), null);
  assert.equal(poolSetPrice(rule, { reserveA: 0n, reserveB: 2_000_000_000n }, 1), null);
});

test("countsAsPriced: an oracle price and the named pool's price count; the generic pool estimate and no price do not", () => {
  assert.equal(countsAsPriced({ price: 1, source: "pyth" }), true);
  assert.equal(countsAsPriced({ price: 1, source: "gateway" }), true);
  assert.equal(countsAsPriced({ price: 2, source: "pool-set" }), true);
  assert.equal(countsAsPriced({ price: 2, source: "pool" }), false);
  assert.equal(countsAsPriced({ price: null, source: "pyth" }), false);
  assert.equal(countsAsPriced(null), false);
});

test("TVL: with the named pool's price the pool is fully priced (not partial); with only the generic estimate it stays partial", () => {
  const chain = poolSetChain();
  const byKey = (entry) => Object.fromEntries(Object.entries(withMintKeys({ ROME: entry, USDC: { price: 1, source: "pyth" } }, configuredMintSymbols(chain))).map(([k, v]) => [k, countsAsPriced(v) ? v.price : null]));
  const pool = { reserveA: named.reserveA, reserveB: named.reserveB, decimalsA: 9, decimalsB: 6 };
  const set = byKey({ price: 2, source: "pool-set" });
  assert.deepEqual(poolTvl(pool, set[FIX.rome], set[FIX.usdc]), { usd: 4000, partial: false, unpriced: null });
  const est = byKey({ price: 2, source: "pool" });
  assert.deepEqual(poolTvl(pool, est[FIX.rome], est[FIX.usdc]), { usd: 2000, partial: true, unpriced: "A" });
});

test("withPoolSetPrices (the Analytics price map): a feed price wins; no feed takes the named pool's price; a shallow or unreadable pool leaves it null", () => {
  const chain = poolSetChain();
  const at = (reserves) => (pool) => (pool === FIX.namedPool ? reserves : null);
  assert.equal(withPoolSetPrices({ USDC: 1, ROME: null }, chain, at(named)).ROME, 2);
  assert.equal(withPoolSetPrices({ USDC: 1, ROME: 5 }, chain, at(named)).ROME, 5);
  assert.equal(withPoolSetPrices({ USDC: 1 }, chain, at({ reserveA: named.reserveA, reserveB: 999_000_000n })).ROME, null);
  assert.equal(withPoolSetPrices({ USDC: 1 }, chain, at(null)).ROME, null);
  assert.equal(withPoolSetPrices({ USDC: null }, chain, at(named)).ROME, null);
});

test("Analytics: the named pool's tier is fully priced with the pool-set price and counted in totals.tvlUsd; without it the tier is partial", () => {
  const chain = poolSetChain();
  const tier = chain.dex.tiers[0];
  const pool = { reserveA: named.reserveA, reserveB: named.reserveB, decimalsA: 9, decimalsB: 6 };
  const answer = (prices) => {
    const val = poolTvl(pool, prices.ROME, prices.USDC);
    return shapeAnalytics([{ poolId: 1, pairId: tier.pairId, tier: "0.30%", bps: 30, symbolA: "ROME", symbolB: "USDC", decimalsA: 9, decimalsB: 6, mintA: tier.mintA, mintB: tier.mintB, swapState: tier.swapState, feeTradeNum: 25, feeTradeDen: 10000, tvlUsd: val.usd, tvlPartial: val.partial, tvlUnpriced: val.unpriced, lpSupply: "1" }], { agg: [], daily: [], tvlDaily: [], tvlBefore: [], recent: [], through: null, windowStart: 0 }, 1_000_000);
  };
  const set = answer(withPoolSetPrices({ USDC: 1, ROME: null }, chain, () => named));
  assert.deepEqual([set.pools[0].tvlPartial, set.totals.tvlPartial, set.totals.tvlUsd], [false, false, 4000]);
  const none = answer({ USDC: 1, ROME: null });
  assert.deepEqual([none.pools[0].tvlPartial, none.totals.tvlPartial, none.totals.tvlUsd], [true, true, 2000]);
});
