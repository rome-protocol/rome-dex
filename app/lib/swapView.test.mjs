import test from "node:test";
import assert from "node:assert/strict";
import { priceImpactPct, fmtImpact, fmtFee, cleanAmountInput, quoteView, tradeLoss, fmtLossPct, lossSentence, fmtRate, amountFontSize, activeTierPool, pickedTierGone, TIER_LEFT_TEXT } from "./swapView.mjs";

test("a long amount shrinks to stay whole in its box, never below the minimum", () => {
  assert.equal(amountFontSize("0.0047478"), 30);
  assert.equal(amountFontSize("12345678901"), 30); // 11 characters
  assert.equal(amountFontSize("0.00138728452"), 25); // 13 characters
  assert.equal(amountFontSize("0.00000000000000000000000000000000000001"), 14);
  assert.equal(amountFontSize(""), 30);
  // with the box's width: just fits, never above the base or below the minimum
  assert.equal(amountFontSize("0.0047478", 131), 24); // 131 / (9 x 0.6)
  assert.equal(amountFontSize("0.0047478", 600), 30);
  assert.equal(amountFontSize("123456.789012345", 131), 14);
  assert.equal(amountFontSize("", 131), 30);
});

test("a rate is grouped and keeps about five figures when small", () => {
  assert.equal(fmtRate(95911.6943), "95,911.69");
  assert.equal(fmtRate(92.70992), "92.7099");
  assert.equal(fmtRate(0.016755628), "0.016756");
  assert.equal(fmtRate(0.003192), "0.003192");
  assert.equal(fmtRate(0), null);
  assert.equal(fmtRate(NaN), null);
});

test("impact: exact-in and exact-out use the same rate, the pool's own rate is 0", () => {
  assert.equal(priceImpactPct(1000n, 1000n, 1), 0);
  // pays 1.3 raw per 1 at spot 1 -> gets 1/1.3 = 0.769 -> impact 23.08%
  assert.ok(Math.abs(priceImpactPct(130n, 100n, 1) - 23.0769) < 0.001);
});

test("impact: a SOL->USDC exact-out the old formula showed as 3,340% is a small percent", () => {
  // spot = 150 raw USDC per raw SOL-unit scaled: 1e9 lamports -> 150e6 micro-USDC => spot 0.15
  const spot = 0.15;
  const amountOut = 15_000_000n;          // 15 USDC
  const amountIn = 110_000_000n;          // 0.11 SOL, a bit more than the 0.1 SOL at spot
  const pct = priceImpactPct(amountIn, amountOut, spot);
  assert.ok(pct > 9 && pct < 10, String(pct));
});

test("impact: USDC->SOL exact-out is no longer always '<0.01%'", () => {
  const spot = 1e9 / 150 / 1e6; // raw lamports per raw micro-USDC
  const amountOut = 1_000_000_000n;
  const amountIn = 190_000_000n; // pays 190 USDC where spot says 150
  const pct = priceImpactPct(amountIn, amountOut, spot);
  assert.ok(pct > 20 && pct < 22, String(pct));
});

test("impact: unknown inputs give 0, never NaN or negative", () => {
  assert.equal(priceImpactPct(0n, 5n, 1), 0);
  assert.equal(priceImpactPct(5n, 0n, 1), 0);
  assert.equal(priceImpactPct(5n, 5n, 0), 0);
  assert.equal(priceImpactPct(5n, 100n, 1), 0); // better than spot
});

test("impact text", () => {
  assert.equal(fmtImpact(0), "<0.01%");
  assert.equal(fmtImpact(0.0099), "<0.01%");
  assert.equal(fmtImpact(23.0769), "23.077%");
});

test("fee: full precision, trimmed, never 0 for a non-zero fee", () => {
  assert.equal(fmtFee("300", 9), "0.0000003");
  assert.equal(fmtFee("1", 9), "0.000000001");
  assert.equal(fmtFee("1500000", 6), "1.5");
  assert.equal(fmtFee("2000000", 6), "2");
  assert.equal(fmtFee("0", 9), "0");
  assert.equal(fmtFee(null, 9), "—");
  assert.equal(fmtFee("", 9), "—");
  assert.equal(fmtFee(12345n, 18), "0.000000000000012345");
});

