// The sender of the EVM lane where it is not in the Rome EVM instruction's data: a wallet-authorized DoTx (the Ed25519 verifier at
// index 0 of the Solana transaction), a DoTxUnsigned (the one writable signer of the instruction), and a logged sender next to
// precompile instructions. Built on the real Hadrian transactions in fixtures/ (the swap and the holder one are real; the instruction
// data and the instructions around them are replaced, as the program builds them).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { encodeRlp, getBytes, keccak256 } from "ethers";
import { b58decode, parseDexTx, writableSigner } from "../lib/indexer-core.mjs";
import { ED25519_PROGRAM, decodeRomeEvmIx } from "../lib/romeEvmTx.mjs";
import { CHAIN, POOL30, ROME_EVM_HADRIAN, b58encode, fixture } from "./helpers.mjs";
import { closedDexPools } from "./fixtures/closedDex.mjs";

const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const cat = (...parts) => Uint8Array.from(parts.flatMap((p) => [...p]));
const n = (len, fill = 0) => new Uint8Array(len).fill(fill);

// ---- an Ed25519 verifier instruction as the Solana program lays it out ----
const u16 = (v) => [v & 0xff, v >> 8];
function newKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { pub: Uint8Array.from(publicKey.export({ format: "der", type: "spki" }).subarray(-32)), priv: createPrivateKey(privateKey.export({ format: "pem", type: "pkcs8" })) };
}
function verifierData(...entries) { // entries: [key, message]
  const header = 2 + 14 * entries.length;
  const payload = [];
  const offsets = [];
  for (const [key, message] of entries) {
    const pk = header + payload.length; payload.push(...key.pub);
    const sig = header + payload.length; payload.push(...sign(null, Buffer.from(message), key.priv));
    const msg = header + payload.length; payload.push(...message);
    offsets.push(...u16(sig), ...u16(0xffff), ...u16(pk), ...u16(0xffff), ...u16(msg), ...u16(message.length), ...u16(0xffff));
  }
  return Uint8Array.from([entries.length, 0, ...offsets, ...payload]);
}
const senderOf = (key) => "0x" + keccak256(key.pub).slice(2 + 24);

// ---- a Solana transaction around the real swap: [leading instructions..., the Rome EVM instruction with `data`] ----
const body = getBytes(encodeRlp(["0x03e9", "0x07", "0x", "0x", "0x1e8480", "0x" + "ab".repeat(20), "0x", "0x1234", []]));
const envelope = cat([0x02], body); // the wallet-authorized transaction: 0x02, nine fields, no signature
const AUTH = keccak256(envelope);
const doTx = cat([0], [0], n(8), envelope);

/** The real evm-swap transaction with `before` instructions in front of its Rome EVM instruction and `data` as that instruction's data. */
function swapWith(data, before) {
  const t = structuredClone(fixture("evm-swap"));
  t.transaction.message.instructions[0].data = b58encode(data);
  t.transaction.message.instructions.unshift(...before);
  for (const g of t.meta.innerInstructions) g.index += before.length;
  return t;
}
const verifier = (key, message, ...more) => ({ programId: ED25519_PROGRAM, accounts: [], data: b58encode(verifierData([key, message], ...more)) });
const budget = { programId: COMPUTE_BUDGET, accounts: [], data: b58encode(Uint8Array.of(2, 0, 0, 0, 0)) };
const parse = (t) => parseDexTx(t, POOL30, CHAIN(POOL30));

test("a wallet-authorized DoTx: the sender is the Ed25519 signer at index 0, with another instruction between", () => {
  const key = newKey();
  for (const message of [getBytes(AUTH), new TextEncoder().encode("Rome authorization\n0x" + AUTH.slice(2))]) {
    const r = parse(swapWith(doTx, [verifier(key, message), budget]));
    assert.deepEqual(r.problems, []);
    assert.equal(r.actions.length, 1);
    const a = r.actions[0];
    assert.equal(a.trader, senderOf(key));
    assert.equal(a.needsSender, false);
    assert.equal(a.rubicon_tx_hash, keccak256(doTx.subarray(10)));
    assert.equal(a.lane, "evm");
  }
});

test("a wallet-authorized DoTx without a matching verifier at index 0 still asks the EVM RPC (the program reads index 0 only; rome-sdk reads the instruction right before)", () => {
  const key = newKey();
  const want = { needsSender: true, trader: null };
  const ask = (t) => { const a = parse(t).actions[0]; return { needsSender: a.needsSender, trader: a.trader }; };
  assert.deepEqual(ask(swapWith(doTx, [budget])), want); // no verifier
  assert.deepEqual(ask(swapWith(doTx, [budget, verifier(key, getBytes(AUTH))])), want); // verifier at index 1
  assert.deepEqual(ask(swapWith(doTx, [verifier(key, getBytes(keccak256("0x1234")))])), want); // it signs another hash
});

test("one verifier at index 0 serves every wallet-authorized instruction after it: the swap is the second Rome instruction of a batch", () => {
  const key = newKey();
  const first = cat([0], [0], n(8), cat([0x02], getBytes(encodeRlp(["0x03e9", "0x08", "0x", "0x", "0x1e8480", "0x" + "cd".repeat(20), "0x", "0x", []]))));
  const firstHash = keccak256(first.subarray(10));
  const t = swapWith(doTx, [verifier(key, getBytes(firstHash), [key, getBytes(AUTH)]), { programId: ROME_EVM_HADRIAN, accounts: [], data: b58encode(first) }]);
  const r = parse(t);
  assert.deepEqual(r.problems, []);
  assert.equal(r.actions[0].trader, senderOf(key));
  assert.equal(r.actions[0].needsSender, false);
});

