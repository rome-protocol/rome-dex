// romeEvmTx.mjs: reads the EVM transaction out of a Rome EVM program instruction (EVM lane).
//
// The instruction data starts with one tag byte. The tags that run EVM code are read
// from the program's own parsers (the program on Hadrian and on Rubicon has the same source):
//   DoTx (0)                 [0][fee header][tx]
//   DoTxIterative (4)        [4][unique 8][session 8][holder 8][limit 8][fee header][tx]
//   DoTxHolder (3)           [3][holder 8][tx hash 32][chain id 8][fee header]  (the tx sits in a holder account)
//   DoTxHolderIterative (5)  [5][unique 8][session 8][holder 8][limit 8][tx hash 32][chain id 8][fee header]
//   DoTxUnsigned (17)        [17][bare unsigned 9-field EIP-1559 rlp: no signature, no 0x02 prefix]
// On the running program only DoTx, DoTxHolder and DoTxUnsigned can produce a DEX action: a CPI inside an iterative
// transaction is CpiProhibitedInIterativeTx (state/handler_non_evm.rs execute_ix, passed self.atomic_flow). Tags 4 and 5 are decoded for older Hadrian builds only.
// The fee header: one flag byte, 20 bytes of fee recipient when the flag is not 0, then the priority fee (u64, always
// present in the program today). The program's history has other headers, and Hadrian's old transactions use them: before
// an earlier build the priority fee did not exist (flag 1 = recipient only), flag 2 = recipient and priority
// fee, flag 3 = recipient, priority fee and a 32-byte base price. The iterative forms had no `limit` before a later build,
// and an interim build on Hadrian used flags 4 and 5 = recipient and base price. The forms that carry the
// transaction try the header ends of feeHeaderLengths, the running program's first, and no other offset; the holder forms
// pick the layout whose length is exactly right.
// The tags that cannot reach the DEX in a transaction that succeeds:
//   DoTxBatch (16)           is `unsupported` in the program (an error, nothing runs)
//   DoCall (19), DoCallIterative (20)  need the gas-estimate authority (a PDA of the program) as the signer, which no
//                            transaction can carry, so they never land
//   TransmitTx (2), Deposit (1), ActivateAta (18), SettleInboundBridgeV2 (21) and the rest run no EVM code
// Three kinds of transaction body:
//  - A signed Ethereum transaction (EIP-2718 typed or legacy RLP). Its keccak256 is the EVM transaction hash (the
//    "Rubicon hash") and the signature gives the sender.
//  - A wallet-authorized transaction: the 0x02 envelope with nine fields and no signature (the v1 Solana lane). The VM's id is
//    keccak256 of the whole body (rome-sdk block_parser.rs process_do_tx). The sender is not in the instruction: it is the
//    wallet that signed the Ed25519 verifier instruction at index 0 of the Solana transaction (the program reads index 0:
//    state/origin.rs ed25519_data), derived with ed25519Sender below. decodeRomeEvmIx gives `authHash` for that.
//  - DoTxUnsigned: the hash is keccak256(64-byte Solana signature || u8 index of the instruction in the Solana transaction)
//    (rome-sdk unsigned_tx.rs unsigned_tx_hash) and the sender is keccak256(signer)[12..], where the signer is the one
//    account of the instruction that is a writable signer (the program's State::signer, then aux.rs derive_sender).
// A holder variant carries only the hash; its sender comes from the chain's EVM RPC (eth_getTransactionByHash), which the caller does.
import { Signature, decodeRlp, encodeRlp, getBytes, hexlify, keccak256, recoverAddress, toBeArray, zeroPadValue } from "ethers";
import { secp256k1 } from "@noble/curves/secp256k1";
import { b58decode } from "./base58.mjs";

