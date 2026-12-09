import { test } from "node:test";
import assert from "node:assert/strict";
import { leadFacts } from "./leadFacts.mjs";

const ready = { settled: true, pools: [1], analytics: { totals: { volumeUsd24h: 1200 } }, tvl: 5_880_000, anyTvl: true, pairs: 3, clmm: false };

test("the swap facts are the Pools tiles' own figures: locked value and pair count come from the same totals", () => {
  const f = leadFacts(ready);
  assert.equal(f.tvl, 5_880_000);
  assert.equal(f.pairs, 3);
  assert.equal(f.volume, 1200);
});

test("nothing until pools, analytics and a priced total have all loaded", () => {
  assert.equal(leadFacts({ ...ready, pools: null }), null);
  assert.equal(leadFacts({ ...ready, analytics: null }), null);
  assert.equal(leadFacts({ ...ready, anyTvl: false }), null);
  // the concentrated pools' vaults are part of the locked value: wait for that read too, or the figure jumps
  assert.equal(leadFacts({ ...ready, settled: false }), null);
});

test("the traded figure says 'Simple pools only' once concentrated pools exist, and not before", () => {
  assert.equal(leadFacts({ ...ready, clmm: true }).volumeNote, "Simple pools only");
  assert.equal(leadFacts(ready).volumeNote, null);
});

test("pairs are counted in words: one pair, two pairs", () => {
  assert.equal(leadFacts({ ...ready, pairs: 1 }).pairsLabel, "pair");
  assert.equal(leadFacts({ ...ready, pairs: 3 }).pairsLabel, "pairs");
});

test("a total that leaves pools out carries the note; a complete one has none", () => {
  assert.equal(leadFacts(ready).unpricedNote, null);
  assert.equal(leadFacts({ ...ready, unknown: 0 }).unpricedNote, null);
  assert.equal(leadFacts({ ...ready, unknown: 1 }).unpricedNote, "1 pool without a price not counted");
  assert.equal(leadFacts({ ...ready, unknown: 2 }).unpricedNote, "2 pools without a price not counted");
});
