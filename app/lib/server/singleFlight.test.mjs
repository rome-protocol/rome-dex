import { test } from "node:test";
import assert from "node:assert/strict";
import { createSingleFlight } from "./singleFlight.mjs";

test("callers that arrive during a load share it: one load, one answer", async () => {
  const flight = createSingleFlight();
  let loads = 0, release;
  const gate = new Promise((r) => { release = r; });
  const load = async () => { loads += 1; await gate; return "v"; };
  const calls = [flight("k", load), flight("k", load), flight("k", load)];
  assert.equal(loads, 1);
  release();
  assert.deepEqual(await Promise.all(calls), ["v", "v", "v"]);
  assert.equal(loads, 1);
});

test("nothing is kept: a call after the load finished loads again", async () => {
  const flight = createSingleFlight();
  let loads = 0;
  assert.equal(await flight("k", async () => ++loads), 1);
  assert.equal(await flight("k", async () => ++loads), 2);
});

test("keys are kept apart", async () => {
  const flight = createSingleFlight();
  let release;
  const gate = new Promise((r) => { release = r; });
  const a = flight("a", async () => { await gate; return "A"; });
  const b = flight("b", async () => "B");
  assert.equal(await b, "B");
  release();
  assert.equal(await a, "A");
});

test("an error is not kept: every waiter gets it and the key is free again", async () => {
  const flight = createSingleFlight();
  let loads = 0, fail;
  const gate = new Promise((_, rej) => { fail = rej; });
  const bad = async () => { loads += 1; await gate; };
  const calls = [flight("k", bad), flight("k", bad)];
  fail(new Error("down"));
  const r = await Promise.allSettled(calls);
  assert.deepEqual(r.map((x) => x.status), ["rejected", "rejected"]);
  assert.equal(r[0].reason.message, "down");
  assert.equal(loads, 1);
  assert.equal(await flight("k", async () => "back"), "back");
});

test("a load that throws before its first await still frees the key", async () => {
  const flight = createSingleFlight();
  await assert.rejects(flight("k", () => { throw new Error("sync"); }), /sync/);
  assert.equal(await flight("k", async () => "ok"), "ok");
});
