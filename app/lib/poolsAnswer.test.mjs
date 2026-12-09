import test from "node:test";
import assert from "node:assert/strict";
import { interpretPoolsAnswer, nextPoolsState, poolsErrorText } from "./poolsAnswer.mjs";

const pools = [{ poolId: 1 }];

test("a clean 200 with ok:true is data", () => {
  assert.deepEqual(interpretPoolsAnswer(200, { ok: true, pools }), { ok: true, pools });
});

test("503 {ok:false,error} before first data is an error in our own words, never the server's", () => {
  assert.deepEqual(interpretPoolsAnswer(503, { ok: false, error: "warming up" }), { ok: false, error: "Pool data is not ready yet. Trying again shortly." });
  assert.deepEqual(interpretPoolsAnswer(500, { ok: false, error: "RPC failed" }), { ok: false, error: "Pool data is not available right now." });
});

test("500, an unparseable body, ok:false on a 200, or a missing list are all errors", () => {
  assert.equal(interpretPoolsAnswer(500, null).ok, false);
  assert.equal(interpretPoolsAnswer(503, null).ok, false);
  assert.equal(interpretPoolsAnswer(200, null).ok, false);
  assert.equal(interpretPoolsAnswer(200, { ok: false, error: "x" }).ok, false);
  assert.equal(interpretPoolsAnswer(200, { ok: true }).ok, false);
  assert.equal(interpretPoolsAnswer(500, { ok: true, pools }).ok, false);
});

test("an error clears on the next good answer, and keeps the last good pools meanwhile", () => {
  let s = { pools: null, error: null };
  s = nextPoolsState(s, interpretPoolsAnswer(503, { ok: false, error: "warming up" }));
  assert.deepEqual(s, { pools: null, error: "Pool data is not ready yet. Trying again shortly." });
  s = nextPoolsState(s, interpretPoolsAnswer(200, { ok: true, pools }));
  assert.deepEqual(s, { pools, error: null });
  s = nextPoolsState(s, interpretPoolsAnswer(500, { ok: false, error: "db down" }));
  assert.deepEqual(s, { pools, error: "Pool data is not available right now." });
  s = nextPoolsState(s, interpretPoolsAnswer(200, { ok: true, pools }));
  assert.equal(s.error, null);
});

test("an RPC address with a key in the server's error text never reaches the answer", () => {
  const a = interpretPoolsAnswer(500, { ok: false, error: "upstream failed: https://paid.example/?api-key=SECRET123" });
  assert.equal(a.ok, false);
  assert.ok(!a.error.includes("SECRET123"));
  assert.ok(!a.error.includes("paid.example"));
});

test("the pools error sentence is ours: one sentence, the list's age when a list is on screen", () => {
  assert.equal(poolsErrorText(false, "Pool data is not available right now."), "Pool data is not available right now.");
  assert.equal(poolsErrorText(false, "Could not reach the network. Trying again shortly."), "Could not reach the network. Trying again shortly.");
  assert.equal(poolsErrorText(true, "Pool data is not available right now."), "Pools may be out of date. Trying again shortly.");
  assert.equal(poolsErrorText(true, "Could not reach the network. Trying again shortly."), "Pools may be out of date. Could not reach the network. Trying again shortly.");
});
