// decodeRomeEvmIx: the real DoTx from a Hadrian swap, and the other layouts built the way rome-sdk and the program build them
// (rome-evm-client/src/tx/*.rs, program/src/api/*.rs). holderForms.test.mjs has the real transactions of each form found on Hadrian.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeRomeEvmIx, decodeTxBody, ed25519Sender } from "../lib/romeEvmTx.mjs";
import { b58decode } from "../lib/indexer-core.mjs";
import { Transaction, Wallet, computeAddress, encodeRlp, getBytes, hexlify, keccak256, toBeArray } from "ethers";
import { secp256k1 } from "@noble/curves/secp256k1";
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { b58encode, fixture } from "./helpers.mjs";

const HASH = "0x9a995ac6ab859a6cff70be1c154e7e1074f311b9bf79c3c3852bfc2a18c4f819";
const SENDER = "0x244655a239d76c2d0ce8a468c5c4277784098764";
const real = b58decode(fixture("evm-swap").transaction.message.instructions[0].data);
// DoTx: [0][fee flag 1][recipient 20][priority fee 8][rlp]
const rlp = real.subarray(1 + 1 + 20 + 8);
const n = (len, fill = 0) => new Uint8Array(len).fill(fill);
const cat = (...parts) => Uint8Array.from(parts.flatMap((p) => [...p]));
const hashBytes = Uint8Array.from(Buffer.from(HASH.slice(2), "hex"));

test("DoTx with a fee recipient (the real one)", () => {
  assert.deepEqual(decodeRomeEvmIx(real), { hash: HASH, sender: SENDER, chainId: 200010 });
});

test("DoTx with no fee recipient (flag 0 is one byte)", () => {
  assert.deepEqual(decodeRomeEvmIx(cat([0], [0], n(8), rlp)), { hash: HASH, sender: SENDER, chainId: 200010 });
});

test("DoTxIterative: four u64 before the fee block", () => {
  assert.deepEqual(decodeRomeEvmIx(cat([4], n(32), [1], n(20), n(8), rlp)), { hash: HASH, sender: SENDER, chainId: 200010 });
});

test("the fee headers the program has had: no priority fee (the original layout), recipient and priority fee, plus a base price", () => {
  const want = { hash: HASH, sender: SENDER, chainId: 200010 };
  assert.deepEqual(decodeRomeEvmIx(cat([0], [0], rlp)), want); // flag 0, no priority fee
  assert.deepEqual(decodeRomeEvmIx(cat([0], [1], n(20), rlp)), want); // flag 1, recipient only (the three stuck Hadrian transactions)
  assert.deepEqual(decodeRomeEvmIx(cat([0], [2], n(20), n(8), rlp)), want);
  assert.deepEqual(decodeRomeEvmIx(cat([0], [3], n(20), n(8), n(32), rlp)), want);
  assert.deepEqual(decodeRomeEvmIx(cat([0], [4], n(20), n(32), rlp)), want); // recipient and base price (an earlier build)
  assert.deepEqual(decodeRomeEvmIx(cat([0], [5], n(20), n(32), rlp)), want);
  // The running program reads flags 4 and 5 as recipient and priority fee, like any other non-zero flag (api/mod.rs split_fee).
  assert.deepEqual(decodeRomeEvmIx(cat([0], [4], n(20), n(8), rlp)), want);
  assert.deepEqual(decodeRomeEvmIx(cat([0], [5], n(20), n(8), rlp)), want);
  assert.deepEqual(decodeRomeEvmIx(cat([4], n(32), [4], n(20), n(8), rlp)), want);
  assert.deepEqual(decodeRomeEvmIx(cat([4], n(24), [1], n(20), rlp)), want); // DoTxIterative before the opcode limit existed
});

test("DoTxHolderIterative before the opcode limit existed: the hash is 8 bytes earlier, and the length tells the layouts apart", () => {
  const want = { hash: HASH, sender: null, chainId: 0 };
  assert.deepEqual(decodeRomeEvmIx(cat([5], n(24), hashBytes, n(8), [0])), want);
  assert.deepEqual(decodeRomeEvmIx(cat([5], n(24), hashBytes, n(8), [1], n(20))), want);
  assert.deepEqual(decodeRomeEvmIx(cat([5], n(32), hashBytes, n(8), [1], n(20), n(8))), want);
  // flag 4 in the running layout (recipient, priority fee) and in the earlier layout (recipient, base price)
  assert.deepEqual(decodeRomeEvmIx(cat([5], n(32), hashBytes, n(8), [4], n(20), n(8))), want);
  assert.deepEqual(decodeRomeEvmIx(cat([5], n(32), hashBytes, n(8), [4], n(20), n(32))), want);
});