export const TAG_DO_TX = 0;
export const TAG_DO_TX_HOLDER = 3;
export const TAG_DO_TX_ITERATIVE = 4;
export const TAG_DO_TX_HOLDER_ITERATIVE = 5;
export const TAG_DO_TX_BATCH = 16;
export const TAG_DO_TX_UNSIGNED = 17;

const lower = (x) => x.toLowerCase();
const BATCH_TYPE_BYTE = 0x7d;

/**
 * Where the fee header ends, for each header the program has had, newest first (see the top of the file).
 * @returns {number[]} byte counts from `at`
 */
function feeHeaderLengths(data, at) {
  const flag = data[at];
  if (flag === undefined) return [];
  if (flag === 0) return [1 + 8, 1];
  if (flag === 1) return [1 + 20 + 8, 1 + 20];
  // Flag 3: the running program reads a recipient and a priority fee (api/mod.rs split_fee), so its body starts at +29, and that is tried
  // first. Old Hadrian flag-3 transactions (recipient, priority fee, 32-byte base price) have the base price, a big-endian U256, at
  // +29: it starts with 0x00, which is no transaction, so +61 is tried next.
  if (flag === 3) return [1 + 20 + 8, 1 + 20 + 8 + 32];
  // Flags 4 and 5: the running program reads any non-zero flag as a recipient and a priority fee (api/mod.rs split_fee); an
  // earlier Hadrian build read recipient and base price.
  if (flag === 4 || flag === 5) return [1 + 20 + 8, 1 + 20 + 32];
  return [1 + 20 + 8]; // flag 2, and any other flag: the program reads a recipient and a priority fee
}

const concat = (...parts) => Uint8Array.from(parts.flatMap((p) => [...p]));

/**
 * The RLP item that starts at `at`: where its payload starts and where it ends. Throws on a header that does not fit.
 * @returns {{ start: number, payloadStart: number, end: number, list: boolean }}
 */
function rlpItem(b, at) {
  const first = b[at];
  if (first === undefined) throw new Error("rlp: no item");
  let payloadStart, len;
  const longLen = (n) => {
    if (at + 1 + n > b.length) throw new Error("rlp: bad length");
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 256 + b[at + 1 + i];
    return v;
  };
  if (first <= 0x7f) { payloadStart = at; len = 1; }
  else if (first <= 0xb7) { payloadStart = at + 1; len = first - 0x80; }
  else if (first <= 0xbf) { payloadStart = at + 1 + (first - 0xb7); len = longLen(first - 0xb7); }
  else if (first <= 0xf7) { payloadStart = at + 1; len = first - 0xc0; }
  else { payloadStart = at + 1 + (first - 0xf7); len = longLen(first - 0xf7); }
  const end = payloadStart + len;
  if (end > b.length) throw new Error("rlp: item past the end");
  return { start: at, payloadStart, end, list: first >= 0xc0 };
}

/** The items of an RLP list that takes exactly all of `b` (the program refuses bytes after the list: check_rlp). */
function listItems(b) {
  const head = rlpItem(b, 0);
  if (!head.list || head.end !== b.length) throw new Error("rlp: not exactly one list");
  const items = [];
  for (let at = head.payloadStart; at < head.end;) { const it = rlpItem(b, at); items.push(it); at = it.end; }
  return items;
}

const listHeader = (len) => (len < 56 ? Uint8Array.of(0xc0 + len) : concat(Uint8Array.of(0xf7 + toBeArray(len).length), toBeArray(len)));
function valueOf(b, it) {
  if (it.list) throw new Error("rlp: a list where a number goes");
  return b.subarray(it.payloadStart, it.end);
}
const numberOf = (b, it) => { const v = valueOf(b, it); return v.length === 0 ? 0n : BigInt(hexlify(v)); };

/**
 * The sender: the address that signed `digest` with r and s in the two items, recovered the way the program does (the
 * secp256k1_recover syscall: recovery ids 0 to 3, where 2 and 3 mean r + n; ethers refuses those). Throws when the program's
 * recovery would fail too.
 */
