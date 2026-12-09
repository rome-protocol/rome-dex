import { test } from "node:test";
import assert from "node:assert/strict";
import { createOwnerRead } from "./ownerRead.mjs";

const ON = { ROME_DEX_FEATURES: '{"orders":"on"}' };
const mk = (o = {}) => createOwnerRead({ feature: "orders", env: () => ON, settings: { ttlMs: 10_000, maxEntries: 100, perMinute: 3 }, ...o });

test("gate: a feature that is off is a 404, and unset or broken settings are off", () => {
  for (const env of [{ ROME_DEX_FEATURES: '{"orders":"off"}' }, {}, { ROME_DEX_FEATURES: "{nope" }, { ROME_DEX_FEATURES: '{"clmm":"on"}' }]) {
    assert.deepEqual(mk({ env: () => env }).gate("1.2.3.4"), { status: 404, error: "Not found" });
  }
});

test("gate: the switch is read on every call, so turning it on takes effect at once", () => {
  let env = {};
  const o = mk({ env: () => env });
  assert.equal(o.gate("c")?.status, 404);
  env = ON;
  assert.equal(o.gate("c"), null);
});

test("gate: a wallet-list rollout serves", () => {
  const o = mk({ env: () => ({ ROME_DEX_FEATURES: '{"orders":["7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"]}' }) });
  assert.equal(o.gate("c"), null);
});

test("gate: a client over its limit gets 429, another client does not, and a 404 does not use up the budget", () => {
  let env = {};
  const o = mk({ env: () => env });
  for (let i = 0; i < 10; i++) assert.equal(o.gate("a")?.status, 404);
  env = ON;
  for (let i = 0; i < 3; i++) assert.equal(o.gate("a"), null);
  assert.deepEqual(o.gate("a"), { status: 429, error: "Too many requests" });
  assert.equal(o.gate("b"), null);
});

test("read: the same key inside the TTL is one load; after it, a new load", async () => {
  let t = 0, loads = 0;
  const o = mk({ now: () => t });
  const load = async () => ++loads;
  assert.equal(await o.read("k", load), 1);
  t += 9_999;
  assert.equal(await o.read("k", load), 1);
  t += 1;
  assert.equal(await o.read("k", load), 2);
});

test("read: callers that arrive during one load share it, and another key is its own load", async () => {
  let loads = 0, release;
  const gate = new Promise((r) => { release = r; });
  const o = mk();
  const load = async () => { loads++; await gate; return "x"; };
  const a = [o.read("k", load), o.read("k", load), o.read("k", load)];
  const b = o.read("other", load);
  assert.equal(loads, 2);
  release();
  assert.deepEqual(await Promise.all([...a, b]), ["x", "x", "x", "x"]);
});

test("read: a failed load is not kept, and an old copy is never served after its TTL", async () => {
  let t = 0, n = 0;
  const o = mk({ now: () => t });
  await o.read("k", async () => "good");
  t += 10_000;
  await assert.rejects(o.read("k", async () => { n++; throw new Error("down"); }), /down/);
  await assert.rejects(o.read("k", async () => { n++; throw new Error("down"); }), /down/);
  assert.equal(n, 2);
});

test("read: the cache holds at most maxEntries keys", async () => {
  let loads = 0;
  const o = mk({ settings: { ttlMs: 10_000, maxEntries: 2, perMinute: 3 } });
  for (const k of ["a", "b", "c"]) await o.read(k, async () => ++loads);
  assert.equal(loads, 3);
  await o.read("c", async () => ++loads);
  await o.read("b", async () => ++loads);
  assert.equal(loads, 3, "b and c are kept");
  await o.read("a", async () => ++loads);
  assert.equal(loads, 4, "a was dropped");
});
