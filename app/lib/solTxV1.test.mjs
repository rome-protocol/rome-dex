// solTxV1.test.mjs — pins for the app's SIMD-0385 v1 transaction builder (pure,
// no wallet, no network). The Solana lane must produce a v1 wire whose limits
// are carried in the message (a v1 that omits them defaults to ZERO and fails at
// account loading), with no ComputeBudget instruction smuggled in (ignored on v1).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction, ComputeBudgetProgram } from "@solana/web3.js";
import { buildUnsignedV1Wire, assertSignedV1, blockhashExpired, cuLimitFromSimulation, CU_HEADROOM, CU_ABSOLUTE_FLOOR, CU_HARD_CAP, TXV1_VERSION_BYTE, TXV1_SIZE_LIMIT, DEFAULT_LOADED_ACCOUNTS_BYTES } from "./solTxV1.mjs";

const bh = { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 };
const payer = Keypair.generate().publicKey;
const xfer = () => SystemProgram.transfer({ fromPubkey: payer, toPubkey: payer, lamports: 1 });

test("unsigned v1 wire: 0x81, one zeroed signature slot, message-first", () => {
  const wire = buildUnsignedV1Wire({ ixs: [xfer()], feePayer: payer, ...bh });
  assert.equal(wire[0], TXV1_VERSION_BYTE);
  assert.equal(wire[1], 1, "one required signature (the fee payer)");
  assert.ok(wire.subarray(wire.length - 64).every((b) => b === 0), "trailing signature slot is zero until the wallet fills it");
  assert.ok(wire.length < TXV1_SIZE_LIMIT);
});

test("limits are encoded in the message config, not as instructions", () => {
  const a = buildUnsignedV1Wire({ ixs: [xfer()], feePayer: payer, ...bh, computeUnitLimit: 200_000 });
  const b = buildUnsignedV1Wire({ ixs: [xfer()], feePayer: payer, ...bh, computeUnitLimit: 600_000 });
  assert.notDeepEqual(Buffer.from(a), Buffer.from(b), "a different CU limit changes the message (it is carried in the config mask)");
  const c = buildUnsignedV1Wire({ ixs: [xfer()], feePayer: payer, ...bh, computeUnitLimit: 200_000, loadedAccountsBytes: 65536 });
  assert.notDeepEqual(Buffer.from(a), Buffer.from(c), "a different loaded-accounts limit changes the message");
  assert.equal(a.length, b.length, "the config mask is fixed-width — no instruction was added");
  assert.equal(DEFAULT_LOADED_ACCOUNTS_BYTES % 32768, 0, "default loaded-accounts limit is page-rounded");
});

test("a ComputeBudget instruction passed in is refused — v1 ignores it and it would only add bytes", () => {
  assert.throws(() => buildUnsignedV1Wire({ ixs: [ComputeBudgetProgram.setComputeUnitLimit({ units: 1 }), xfer()], feePayer: payer, ...bh }), /ComputeBudget/);
});

test("a three-instruction create fits the v1 envelope; a signed wire is recognised", () => {
  const dex = Keypair.generate().publicKey;
  const ixs = [xfer(), xfer(), new TransactionInstruction({ programId: dex, keys: Array.from({ length: 16 }, () => ({ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true })), data: Buffer.alloc(116, 7) })];
  const wire = buildUnsignedV1Wire({ ixs, feePayer: payer, ...bh });
  assert.ok(wire.length < TXV1_SIZE_LIMIT, `${wire.length} B`);
  assert.throws(() => assertSignedV1(wire), /unsigned/, "an unsigned wire is not accepted as signed");
  const signed = Uint8Array.from(wire); signed.fill(9, signed.length - 64);
  assert.doesNotThrow(() => assertSignedV1(signed));
  assert.throws(() => assertSignedV1(Uint8Array.from([0x80, ...signed.subarray(1)])), /v1/);
});

test("blockhashExpired: strictly past lastValidBlockHeight, never at it", () => {
  assert.equal(blockhashExpired(100, 100), false);
  assert.equal(blockhashExpired(101, 100), true);
  assert.equal(blockhashExpired(99, 100), false);
});

// ── Compute-unit limit from the simulated need (a flat
// 300k cap over a 19.6k swap is waste — the limit is what v1 prices; keep
// ~20% headroom, not 15×). The rule is pure: consumed → limit.
test("cuLimitFromSimulation: measured need + 20% headroom, ceilinged", () => {
  assert.equal(CU_HEADROOM, 0.2);
  assert.equal(cuLimitFromSimulation(19_582), Math.ceil(19_582 * 1.2)); // the measured wallet swap → 23,499
  assert.equal(cuLimitFromSimulation(98_898), Math.ceil(98_898 * 1.2)); // the measured permissionless create → 118,678
  assert.equal(cuLimitFromSimulation(100_000), 120_000);
});
test("cuLimitFromSimulation: a small absolute floor absorbs run-to-run variance on tiny transactions", () => {
  assert.equal(cuLimitFromSimulation(150), 150 + CU_ABSOLUTE_FLOOR, "20% of 150 is 30 CU — not real headroom");
  assert.ok(CU_ABSOLUTE_FLOOR >= 1_000 && CU_ABSOLUTE_FLOOR <= 5_000);
});
test("cuLimitFromSimulation: never above the per-transaction hard cap, never below what was consumed", () => {
  assert.equal(cuLimitFromSimulation(1_390_000), CU_HARD_CAP);
  assert.equal(CU_HARD_CAP, 1_400_000);
  for (const c of [1, 777, 19_582, 191_810, 1_200_000]) assert.ok(cuLimitFromSimulation(c) > c);
  assert.throws(() => cuLimitFromSimulation(0), /simulat/, "a zero/absent measurement is not a number to size on");
});

test("signatureFromSignedV1: the first trailing signature, as the base58 id the network knows", async () => {
  const { getBase58Encoder } = await import("@solana/kit");
  const { signatureFromSignedV1 } = await import("./solTxV1.mjs");
  const sig = Uint8Array.from({ length: 64 }, (_, i) => i + 1);
  const wire = new Uint8Array(300);
  wire[0] = 0x81; wire[1] = 1;
  wire.set(sig, wire.length - 64);
  assert.deepEqual(new Uint8Array(getBase58Encoder().encode(signatureFromSignedV1(wire))), sig);
  // two signers: the fee payer's signature is the first slot
  const wire2 = new Uint8Array(400);
  wire2[0] = 0x81; wire2[1] = 2;
  wire2.set(sig, wire2.length - 128);
  assert.deepEqual(new Uint8Array(getBase58Encoder().encode(signatureFromSignedV1(wire2))), sig);
});
