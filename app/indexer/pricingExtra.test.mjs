// Pricing the rows of the pools the `actions` table does not hold (concentrated pools, listed open pools): priced by the pool's own mints, with no pool-rate estimate,
// and a concentrated pool's value counts only when BOTH tokens have an oracle price (the two sides are not equal in a band).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPriceSource, priceRow, pricesForExtra } from "./pricing.mjs";
import { FeedDownError } from "../lib/oracleGateway.mjs";
import { USDC, WSOL } from "./helpers.mjs";

const tk = (inMint, outMint) => ({ ["token_" + "a"]: inMint, ["token_" + "b"]: outMint }); // the row's two mints, built by name
const SIMPLE = { mintA: USDC, mintB: WSOL, decimalsA: 6, decimalsB: 9, noEstimate: true };
const CLMM = { mintA: WSOL, mintB: USDC, decimalsA: 9, decimalsB: 6, noEstimate: true, kind: "clmm" };
const sol = (n) => String(Math.round(n * 1e9)); // raw units of a 9-decimal token
const usdc = (n) => String(Math.round(n * 1e6)); // raw units of a 6-decimal token
const swap = (over) => ({ kind: "swap", status: "success", ...tk(USDC, WSOL), amount_a: "10000000", amount_b: "60000000", reserve_a_after: "1000000000", reserve_b_after: "5000000000", ...over });

test("pricesForExtra prices the pool's two mints through the chain it is priced on (a mint the chain does not configure has no price)", async () => {
  const src = createPriceSource({ fetchPrice: async (sym) => (sym === "SOL" ? { price: 150 } : null) });
  const FAKE = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs";
  const ctx = { evmRpc: "x", feeds: {}, symbols: new Map([[USDC, "USDC"], [WSOL, "SOL"]]) };
  assert.deepEqual(await pricesForExtra(src, { mintA: USDC, mintB: WSOL, priceCtx: ctx }), { A: 1, B: 150, feedDown: false });
  assert.deepEqual(await pricesForExtra(src, { mintA: FAKE, mintB: WSOL, priceCtx: ctx }), { A: null, B: 150, feedDown: false });
});

test("a swap is worth what went in when that token has a feed price", () => {
  const r = priceRow(swap(), SIMPLE, { A: 1, B: 150 });
  assert.equal(r.usd_value, "10.000000");
});

test("an open pool's swap whose input has no price is worth what the priced token paid out; with no estimate, never the pool's own rate", () => {
  const r = priceRow(swap({ ...tk(WSOL, USDC), amount_a: sol(0.1), amount_b: usdc(15) }), { ...SIMPLE, mintA: WSOL, mintB: USDC, decimalsA: 9, decimalsB: 6 }, { A: null, B: 1 });
  assert.equal(r.usd_value, "15.000000"); // the USDC paid out
  // input unpriced and output unpriced: nothing to say, null (never a made-up dollar)
  assert.equal(priceRow(swap(), SIMPLE, { A: null, B: null }).usd_value, null);
});

test("liquidity with one side unpriced has no value for a pool with no estimate (the default pools keep the pool-rate estimate)", () => {
  const add = { kind: "add_liquidity", status: "success", ...tk(USDC, WSOL), amount_a: usdc(10), amount_b: sol(0.06), reserve_a_after: usdc(100), reserve_b_after: sol(0.5) };
  assert.equal(priceRow(add, SIMPLE, { A: 1, B: null }).usd_value, null);
  const configured = priceRow(add, { mintA: USDC, mintB: WSOL, decimalsA: 6, decimalsB: 9 }, { A: 1, B: null });
  assert.notEqual(configured.usd_value, null); // unchanged for the configured pools
});

test("open simple pool TVL is the priced value (one priced side counts alone, never doubled); none priced gives null", () => {
  assert.equal(priceRow(swap(), SIMPLE, { A: 1, B: null }).tvl_usd_after, "1000.000000");
  assert.equal(priceRow(swap(), SIMPLE, { A: null, B: null }).tvl_usd_after, null);
  assert.equal(priceRow(swap(), SIMPLE, { A: 1, B: 150 }).tvl_usd_after, (1000 + 5 * 150).toFixed(6));
});

test("a concentrated pool's value needs BOTH tokens priced: one priced side gives no TVL", () => {
  const r = swap({ ...tk(WSOL, USDC), amount_a: sol(0.1), amount_b: usdc(15), reserve_a_after: sol(0.2), reserve_b_after: usdc(30) });
  assert.equal(priceRow(r, CLMM, { A: 150, B: 1 }).tvl_usd_after, (0.2 * 150 + 30).toFixed(6));
  assert.equal(priceRow(r, CLMM, { A: 150, B: null }).tvl_usd_after, null);
  assert.equal(priceRow(r, CLMM, { A: null, B: 1 }).tvl_usd_after, null);
});

test("a failed row has no value and no TVL", () => {
  const r = priceRow({ kind: "swap", status: "failed" }, SIMPLE, { A: 1, B: 150 });
  assert.deepEqual([r.usd_value, r.tvl_usd_after], [null, null]);
});

test("pricesForExtra with a feed down: that mint has no price and feedDown is set, the pass does not throw; the row has no USD (no estimate for these pools) and is flagged", async () => {
  const src = createPriceSource({ fetchPrice: async () => { throw new FeedDownError("execution reverted"); } });
  const ctx = { evmRpc: "x", feeds: {}, symbols: new Map([[USDC, "USDC"], [WSOL, "SOL"]]) };
  const prices = await pricesForExtra(src, { mintA: USDC, mintB: WSOL, priceCtx: ctx });
  assert.deepEqual(prices, { A: 1, B: null, feedDown: true });
  const r = priceRow(swap({ ...tk(WSOL, USDC), amount_a: sol(0.1), amount_b: usdc(15) }), { ...SIMPLE, mintA: USDC, mintB: WSOL }, prices);
  assert.deepEqual([r.usd_value, r.price_estimated], ["15.000000", true]); // what the priced token paid out
  assert.equal(priceRow(swap(), SIMPLE, { A: null, B: null, feedDown: true }).usd_value, null);
});