function recover(b, digest, yParity, rIt, sIt) {
  if (yParity > 3n || yParity < 0n) throw new Error("recovery id above 3");
  const sig = new secp256k1.Signature(numberOf(b, rIt), numberOf(b, sIt)).addRecoveryBit(Number(yParity));
  const pub = sig.recoverPublicKey(digest.slice(2)).toRawBytes(false);
  return lower("0x" + keccak256(pub.subarray(1)).slice(-40));
}

/**
 * A signed body's answer. The sender is null when it cannot be recovered here (the program's own recovery fails, or this is not its
 * reading); `unrecoverable` then says so: the structure itself has no sender, and asking an RPC cannot change that.
 */
function signedResult(hash, chainId, b, digest, yParity, rIt, sIt) {
  let sender = null;
  try { sender = recover(b, digest, yParity, rIt, sIt); } catch { /* no sender */ }
  return sender === null ? { hash, sender, chainId, unrecoverable: true } : { hash, sender, chainId };
}

/**
 * The body of DoTx and DoTxIterative, read the way the program reads it (tx/tx.rs Tx::tx_type, then eip1559.rs, eip2930.rs,
 * legacy.rs), never through ethers' Transaction: the program accepts bodies ethers refuses (a priority fee above the max fee;
 * a typed transaction wrapped as an RLP string with bytes after it, which the program ignores), and a swap that succeeded on
 * chain must always be readable.
 *  - hash: keccak256 of the whole body, the VM's own id for the transaction.
 *  - signed (legacy EIP-155, 0x01, 0x02 with twelve fields): the sender recovered from the signature over the raw signed fields,
 *    and the chain id the transaction names. The recovery is the program's (recovery ids 0 to 3). When it fails here the
 *    sender is null (`unrecoverable`), never a throw: once the structure reads, the body is the one the program ran, and no other
 *    offset of the data may be tried for it (a signed transaction of someone else could sit after it).
 *  - wallet-authorized (0x02 with nine fields): no sender here; `authHash` is the hash the wallet's Ed25519 message authorizes
 *    (keccak256 of the typed envelope without the string wrapper), for ed25519Sender.
 */
export function decodeTxBody(body) {
  const first = body[0];
  if (first === undefined) return null;
  const hash = lower(keccak256(body));
  if (first >= 0xc0) { // an unwrapped list: a legacy transaction
    const items = listItems(body);
    if (items.length !== 9) return null;
    const v = numberOf(body, items[6]);
    if (v < 35n) return null; // the program refuses 27 and 28 (no chain id) too
    const chainId = (v - 1n) / 2n - 17n;
    const signed = body.subarray(items[0].start, items[5].end);
    const chainEnc = getBytes(encodeRlp(hexlify(toBeArray(chainId))));
    const digest = keccak256(concat(listHeader(signed.length + chainEnc.length + 2), signed, chainEnc, Uint8Array.of(0x80, 0x80)));
    return signedResult(hash, Number(chainId), body, digest, v % 2n === 0n ? 1n : 0n, items[7], items[8]);
  }
  // A typed transaction, bare or wrapped as an RLP string (the program takes the string's payload and ignores any bytes after it).
  let env = body;
  if (first >= 0x80) { const w = rlpItem(body, 0); env = body.subarray(w.payloadStart, w.end); }
  const type = env[0];
  if (type !== 0x01 && type !== 0x02) return null;
  const rlp = env.subarray(1);
  const items = listItems(rlp);
  const digestOver = (n) => { // keccak256(type || list header || the first n raw items)
    const signed = rlp.subarray(items[0].start, items[n - 1].end);
    return keccak256(concat(Uint8Array.of(type), listHeader(signed.length), signed));
  };
  if (type === 0x01) {
    if (items.length !== 11) return null;
    return signedResult(hash, Number(numberOf(rlp, items[0])), rlp, digestOver(8), numberOf(rlp, items[8]), items[9], items[10]);
  }
  if (items.length >= 10) {
    if (items.length !== 12) return null;
    return signedResult(hash, Number(numberOf(rlp, items[0])), rlp, digestOver(9), numberOf(rlp, items[9]), items[10], items[11]);
  }
  if (items.length !== 9) return null;
  return { hash, sender: null, chainId: Number(numberOf(rlp, items[0])), authHash: lower(keccak256(env)) };
}

