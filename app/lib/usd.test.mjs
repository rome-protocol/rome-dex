import { test } from "node:test";
import assert from "node:assert/strict";
import { fmtUsd, usdOf, approxUsd, sumUsd, fmtUsdPrice } from "./usd.mjs";

test("usdOf: price x amount, null without a price or amount", () => {
  assert.equal(usdOf(93, 1_000_000_000n, 9), 93);
  assert.equal(usdOf(0.3, 2_000_000n, 6), 0.6);
  assert.equal(usdOf(null, 5n, 6), null);
  assert.equal(usdOf(0, 5n, 6), null);
  assert.equal(usdOf(1, null, 6), null);
});

test("approxUsd / sumUsd / fmtUsd", () => {
  assert.equal(approxUsd(41.2), "≈ $41.20");
  assert.equal(approxUsd(null), "");
  assert.equal(approxUsd(0.001), "≈ <$0.01");
  assert.equal(sumUsd(1, 2.5), 3.5);
  assert.equal(sumUsd(1, null), null);
  assert.equal(fmtUsd(0), "$0.00");
});

test("fmtUsdPrice: a unit price keeps two significant digits below a cent", () => {
  assert.equal(fmtUsdPrice(93), "$93.00");
  assert.equal(fmtUsdPrice(0.30), "$0.30");
  assert.equal(fmtUsdPrice(0.00312), "$0.0031");
  assert.equal(fmtUsdPrice(0), "");
});
