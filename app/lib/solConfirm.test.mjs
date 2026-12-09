// solConfirm.test.mjs — resend, poll and outcome for a Solana-wallet send, on a fake clock and a fake RPC.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideOutcome, waitForLanding, waitForLandingOrTellAt20s, sendMayHaveLanded, isTxExpired, TxExpiredError, EXPIRED_MESSAGE, POLL_MS, RESEND_MS, STILL_CONFIRMING_AFTER_MS, GIVE_UP_AFTER_MS } from "./solConfirm.mjs";
import { isStillConfirming } from "./txWait.mjs";

// A clock that only moves when the code sleeps. `statusAt(t)` and `heightAt(t)` say what the network answers at time t.
function world({ statusAt = () => null, heightAt = () => 100, failReads = () => false } = {}) {
  let t = 0;
  const calls = [];
  const rpc = async (method, params) => {
    calls.push({ t, method, params });
    if (failReads(t, method)) throw new Error("busy");
    if (method === "getSignatureStatuses") return { value: [statusAt(t, params[1])] };
    if (method === "getBlockHeight") return heightAt(t);
    if (method === "sendTransaction") return "sig";
    throw new Error(`unexpected ${method}`);
  };
  return { rpc, calls, now: () => t, sleep: async (ms) => { t += ms; }, at: () => t };
}
const run = (w, extra = {}) => waitForLanding({ rpc: w.rpc, signature: "sig", wireBase64: "WIRE", lastValidBlockHeight: 150, now: w.now, sleep: w.sleep, onStillConfirming: () => {}, ...extra });
const sends = (w) => w.calls.filter((c) => c.method === "sendTransaction");

test("decideOutcome: the four answers", () => {
  const lv = 150;
  assert.equal(decideOutcome({ status: { confirmationStatus: "confirmed", err: null }, blockHeight: null, lastValidBlockHeight: lv }).kind, "confirmed");
  assert.equal(decideOutcome({ status: { confirmationStatus: "finalized", err: null }, blockHeight: 999, lastValidBlockHeight: lv }).kind, "confirmed", "landed wins over a passed blockhash");
  assert.deepEqual(decideOutcome({ status: { confirmationStatus: "confirmed", err: { InstructionError: [0, "x"] } }, blockHeight: 1, lastValidBlockHeight: lv }), { kind: "failed", err: { InstructionError: [0, "x"] } });
  assert.equal(decideOutcome({ status: { confirmationStatus: "processed", err: { InstructionError: [0, "x"] } }, blockHeight: 1, lastValidBlockHeight: lv }).kind, "pending", "a failure seen only at processed is not final");
  assert.equal(decideOutcome({ status: { confirmationStatus: "finalized", err: { InstructionError: [0, "x"] } }, blockHeight: 1, lastValidBlockHeight: lv }).kind, "failed");
  assert.equal(decideOutcome({ status: { confirmationStatus: "processed", err: null }, blockHeight: 999, lastValidBlockHeight: lv }).kind, "pending", "seen but not confirmed is not expired");
  assert.equal(decideOutcome({ status: null, blockHeight: 150, lastValidBlockHeight: lv }).kind, "pending", "the last valid height itself is still valid");
  assert.equal(decideOutcome({ status: null, blockHeight: 151, lastValidBlockHeight: lv }).kind, "expired");
  assert.equal(decideOutcome({ status: null, blockHeight: null, lastValidBlockHeight: lv }).kind, "pending", "no height read, no verdict");
});

test("status is polled every 400 ms and the send repeated every 2 s with preflight off", async () => {
  const w = world({ statusAt: (t) => (t >= 4_000 ? { confirmationStatus: "confirmed", err: null } : null) });
  assert.equal(await run(w), "sig");
  assert.equal(POLL_MS, 400);
  assert.equal(RESEND_MS, 2_000);
  const polls = w.calls.filter((c) => c.method === "getSignatureStatuses" && !c.params[1]).map((c) => c.t);
  assert.deepEqual(polls.slice(0, 4), [400, 800, 1200, 1600]);
  assert.deepEqual(sends(w).map((c) => c.t), [2_000, 4_000]);
  for (const s of sends(w)) assert.deepEqual(s.params, ["WIRE", { encoding: "base64", skipPreflight: true }], "the same bytes, no preflight");
});