/**
 * The transaction that follows the fee header (which starts at `at`): at the offsets the known headers give, newest first (the
 * running program's first), where the rest of the data decodes with `decode`. No other offset is tried: bytes the program never ran
 * as the transaction must not give a sender. A header nobody listed decodes to nothing, and the caller makes an unresolved action of it.
 */
function afterFeeHeader(data, at, decode) {
  for (const len of feeHeaderLengths(data, at)) {
    const k = at + len;
    if (k >= data.length) continue;
    try {
      const r = decode(data.subarray(k));
      if (r) return r;
    } catch { /* not here */ }
  }
  return null;
}

/** The 0x7d batch envelope: one ECDSA signature over keccak256(0x7d || rlp of the first five fields). */
function decodeBatch(env) {
  if (env[0] !== BATCH_TYPE_BYTE) return null;
  const items = decodeRlp(hexlify(env.subarray(1)));
  if (!Array.isArray(items) || items.length !== 8) return null;
  const [chainId, nonce, gasLimit, gasPrice, calls, yParity, r, s] = items;
  const unsigned = getBytes(encodeRlp([chainId, nonce, gasLimit, gasPrice, calls]));
  const digest = keccak256(Uint8Array.from([BATCH_TYPE_BYTE, ...unsigned]));
  const sig = Signature.from({ r: zeroPadValue(r, 32), s: zeroPadValue(s, 32), v: 27 + Number(BigInt(yParity === "0x" ? "0x0" : yParity)) });
  return { hash: lower(keccak256(env)), sender: lower(recoverAddress(digest, sig)), chainId: Number(BigInt(chainId === "0x" ? "0x0" : chainId)) };
}

/** A holder form's answer: the hash at `at` and the chain id after it (8 bytes, little endian). */
function holder(data, at) {
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  const chain = data.length >= at + 40 ? Number(view.getBigUint64(at + 32, true)) : null;
  return { hash: lower(hexlify(data.subarray(at, at + 32))), sender: null, chainId: chain };
}

/**
 * The hash of a holder form: at `at`, then the 8-byte chain id and the fee header, and nothing after it (the program
 * refuses leftover bytes in DoTxHolderIterative). `ats` are the offsets of the layouts, newest first.
 */
function holderHash(data, ats) {
  const hashAt = (at) => holder(data, at);
  for (const at of ats) {
    if (feeHeaderLengths(data, at + 32 + 8).some((len) => at + 32 + 8 + len === data.length)) return hashAt(at);
  }
  // No layout fits the length exactly: the newest layout's hash. A wrong hash is safe: the EVM RPC does not know it, so it counts as an unknown hash and goes to unresolved_actions after the grace period.
  return data.length >= ats[0] + 32 ? hashAt(ats[0]) : null;
}

const ED25519_AUTH_PREFIX = "Rome authorization\n0x";
export const ED25519_PROGRAM = "Ed25519SigVerify111111111111111111111111111";

/**
 * The EVM sender of a wallet-authorized transaction: the Ed25519 signer, derived as the program does (tx/ed25519.rs
 * Eip1559unsigned::ed25519_signer, then aux.rs derive_sender = keccak256(pubkey)[12..]). `data` is the data of the Ed25519
 * verifier instruction at index 0 of the Solana transaction. Of its entries (14 bytes each: seven u16 little endian, signature
 * offset and instruction, key offset and instruction, message offset and size and instruction) the first whose message authorizes
 * `authHash` gives the signer: the message is the 32 hash bytes, or "Rome authorization\n0x" and the lower case hex of the hash.
 * Every offset must point into the instruction itself (instruction index 0xffff). Null when none matches.
 * @param {Uint8Array} data
 * @param {string} authHash lower case 0x hash from decodeRomeEvmIx
 * @returns {string | null} lower case 0x address
 */
