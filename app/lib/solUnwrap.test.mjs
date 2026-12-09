// solUnwrap.test.mjs — the wSOL account is closed at the end of every Solana-lane transaction that wraps or pays SOL, whatever it held before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { NATIVE_MINT, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as unwrap from "./solUnwrap.mjs";
import { closeWsolIxs, closeWsolIfNativeIxs } from "./solUnwrap.mjs";

const OWNER = new PublicKey("9wJGNGWdFaotGrqBEuAkujhnRi94vyadDS4vz8YeiAds");
const USDC = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const OTHER = new PublicKey("DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263");

test("one CloseAccount, wSOL account -> owner, owner signs; no balance is asked for", () => {
  assert.equal(closeWsolIxs.length, 1, "takes the owner only: the close never depends on a balance read");
  const ixs = closeWsolIxs(OWNER);
  assert.equal(ixs.length, 1);
  const ix = ixs[0];
  assert.ok(ix.programId.equals(TOKEN_PROGRAM_ID));
  assert.equal(ix.data[0], 9, "CloseAccount discriminator");
  assert.ok(ix.keys[0].pubkey.equals(getAssociatedTokenAddressSync(NATIVE_MINT, OWNER)), "closes the wSOL account");
  assert.ok(ix.keys[1].pubkey.equals(OWNER), "the lamports go to the wallet");
  assert.ok(ix.keys[2].pubkey.equals(OWNER) && ix.keys[2].isSigner, "the wallet is the authority");
});

test("the exact-zero rule is gone", () => {
  assert.equal(unwrap.shouldCloseWsol, undefined);
});

test("closeWsolIfNativeIxs: a native leg on either side closes; no native leg closes nothing", () => {
  assert.equal(closeWsolIfNativeIxs(OWNER, [NATIVE_MINT, USDC]).length, 1);
  assert.equal(closeWsolIfNativeIxs(OWNER, [USDC, NATIVE_MINT]).length, 1);
  assert.equal(closeWsolIfNativeIxs(OWNER, [NATIVE_MINT]).length, 1);
  assert.deepEqual(closeWsolIfNativeIxs(OWNER, [USDC, OTHER]), []);
  assert.deepEqual(closeWsolIfNativeIxs(OWNER, []), []);
});
