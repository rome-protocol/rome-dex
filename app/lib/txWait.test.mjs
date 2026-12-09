import test from "node:test";
import assert from "node:assert/strict";
import { makeError } from "ethers";
import {
  CONFIRM_TIMEOUT_MS, StillConfirmingError, TxFailedError, isStillConfirming, isFailedOnChain,
  sendAndConfirm, failedText, CONFIRMING_TEXT, SETUP_CONFIRMING_TEXT, markSetup,
} from "./txWait.mjs";

test("the confirm wait is 60 seconds", () => assert.equal(CONFIRM_TIMEOUT_MS, 60_000));

test("a CALL_EXCEPTION without a receipt (a failed call, nothing mined) is not an on-chain failure", () => {
  assert.equal(isFailedOnChain(Object.assign(new Error("x"), { code: "CALL_EXCEPTION" })), false);
});

// A fake chain RPC plus a fake clock: sleep() advances the clock, so a 60 s wait runs instantly.
const RPC = "https://chain.example/";
function harness(responses) {
  let t = 0;
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, method: body.method, params: body.params, at: t });
    const r = responses.length > 1 ? responses.shift() : responses[0];
    if (r instanceof Error) throw r;
    return r;
  };
  const sleeps = [];
  const sleep = async (ms) => { sleeps.push(ms); t += ms; };
  return { deps: { fetch, sleep, now: () => t }, calls, sleeps };
}
const rcpt = (status) => ({ ok: true, json: async () => ({ jsonrpc: "2.0", id: 1, result: { status } }) });
const none = { ok: true, json: async () => ({ jsonrpc: "2.0", id: 1, result: null }) };
const signerFor = (hash, provider) => ({
  sendUncheckedTransaction: async () => hash,
  provider: provider ?? { waitForTransaction: async () => { throw new Error("the wallet provider must not be asked"); } },
});

test("sendAndConfirm: returns the hash on the first non-null 0x1 receipt", async () => {
  const h = harness([rcpt("0x1")]);
  assert.equal(await sendAndConfirm(signerFor("0xgood"), { to: "0x1" }, RPC, 60_000, h.deps), "0xgood");
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, RPC);
  assert.equal(h.calls[0].method, "eth_getTransactionReceipt");
  assert.deepEqual(h.calls[0].params, ["0xgood"]);
  assert.deepEqual(h.sleeps, []);
});

test("sendAndConfirm: a 0x0 receipt is a failure, not still-confirming", async () => {
  const h = harness([rcpt("0x0")]);
  await assert.rejects(sendAndConfirm(signerFor("0xbad"), { to: "0x1" }, RPC, 60_000, h.deps), (e) => {
    assert.ok(isFailedOnChain(e));
    assert.ok(!isStillConfirming(e));
    assert.equal(e.txHash, "0xbad");
    return true;
  });
});

test("sendAndConfirm: a null receipt polls again, every 400 ms, until the receipt comes", async () => {
  const h = harness([none, none, rcpt("0x1")]);
  assert.equal(await sendAndConfirm(signerFor("0xh"), { to: "0x1" }, RPC, 60_000, h.deps), "0xh");
  assert.deepEqual(h.calls.map((c) => c.at), [0, 400, 800]);
  assert.deepEqual(h.sleeps, [400, 400]);
});

test("sendAndConfirm: a thrown fetch, a non-200, and a JSON-RPC error are retried, not thrown", async () => {
  const rpcErr = { ok: true, json: async () => ({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "boom" } }) };
  const h = harness([new Error("network down"), { ok: false, status: 502, json: async () => ({}) }, rpcErr, rcpt("0x1")]);
  assert.equal(await sendAndConfirm(signerFor("0xh"), { to: "0x1" }, RPC, 60_000, h.deps), "0xh");
  assert.equal(h.calls.length, 4);
});

test("sendAndConfirm: a body that is not JSON is retried too", async () => {
  const bad = { ok: true, json: async () => { throw new SyntaxError("Unexpected token"); } };
  const h = harness([bad, rcpt("0x1")]);
  assert.equal(await sendAndConfirm(signerFor("0xh"), { to: "0x1" }, RPC, 60_000, h.deps), "0xh");
});

