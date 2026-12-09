import test from "node:test";
import assert from "node:assert/strict";
import { gasLimitFromEstimate, GasEstimateError, isGasEstimateError, redactRpcUrls, MAX_GAS_LIMIT } from "./gasEstimate.mjs";

test("limit is the estimate times 1.3", () => {
  assert.equal(gasLimitFromEstimate({ result: "0x186a0" }), 130_000n); // 100000 * 1.3
});

test("an RPC error is an error to show, never a fallback limit", () => {
  assert.throws(() => gasLimitFromEstimate({ error: { message: "execution reverted: nope" } }), (e) => {
    assert.ok(isGasEstimateError(e));
    assert.ok(e instanceof GasEstimateError);
    assert.equal(e.detail, "execution reverted: nope");
    return true;
  });
});

test("no answer, a non-hex answer, or an empty estimate all throw", () => {
  for (const bad of [undefined, null, {}, { result: 5 }, { result: "abc" }, { result: "0x" }, { result: "0x0" }]) {
    assert.throws(() => gasLimitFromEstimate(bad), isGasEstimateError, JSON.stringify(bad));
  }
});

test("a huge estimate is refused, never clamped below the network's own estimate", () => {
  assert.throws(() => gasLimitFromEstimate({ result: "0x" + (10n ** 12n).toString(16) }), isGasEstimateError);
  // Just under the cap (after the x1.3 buffer) still passes, unchanged.
  assert.equal(gasLimitFromEstimate({ result: "0x" + (MAX_GAS_LIMIT / 2n).toString(16) }), (MAX_GAS_LIMIT / 2n) * 13n / 10n);
});

test("an RPC address or key in the network's error text never reaches detail", () => {
  const raw = "request to https://mainnet.helius-rpc.com/?api-key=SECRET123 failed; api-key=SECRET123 retry";
  for (const input of [{ error: { message: raw } }, raw]) {
    const e = new GasEstimateError(typeof input === "string" ? input : input.error.message);
    assert.ok(!e.detail.includes("SECRET123"), e.detail);
    assert.ok(!e.detail.includes("helius"), e.detail);
  }
  assert.throws(() => gasLimitFromEstimate({ error: { message: raw } }), (e) => !e.detail.includes("SECRET123"));
});

test("redactRpcUrls hides http, https, ws and wss addresses and any api key", () => {
  const raw = "a https://paid.example/?api-key=SECRET123 b wss://paid.example/ws?api-key=SECRET123 c http://10.0.0.1:8899 d apikey=SECRET123";
  const out = redactRpcUrls(raw);
  assert.ok(!out.includes("SECRET123"), out);
  assert.ok(!out.includes("paid.example"), out);
  assert.ok(!out.includes("10.0.0.1"), out);
  assert.equal(redactRpcUrls(undefined), "");
});
