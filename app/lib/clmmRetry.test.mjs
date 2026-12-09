// clmmRetry.test.mjs: a CLMM swap that fails with InvalidTickArraySequence (custom error 5) is re-read, re-quoted and rebuilt once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isInvalidTickArraySequence, sendWithTickArrayRetry } from "./clmmRetry.mjs";

const CLMM = "cLMnFFfMWiY2112VJ57PjBmYRZkSBLxPnpd7DuzMS5i";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const mollusk = (id, code) => `execution reverted: SimulateTransactionError: mollusk error: Failure(Custom(${code})) [program ${id}]`;
const landed = (code) => `transaction failed: {"InstructionError":[2,{"Custom":${code}}]}`;
const simErr = (id, hex) => Object.assign(new Error("Transaction simulation failed: x"), { simulation: { err: {}, logs: [`Program ${id} invoke [1]`, `Program ${id} failed: custom program error: 0x${hex}`] } });

test("error 5 from the CLMM program is recognised from simulation logs and a message", () => {
  assert.equal(isInvalidTickArraySequence(simErr(CLMM, "5"), CLMM), true);
  assert.equal(isInvalidTickArraySequence(new Error(`Program ${CLMM} failed: custom program error: 0x5`), CLMM), true);
});

test("the EVM lane's proxy text is recognised from the estimate detail and the send message", () => {
  assert.equal(isInvalidTickArraySequence(Object.assign(new Error("estimate failed"), { detail: mollusk(CLMM, 5) }), CLMM), true);
  assert.equal(isInvalidTickArraySequence(new Error(`RPC submit: ${mollusk(CLMM, 5)}`), CLMM), true);
  assert.equal(isInvalidTickArraySequence(new Error(mollusk(CLMM, 1)), CLMM), false);
  assert.equal(isInvalidTickArraySequence(new Error(mollusk(TOKEN, 5)), CLMM), false);
});

test("a Solana-lane swap that landed with error 5 is recognised, other landed codes are not", () => {
  assert.equal(isInvalidTickArraySequence(new Error(landed(5)), CLMM), true);
  assert.equal(isInvalidTickArraySequence(new Error(landed(50)), CLMM), false);
  assert.equal(isInvalidTickArraySequence(new Error(landed(1)), CLMM), false);
});

test("other codes, other programs and other failures are not recognised", () => {
  assert.equal(isInvalidTickArraySequence(simErr(CLMM, "d"), CLMM), false);
  assert.equal(isInvalidTickArraySequence(simErr(CLMM, "50"), CLMM), false);
  assert.equal(isInvalidTickArraySequence(simErr(TOKEN, "5"), CLMM), false);
  assert.equal(isInvalidTickArraySequence(new Error(`Program ${TOKEN} failed: custom program error: 0x5`), CLMM), false);
  assert.equal(isInvalidTickArraySequence(new Error("insufficient funds"), CLMM), false);
  assert.equal(isInvalidTickArraySequence(undefined, CLMM), false);
});

const harness = (sends, quotes) => {
  const calls = { prepare: 0, send: [] };
  return {
    calls,
    prepare: async () => { const q = quotes[Math.min(calls.prepare++, quotes.length - 1)]; return q; },
    send: async (p) => { calls.send.push(p); const r = sends[calls.send.length - 1]; if (r instanceof Error) throw r; return r; },
  };
};

test("a swap that lands the first time is prepared and sent once", async () => {
  const h = harness(["sig1"], [{ amountOut: 100n }]);
  assert.equal(await sendWithTickArrayRetry({ clmmProgram: CLMM, minOut: 90n, ...h }), "sig1");
  assert.equal(h.calls.prepare, 1);
  assert.equal(h.calls.send.length, 1);
});

test("error 5 re-reads and rebuilds once, and sends the new quote", async () => {
  const h = harness([simErr(CLMM, "5"), "sig2"], [{ amountOut: 100n, id: 1 }, { amountOut: 95n, id: 2 }]);
  assert.equal(await sendWithTickArrayRetry({ clmmProgram: CLMM, minOut: 90n, ...h }), "sig2");
  assert.equal(h.calls.prepare, 2);
  assert.deepEqual(h.calls.send.map((p) => p.id), [1, 2]);
});

test("a second error 5 is thrown, not retried again", async () => {
  const e2 = simErr(CLMM, "5");
  const h = harness([simErr(CLMM, "5"), e2], [{ amountOut: 100n }]);
  await assert.rejects(sendWithTickArrayRetry({ clmmProgram: CLMM, minOut: 90n, ...h }), (e) => e === e2);
  assert.equal(h.calls.prepare, 2);
  assert.equal(h.calls.send.length, 2);
});

test("any other failure is thrown at once with no re-read", async () => {
  const e = simErr(CLMM, "d");
  const h = harness([e], [{ amountOut: 100n }]);
  await assert.rejects(sendWithTickArrayRetry({ clmmProgram: CLMM, minOut: 90n, ...h }), (x) => x === e);
  assert.equal(h.calls.prepare, 1);
});

test("a new quote below the person's minOut stops with the slippage guidance and sends nothing more", async () => {
  const h = harness([simErr(CLMM, "5"), "never"], [{ amountOut: 100n }, { amountOut: 89n }]);
  await assert.rejects(sendWithTickArrayRetry({ clmmProgram: CLMM, minOut: 90n, ...h }), /^Error: GUIDE: .*slippage limit.*not sent again\. Refresh the page or change the amount for a new quote\.$/);
  assert.equal(h.calls.send.length, 1);
});

test("a new quote exactly at minOut is sent", async () => {
  const h = harness([simErr(CLMM, "5"), "sig2"], [{ amountOut: 100n }, { amountOut: 90n }]);
  assert.equal(await sendWithTickArrayRetry({ clmmProgram: CLMM, minOut: 90n, ...h }), "sig2");
});