test("input: digits and one dot, at most the token's decimals", () => {
  assert.equal(cleanAmountInput("", "1.5", 6), "1.5");
  assert.equal(cleanAmountInput("1.5", "1.5.", 6), "1.5");
  assert.equal(cleanAmountInput("", "1.2.3", 6), "");
  assert.equal(cleanAmountInput("1.123456", "1.1234567", 6), "1.123456");
  assert.equal(cleanAmountInput("1.12345", "1.123456", 6), "1.123456");
  assert.equal(cleanAmountInput("", "abc1,2", 6), ""); // a letter is refused, not dropped
  assert.equal(cleanAmountInput("5", "5.1", 0), "5");
  assert.equal(cleanAmountInput("", ".", 6), ".");
});

test("input: a comma is the decimal mark; grouping is never guessed; nothing is rewritten silently", () => {
  assert.equal(cleanAmountInput("", "0,5", 6), "0.5");
  assert.equal(cleanAmountInput("0", "0,", 6), "0.");
  assert.equal(cleanAmountInput("", "190,5", 6), "190.5");
  // A paste is never read as thousands grouping (a wrong guess is 1,000 times the amount): one comma is the
  // decimal mark; a dot with a comma, or several commas, is refused and the box keeps what it had.
  assert.equal(cleanAmountInput("", "0,500", 6), "0.500");
  assert.equal(cleanAmountInput("", "12,345", 6), "12.345");
  assert.equal(cleanAmountInput("", "1,000", 6), "1.000");
  assert.equal(cleanAmountInput("7", "0.500,5", 6), "7");
  assert.equal(cleanAmountInput("7", "1,000.5", 6), "7");
  assert.equal(cleanAmountInput("7", "1.000,50", 6), "7");
  assert.equal(cleanAmountInput("7", "1,000,000", 6), "7");
  assert.equal(cleanAmountInput("", " 1 000 ", 6), "1000");
  assert.equal(cleanAmountInput("0.5", "0.5,", 6), "0.5"); // a comma after a dot: refused
  assert.equal(cleanAmountInput("0.5", "0.5,5", 6), "0.5");
  assert.equal(cleanAmountInput("1,5", "1,5,5", 6), "1,5");
  assert.equal(cleanAmountInput("5", "-5", 6), "5");        // a minus sign: refused, not dropped
  assert.equal(cleanAmountInput("1", "1e3", 6), "1");
  assert.equal(cleanAmountInput("", "0,1234567", 6), "");   // more decimals than the token has
  assert.equal(cleanAmountInput("", "0,5", 0), "");
});

test("labels: empty, invalid, loading, failed, timeout, nofill, ready", () => {
  const base = { typed: "1", dec: 6, fetchState: "idle", hasQuote: false, tiersLoaded: false };
  assert.equal(quoteView({ ...base, typed: "" }).cta, "Enter an amount");
  for (const t of ["0", ".", "0.0", "1.2.3"]) assert.equal(quoteView({ ...base, typed: t }).kind, "invalid", t);
  assert.equal(quoteView({ ...base, typed: "0.0000001" }).kind, "invalid"); // under one base unit of a 6-decimal token
  assert.equal(quoteView({ ...base, fetchState: "loading" }).cta, "Fetching quote…");
  assert.equal(quoteView(base).cta, "Fetching quote…");
  const f = quoteView({ ...base, fetchState: "failed" });
  assert.equal(f.kind, "failed"); assert.equal(f.retry, true);
  const to = quoteView({ ...base, fetchState: "timeout" });
  assert.equal(to.kind, "timeout"); assert.equal(to.retry, true);
  const n = quoteView({ ...base, fetchState: "ok", tiersLoaded: true, mode: "exactOut", symOut: "SOL" });
  assert.equal(n.kind, "nofill"); assert.equal(n.note, "No pool holds that much SOL."); assert.equal(n.retry, false);
  assert.match(quoteView({ ...base, fetchState: "ok", tiersLoaded: true, tierChoice: "0.05%" }).note, /0\.05%/);
  assert.equal(quoteView({ ...base, fetchState: "ok", tiersLoaded: true, tierChoice: "0.05%" }).cta, "This pool can't fill this");
  assert.equal(n.cta, "No pool can fill this");
  assert.equal(quoteView({ ...base, fetchState: "ok", tiersLoaded: true, hasQuote: true }).kind, "ready");
});