// ---- the logged sender next to precompile instructions ----
const holder = fixture("hadrian-dotx-holder-1");
const holderPool = closedDexPools().find((p) => p.swapState === "7BKUfZymmGuAypvPUWjHfbMV8A3LYVxakJkBSJ9UzPCo");
const HOLDER_FROM = "0x1f4946be340f06c46a50e65084790968abcc48f6";

test("the sender the program logged: an Ed25519 instruction before it writes no log line, so a later Rome instruction's sender is not taken", () => {
  const t = structuredClone(holder);
  const ixs = t.transaction.message.instructions;
  const other = { ...ixs[0], data: ixs[0].data }; // a second Rome EVM instruction (its own logs follow)
  const key = newKey();
  ixs.unshift(verifier(key, getBytes(AUTH)));
  ixs.push(other);
  for (const g of t.meta.innerInstructions) g.index += 1;
  const program = ixs[1].programId;
  t.meta.logMessages.push(`Program ${program} invoke [1]`, "Program log: Init", "Program log: from " + "ab".repeat(20), `Program ${program} success`);
  const a = parseDexTx(t, holderPool, { program: holderPool.program, romeEvm: holderPool.romeEvm }).actions[0];
  assert.equal(a.trader, HOLDER_FROM);
  assert.equal(a.needsSender, false);
});

// ---- DoTxUnsigned: the sender is derived from the instruction's one writable signer, not the fee payer ----
const UNSIGNED_SIGNER = "9SpYJyhJKwdMG9Hcr26y4ncDVxPA5iuxvKmMz6Rix2nt";
const derive = (pubkey) => "0x" + keccak256(b58decode(pubkey)).slice(2 + 24);

test("DoTxUnsigned on the real Hadrian transaction: the writable signer of the instruction gives the trader the EVM RPC reported", () => {
  const t = fixture("hadrian-dotx-unsigned");
  const ix = t.transaction.message.instructions[0];
  assert.equal(writableSigner(ix, t.transaction.message.accountKeys), UNSIGNED_SIGNER);
  const got = decodeRomeEvmIx(b58decode(ix.data), { signature: t.transaction.signatures[0], topIndex: 0, signer: writableSigner(ix, t.transaction.message.accountKeys) });
  // eth_getTransactionByHash on Hadrian's EVM RPC answers from 0x9cde5e2b... for this hash.
  const form = fixture("hadrian-rome-evm-forms").find((f) => f.form === "DoTxUnsigned");
  assert.deepEqual(got, { hash: form.evmHash, sender: "0x9cde5e2bc07aa8bf865cb731ed56e82824cb01fd", chainId: 200010 });
  assert.match(got.hash, /^0x3633c1bb/);
});

test("DoTxUnsigned where the fee payer is not an account of the instruction: the sender comes from the writable signer the program uses", () => {
  const t = swapWith(cat([17], body), []);
  const keys = t.transaction.message.accountKeys;
  const payer = keys[0].pubkey;
  const ix = t.transaction.message.instructions[0];
  ix.accounts = ix.accounts.filter((a) => a !== payer);
  keys.push({ pubkey: UNSIGNED_SIGNER, signer: true, writable: true, source: "transaction" });
  ix.accounts.push(UNSIGNED_SIGNER);
  assert.equal(writableSigner(ix, keys), UNSIGNED_SIGNER);
  const a = parse(t).actions[0];
  assert.equal(a.trader, derive(UNSIGNED_SIGNER));
  assert.notEqual(a.trader, derive(payer));
  assert.equal(a.rubicon_tx_hash, keccak256(cat(b58decode(t.transaction.signatures[0]), [0])));
  // Two writable signers among the instruction's accounts: the program refuses it, so nothing can be said.
  ix.accounts.push(payer);
  assert.equal(writableSigner(ix, keys), null);
});

test("a holder form whose body is wallet-authorized carries expect_sender: the Ed25519 signer of index 0 for the hash it names, else none", () => {
  const key = newKey();
  const holderData = (hash) => cat([3], n(8), getBytes(hash), n(8), [0], n(8)); // DoTxHolder: [3][holder 8][hash 32][chain id 8][fee header]
  const ask = (t) => { const a = parse(t).actions[0]; return { needsSender: a.needsSender, trader: a.trader, expect: a.expect_sender }; };
  assert.deepEqual(ask(swapWith(holderData(AUTH), [verifier(key, getBytes(AUTH))])), { needsSender: true, trader: null, expect: senderOf(key) });
  assert.deepEqual(ask(swapWith(holderData(AUTH), [budget, verifier(key, getBytes(AUTH))])), { needsSender: true, trader: null, expect: null }); // verifier not at index 0
  assert.deepEqual(ask(swapWith(holderData(AUTH), [verifier(key, getBytes(keccak256("0x1234")))])), { needsSender: true, trader: null, expect: null }); // it signs another hash
  assert.deepEqual(ask(swapWith(holderData(AUTH), [])), { needsSender: true, trader: null, expect: null });
});
