import { test } from "node:test";
import assert from "node:assert/strict";
import { clmmPoolsView } from "./clmmView.mjs";
import { decodePool } from "../../../sdk/clmm-quote.mjs";

// The same bytes scripts/solana-stub.mjs builds for a CLMM pool (lib/clmm-quote.ts decodePool layout).
function poolBytes({ feePips = 3000, tickSpacing = 64, tick = -1234, sqrtPrice = 2n ** 64n, liquidity = 10n ** 12n } = {}) {
  const b = Buffer.alloc(378);
  b[0] = 1; b[1] = 255;
  b.writeUInt32LE(feePips, 130); b.writeUInt16LE(tickSpacing, 134); b.writeInt32LE(tick, 136);
  const u128 = (off, v) => { b.writeBigUInt64LE(v & 0xffff_ffff_ffff_ffffn, off); b.writeBigUInt64LE(v >> 64n, off + 8); };
  u128(140, sqrtPrice); u128(156, liquidity); u128(172, 7n); u128(188, 2n ** 100n); u128(204, liquidity);
  return new Uint8Array(b);
}
const tokenBytes = (amount, len = 165) => {
  const b = Buffer.alloc(len);
  if (len >= 72) b.writeBigUInt64LE(amount, 64);
  return new Uint8Array(b);
};
const POOL = { pool: "P", vault0: "V0", vault1: "V1" };

test("a pool and its vaults become decimal strings", () => {
  const accounts = new Map([["P", poolBytes()], ["V0", tokenBytes(1_500_000n)], ["V1", tokenBytes(2n ** 63n)]]);
  const [v] = clmmPoolsView([POOL], accounts, decodePool);
  assert.deepEqual(v, {
    pool: "P",
    state: {
      isInitialized: true, bump: 255, feePips: 3000, tickSpacing: 64, currentTick: -1234,
      sqrtPrice: (2n ** 64n).toString(), liquidity: (10n ** 12n).toString(), positionLiquidity: (10n ** 12n).toString(), feeGrowthGlobal0: "7", feeGrowthGlobal1: (2n ** 100n).toString(),
    },
    vault0: "1500000", vault1: (2n ** 63n).toString(),
  });
  assert.doesNotThrow(() => JSON.stringify(v)); // no bigint left in the answer
});

test("a missing pool account is state null; its vaults still answer", () => {
  const accounts = new Map([["P", null], ["V0", tokenBytes(5n)], ["V1", tokenBytes(6n)]]);
  const [v] = clmmPoolsView([POOL], accounts, decodePool);
  assert.equal(v.state, null);
  assert.equal(v.vault0, "5");
  assert.equal(v.vault1, "6");
});

test("a pool account that will not decode is state null", () => {
  const accounts = new Map([["P", new Uint8Array(10)], ["V0", tokenBytes(5n)], ["V1", tokenBytes(6n)]]);
  assert.equal(clmmPoolsView([POOL], accounts, decodePool)[0].state, null);
});

test("a short or missing vault is null, never zero", () => {
  const accounts = new Map([["P", poolBytes()], ["V0", tokenBytes(5n, 100)]]);
  const [v] = clmmPoolsView([POOL], accounts, decodePool);
  assert.equal(v.vault0, null);
  assert.equal(v.vault1, null);
});

test("one entry per pool, in config order", () => {
  const out = clmmPoolsView([POOL, { pool: "Q", vault0: "W0", vault1: "W1" }], new Map(), decodePool);
  assert.deepEqual(out.map((o) => o.pool), ["P", "Q"]);
});

// A fake tick-array decoder: the "bytes" are JSON of { start, ticks: { index: [gross, out0, out1] } } over 88 slots.
const arrayBytes = (start, set) => new TextEncoder().encode(JSON.stringify({ start, set }));
const fakeDecodeTickArray = (bytes, spacing = 64) => {
  const { start, set } = JSON.parse(new TextDecoder().decode(bytes));
  const ticks = Array.from({ length: 88 }, (_, i) => {
    const v = set[String(start + i * spacing)];
    return v ? { liquidityGross: BigInt(v[0]), feeGrowthOutside0: BigInt(v[1]), feeGrowthOutside1: BigInt(v[2]) } : { liquidityGross: 0n, feeGrowthOutside0: 0n, feeGrowthOutside1: 0n };
  });
  return { startTickIndex: start, ticks };
};

test("the pool's tick arrays travel with it: only the initialized ticks, as decimal strings", () => {
  const cfg = { ...POOL, tickSpacing: 64, tickArrays: { "-5632": "TA", "0": "TB", "5632": "TC" } };
  const accounts = new Map([
    ["P", poolBytes()], ["V0", tokenBytes(1n)], ["V1", tokenBytes(2n)],
    ["TA", arrayBytes(-5632, { "-64": [5, (2n ** 100n).toString(), 7], "-128": [0, 9, 9] })], ["TB", null], ["TC", new Uint8Array([1])],
  ]);
  const [v] = clmmPoolsView([cfg], accounts, decodePool, fakeDecodeTickArray);
  assert.deepEqual(v.tickArrays, [{ start: -5632, ticks: [{ tick: -64, feeGrowthOutside0: (2n ** 100n).toString(), feeGrowthOutside1: "7" }] }]);
  assert.doesNotThrow(() => JSON.stringify(v));
  // a pool without tick arrays in its config, or no decoder, leaves the field out
  assert.equal(clmmPoolsView([POOL], accounts, decodePool, fakeDecodeTickArray)[0].tickArrays, undefined);
  assert.equal(clmmPoolsView([cfg], accounts, decodePool)[0].tickArrays, undefined);
});
