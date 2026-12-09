import test from "node:test";
import assert from "node:assert/strict";
import { routeKey, routeMayBeSent, routeLeftText } from "./reviewRoute.mjs";

const a = { pairId: "ZED-SOL", dir: "AtoB", tier: "0.30%", swapState: "SWAP1" };

test("routeKey: equal only when market, direction, tier and pool are all equal", () => {
  assert.equal(routeKey(a), routeKey({ ...a }));
  for (const [k, v] of [["pairId", "USDC-SOL"], ["dir", "BtoA"], ["tier", "0.05%"], ["swapState", "SWAP2"]]) assert.notEqual(routeKey(a), routeKey({ ...a, [k]: v }), k);
});

test("routeKey: a missing part is not another part", () => {
  assert.notEqual(routeKey({ ...a, tier: null }), routeKey({ ...a, tier: "" , swapState: "x" }));
  assert.equal(routeKey({ pairId: "p" }), "p|||");
});

test("routeMayBeSent: only when the build and the screen both still match the pin", () => {
  const pin = { key: routeKey(a), label: "ZED / SOL" };
  assert.equal(routeMayBeSent(pin, routeKey(a), routeKey(a)), true);
  assert.equal(routeMayBeSent(pin, routeKey(a), routeKey({ ...a, pairId: "USDC-SOL" })), false); // the screen moved to another market
  assert.equal(routeMayBeSent(pin, routeKey({ ...a, tier: "0.05%" }), routeKey(a)), false); // the send was built for another route
  assert.equal(routeMayBeSent(null, routeKey(a), routeKey(a)), false); // no review was opened
});

test("routeLeftText: terse, and says nothing was sent", () => {
  assert.equal(routeLeftText("ZED / SOL"), "ZED / SOL left the list. Nothing was sent.");
});
