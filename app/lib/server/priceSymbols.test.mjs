import { test } from "node:test";
import assert from "node:assert/strict";
import { configuredPriceSymbols, selectPriceSymbols } from "./priceSymbols.mjs";

const cfg = {
  oracle: { feeds: { "SOL/USD": "0xa", "ETH/USD": "0xb" } },
  dex: { tiers: [{ pairId: "USDC-SOL", mintA: "mA", mintB: "mB", symbols: { A: "USDC", B: "SOL" } }, { pairId: "tRDA-tRDB", mintA: "mC", mintB: "mD" }] },
  clmm: { pools: [{ mint0: "mA", mint1: "mE", symbol0: "USDC", symbol1: "mSOL" }] },
};

test("the configured symbols are the pools' tokens, the concentrated pools' tokens and the oracle feeds' bases", () => {
  assert.deepEqual([...configuredPriceSymbols(cfg)].sort(), ["ETH", "SOL", "USDC", "mSOL", "tRDA", "tRDB"]);
});

test("a chain with no pools, no clmm and no feeds has none", () => {
  assert.deepEqual([...configuredPriceSymbols({})], []);
  assert.deepEqual([...configuredPriceSymbols({ oracle: { feeds: {} }, dex: { tiers: [] } })], []);
});

test("only configured symbols are served, once each, in the order asked; the rest are named apart", () => {
  const configured = configuredPriceSymbols(cfg);
  const r = selectPriceSymbols(["SOL", "EVIL", "USDC", "SOL", " ", "DOGE"], configured, 10);
  assert.deepEqual(r, { asked: ["SOL", "EVIL", "USDC", "DOGE"], served: ["SOL", "USDC"], tooMany: false });
});

test("more distinct symbols than the cap is tooMany, whatever they are", () => {
  const configured = new Set(["A", "B", "C"]);
  assert.equal(selectPriceSymbols(["A", "B", "C"], configured, 3).tooMany, false);
  assert.equal(selectPriceSymbols(["A", "B", "C", "A"], configured, 3).tooMany, false, "a repeat is not a new symbol");
  assert.equal(selectPriceSymbols(["A", "B", "C", "X"], configured, 3).tooMany, true);
  assert.equal(selectPriceSymbols(Array.from({ length: 100 }, (_, i) => `S${i}`), configured, 3).tooMany, true);
});