export function ed25519Sender(data, authHash) {
  if (!data || data.length < 2) return null;
  const n = data[0];
  if (n === 0 || data.length < 2 + 14 * n) return null;
  const hash = getBytes(authHash);
  const wanted = new TextEncoder().encode(ED25519_AUTH_PREFIX + authHash.slice(2));
  const u16 = (at) => data[at] | (data[at + 1] << 8);
  for (let i = 0; i < n; i++) {
    const at = 2 + 14 * i;
    const [pkAt, msgAt, msgLen] = [u16(at + 4), u16(at + 8), u16(at + 10)];
    if (u16(at + 2) !== 0xffff || u16(at + 6) !== 0xffff || u16(at + 12) !== 0xffff) return null; // the program refuses the whole instruction
    if (pkAt + 32 > data.length || msgAt + msgLen > data.length) return null;
    const message = data.subarray(msgAt, msgAt + msgLen);
    const same = (a) => a.length === message.length && a.every((b, k) => b === message[k]);
    if (same(hash) || same(wanted)) return lower("0x" + keccak256(data.subarray(pkAt, pkAt + 32)).slice(2 + 24));
  }
  return null;
}

/**
 * @param {Uint8Array} data the Rome EVM instruction data
 * @param {{ signature?: string, topIndex?: number, signer?: string | null }} [ctx] where the instruction sits: the Solana
 *   transaction's signature (base58), the instruction's index among its top-level instructions, and the one writable
 *   signer among the instruction's accounts. Only DoTxUnsigned needs it.
 * @returns {{ hash: string, sender: string | null, chainId?: number | null, authHash?: string, unrecoverable?: true } | null} lower case 0x hash and sender.
 *   The sender is null when it is not in the instruction: a wallet-authorized transaction (`authHash` is what the Ed25519
 *   instruction signs, see ed25519Sender) or a holder instruction (the caller asks the chain's EVM RPC);
 *   `chainId` says which chain's (the chain id the instruction or the transaction names).
 *   Null when the instruction is none of the layouts above or its transaction cannot be read.
 */
export function decodeRomeEvmIx(data, ctx = {}) {
  if (!data || data.length === 0) return null;
  const tag = data[0];
  try {
    if (tag === TAG_DO_TX) return afterFeeHeader(data, 1, decodeTxBody);
    if (tag === TAG_DO_TX_ITERATIVE) return afterFeeHeader(data, 1 + 32, decodeTxBody) ?? afterFeeHeader(data, 1 + 24, decodeTxBody);
    if (tag === TAG_DO_TX_BATCH) return afterFeeHeader(data, 1, decodeBatch);
    if (tag === TAG_DO_TX_UNSIGNED) {
      const sig = b58decode(ctx.signature);
      const signer = b58decode(ctx.signer);
      if (!sig || sig.length !== 64 || !signer || signer.length !== 32 || !Number.isInteger(ctx.topIndex)) return null;
      const hash = keccak256(Uint8Array.from([...sig, ctx.topIndex & 0xff]));
      return { hash: lower(hash), sender: lower("0x" + keccak256(signer).slice(2 + 24)), chainId: Number(numberOf(data.subarray(1), listItems(data.subarray(1))[0])) };
    }
    if (tag === TAG_DO_TX_HOLDER) return data.length >= 1 + 8 + 32 ? holder(data, 1 + 8) : null;
    if (tag === TAG_DO_TX_HOLDER_ITERATIVE) return holderHash(data, [1 + 32, 1 + 24]);
  } catch {
    return null;
  }
  return null;
}
