// create-clmm: concentrated pool creation has its own switch, default OFF. Simple creation stays under create-pool.
import test from "node:test";
import assert from "node:assert/strict";
import { createTypes, canCreate } from "./createTypes.mjs";
import { parseFeatures, serveFeatures, FEATURES } from "./features.mjs";

test("createTypes: the types a wallet may create; Concentrated only with create-clmm on", () => {
  assert.deepEqual(createTypes({ createPool: true, createClmm: true }), ["simple", "concentrated"]);
  assert.deepEqual(createTypes({ createPool: true, createClmm: false }), ["simple"]);
  assert.deepEqual(createTypes({ createPool: false, createClmm: true }), []); // create-clmm alone opens nothing: Create pool itself is off
  assert.deepEqual(createTypes({ createPool: false, createClmm: false }), []);
});

test("canCreate: no concentrated create path is reachable with create-clmm off", () => {
  assert.equal(canCreate("concentrated", { createPool: true, createClmm: false }), false);
  assert.equal(canCreate("simple", { createPool: true, createClmm: false }), true);
  assert.equal(canCreate("concentrated", { createPool: true, createClmm: true }), true);
  assert.equal(canCreate("concentrated", { createPool: false, createClmm: true }), false);
});

test("create-clmm is a feature of its own: unset means off, even with create-pool on", async () => {
  assert.ok(FEATURES.some((f) => f.name === "create-clmm"));
  const { states } = parseFeatures(JSON.stringify({ "create-pool": "on" }));
  assert.equal(states["create-pool"], "on");
  assert.equal(states["create-clmm"], "off");
  const served = await serveFeatures(states);
  assert.equal(served["create-clmm"], "off");
});

test("create-clmm can be a wallet list, like every switch", async () => {
  const w = "0x1111222233334444555566667777888899990000";
  const { states } = parseFeatures(JSON.stringify({ "create-clmm": [w] }));
  const served = await serveFeatures(states);
  assert.ok(Array.isArray(served["create-clmm"].wallets) && served["create-clmm"].wallets.length === 1);
});