test("a landed transaction stops the resends at once", async () => {
  const w = world({ statusAt: (t) => (t >= 800 ? { confirmationStatus: "finalized", err: null } : null) });
  await run(w);
  assert.equal(sends(w).length, 0);
  assert.equal(w.at(), 800);
});

test("a failed transaction throws the chain's own error and stops", async () => {
  const err = { InstructionError: [2, { Custom: 1 }] };
  const w = world({ statusAt: (t) => (t >= 1_200 ? { confirmationStatus: "confirmed", err } : null) });
  await assert.rejects(run(w), (e) => /^transaction failed: /.test(e.message) && e.message.includes("Custom"));
  assert.equal(w.at(), 1_200);
});

test("past the last valid height with no status: it did not land, said plainly", async () => {
  const w = world({ heightAt: (t) => 100 + Math.floor(t / 400) });
  await assert.rejects(run(w), (e) => isTxExpired(e) && e instanceof TxExpiredError && e.message === EXPIRED_MESSAGE && e.signature === "sig");
  assert.ok(w.at() >= 20_000, "it waited out the blockhash, past the 20 s mark");
});

test("expiry is checked in the ledger once more before it is called: a late landing is a success", async () => {
  const w = world({ heightAt: () => 200, statusAt: (t, opts) => (opts?.searchTransactionHistory ? { confirmationStatus: "confirmed", err: null } : null) });
  assert.equal(await run(w), "sig");
});

test("a status in the ledger that is only processed keeps the wait going, then confirms", async () => {
  const w = world({ heightAt: () => 200, statusAt: (t, opts) => (opts?.searchTransactionHistory ? { confirmationStatus: "processed", err: null } : t >= 9_000 ? { confirmationStatus: "confirmed", err: null } : null) });
  assert.equal(await run(w), "sig");
  assert.ok(w.at() >= 9_000);
});

test("one height read past the last valid one is not a verdict: a landing on the next tick is a success", async () => {
  // First height read is ahead (a different upstream), the next is not past it, and the status shows up.
  let reads = 0;
  const w = world({ heightAt: () => (++reads === 1 ? 200 : 149), statusAt: (t) => (t >= 4_000 ? { confirmationStatus: "confirmed", err: null } : null) });
  assert.equal(await run(w), "sig");
  assert.equal(w.calls.filter((c) => c.params[1]?.searchTransactionHistory).length, 0, "no ledger look and no verdict after a single tick");
});

test("two height reads in a row past the last valid one, and nothing in the ledger: it did not go through", async () => {
  const w = world({ heightAt: () => 200 });
  await assert.rejects(run(w), (e) => isTxExpired(e));
  assert.equal(w.at(), 4_000);
});

test("a blockhash that is still valid is never called expired, however long it takes", async () => {
  const w = world({ heightAt: () => 149, statusAt: (t) => (t >= 70_000 ? { confirmationStatus: "confirmed", err: null } : null) });
  assert.equal(await run(w), "sig");
  assert.ok(w.at() >= 70_000);
});

test("after 20 s the caller is told once, and the wait goes on to a later landing", async () => {
  const told = [];
  const w = world({ statusAt: (t) => (t >= 35_000 ? { confirmationStatus: "confirmed", err: null } : null) });
  assert.equal(await run(w, { onStillConfirming: (s) => told.push([s, w.at()]) }), "sig");
  assert.equal(told.length, 1);
  assert.equal(told[0][0], "sig");
  assert.ok(told[0][1] >= STILL_CONFIRMING_AFTER_MS && told[0][1] < STILL_CONFIRMING_AFTER_MS + POLL_MS * 2);
});

test("nothing is said before 20 s", async () => {
  const told = [];
  const w = world({ statusAt: (t) => (t >= 19_000 ? { confirmationStatus: "confirmed", err: null } : null) });
  await run(w, { onStillConfirming: () => told.push(1) });
  assert.equal(told.length, 0);
});