test("labels: a quote on screen waits for the read of the new amount; a zero output is too small", () => {
  const base = { typed: "1", dec: 6, hasQuote: true, tiersLoaded: true };
  for (const fetchState of ["idle", "loading"]) {
    const v = quoteView({ ...base, fetchState });
    assert.equal(v.kind, "loading"); assert.equal(v.cta, "Fetching quote…");
  }
  assert.equal(quoteView({ ...base, fetchState: "ok" }).kind, "ready");
  const z = quoteView({ ...base, fetchState: "ok", zeroOut: true });
  assert.equal(z.kind, "toosmall"); assert.equal(z.cta, "Amount too small");
});

test("loss: the larger of the dollar gap and the price impact; levels at 5 and 15", () => {
  // 1 ETH: pay $2,282, receive $1,162 -> 49% gap, $1,120 less
  const eth = tradeLoss({ payUsd: 2282, receiveUsd: 1162, impactPct: 8.9 });
  assert.equal(Math.round(eth.pct), 49); assert.equal(eth.level, "confirm"); assert.equal(Math.round(eth.usdLoss), 1120);
  assert.equal(lossSentence(eth), "You get about $1,120 less than you pay");
  // no dollar values: the impact alone
  const imp = tradeLoss({ payUsd: null, receiveUsd: null, impactPct: 11.3 });
  assert.equal(imp.pct, 11.3); assert.equal(imp.level, "warn"); assert.equal(imp.usdLoss, null);
  assert.equal(lossSentence(imp), "You get about 11% less than the pool's current price");
  // the impact is the larger: no dollar sentence
  assert.equal(tradeLoss({ payUsd: 100, receiveUsd: 99, impactPct: 30 }).usdLoss, null);
  assert.equal(tradeLoss({ payUsd: 100, receiveUsd: 99.97, impactPct: 0.1 }).level, "none");
  assert.equal(tradeLoss({ payUsd: 100, receiveUsd: 95, impactPct: 0 }).level, "warn");
  assert.equal(tradeLoss({ payUsd: 100, receiveUsd: 85, impactPct: 0 }).level, "confirm");
  assert.equal(tradeLoss({ payUsd: 100, receiveUsd: 110, impactPct: 0 }).pct, 0); // receiving more is not a loss
  assert.equal(tradeLoss({ payUsd: 0, receiveUsd: 0, impactPct: NaN }).level, "none");
  assert.equal(tradeLoss({ payUsd: 100, receiveUsd: 0.001, impactPct: 0 }).pct <= 100, true);
  assert.equal(fmtLossPct(49.4), "49"); assert.equal(fmtLossPct(8.94), "8.9"); assert.equal(fmtLossPct(0.03), "0.03");
});

test("activeTierPool: a best tier the book does not have is unknown, never the first tier's pool; with no book of open pools the first tier is the fallback as before", () => {
  const tiers = [{ tier: "0.30%", id: "cfg" }, { tier: "0.05%", id: "open" }];
  assert.deepEqual(activeTierPool(tiers, "0.05%", true), { pool: tiers[1], unknown: false });
  assert.deepEqual(activeTierPool(tiers, "1.00%", true), { pool: undefined, unknown: true }); // /api/tiers named a pool the browser's book has not got yet
  assert.deepEqual(activeTierPool(tiers, null, true), { pool: tiers[0], unknown: false }); // no quote yet: nothing to match
  assert.deepEqual(activeTierPool(tiers, "1.00%", false), { pool: tiers[0], unknown: false }); // switch off: exactly as before
  assert.deepEqual(activeTierPool(undefined, "0.30%", true), { pool: undefined, unknown: true });
  assert.deepEqual(activeTierPool(undefined, null, true), { pool: undefined, unknown: false });
});

test("pickedTierGone: a hand-picked tier whose pool left the market's tiers goes back to Auto; Auto, a tier still there, no market and the switch off never do", () => {
  const tiers = [{ tier: "0.30%" }, { tier: "0.05%" }];
  assert.equal(pickedTierGone("1.00%", tiers, true), true);
  assert.equal(pickedTierGone("0.05%", tiers, true), false);
  assert.equal(pickedTierGone("auto", tiers, true), false);
  assert.equal(pickedTierGone("1.00%", undefined, true), false); // no market: the card's own market fallback handles it
  assert.equal(pickedTierGone("1.00%", tiers, false), false); // switch off: as before
  assert.equal(TIER_LEFT_TEXT, "That pool left the list. Showing the best pool.");
});
