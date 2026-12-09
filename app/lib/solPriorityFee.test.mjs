// solPriorityFee.test.mjs — the priority fee: price from samples, the lamport total, the cap, and the wire.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { getTransactionDecoder, getCompiledTransactionMessageDecoder } from "@solana/kit";
import { buildUnsignedV1Wire } from "./solTxV1.mjs";
import { priceFromSamples, totalPriorityFee, writableAccounts, fetchPriorityPrice, MAX_PRIORITY_FEE_LAMPORTS, MAX_FEE_ACCOUNTS } from "./solPriorityFee.mjs";

const samples = (...fees) => fees.map((prioritizationFee, slot) => ({ slot, prioritizationFee }));

test("price is the 75th percentile of the non-zero samples", () => {
  assert.equal(priceFromSamples(samples(100, 200, 300, 400)), 300);
  assert.equal(priceFromSamples(samples(0, 0, 100, 200, 300, 400, 0)), 300, "zeros are left out");
  assert.equal(priceFromSamples(samples(400, 100, 300, 200)), 300, "order does not matter");
  assert.equal(priceFromSamples(samples(7)), 7);
  assert.equal(priceFromSamples(samples(5, 9)), 9);
});

test("no non-zero samples, or a bad answer, is a price of 0", () => {
  assert.equal(priceFromSamples([]), 0);
  assert.equal(priceFromSamples(samples(0, 0, 0)), 0);
  assert.equal(priceFromSamples(null), 0);
  assert.equal(priceFromSamples([{ slot: 1 }, { prioritizationFee: "x" }]), 0);
});

test("total is price x requested CU / 1,000,000, rounded up", () => {
  assert.equal(totalPriorityFee(1_000_000, 100_000), 100_000);
  assert.equal(totalPriorityFee(1_000, 25_000), 25);
  assert.equal(totalPriorityFee(1, 1), 1, "never rounds a real price down to nothing");
  assert.equal(totalPriorityFee(333, 10_001), 4);
  assert.equal(totalPriorityFee(0, 400_000), 0);
  assert.equal(totalPriorityFee(500, 0), 0);
});

test("the total is capped at 100,000 lamports", () => {
  assert.equal(MAX_PRIORITY_FEE_LAMPORTS, 100_000);
  assert.equal(totalPriorityFee(10_000_000, 1_400_000), MAX_PRIORITY_FEE_LAMPORTS);
  assert.equal(totalPriorityFee(1_000_000, 100_001), MAX_PRIORITY_FEE_LAMPORTS);
});

test("a failed fee read is a price of 0, never an error", async () => {
  assert.equal(await fetchPriorityPrice(async () => { throw new Error("busy"); }, ["a"]), 0);
  const seen = [];
  const price = await fetchPriorityPrice(async (m, p) => { seen.push([m, p]); return samples(0, 50, 150); }, ["a", "b"]);
  assert.equal(price, 150);
  assert.deepEqual(seen, [["getRecentPrioritizationFees", [["a", "b"]]]]);
});

test("writable accounts: the payer and every writable key, once, capped", () => {
  const payer = Keypair.generate().publicKey, pool = Keypair.generate().publicKey, ro = Keypair.generate().publicKey;
  const ix = new TransactionInstruction({
    programId: Keypair.generate().publicKey, data: Buffer.alloc(0),
    keys: [{ pubkey: payer, isSigner: true, isWritable: true }, { pubkey: pool, isSigner: false, isWritable: true }, { pubkey: pool, isSigner: false, isWritable: true }, { pubkey: ro, isSigner: false, isWritable: false }],
  });
  assert.deepEqual(writableAccounts([ix], payer), [payer.toBase58(), pool.toBase58()]);
  const many = new TransactionInstruction({ programId: payer, data: Buffer.alloc(0), keys: Array.from({ length: 200 }, () => ({ pubkey: Keypair.generate().publicKey, isSigner: false, isWritable: true })) });
  assert.equal(writableAccounts([many], payer).length, MAX_FEE_ACCOUNTS);
});

const decode = (wire) => getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(wire).messageBytes);
const payer = Keypair.generate().publicKey;
const xfer = () => SystemProgram.transfer({ fromPubkey: payer, toPubkey: payer, lamports: 1 });
const bh = { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 };

test("the wire carries the priority fee as the config-mask lamport total, beside both limits", () => {
  const m = decode(buildUnsignedV1Wire({ ixs: [xfer()], feePayer: payer, ...bh, computeUnitLimit: 50_000, priorityFeeLamports: 1234 }));
  assert.deepEqual(m.configValues.map((v) => [v.kind, Number(v.value)]), [["u64", 1234], ["u32", 50_000], ["u32", 4 * 1024 * 1024]]);
  assert.equal(m.numInstructions, 1, "no ComputeBudget instruction was added");
});

test("no fee: the config has only the two limits", () => {
  const m = decode(buildUnsignedV1Wire({ ixs: [xfer()], feePayer: payer, ...bh, computeUnitLimit: 50_000 }));
  assert.equal(m.configValues.length, 2);
});

test("a fee that is not a whole number of lamports is refused", () => {
  for (const bad of [-1, 1.5, NaN]) assert.throws(() => buildUnsignedV1Wire({ ixs: [xfer()], feePayer: payer, ...bh, priorityFeeLamports: bad }), /priorityFeeLamports/);
});