test("DoTxHolder and DoTxHolderIterative carry the hash only", () => {
  assert.deepEqual(decodeRomeEvmIx(cat([3], n(8), hashBytes, n(8), [0], n(8))), { hash: HASH, sender: null, chainId: 0 });
  // The chain id after the hash (u64 little endian) says which chain's EVM RPC knows the transaction.
  const chain = Uint8Array.from([0x03, 0xe9, 0x01, 0, 0, 0, 0, 0]); // 0x01e903 little endian = 125187
  assert.deepEqual(decodeRomeEvmIx(cat([5], n(32), hashBytes, chain, [0], n(8))), { hash: HASH, sender: null, chainId: 125187 });
});

test("anything else is null: other tags, a cut-off holder, garbage in place of the signed transaction", () => {
  assert.equal(decodeRomeEvmIx(cat([16], rlp)), null);
  assert.equal(decodeRomeEvmIx(cat([3], n(8), hashBytes.subarray(0, 10))), null);
  assert.equal(decodeRomeEvmIx(cat([0], [0], n(8), n(40, 7))), null);
  assert.equal(decodeRomeEvmIx(new Uint8Array(0)), null);
});

// ---- the layouts the retained Hadrian history does not hold, built the way rome-sdk and the program build them ----
const PAYER = "HKQMGv77NhXkPmDRAgt3pRmwNyLz1DfvrHquLyAVZmw7";
const unsignedFields = ["0x03e9", "0x07", "0x", "0x", "0x1e8480", "0x" + "ab".repeat(20), "0x", "0x1234", []];
const body = getBytes(encodeRlp(unsignedFields));
const envelope = Uint8Array.from([0x02, ...body]); // 0x02 || the nine fields, no signature

test("a wallet-authorized DoTx (nine fields, no signature): the hash is keccak256 of the whole envelope, the sender is left to the EVM RPC", () => {
  const want = keccak256(envelope);
  const expected = { hash: want, sender: null, chainId: 1001, authHash: want };
  assert.deepEqual(decodeRomeEvmIx(cat([0], [0], n(8), envelope)), expected);
  assert.deepEqual(decodeRomeEvmIx(cat([4], n(32), [0], n(8), envelope)), expected);
});

test("DoTxUnsigned: the hash is keccak256(Solana signature || instruction index), the sender comes from the signer", () => {
  const sigBytes = new Uint8Array(64).map((_, i) => i + 1);
  const signature = b58encode(sigBytes);
  const ctx = { signature, topIndex: 2, signer: PAYER };
  const r = decodeRomeEvmIx(cat([17], body), ctx);
  assert.equal(r.hash, keccak256(Uint8Array.from([...sigBytes, 2])));
  assert.match(r.sender, /^0x[0-9a-f]{40}$/);
  // The pinned pair in rome-sdk unsigned_tx.rs: 9wJGNGWd... gives 857534c2...
  const pinned = decodeRomeEvmIx(cat([17], body), { ...ctx, signer: "9wJGNGWdFaotGrqBEuAkujhnRi94vyadDS4vz8YeiAds" });
  assert.equal(pinned.sender, "0x857534c27f4c0e8394921ad3b5b73cb4d7963633");
  // A second instruction under the same signature has its own hash.
  assert.notEqual(decodeRomeEvmIx(cat([17], body), { ...ctx, topIndex: 3 }).hash, r.hash);
  // Without where it sits, nothing can be said.
  assert.equal(decodeRomeEvmIx(cat([17], body)), null);
});

test("DoTxBatch: the signer is recovered from the 0x7d envelope", () => {
  const wallet = new Wallet("0x" + "11".repeat(32));
  const head = ["0x03e9", "0x01", "0x1e8480", "0x3b9aca00", [["0x" + "cd".repeat(20), "0x", "0x1234"]]];
  const digest = keccak256(Uint8Array.from([0x7d, ...getBytes(encodeRlp(head))]));
  const sig = wallet.signingKey.sign(digest);
  const raw = Uint8Array.from([0x7d, ...getBytes(encodeRlp([...head, sig.yParity ? "0x01" : "0x", sig.r, sig.s]))]);
  const r = decodeRomeEvmIx(cat([16], [0], n(8), raw));
  assert.deepEqual(r, { hash: keccak256(raw), sender: wallet.address.toLowerCase(), chainId: 1001 });
  assert.equal(decodeRomeEvmIx(cat([16], [0], n(8), raw.subarray(0, 20))), null);
  assert.equal(decodeRomeEvmIx(cat([16], [0], n(8), Uint8Array.from([0x02, ...raw.subarray(1)]))), null);
});

