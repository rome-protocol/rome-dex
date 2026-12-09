import test from "node:test";
import assert from "node:assert/strict";
import { relTime, fmtToken, describeAction, actionLegs, pairSymbols, shownActions, tvlSeries, tvlChart, dayLabel, noTradesYet, laneMark, actionHref } from "./analyticsView.mjs";

test("relative time", () => {
  assert.equal(relTime(100, 130), "just now");
  assert.equal(relTime(0, 180), "3 min ago");
  assert.equal(relTime(0, 7300), "2 h ago");
  assert.equal(relTime(0, 5 * 86_400 + 5), "5 d ago");
  assert.equal(relTime(200, 100), "just now");
});

test("token amounts keep 4 significant digits", () => {
  assert.equal(fmtToken(10), "10");
  assert.equal(fmtToken(0.054321), "0.05432");
  assert.equal(fmtToken(1234.567), "1,235");
  assert.equal(fmtToken(null), "—");
  assert.equal(fmtToken(1e-9), "0.000000001"); // dust does not round to zero
});

test("what moved", () => {
  const a = { amountA: 10, symbolA: "USDC", amountB: 0.054, symbolB: "SOL" };
  assert.equal(describeAction({ ...a, kind: "swap" }), "10 USDC → 0.054 SOL");
  assert.equal(describeAction({ ...a, kind: "add_liquidity" }), "added 10 USDC + 0.054 SOL");
  assert.equal(describeAction({ ...a, kind: "remove_liquidity" }), "removed 10 USDC + 0.054 SOL");
  assert.equal(describeAction({ ...a, kind: "create_pool" }), null);
});

test("only successful swaps, adds and removes are shown", () => {
  const r = [{ kind: "swap", status: "success" }, { kind: "swap", status: "failed" }, { kind: "create_pool", status: "success" }, { kind: "add_liquidity", status: "success" }];
  assert.equal(shownActions(r).length, 2);
});

test("TVL series starts at the first known day", () => {
  assert.deepEqual(tvlSeries([null, null, 5, 6]), { start: 2, values: [5, 6] });
  assert.equal(tvlSeries([null, null]), null);
  assert.equal(tvlSeries([null, null, null, 7]), null); // one day is a dot, not a chart
});

test("TVL chart ends on the headline, and an unreadable pool gives no live figure and no drop to zero", () => {
  const ok = tvlChart({ pools: [{ tvlUsd: 9 }], totals: { tvlUsd: 9 }, dailyTvlUsd: [null, 5, 6] });
  assert.equal(ok.live, 9);
  assert.deepEqual(ok.values, [5, 9]);
  const bad = tvlChart({ pools: [{ tvlUsd: null }], totals: { tvlUsd: 0 }, dailyTvlUsd: [null, 5, 6] });
  assert.equal(bad.live, null);
  assert.equal(bad.values.at(-1), 6);
  assert.deepEqual(tvlChart({ pools: [], totals: { tvlUsd: 0 }, dailyTvlUsd: [null, null, 7] }).values, []);
});

test("day labels are UTC days ending today", () => {
  const now = Date.UTC(2026, 9, 25, 15) / 1000;
  assert.equal(dayLabel(now, 29), "Oct 25");
  assert.equal(dayLabel(now, 0), "Sep 26");
});

test("actionLegs gives each amount with its symbol, so the page can put a token mark beside it", () => {
  const a = { amountA: 10, symbolA: "USDC", amountB: 0.054, symbolB: "SOL" };
  assert.deepEqual(actionLegs({ ...a, kind: "swap" }), { lead: "", sep: "→", legs: [{ text: "10", symbol: "USDC" }, { text: "0.054", symbol: "SOL" }] });
  assert.equal(actionLegs({ ...a, kind: "add_liquidity" }).lead, "added");
  assert.equal(actionLegs({ ...a, kind: "remove_liquidity" }).sep, "+");
  assert.equal(actionLegs({ ...a, kind: "create_pool" }), null);
});

test("pairSymbols splits the pair text into its two symbols", () => {
  assert.deepEqual(pairSymbols("USDC / SOL"), ["USDC", "SOL"]);
  assert.equal(pairSymbols("USDC"), null);
  assert.equal(pairSymbols(undefined), null);
});

test("no trades yet", () => {
  assert.equal(noTradesYet(null), true);
  assert.equal(noTradesYet({ totals: { swapCount: 0 }, recent: [] }), true);
  assert.equal(noTradesYet({ totals: { swapCount: 2 }, recent: [] }), false);
});

test("the headline is the simple pools' TVL plus the concentrated pools'; the chart ends on it only when its history counts the concentrated pools too (allPools)", () => {
  const simple = { pools: [{ tvlUsd: 9 }], totals: { tvlUsd: 9, concentratedTvlUsd: 3 }, dailyTvlUsd: [null, 5, 6] };
  const before = tvlChart(simple);
  assert.deepEqual([before.headline, before.live, before.values], [12, 9, [5, 9]]); // the chart is simple pools: it ends on the simple figure
  const all = tvlChart({ ...simple, allPools: true });
  assert.deepEqual([all.headline, all.live, all.values], [12, 12, [5, 12]]);
});

test("a concentrated pool with no TVL (an unpriced token) does not blank the headline; a simple pool with none still does", () => {
  const clmm = { pools: [{ tvlUsd: 9, kind: "simple" }, { tvlUsd: null, kind: "clmm" }], totals: { tvlUsd: 9, concentratedTvlUsd: 0 }, dailyTvlUsd: [null, 5, 6], allPools: true };
  assert.equal(tvlChart(clmm).headline, 9);
  const bad = tvlChart({ ...clmm, pools: [{ tvlUsd: null, kind: "simple" }] });
  assert.deepEqual([bad.headline, bad.live], [null, null]);
});

test("laneMark names the wallet type of an action: EVM or Solana, with the lane's colour class", () => {
  assert.deepEqual(laneMark("evm"), { label: "EVM", cls: "evm" });
  assert.deepEqual(laneMark("solana"), { label: "Solana", cls: "sol" });
  assert.equal(laneMark("other"), null);
  assert.equal(laneMark(undefined), null);
});

test("actionHref: the page an activity row's pool links to (a concentrated or open pool names its own), else the pool page by id", () => {
  assert.equal(actionHref({ poolId: 30 }), "/pools/30");
  assert.equal(actionHref({ poolId: -5, href: "/clmm?pool=X" }), "/clmm?pool=X");
  assert.equal(actionHref({ poolId: -5, href: "https://evil.example/x" }), "/pools/-5"); // only a path of this site
  assert.equal(actionHref({ poolId: -5, href: "//evil.example" }), "/pools/-5");
});