test("sendAndConfirm: never seeing a receipt ends as still-confirming, with the hash, after the timeout", async () => {
  const h = harness([none]);
  await assert.rejects(sendAndConfirm(signerFor("0xlost"), { to: "0x1" }, RPC, 60_000, h.deps), (e) => {
    assert.ok(isStillConfirming(e));
    assert.equal(e.txHash, "0xlost");
    assert.ok(!isFailedOnChain(e));
    return true;
  });
  assert.equal(h.calls.at(-1).at, 60_000);
  assert.equal(h.calls.length, 60_000 / 400 + 1);
});

test("sendAndConfirm: a fetch that always fails still ends as still-confirming", async () => {
  const h = harness([new Error("down")]);
  await assert.rejects(sendAndConfirm(signerFor("0xlost"), { to: "0x1" }, RPC, 2_000, h.deps), (e) => isStillConfirming(e) && e.txHash === "0xlost");
});

test("sendAndConfirm: the wallet's provider is never asked for the receipt", async () => {
  let asked = 0;
  const provider = new Proxy({}, { get() { asked++; return async () => ({ status: 1 }); } });
  const h = harness([none, rcpt("0x1")]);
  await sendAndConfirm(signerFor("0xh", provider), { to: "0x1" }, RPC, 60_000, h.deps);
  assert.equal(asked, 0);
});

test("sendAndConfirm: a wallet that refuses sends nothing to wait on", async () => {
  const refused = Object.assign(new Error("User rejected"), { code: 4001 });
  const signer = { sendUncheckedTransaction: async () => { throw refused; } };
  const h = harness([rcpt("0x1")]);
  await assert.rejects(sendAndConfirm(signer, { to: "0x1" }, RPC, 60_000, h.deps), (e) => e === refused);
  assert.equal(h.calls.length, 0);
});

test("a setup step that is still confirming is marked, and says the action was not sent", () => {
  const e = new StillConfirmingError("0xsetup");
  assert.equal(e.setup, false);
  assert.equal(markSetup(e), e);
  assert.equal(e.setup, true);
  assert.ok(/not sent yet/i.test(SETUP_CONFIRMING_TEXT));
  assert.ok(!/fail/i.test(SETUP_CONFIRMING_TEXT));
  const other = new Error("x");
  assert.equal(markSetup(other), other);
  assert.equal(other.setup, undefined);
});

test("isStillConfirming needs a hash and matches by name", () => {
  assert.equal(isStillConfirming(new StillConfirmingError("0x1")), true);
  assert.equal(isStillConfirming({ name: "StillConfirmingError" }), false);
  assert.equal(isStillConfirming(new Error("x")), false);
  assert.equal(isStillConfirming(new TxFailedError("0x1")), false);
});

test("plain words: still confirming never says failed; failed says failed", () => {
  assert.ok(/still confirming/i.test(CONFIRMING_TEXT));
  assert.ok(!/fail/i.test(CONFIRMING_TEXT));
  assert.equal(failedText("transaction execution reverted"), "Failed on the network.");
  assert.equal(failedText("price moved past your slippage limit"), "Failed on the network. price moved past your slippage limit");
});

test("ethers' revert error (CALL_EXCEPTION with a receipt) is an on-chain failure", () => {
  const err = makeError("transaction execution reverted", "CALL_EXCEPTION", {
    action: "sendTransaction", data: null, reason: null, invocation: null, revert: null,
    transaction: { to: "0x1", from: "0x2", data: "" }, receipt: { status: 0 },
  });
  assert.ok(isFailedOnChain(err));
});

test("sendAndConfirm: a receipt with an unknown status is not a verdict; it polls on and ends as still-confirming", async () => {
  const h = harness([{ ok: true, json: async () => ({ jsonrpc: "2.0", id: 1, result: { status: null } }) }]);
  await assert.rejects(sendAndConfirm(signerFor("0xodd"), { to: "0x1" }, RPC, 2_000, h.deps), (e) => isStillConfirming(e) && e.txHash === "0xodd");
});

test("the setup text does not name the swap", () => {
  assert.ok(!/swap/i.test(SETUP_CONFIRMING_TEXT));
  assert.match(SETUP_CONFIRMING_TEXT, /not sent yet/);
});