// ---- the body read the way the program reads it (never through ethers' Transaction getters) ----
const w = new Wallet("0x" + "22".repeat(32));
const me = w.address.toLowerCase();
const to = "0x" + "ab".repeat(20);
const HEAD = ["0x03e9", "0x07", "0x10", "0x05", "0x1e8480", to, "0x", "0x1234", []]; // priority fee 16 above max fee 5
const sign1559 = (head) => {
  const digest = keccak256(Uint8Array.from([0x02, ...getBytes(encodeRlp(head))]));
  const sig = w.signingKey.sign(digest);
  return Uint8Array.from([0x02, ...getBytes(encodeRlp([...head, sig.yParity ? "0x01" : "0x", sig.r, sig.s]))]);
};
const wrap = (typed, tail = []) => Uint8Array.from([...getBytes(encodeRlp(hexlify(typed))), ...tail]);

test("signed bodies give the same sender and hash as ethers: 0x02, 0x01, EIP-155 legacy", () => {
  const base = { chainId: 1001, nonce: 7, gasLimit: 2_000_000, to, value: 0, data: "0x1234" };
  const t2 = Transaction.from({ ...base, type: 2, maxFeePerGas: 10, maxPriorityFeePerGas: 5 }); t2.signature = w.signingKey.sign(t2.unsignedHash);
  const t1 = Transaction.from({ ...base, type: 1, gasPrice: 10 }); t1.signature = w.signingKey.sign(t1.unsignedHash);
  const t0 = Transaction.from({ ...base, type: 0, gasPrice: 10 }); t0.signature = w.signingKey.sign(t0.unsignedHash);
  for (const t of [t2, t1, t0]) {
    const raw = getBytes(t.serialized);
    assert.deepEqual(decodeRomeEvmIx(cat([0], [0], n(8), raw)), { hash: t.hash, sender: me, chainId: 1001 }, `type ${t.type}`);
    assert.deepEqual(decodeRomeEvmIx(cat([4], n(32), [0], n(8), raw)), { hash: t.hash, sender: me, chainId: 1001 }, `iterative type ${t.type}`);
  }
});

test("a DoTx whose priority fee is above its max fee: the program runs it, ethers refuses it, the sender and hash are still read", () => {
  const raw = sign1559(HEAD);
  assert.throws(() => Transaction.from(hexlify(raw)).from, /priorityFee cannot be more than maxFee/);
  assert.deepEqual(decodeRomeEvmIx(cat([0], [0], n(8), raw)), { hash: keccak256(raw), sender: me, chainId: 1001 });
  assert.deepEqual(decodeRomeEvmIx(cat([4], n(32), [1], n(20), n(8), raw)), { hash: keccak256(raw), sender: me, chainId: 1001 });
});

test("a typed transaction wrapped as an RLP string: the hash is keccak256 of the whole body, bytes after the wrapper are ignored", () => {
  const raw = sign1559(HEAD);
  const wrapped = wrap(raw);
  assert.deepEqual(decodeRomeEvmIx(cat([0], [0], n(8), wrapped)), { hash: keccak256(wrapped), sender: me, chainId: 1001 });
  assert.notEqual(keccak256(wrapped), keccak256(raw));
  const trailing = wrap(raw, [1, 2, 3, 4]);
  assert.throws(() => Transaction.from(hexlify(trailing)));
  assert.deepEqual(decodeRomeEvmIx(cat([0], [0], n(8), trailing)), { hash: keccak256(trailing), sender: me, chainId: 1001 });
  assert.deepEqual(decodeRomeEvmIx(cat([4], n(32), [0], n(8), trailing)), { hash: keccak256(trailing), sender: me, chainId: 1001 });
  // A long payload takes a long string header
  const big = sign1559([...HEAD.slice(0, 7), "0x" + "cd".repeat(300), []]);
  assert.deepEqual(decodeRomeEvmIx(cat([0], [0], n(8), wrap(big, [9]))), { hash: keccak256(wrap(big, [9])), sender: me, chainId: 1001 });
});

test("bytes inside the typed list's own envelope are refused (the program does), as are wrong field counts", () => {
  const raw = sign1559(HEAD);
  assert.equal(decodeRomeEvmIx(cat([0], [0], n(8), raw, [0])), null);
  assert.equal(decodeRomeEvmIx(cat([0], [0], n(8), Uint8Array.from([0x02, ...getBytes(encodeRlp([...HEAD, "0x", "0x01", "0x01", "0x01"]))]))), null);
});

