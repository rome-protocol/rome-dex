import test from "node:test";
import assert from "node:assert/strict";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { swapPrepIxs, depositPrepIxs, payoutPrepIxs, nativePrepIxs } from "./solPrep.ts";

const owner = new PublicKey("Es9vMFrzaCERmJfrF4H2FYD4KCoNyFnHAzFyFgBnMSJt"); // any on-curve key
const DST = new PublicKey("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");
const OTHER = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const LP = new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
const WSOL_ATA = getAssociatedTokenAddressSync(NATIVE_MINT, owner);

const kinds = (ixs) => ixs.map((ix) => (ix.programId.equals(SystemProgram.programId) ? "transfer" : ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) ? "ata" : ix.programId.equals(TOKEN_PROGRAM_ID) ? (ix.data[0] === 17 ? "sync" : ix.data[0] === 9 ? "close" : "token") : "other"));
const lamportsOf = (ix) => ix.data.readBigUInt64LE(4);
const closes = (ix) => ix.programId.equals(TOKEN_PROGRAM_ID) && ix.data[0] === 9 && ix.keys[0].pubkey.equals(WSOL_ATA) && ix.keys[1].pubkey.equals(owner) && ix.keys[2].pubkey.equals(owner) && ix.keys[2].isSigner;

// ---- the shared swap builder: native in, native out, neither; the wSOL balance before is 0, dust or large ----

test("neither side native: only the destination account is ensured, nothing wrapped, nothing closed", () => {
  const { pre, post } = swapPrepIxs({ owner, srcMint: OTHER, dstMint: DST, spend: 5n, srcBalance: null });
  assert.deepEqual(kinds(pre), ["ata"]);
  assert.deepEqual(post, []);
});

for (const [name, bal, wrapped] of [["empty wSOL account", 0n, 1_000n], ["3 raw units of dust", 3n, 997n], ["a large balance already covers it", 5_000_000_000n, null], ["a failed read (counted as 0)", null, 1_000n]]) {
  test(`native in, ${name}: both accounts ensured, the shortfall wrapped, the close is last`, () => {
    const { pre, post } = swapPrepIxs({ owner, srcMint: NATIVE_MINT, dstMint: OTHER, spend: 1_000n, srcBalance: bal });
    assert.deepEqual(kinds(pre), wrapped === null ? ["ata", "ata"] : ["ata", "ata", "transfer", "sync"]);
    if (wrapped !== null) assert.equal(lamportsOf(pre[2]), wrapped);
    assert.equal(post.length, 1);
    assert.ok(closes(post[0]), "the wSOL account is closed to the wallet, the wallet signs");
  });
}

test("native out: the destination account is ensured and the close follows the swap, with no balance read", () => {
  const { pre, post } = swapPrepIxs({ owner, srcMint: OTHER, dstMint: NATIVE_MINT, spend: 5n, srcBalance: null });
  assert.deepEqual(kinds(pre), ["ata"]);
  assert.ok(pre[0].keys[1].pubkey.equals(WSOL_ATA), "it is the wSOL account that is ensured");
  assert.equal(post.length, 1);
  assert.ok(closes(post[0]));
});

test("pre never contains a close, and post is only ever the one close", () => {
  for (const [srcMint, dstMint] of [[NATIVE_MINT, OTHER], [OTHER, NATIVE_MINT], [OTHER, DST]]) {
    const { pre, post } = swapPrepIxs({ owner, srcMint, dstMint, spend: 10n, srcBalance: 0n });
    assert.ok(!kinds(pre).includes("close"));
    assert.ok(post.length <= 1 && post.every(closes));
  }
});

// ---- deposit ----

test("deposit, SOL on side A or B: ensure A, B and LP, wrap the shortfall up to the max, close after", () => {
  for (const [a, b, maxA, maxB, balA, balB] of [[NATIVE_MINT, OTHER, 800n, 5n, 300n, null], [OTHER, NATIVE_MINT, 5n, 800n, null, 0n]]) {
    const { pre, post } = depositPrepIxs({ owner, mintA: a, mintB: b, mintLp: LP, maxA, maxB, balA, balB });
    assert.deepEqual(kinds(pre), ["ata", "ata", "ata", "transfer", "sync"]);
    assert.equal(lamportsOf(pre[3]), a.equals(NATIVE_MINT) ? 500n : 800n);
    assert.equal(post.length, 1);
    assert.ok(closes(post[0]));
  }
});

test("deposit, wSOL covers the max (balance large or exact): nothing wrapped, still closed (the unused excess comes back)", () => {
  for (const balA of [5_000_000_000n, 800n]) {
    const { pre, post } = depositPrepIxs({ owner, mintA: NATIVE_MINT, mintB: OTHER, mintLp: LP, maxA: 800n, maxB: 5n, balA, balB: null });
    assert.deepEqual(kinds(pre), ["ata", "ata", "ata"]);
    assert.ok(closes(post[0]));
  }
});

test("deposit, no SOL side: no wrap, no close", () => {
  const { pre, post } = depositPrepIxs({ owner, mintA: OTHER, mintB: DST, mintLp: LP, maxA: 5n, maxB: 5n, balA: null, balB: null });
  assert.deepEqual(kinds(pre), ["ata", "ata", "ata"]);
  assert.deepEqual(post, []);
});

// ---- payouts: withdraw, CLMM decrease / collect / close ----

test("payout with a SOL side closes whatever the balance was; no SOL side closes nothing", () => {
  const sol = payoutPrepIxs(owner, [OTHER, NATIVE_MINT]);
  assert.deepEqual(kinds(sol.pre), ["ata", "ata"]);
  assert.ok(sol.post.length === 1 && closes(sol.post[0]));
  const plain = payoutPrepIxs(owner, [OTHER, DST]);
  assert.deepEqual(kinds(plain.pre), ["ata", "ata"]);
  assert.deepEqual(plain.post, []);
});

test("nativePrepIxs: the same mint twice ensures once; a spend on a non-native mint is never wrapped", () => {
  const { pre, post } = nativePrepIxs({ owner, ensure: [NATIVE_MINT, NATIVE_MINT, OTHER], spend: [{ mint: OTHER, needed: 99n, balance: 0n }] });
  assert.deepEqual(kinds(pre), ["ata", "ata"]);
  assert.equal(post.length, 1);
});
