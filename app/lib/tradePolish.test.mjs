// trade-polish: the order expiry choice, the limit price chips, and which stopped-swap messages get the slippage fact.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ORDER_LIFETIME_SECS, EXPIRY_CHOICES, DEFAULT_EXPIRY_ID, expirySecsOf, limitChipPrice, LIMIT_CHIPS,
  dcaTooLong, orderButtonLabel, vsMarketWarning, limitVsMarket, priceToMinOut, priceText,
} from "./orderView.mjs";
import { isSlippageStop, PRICE_MOVED_TEXT, QUOTE_NOT_REFRESHED_TEXT } from "./quoteGuard.mjs";

// ── the order expiry choice (1d / 7d / 30d) ────────────────────────────────────────────────────────────────
test("expiry choices: 1d, 7d, 30d; 7d is the default and is today's lifetime", () => {
  assert.deepEqual(EXPIRY_CHOICES.map((c) => c.id), ["1d", "7d", "30d"]);
  assert.equal(DEFAULT_EXPIRY_ID, "7d");
  assert.equal(expirySecsOf("1d"), 86400);
  assert.equal(expirySecsOf("7d"), ORDER_LIFETIME_SECS);
  assert.equal(expirySecsOf("30d"), 30 * 86400);
  assert.equal(expirySecsOf("nope"), ORDER_LIFETIME_SECS); // anything else is the default
});

test("DCA too-long check uses the chosen expiry, not a fixed 7 days", () => {
  const day = 86400;
  // 4 tranches every 3 days run 9 days: too long for 7d, fine for 30d
  assert.equal(dcaTooLong(4, 3 * day, expirySecsOf("7d")), true);
  assert.equal(dcaTooLong(4, 3 * day, expirySecsOf("30d")), false);
  // 3 tranches every day run 2 days: too long for 1d, fine for 7d
  assert.equal(dcaTooLong(3, day, expirySecsOf("1d")), true);
  assert.equal(dcaTooLong(3, day, expirySecsOf("7d")), false);
  // the expiry moment itself never runs: 2 tranches every day run exactly 1 day = the 1d expiry
  assert.equal(dcaTooLong(2, day, expirySecsOf("1d")), true);
  // with no lifetime given it is today's 7 days
  assert.equal(dcaTooLong(8, day), true);
  assert.equal(dcaTooLong(7, day), false);
});

test("the order button names the chosen expiry when a DCA schedule is too long", () => {
  const base = { kind: "dca", amountRaw: 100n, srcSym: "USDC", trancheCount: 4, intervalSecs: 3n * 86400n, priceSet: true, minOut: 7n };
  assert.equal(orderButtonLabel(base), "Schedule is longer than 7 days"); // today's text, unchanged
  assert.equal(orderButtonLabel({ ...base, lifetimeSecs: expirySecsOf("7d") }), "Schedule is longer than 7 days");
  assert.equal(orderButtonLabel({ ...base, lifetimeSecs: expirySecsOf("30d") }), null);
  assert.equal(orderButtonLabel({ ...base, intervalSecs: 86400n, lifetimeSecs: expirySecsOf("1d") }), "Schedule is longer than 1 day");
});

test("the far-above-market sentence names the chosen expiry; with none given it says 7 days", () => {
  const up = limitVsMarket("1500", 150);
  assert.match(vsMarketWarning(up).text, /within 7 days\.$/);
  assert.match(vsMarketWarning(up, expirySecsOf("1d")).text, /within 1 day\.$/);
  assert.match(vsMarketWarning(up, expirySecsOf("30d")).text, /within 30 days\.$/);
});

// ── the limit price chips ──────────────────────────────────────────────────────────────────────────────────
test("limit chips: +1%, +5%, +10%", () => {
  assert.deepEqual(LIMIT_CHIPS, [1, 5, 10]);
});

test("a chip prices ABOVE the market: the price is dst per 1 src, so a higher one pays more dst", () => {
  assert.equal(limitChipPrice(150, 1), "151.5");
  assert.equal(limitChipPrice(150, 5), "157.5");
  assert.equal(limitChipPrice(150, 10), "165");
  assert.equal(limitChipPrice(0.0069, 5), "0.007245");
  // the amount x price floor is higher than at market, which is "more than market"
  const at = (p) => priceToMinOut(100_000_000n, p, 6, 9);
  assert.ok(at(limitChipPrice(0.0069, 1)) > at(priceText(0.0069)));
  assert.ok(at(limitChipPrice(0.0069, 10)) > at(limitChipPrice(0.0069, 5)));
  // the comparison line reads it as that far above the market
  assert.equal(limitVsMarket(limitChipPrice(0.0069, 5), 0.0069).text, "5.0% above market");
  assert.equal(limitVsMarket(limitChipPrice(150, 10), 150).text, "10.0% above market");
});

test("a chip with no market (or a bad percentage) gives no price", () => {
  assert.equal(limitChipPrice(undefined, 5), "");
  assert.equal(limitChipPrice(0, 5), "");
  assert.equal(limitChipPrice(150, 0), "");
  assert.equal(limitChipPrice(150, NaN), "");
});

// ── which stopped-swap messages get the "Slippage X% · Change" fact ────────────────────────────────────────
test("a swap stopped by slippage or a price move is told apart from other stops", () => {
  assert.equal(isSlippageStop(PRICE_MOVED_TEXT), true);
  assert.equal(isSlippageStop("The price moved past your slippage limit."), true); // solErrors.mjs: dex 16 and clmm 13
  assert.equal(isSlippageStop("On-chain check failed: price moved past your slippage limit"), true); // txerror.ts: ExceededSlippage
  assert.equal(isSlippageStop(QUOTE_NOT_REFRESHED_TEXT), false);
  assert.equal(isSlippageStop("Transaction cancelled. No changes made."), false);
  assert.equal(isSlippageStop("Not enough SOL"), false);
  assert.equal(isSlippageStop(""), false);
  assert.equal(isSlippageStop(undefined), false);
  assert.equal(isSlippageStop(null), false);
});