test("a wallet-authorized body wrapped as an RLP string: its id is keccak256 of the body, what the wallet signed is the bare envelope", () => {
  const wrapped = wrap(envelope, [7]);
  assert.deepEqual(decodeRomeEvmIx(cat([0], [0], n(8), wrapped)), { hash: keccak256(wrapped), sender: null, chainId: 1001, authHash: keccak256(envelope) });
});

// ---- the Ed25519 verifier instruction of a wallet-authorized transaction ----
const u16 = (v) => [v & 0xff, v >> 8];
/** An Ed25519 verifier instruction's data for `entries` of { key, message, ixIndexes }, laid out as the Solana program does. */
function ed25519Data(entries) {
  const header = 2 + 14 * entries.length;
  const body = [];
  const offsets = [];
  for (const { key, message, indexes = [0xffff, 0xffff, 0xffff] } of entries) {
    const pk = header + body.length; body.push(...key.pub);
    const sig = header + body.length; body.push(...sign(null, Buffer.from(message), key.priv));
    const msg = header + body.length; body.push(...message);
    offsets.push(...u16(sig), ...u16(indexes[0]), ...u16(pk), ...u16(indexes[1]), ...u16(msg), ...u16(message.length), ...u16(indexes[2]));
  }
  return Uint8Array.from([entries.length, 0, ...offsets, ...body]);
}
function newKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pub = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return { pub: Uint8Array.from(pub), priv: createPrivateKey(privateKey.export({ format: "pem", type: "pkcs8" })) };
}
const derived = (key) => "0x" + keccak256(key.pub).slice(2 + 24);
const AUTH = keccak256(envelope);
const raw32 = getBytes(AUTH);
const readable = new TextEncoder().encode("Rome authorization\n0x" + AUTH.slice(2));

test("ed25519Sender: the signer of the entry whose message is the hash, raw or in the readable envelope, is keccak256(pubkey)[12..]", () => {
  const a = newKey();
  assert.equal(ed25519Sender(ed25519Data([{ key: a, message: raw32 }]), AUTH), derived(a));
  assert.equal(ed25519Sender(ed25519Data([{ key: a, message: readable }]), AUTH), derived(a));
  // The second of two entries authorizes the hash: its key is the sender, not the first's.
  const b = newKey();
  assert.equal(ed25519Sender(ed25519Data([{ key: b, message: new Uint8Array(32).fill(0x11) }, { key: a, message: readable }]), AUTH), derived(a));
});

test("ed25519Sender: another hash, text that only contains the hash, an instruction index other than 0xffff, or cut-off data give nothing", () => {
  const a = newKey();
  assert.equal(ed25519Sender(ed25519Data([{ key: a, message: new Uint8Array(32).fill(0x11) }]), AUTH), null);
  assert.equal(ed25519Sender(ed25519Data([{ key: a, message: new TextEncoder().encode("Sign: " + AUTH) }]), AUTH), null);
  assert.equal(ed25519Sender(ed25519Data([{ key: a, message: new TextEncoder().encode("Rome authorization\n0x" + AUTH.slice(2) + "\n") }]), AUTH), null);
  assert.equal(ed25519Sender(ed25519Data([{ key: a, message: raw32, indexes: [0xffff, 0xffff, 0] }]), AUTH), null);
  assert.equal(ed25519Sender(ed25519Data([{ key: a, message: raw32 }]).subarray(0, 40), AUTH), null);
  assert.equal(ed25519Sender(Uint8Array.of(0, 0), AUTH), null);
  assert.equal(ed25519Sender(new Uint8Array(0), AUTH), null);
});

// Recovery ids 2 and 3 (r + n): the program's secp256k1_recover syscall takes them, ethers refuses them. No private key is needed:
// a small r below p - n gives some address, which is then funded and sends.
const num = (x) => (x === 0n ? "0x" : hexlify(toBeArray(x)));
const CHAIN = 121214n;
const FIELDS = [num(CHAIN), "0x", "0x01", "0x01", num(300000n), "0x" + "ab".repeat(20), "0x", "0x", []];
function highRecovery(y) {
  const digest = keccak256(Uint8Array.from([2, ...getBytes(encodeRlp(FIELDS))]));
  for (let r = 1n; ; r++) {
    try {
      const pub = new secp256k1.Signature(r, 777n).addRecoveryBit(y).recoverPublicKey(digest.slice(2));
      const env = Uint8Array.from([2, ...getBytes(encodeRlp([...FIELDS, num(BigInt(y)), num(r), num(777n)]))]);
      return { address: computeAddress("0x" + pub.toHex(false)).toLowerCase(), env };
    } catch { /* r is not on the curve with this recovery id */ }
  }
}

