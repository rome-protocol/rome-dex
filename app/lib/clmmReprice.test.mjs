import { test } from "node:test";
import assert from "node:assert/strict";
import { setPriceData, clmmCreateMode, depositSetPrice, emptyPoolOffMarket, emptyPoolTolBpsOf, DEFAULT_EMPTY_POOL_TOL_BPS } from "./clmmReprice.mjs";
import { decodePool } from "../../sdk/clmm-quote.mjs";

test("SetPrice data is tag 8 and the price as u128 little-endian (clmm/src/instruction/tests.rs set_price_roundtrip)", () => {
  assert.deepEqual([...setPriceData(1n << 64n)], [8, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
  const d = setPriceData(79226673515399013880257568879n);
  assert.equal(d.length, 17);
  assert.equal(d.readBigUInt64LE(1) | (d.readBigUInt64LE(9) << 64n), 79226673515399013880257568879n);
});

test("clmmCreateMode: a create reprices only an empty pool at another price", () => {
  const empty = { sqrtPrice: 5n, positionLiquidity: 0n };
  assert.equal(clmmCreateMode(null, 9n), "create");
  assert.equal(clmmCreateMode(empty, 9n), "reprice");
  assert.equal(clmmCreateMode(empty, 5n), "exists");
  assert.equal(clmmCreateMode({ sqrtPrice: 5n, positionLiquidity: 1n }, 9n), "exists");
});

test("emptyPoolOffMarket: an empty pool off the market by more than the tolerance blocks a deposit; a funded pool or an unknown market never does", () => {
  const empty = (price) => ({ price, positionLiquidity: 0n });
  assert.equal(emptyPoolOffMarket(empty(290), 145, 200), true, "twice the market");
  assert.equal(emptyPoolOffMarket(empty(72.5), 145, 200), true, "half the market");
  assert.equal(emptyPoolOffMarket(empty(147.5), 145, 200), false, "inside 200 bps");
  assert.equal(emptyPoolOffMarket(empty(148), 145, 200), true, "just outside 200 bps");
  assert.equal(emptyPoolOffMarket(empty(148), 145, 300), false, "the tolerance is the caller's");
  assert.equal(emptyPoolOffMarket({ price: 290, positionLiquidity: 1n }, 145, 200), false, "the price of a funded pool is the market's own");
  assert.equal(emptyPoolOffMarket(empty(290), null, 200), false, "no market price: nothing to compare with");
  assert.equal(emptyPoolOffMarket(empty(290), 0, 200), false);
});

test("emptyPoolTolBpsOf: the chain's clmm.emptyPoolTolBps, else the default", () => {
  assert.equal(DEFAULT_EMPTY_POOL_TOL_BPS, 200);
  assert.equal(emptyPoolTolBpsOf({ clmm: { emptyPoolTolBps: 50 } }), 50);
  assert.equal(emptyPoolTolBpsOf({ clmm: {} }), 200);
  assert.equal(emptyPoolTolBpsOf(undefined), 200);
});

test("decodePool reads the 378-byte layout: the fee growths and position_liquidity stay where they were and the tick-array bitmap is appended at 220", () => {
  const b = Buffer.alloc(378);
  b[0] = 1;
  const u128 = (off, v) => { b.writeBigUInt64LE(v & 0xffffffffffffffffn, off); b.writeBigUInt64LE(v >> 64n, off + 8); };
  u128(156, 11n); u128(172, 33n); u128(188, 44n); u128(204, 22n);
  b[220] = 0b0000_0101; b[377] = 0x80; // arrays 0 and 2, and the last bit of the 158-byte bitmap
  const p = decodePool(b);
  assert.deepEqual([p.liquidity, p.positionLiquidity, p.feeGrowthGlobal0, p.feeGrowthGlobal1], [11n, 22n, 33n, 44n]);
  assert.equal(p.tickArrayBitmap.length, 158);
  assert.deepEqual([p.tickArrayBitmap[0], p.tickArrayBitmap[157]], [0b0000_0101, 0x80]);
});

test("depositSetPrice: a deposit into a pool no position holds liquidity in re-asserts the price its preview used", () => {
  assert.equal(depositSetPrice({ sqrtPrice: 7n, positionLiquidity: 0n }), 7n);
  assert.equal(depositSetPrice({ sqrtPrice: 7n, positionLiquidity: 1n }), null);
});
