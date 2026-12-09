// An unlisted open pool is in no headline figure (Pools tiles, swap lead). Only configured pools and LISTED open pools count.
import { test } from "node:test";
import assert from "node:assert/strict";
import { simpleEntry, poolTotals } from "./poolsTable.mjs";
import { leadFacts } from "./leadFacts.mjs";

const pool = (over) => ({ poolId: 30, symbolA: "USDC", symbolB: "SOL", bps: 30, ...over });
const analytics = { totals: { volumeUsd24h: 100 } };

test("simpleEntry: a pool counts unless the server says it is not listed", () => {
  assert.equal(simpleEntry(pool(), 10, undefined).counted, true);
  assert.equal(simpleEntry(pool({ listed: true, source: "open" }), 10, undefined).counted, true);
  assert.equal(simpleEntry(pool({ listed: false, source: "open" }), 10, undefined).counted, false);
});

test("poolTotals: unlisted entries add nothing to the TVL, the pool count, the unpriced count or the pairs", () => {
  const listed = simpleEntry(pool({ poolId: 30 }), 1000, undefined);
  const openListed = simpleEntry(pool({ poolId: -7, symbolA: "FOO", symbolB: "BAR", listed: true, source: "open" }), 500, undefined);
  const unlisted = simpleEntry(pool({ poolId: -8, symbolA: "BAZ", symbolB: "QUX", listed: false, source: "open" }), 9_000_000, undefined);
  const unlistedUnpriced = simpleEntry(pool({ poolId: -9, symbolA: "AAA", symbolB: "BBB", listed: false, source: "open" }), null, undefined);
  const t = poolTotals([listed, openListed, unlisted, unlistedUnpriced]);
  assert.equal(t.tvl, 1500);
  assert.equal(t.count, 2);
  assert.equal(t.unknown, 0);
  assert.equal(t.pairs, 2);
  // and the same totals without the unlisted entries at all
  assert.deepEqual(t, poolTotals([listed, openListed]));
});

test("an entry that carries no flag (a concentrated pool, or any pool with the switch off) counts as before", () => {
  const t = poolTotals([{ tvl: 5, a: "A", b: "B" }, { tvl: null, a: "C", b: "D" }]);
  assert.deepEqual(t, { tvl: 5, anyTvl: true, unknown: 1, count: 2, pairs: 2, partial: false });
});

test("the swap lead's facts come from those totals, so an unlisted pool is not in them either", () => {
  const entries = [simpleEntry(pool(), 1000, undefined), simpleEntry(pool({ poolId: -8, symbolA: "BAZ", symbolB: "QUX", listed: false }), 9_000_000, undefined)];
  const totals = poolTotals(entries);
  const f = leadFacts({ settled: true, pools: [], analytics, ...totals, clmm: false });
  assert.equal(f.tvl, 1000);
  assert.equal(f.pairs, 1);
});

test("poolTotals: the headline sums priced values and is partial when any counted pool is partial; an unlisted partial pool changes nothing", () => {
  const full = { ...simpleEntry(pool({ poolId: 1 }), 1000, undefined), partial: false };
  const part = { ...simpleEntry(pool({ poolId: 2, symbolA: "FOO", symbolB: "BAR", listed: true, source: "open" }), 840, undefined), partial: true, unpriced: "BAR" };
  const hidden = { ...simpleEntry(pool({ poolId: -3, symbolA: "BAZ", symbolB: "QUX", listed: false, source: "open" }), 500, undefined), partial: true };
  assert.equal(poolTotals([full]).partial, false);
  const t = poolTotals([full, part, hidden]);
  assert.equal(t.tvl, 1840);
  assert.equal(t.partial, true);
  assert.equal(poolTotals([full, hidden]).partial, false);
  assert.equal(poolTotals([{ tvl: 5, a: "A", b: "B" }]).partial, false);
});

test("the swap lead says partial when the totals are", () => {
  const f = leadFacts({ settled: true, pools: [], analytics, tvl: 1840, anyTvl: true, unknown: 0, pairs: 2, clmm: false, partial: true });
  assert.equal(f.partial, true);
  assert.equal(leadFacts({ settled: true, pools: [], analytics, tvl: 1, anyTvl: true, unknown: 0, pairs: 1, clmm: false }).partial, false);
});
