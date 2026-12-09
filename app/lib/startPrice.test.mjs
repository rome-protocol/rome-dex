import test from "node:test";
import assert from "node:assert/strict";
import { marketRatio, oracleRatio, fmtPrice, priceInput, otherAmount, offMarketPct, pctText, priceLine, OPENING_BY_PRICE } from "./startPrice.mjs";

test("marketRatio is USD(A) / USD(B), null without two real prices", () => {
  assert.equal(marketRatio(93.97, 1), 93.97);
  assert.equal(marketRatio(1, 93.97), 1 / 93.97);
  assert.equal(marketRatio(null, 1), null);
  assert.equal(marketRatio(0, 1), null);
  assert.equal(marketRatio(1, NaN), null);
});

test("fmtPrice: 2 decimals from 1 up, 4 significant digits below, no exponent", () => {
  assert.equal(fmtPrice(93.9712), "93.97");
  assert.equal(fmtPrice(100), "100");
  assert.equal(fmtPrice(1234.5), "1234.5");
  assert.equal(fmtPrice(0.010644), "0.01064");
  assert.equal(fmtPrice(0.00000123456), "0.000001235");
  assert.equal(fmtPrice(0), "—");
  assert.equal(fmtPrice("x"), "—");
});

test("otherAmount fills the second box at the ratio, to the token's decimals", () => {
  assert.equal(otherAmount("1", 93.97, 6), "93.97");
  assert.ok(otherAmount("10", 1 / 93.97, 9).startsWith("0.10641694")); // 10 USDC -> SOL
  assert.equal(otherAmount("1,000", 0.5, 6), "500");
  assert.equal(otherAmount("1", 93.97, 0), "94");
  assert.equal(otherAmount("", 2, 6), "");
  assert.equal(otherAmount("0", 2, 6), "");
  assert.equal(otherAmount("1", null, 6), "");
  assert.equal(otherAmount("0.000001", 0.0001, 6), ""); // rounds to nothing
});

test("offMarketPct and pctText say up or down", () => {
  assert.equal(offMarketPct(100, 100), 0);
  assert.ok(Math.abs(offMarketPct(106.4, 94) - 13.19) < 0.01);
  assert.equal(offMarketPct(1, null), null);
  assert.equal(pctText(0), "0.0% from market");
  assert.equal(pctText(0.04), "0.0% from market");
  assert.equal(pctText(3.24), "3.2% above market");
  assert.equal(pctText(-12), "12.0% below market");
  assert.equal(pctText(250.4), "250% above market");
  assert.equal(pctText(null), "");
});

test("priceLine: market, off market, no price, stale", () => {
  assert.equal(priceLine({ symA: "SOL", symB: "USDC", opening: 93.97, market: 93.97 }), "1 SOL = 93.97 USDC · market 93.97 · 0.0% from market");
  assert.equal(priceLine({ symA: "USDC", symB: "SOL", opening: 0.0106, market: 1 / 94 }), "1 USDC = 0.0106 SOL · market 0.01064 · 0.4% below market");
  assert.equal(priceLine({ symA: "SOL", symB: "USDC", opening: 100, market: 94 }), "1 SOL = 100 USDC · market 94 · 6.4% above market");
  assert.equal(priceLine({ symA: "SOL", symB: "USDC", opening: 94, market: 94, stale: true }), "1 SOL = 94 USDC · market 94 · 0.0% from market (price may be out of date)");
  assert.equal(priceLine({ symA: "SOL", symB: "USDC", opening: null, market: 94 }), "1 SOL = 94 USDC at the market. Enter an amount to fill the other side.");
  assert.equal(priceLine({ symA: "K9He…", symB: "USDC", opening: null, market: null, unpriced: ["K9He…"] }), "No market price for K9He…; the amounts you enter set the opening price.");
  assert.equal(priceLine({ symA: "K9He…", symB: "USDC", opening: 2, market: null, unpriced: ["K9He…"] }), "1 K9He… = 2 USDC · no market price for K9He…; your amounts set the opening price.");
});

test("priceLine with no price at all (the read failed) still never blocks", () => {
  assert.equal(priceLine({ symA: "A", symB: "B", opening: null, market: null }), "No market price right now; the amounts you enter set the opening price.");
});

test("priceInput keeps about 6 significant digits, plain, for an input", () => {
  assert.equal(priceInput(93.971234), "93.9712");
  assert.equal(priceInput(100), "100");
  assert.equal(priceInput(1 / 94), "0.0106383");
  assert.equal(priceInput(0.00000123456789), "0.00000123457");
  assert.equal(priceInput(0), "");
  assert.equal(priceInput(NaN), "");
});

test("priceLine: the empty-price hint can be the price form's", () => {
  assert.equal(priceLine({ symA: "SOL", symB: "USDC", opening: null, market: 94, emptyHint: "Enter a price." }), "1 SOL = 94 USDC at the market. Enter a price.");
});

test("priceLine for the concentrated form: the price box, not amounts, is the opening price", () => {
  assert.equal(priceLine({ symA: "SOL", symB: "USDC", opening: null, market: null, unpriced: ["SOL", "USDC"], emptyHint: "Enter a price.", openingBy: OPENING_BY_PRICE }),
    "No market price for SOL or USDC; the price you enter is the opening price.");
  assert.equal(priceLine({ symA: "SOL", symB: "USDC", opening: 94, market: null, unpriced: ["SOL", "USDC"], openingBy: OPENING_BY_PRICE }),
    "1 SOL = 94 USDC · no market price for SOL or USDC; the price you entered is the opening price.");
  // With a market price the wording does not depend on the form.
  assert.equal(priceLine({ symA: "SOL", symB: "USDC", opening: 94, market: 94, openingBy: OPENING_BY_PRICE }), "1 SOL = 94 USDC · market 94 · 0.0% from market");
});

test("oracleRatio: only oracle prices count; a price estimated from a pool is missing", () => {
  const sol = { price: 89.2, source: "gateway" }, usdc = { price: 1, source: "pyth" }, est = { price: 0.005, source: "pool" };
  assert.equal(oracleRatio(sol, usdc), 89.2);
  assert.equal(oracleRatio(est, usdc), null);
  assert.equal(oracleRatio(sol, est), null);
  assert.equal(oracleRatio(null, usdc), null);
  assert.equal(oracleRatio(sol, { price: 1, source: null }), 89.2); // a price with no source is the feed's own
  assert.equal(oracleRatio({ price: 0, source: "gateway" }, usdc), null);
});
