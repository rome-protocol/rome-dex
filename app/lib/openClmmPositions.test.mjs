// Positions in any concentrated pool the wallet owns: which pools beyond the chain's configured ones get a section.
import { test } from "node:test";
import assert from "node:assert/strict";
import { extraPositionPools } from "./openClmmPositions.mjs";
import { clmmMyPoolOf } from "./openClmm.mjs";

const bookRow = (pool, over = {}) => ({
  kind: "clmm", source: "open", pool, swapState: pool, program: "CLMM", mintA: "m0", mintB: "m1", vaultA: "v0", vaultB: "v1", decimalsA: 6, decimalsB: 9, symbolA: "A", symbolB: "B",
  feePips: 3000, bps: 30, tier: "0.30%", listed: true, ...over,
});
const device = (pool) => ({ kind: "clmm", pool, program: "CLMM", mintA: "m0", mintB: "m1", symbolA: "A", symbolB: "B", decimalsA: 6, decimalsB: 9, vaultA: "v0", vaultB: "v1", feeBps: 30, tier: "0.30%", createdSig: "s", createdAt: 1 });

test("a discovered pool the book holds gets a section, as a concentrated MyPool of that pool", () => {
  const r = extraPositionPools({ configured: ["CFG"], discovered: ["P1", "CFG"], device: [], book: [bookRow("P1")] });
  assert.deepEqual(r.pools, [clmmMyPoolOf(bookRow("P1"))]);
  assert.deepEqual(r.missing, []);
});

test("a configured pool is never an extra; a pool seen twice is one section", () => {
  const r = extraPositionPools({ configured: ["CFG"], discovered: ["CFG", "P1", "P1"], device: [device("P1")], book: [bookRow("P1")] });
  assert.deepEqual(r.pools.map((p) => p.pool), ["P1"]);
});

test("a pool made or found on this device keeps its section even if the wallet's discovery missed it; the book's row wins when both name the pool", () => {
  const r = extraPositionPools({ configured: [], discovered: [], device: [device("D1")], book: [] });
  assert.deepEqual(r.pools.map((p) => p.pool), ["D1"]);
  const both = extraPositionPools({ configured: [], discovered: ["D1"], device: [device("D1")], book: [bookRow("D1", { symbolA: "NEW" })] });
  assert.equal(both.pools.length, 1);
  assert.equal(both.pools[0].symbolA, "NEW");
});

test("a discovered pool that neither the book nor the device knows is reported as missing (the book has not indexed it, or it is off the tier table)", () => {
  const r = extraPositionPools({ configured: [], discovered: ["X1"], device: [], book: [] });
  assert.deepEqual(r.pools, []);
  assert.deepEqual(r.missing, ["X1"]);
});

test("a book row whose tokens are not read yet (no decimals) cannot be shown: it is missing for now", () => {
  const r = extraPositionPools({ configured: [], discovered: ["P2"], device: [], book: [bookRow("P2", { decimalsA: null })] });
  assert.deepEqual(r.pools, []);
  assert.deepEqual(r.missing, ["P2"]);
});