test("failed reads and a failed resend are not answers: the wait goes on", async () => {
  const w = world({ statusAt: (t) => (t >= 5_000 ? { confirmationStatus: "confirmed", err: null } : null), failReads: (t, m) => m === "sendTransaction" || (t < 3_000 && m !== "sendTransaction") });
  assert.equal(await run(w), "sig");
});

test("an unreadable height never turns into an expiry", async () => {
  const w = world({ failReads: (t, m) => m === "getBlockHeight", statusAt: (t) => (t >= 30_000 ? { confirmationStatus: "confirmed", err: null } : null) });
  assert.equal(await run(w), "sig");
});

test("if the height can never be read, the wait still ends: still confirming, never nothing-moved", async () => {
  const w = world({ failReads: (t, m) => m === "getBlockHeight" });
  await assert.rejects(run(w), (e) => isStillConfirming(e) && e.txHash === "sig");
  assert.ok(w.at() >= GIVE_UP_AFTER_MS);
});

const tick = () => new Promise((r) => setImmediate(r));

test("no listener: it rejects with still confirming at 20 s, the sends go on behind it, a later expiry is not an unhandled rejection", async () => {
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);
  try {
    const w = world({ heightAt: (t) => 100 + Math.floor(t / 400) });
    let tellTime = null;
    const args = { rpc: w.rpc, signature: "sig", wireBase64: "WIRE", lastValidBlockHeight: 150, now: w.now, sleep: w.sleep };
    const p = waitForLandingOrTellAt20s(args);
    await assert.rejects(p, (e) => { tellTime = w.at(); return isStillConfirming(e) && e.txHash === "sig"; });
    assert.ok(tellTime >= STILL_CONFIRMING_AFTER_MS && tellTime < STILL_CONFIRMING_AFTER_MS + 1_000, "told at the 20 s mark");
    for (let i = 0; i < 50; i++) await tick(); // let the loop run on to the expiry
    assert.ok(sends(w).some((c) => c.t > tellTime), "the sends continued after the reject");
    assert.ok(w.at() > tellTime, "the wait went on after the reject");
    await tick();
    assert.ok(w.calls.some((c) => c.method === "getSignatureStatuses" && c.params[1]?.searchTransactionHistory), "the wait reached the expiry check");
    assert.deepEqual(unhandled, [], "the later TxExpiredError is swallowed");
  } finally { process.off("unhandledRejection", onUnhandled); }
});

test("no listener: a transaction that lands before 20 s resolves, and no still-confirming is raised", async () => {
  const w = world({ statusAt: (t) => (t >= 3_000 ? { confirmationStatus: "confirmed", err: null } : null) });
  assert.equal(await waitForLandingOrTellAt20s({ rpc: w.rpc, signature: "sig", wireBase64: "WIRE", lastValidBlockHeight: 150, now: w.now, sleep: w.sleep }), "sig");
});

test("with a listener it is waitForLanding: the listener is told and the wait resolves", async () => {
  const w = world({ statusAt: (t) => (t >= 25_000 ? { confirmationStatus: "confirmed", err: null } : null) });
  let told = 0;
  const out = await waitForLandingOrTellAt20s({ rpc: w.rpc, signature: "sig", wireBase64: "WIRE", lastValidBlockHeight: 150, now: w.now, sleep: w.sleep }, () => { told++; });
  assert.equal(out, "sig");
  assert.equal(told, 1);
});

test("sendMayHaveLanded: a lost answer is followed, a refusal is not", () => {
  assert.equal(sendMayHaveLanded(new Error("the Solana RPC could not be reached")), true);
  assert.equal(sendMayHaveLanded(new Error("Transaction simulation failed: This transaction has already been processed")), true);
  assert.equal(sendMayHaveLanded(new Error("request timeout")), true);
  assert.equal(sendMayHaveLanded(new TypeError("Failed to fetch")), true);
  assert.equal(sendMayHaveLanded(Object.assign(new Error("Unexpected token <"), { name: "SyntaxError" })), true);
  assert.equal(sendMayHaveLanded(new Error("Transaction simulation failed: Error processing Instruction 2: custom program error: 0x1")), false);
  assert.equal(sendMayHaveLanded(new Error("Attempt to debit an account but found no record of a prior credit.")), false);
  assert.equal(sendMayHaveLanded(undefined), false);
});