test("recovery ids 2 and 3 (r + n) in DoTx and DoTxIterative: the sender the program recovers, and the hash of the whole body", () => {
  for (const y of [2, 3]) {
    const { address, env } = highRecovery(y);
    const want = { hash: keccak256(env), sender: address, chainId: Number(CHAIN) };
    assert.deepEqual(decodeRomeEvmIx(cat([0], [0], n(8), env)), want, `DoTx ${y}`);
    assert.deepEqual(decodeRomeEvmIx(cat([4], n(32), [0], n(8), env)), want, `DoTxIterative ${y}`);
  }
});

test("a body that reads as a signed transaction but whose signature cannot be recovered gives its hash, no sender and `unrecoverable`, and no other offset is tried", () => {
  // yParity 4 and r = 0: the program's recovery fails; the structure still reads, and it has no sender (the indexer records the action as unresolved)
  const bad = (y, r) => Uint8Array.from([2, ...getBytes(encodeRlp([...FIELDS, num(y), num(r), num(777n)]))]);
  assert.deepEqual(decodeRomeEvmIx(cat([0], [0], n(8), bad(4n, 5n))), { hash: keccak256(bad(4n, 5n)), sender: null, chainId: Number(CHAIN), unrecoverable: true });
  assert.deepEqual(decodeRomeEvmIx(cat([0], [0], n(8), bad(2n, 0n))), { hash: keccak256(bad(2n, 0n)), sender: null, chainId: Number(CHAIN), unrecoverable: true });
});

test("a wrapped yParity-2 envelope followed by a victim's signed transaction: the whole body's hash and the wrapped sender, never the victim's", async () => {
  const { address, env } = highRecovery(2);
  const wrapped = getBytes(encodeRlp(env)); // the program reads the RLP string's payload and ignores what follows
  const victim = new Wallet("0x" + "44".repeat(32));
  const V = getBytes(Transaction.from(await victim.signTransaction({ type: 2, chainId: CHAIN, nonce: 5, maxPriorityFeePerGas: 1, maxFeePerGas: 1, gasLimit: 21000, to: "0x" + "cd".repeat(20), value: 1 })).serialized);
  const body = cat(wrapped, V);
  const got = decodeRomeEvmIx(cat([0], [0], n(8), body));
  assert.equal(got.sender, address);
  assert.notEqual(got.sender, victim.address.toLowerCase());
  assert.equal(got.hash, keccak256(body));
  assert.equal(decodeRomeEvmIx(cat([4], n(32), [0], n(8), body)).sender, address);
});

test("flag 3: the body the running program reads (+29) wins over a different signed body that starts at +61 (the old base-price layout)", async () => {
  const wa = new Wallet("0x" + "55".repeat(32)); // the sender of the body the program ran
  const wb = new Wallet("0x" + "66".repeat(32)); // the sender of the decoy
  const base = { type: 2, chainId: 1, nonce: 1, maxPriorityFeePerGas: 1, maxFeePerGas: 1, gasLimit: 1, to: "0x" + "cd".repeat(20), value: 1 };
  const B = getBytes(Transaction.from(await wb.signTransaction(base)).serialized);
  const wrappedB = getBytes(encodeRlp(hexlify(B))); // a typed transaction as an RLP string: the program ignores what follows it
  const A = getBytes(Transaction.from(await wa.signTransaction({ ...base, data: hexlify(wrappedB) })).serialized);
  // A's calldata is the decoy, placed so that it starts 32 bytes into A: at +61 of the instruction data (flag 3 = [flag][recipient 20][priority fee 8], then the body)
  assert.deepEqual([...A.subarray(32, 32 + wrappedB.length)], [...wrappedB]);
  assert.equal(decodeTxBody(A.subarray(32)).sender, wb.address.toLowerCase()); // what the old layout would have read
  const got = decodeRomeEvmIx(cat([0], [3], n(20), n(8), A));
  assert.equal(got.sender, wa.address.toLowerCase());
  assert.equal(got.hash, keccak256(A));
  assert.equal(decodeRomeEvmIx(cat([4], n(32), [3], n(20), n(8), A)).sender, wa.address.toLowerCase());
  // an old flag-3 transaction (recipient, priority fee, 32-byte base price) still reads: the base price starts with 0x00, which is no transaction
  assert.deepEqual(decodeRomeEvmIx(cat([0], [3], n(20), n(8), n(32), rlp)), { hash: HASH, sender: SENDER, chainId: 200010 });
});
