import { test } from "node:test";
import assert from "node:assert/strict";
import { decideFreshQuote, minReceivedOf, maxSoldOf, PRICE_MOVED_TEXT, slippageBpsFromText, slippagePct } from "./quoteGuard.mjs";

test("slippage bounds: 0.5% either way, rounded down", () => {
  assert.equal(minReceivedOf("1000000"), 995_000n);
  assert.equal(maxSoldOf("1000000"), 1_005_000n);
  assert.equal(minReceivedOf("1"), 0n);
});

test("slippage is a setting: 1% and 0.1% bounds, the same rule for the screen and the send", () => {
  assert.equal(minReceivedOf("1000000", 100), 990_000n);
  assert.equal(maxSoldOf("1000000", 10), 1_001_000n);
  const shown = { amountIn: "10000000", amountOut: "1000000" };
  // 0.3% down is inside 1% but outside 0.1%
  const fresh = { amountIn: "10000000", amountOut: "997000" };
  assert.equal(decideFreshQuote({ mode: "exactIn", shown, fresh, bps: 100 }).kind, "ok");
  assert.equal(decideFreshQuote({ mode: "exactIn", shown, fresh, bps: 10 }).kind, "moved");
  assert.equal(decideFreshQuote({ mode: "exactOut", shown: { amountIn: "1000000", amountOut: "9" }, fresh: { amountIn: "1009000", amountOut: "9" }, bps: 100 }).kind, "ok");
});

test("custom slippage text: a percentage from 0.01 to 50, comma or dot; anything else is null", () => {
  assert.equal(slippageBpsFromText("0.3"), 30);
  assert.equal(slippageBpsFromText("1,5"), 150);
  assert.equal(slippageBpsFromText("50"), 5000);
  assert.equal(slippageBpsFromText("50.01"), null);
  assert.equal(slippageBpsFromText("0"), null);
  assert.equal(slippageBpsFromText(""), null);
  assert.equal(slippageBpsFromText("abc"), null);
  assert.equal(slippagePct(50), "0.5");
  assert.equal(slippagePct(100), "1");
  assert.equal(slippagePct(225), "2.25");
});

test("exact-in: a fresh output at or above the shown minimum sends with the tighter of shown and fresh minimum", () => {
  const shown = { amountIn: "10000000", amountOut: "1000000" };
  const same = decideFreshQuote({ mode: "exactIn", shown, fresh: { amountIn: "10000000", amountOut: "1000000" } });
  assert.deepEqual(same, { kind: "ok", fresh: { amountIn: "10000000", amountOut: "1000000" }, minOut: 995_000n });
  const better = decideFreshQuote({ mode: "exactIn", shown, fresh: { amountIn: "10000000", amountOut: "1100000" } });
  assert.equal(better.kind, "ok");
  assert.equal(better.minOut, 1_094_500n);
  const edge = decideFreshQuote({ mode: "exactIn", shown, fresh: { amountIn: "10000000", amountOut: "995000" } });
  assert.equal(edge.kind, "ok"); // exactly the shown minimum is not below it
  assert.equal(edge.minOut, 995_000n); // never the looser 0.995 x 995,000 = 990,025
});

test("exact-in: a fresh output below the shown minimum is 'moved'", () => {
  const shown = { amountIn: "10000000", amountOut: "1000000" };
  const r = decideFreshQuote({ mode: "exactIn", shown, fresh: { amountIn: "10000000", amountOut: "994999" } });
  assert.equal(r.kind, "moved");
  assert.deepEqual(r.fresh, { amountIn: "10000000", amountOut: "994999" });
  assert.equal(PRICE_MOVED_TEXT, "The price moved. Review the new quote.");
});

test("exact-out: a fresh input at or below the shown maximum sends with the tighter of shown and fresh maximum", () => {
  const shown = { amountIn: "1000000", amountOut: "90000" };
  const ok = decideFreshQuote({ mode: "exactOut", shown, fresh: { amountIn: "1004000", amountOut: "90000" } });
  assert.equal(ok.kind, "ok");
  assert.equal(ok.maxIn, 1_005_000n); // the shown maximum, not the looser 1.005 x 1,004,000
  const edge = decideFreshQuote({ mode: "exactOut", shown, fresh: { amountIn: "1005000", amountOut: "90000" } });
  assert.equal(edge.kind, "ok");
  assert.equal(edge.maxIn, 1_005_000n);
  const better = decideFreshQuote({ mode: "exactOut", shown, fresh: { amountIn: "900000", amountOut: "90000" } });
  assert.equal(better.maxIn, 904_500n); // a better price tightens the maximum
});

test("exact-out: a fresh input above the shown maximum is 'moved'", () => {
  const shown = { amountIn: "1000000", amountOut: "90000" };
  assert.equal(decideFreshQuote({ mode: "exactOut", shown, fresh: { amountIn: "1005001", amountOut: "90000" } }).kind, "moved");
});

test("no fresh quote (failed read, empty row) is 'stale': nothing is sent", () => {
  const shown = { amountIn: "1", amountOut: "1" };
  assert.equal(decideFreshQuote({ mode: "exactIn", shown, fresh: null }).kind, "stale");
  assert.equal(decideFreshQuote({ mode: "exactIn", shown, fresh: { amountIn: null, amountOut: "5" } }).kind, "stale");
});
