import { test } from "node:test";
import assert from "node:assert/strict";
import { ownerFilters, mergePdas, poolOfOrder, ORDER_ACCOUNT_LEN } from "./orderDiscover.mjs";

test("owner filter: order-sized accounts whose owner field (offset 3) is the wallet", () => {
  const f = ownerFilters("WALLET");
  assert.deepEqual(f[0], { dataSize: ORDER_ACCOUNT_LEN });
  assert.deepEqual(f[1], { memcmp: { offset: 3, bytes: "WALLET" } });
  assert.equal(ORDER_ACCOUNT_LEN, 230);
});

test("lists merge without repeats", () => {
  assert.deepEqual(mergePdas(["a", "b"], ["b", "c"], []), ["a", "b", "c"]);
});

test("an order of another chain's pool has no pool here (never drawn with this chain's pair or decimals)", () => {
  const pools = [{ swapState: { toBase58: () => "POOL1" } }, { swapState: "POOL2" }];
  assert.equal(poolOfOrder("POOL1", pools), pools[0]);
  assert.equal(poolOfOrder("POOL2", pools), pools[1]);
  assert.equal(poolOfOrder("OTHERCHAIN", pools), undefined);
});
