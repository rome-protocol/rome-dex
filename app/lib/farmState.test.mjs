import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeFarm, FARM_LEN } from "./farmState.mjs";

function farmBytes() {
  const b = Buffer.alloc(202);
  b[0] = 1;
  b.writeBigUInt64LE(1_234_567n, 162);
  b.writeBigInt64LE(-5n, 170);
  b.writeBigUInt64LE(0x1122334455667788n, 178);
  b.writeBigUInt64LE(0x99n, 186);
  b.writeBigUInt64LE(42_000_000n, 194);
  return new Uint8Array(b);
}

test("the farm fields are read at their offsets", () => {
  assert.equal(FARM_LEN, 202);
  assert.deepEqual(decodeFarm(farmBytes()), {
    rewardPerSecond: 1_234_567n,
    lastUpdateTs: -5n,
    accRewardPerShare: (0x99n << 64n) | 0x1122334455667788n,
    totalStaked: 42_000_000n,
  });
});

test("missing or short data is null", () => {
  assert.equal(decodeFarm(null), null);
  assert.equal(decodeFarm(undefined), null);
  assert.equal(decodeFarm(farmBytes().subarray(0, 201)), null);
});
