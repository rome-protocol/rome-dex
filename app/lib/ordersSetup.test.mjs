import assert from "node:assert/strict";
import test from "node:test";
import { evmOrderSetupSteps } from "./ordersSetup.mjs";

const warm = { pdaLamports: 5_000_000n, floor: 3_000_000n, inEscrowExists: false, dstAtaExists: true };

test("an order whose output account exists needs only the escrow when the account is warm", () => {
  assert.deepEqual(evmOrderSetupSteps(warm), ["escrow"]);
});

test("a cold account is funded first", () => {
  assert.deepEqual(evmOrderSetupSteps({ ...warm, pdaLamports: 0n }), ["fund", "escrow"]);
});

test("a missing output account (any token, SOL's wSOL account too) is created by the owner after the escrow, never left to the keeper", () => {
  assert.deepEqual(evmOrderSetupSteps({ ...warm, dstAtaExists: false }), ["escrow", "dstAta"]);
  assert.deepEqual(evmOrderSetupSteps({ ...warm, pdaLamports: 0n, dstAtaExists: false }), ["fund", "escrow", "dstAta"]);
});

test("an existing output account is left alone", () => {
  assert.deepEqual(evmOrderSetupSteps({ ...warm, inEscrowExists: true }), []);
});
