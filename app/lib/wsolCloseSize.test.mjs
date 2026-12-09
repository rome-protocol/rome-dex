// wsolCloseSize.test.mjs — the trailing wSOL close fits the transaction envelope on the biggest Solana-lane transactions.
// The app sends v1 transactions (lib/solTxV1.mjs, 4096-byte limit). The close adds one instruction and NO account (the wSOL account is already in
// the list: it is ensured or wrapped first), so each transaction also stays within the 1232-byte legacy limit where it did before.
// The program instructions are stood in for by instructions with the real account counts and data lengths (swap 11 keys; deposit 10;
// CLMM open 5 + increase 10; CLMM inline trade swap 9 keys, 34 data bytes; CreatePool 16 keys, 124 data bytes (CREATE_POOL_DATA_LEN_WITH_MAX); CLMM decrease + collect + close position).
import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { nativePrepIxs, payoutPrepIxs, swapPrepIxs } from "./solPrep.ts";
import { CREATE_POOL_DATA_LEN_WITH_MAX } from "./createPool.ts";
import { buildUnsignedV1Wire, TXV1_SIZE_LIMIT } from "./solTxV1.mjs";

const owner = Keypair.generate().publicKey;
const mintX = Keypair.generate().publicKey, lp = Keypair.generate().publicKey;
const program = Keypair.generate().publicKey;
const fresh = (n, ownerSigner = true) => Array.from({ length: n }, (_, i) => ({ pubkey: i === 0 && ownerSigner ? owner : Keypair.generate().publicKey, isSigner: i === 0 && ownerSigner, isWritable: true }));
const ix = (keys, dataLen) => new TransactionInstruction({ programId: program, keys, data: Buffer.alloc(dataLen, 1) });
const size = (ixs) => buildUnsignedV1Wire({ ixs, feePayer: owner, blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1000 }).length;

const LEGACY_LIMIT = 1232;
const cases = {
  "swap, SOL in": () => { const { pre, post } = nativePrepIxs({ owner, ensure: [NATIVE_MINT, mintX], spend: [{ mint: NATIVE_MINT, needed: 5n, balance: 0n }] }); return [pre, [ix(fresh(11), 17)], post]; },
  "deposit, SOL side": () => { const { pre, post } = nativePrepIxs({ owner, ensure: [NATIVE_MINT, mintX, lp], spend: [{ mint: NATIVE_MINT, needed: 5n, balance: 0n }] }); return [pre, [ix(fresh(10), 25)], post]; },
  "CLMM open + increase, SOL side": () => { const { pre, post } = nativePrepIxs({ owner, ensure: [NATIVE_MINT, mintX], spend: [{ mint: NATIVE_MINT, needed: 5n, balance: 0n }] }); return [pre, [ix(fresh(5), 10), ix(fresh(10), 33)], post]; },
  "CreatePool, SOL seed (+ two vault ATAs)": () => { const { pre, post } = nativePrepIxs({ owner, ensure: [NATIVE_MINT], spend: [{ mint: NATIVE_MINT, needed: 5n, balance: 0n }] }); const pda = Keypair.generate().publicKey;
    const vaults = [NATIVE_MINT, mintX].map((m) => createAssociatedTokenAccountIdempotentInstruction(owner, getAssociatedTokenAddressSync(m, pda, true), pda, m));
    return [pre, [...vaults, ix(fresh(16), CREATE_POOL_DATA_LEN_WITH_MAX)], post]; },
  // tradeClmmMyPool: swapPrepIxs (2 ensures, transfer, SyncNative), the CLMM Swap (7 keys + 2 tick arrays, 34 data bytes), the close.
  "CLMM inline trade, SOL in": () => { const { pre, post } = swapPrepIxs({ owner, srcMint: NATIVE_MINT, dstMint: mintX, spend: 5n, srcBalance: 0n }); return [pre, [ix(fresh(9), 34)], post]; },
  "CLMM inline trade, SOL out": () => { const { pre, post } = swapPrepIxs({ owner, srcMint: mintX, dstMint: NATIVE_MINT, spend: 5n, srcBalance: null }); return [pre, [ix(fresh(9), 34)], post]; },
  "CLMM withdraw and close": () => { const { pre, post } = payoutPrepIxs(owner, [NATIVE_MINT, mintX]); return [pre, [ix(fresh(10), 33), ix(fresh(8), 1), ix(fresh(2), 1)], post]; },
};

for (const [name, build] of Object.entries(cases)) {
  test(`${name}: the close is one more instruction, no new account, and the transaction fits`, () => {
    const [pre, mid, post] = build();
    assert.equal(post.length, 1);
    assert.ok(post[0].programId.equals(TOKEN_PROGRAM_ID) && post[0].data[0] === 9);
    const before = size([...pre, ...mid]), after = size([...pre, ...mid, ...post]);
    const accounts = (ixs) => new Set(ixs.flatMap((i) => [i.programId.toBase58(), ...i.keys.map((k) => k.pubkey.toBase58())])).size;
    assert.equal(accounts([...pre, ...mid, ...post]), accounts([...pre, ...mid]), "the wSOL account is already in the list");
    assert.ok(after - before <= 16, `the close adds ${after - before} bytes`);
    assert.ok(after <= TXV1_SIZE_LIMIT, `${after} bytes, over the v1 limit`);
    console.log(`# ${name}: ${before} -> ${after} bytes`);
    assert.ok(after <= LEGACY_LIMIT || before > LEGACY_LIMIT, `${after} bytes: over ${LEGACY_LIMIT} only because of the close`);
  });
}
