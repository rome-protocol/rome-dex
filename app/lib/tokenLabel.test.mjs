import test from "node:test";
import assert from "node:assert/strict";
import { tokenTag, labelSymbol, needsSwapAnyway, reviewTokenBlocks, reviewFacts, UNVERIFIED, LOOKALIKE } from "./tokenLabel.mjs";

const MINT = "CLZWabcdefghijklmnopqrstuvwxyz12345678kvVH";
const REAL = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";

test("tokenTag: nothing for a verified token or when the answer does not say (switch off)", () => {
  assert.equal(tokenTag({ verified: true, lookalikeOf: null }), null);
  assert.equal(tokenTag({}), null);
  assert.equal(tokenTag(undefined), null);
  assert.equal(tokenTag(null), null);
});

test("tokenTag: Unverified when the token is in neither the registry nor Jupiter's list", () => {
  assert.equal(tokenTag({ verified: false, lookalikeOf: null }), UNVERIFIED);
  assert.equal(UNVERIFIED, "Unverified");
});

test("tokenTag: a look-alike is named as one (it is unverified too, but the tag says more)", () => {
  assert.equal(tokenTag({ verified: false, lookalikeOf: REAL }), LOOKALIKE);
  assert.equal(tokenTag({ verified: true, lookalikeOf: REAL }), LOOKALIKE);
  assert.equal(LOOKALIKE, "Look-alike");
});

test("labelSymbol: a look-alike carries a short-address suffix, once", () => {
  assert.equal(labelSymbol("USDC", MINT, REAL), "USDC (CLZW…kvVH)");
  assert.equal(labelSymbol("USDC (CLZW…kvVH)", MINT, REAL), "USDC (CLZW…kvVH)"); // the server already added it
  assert.equal(labelSymbol("FOO", MINT, null), "FOO");
  assert.equal(labelSymbol("FOO", MINT, undefined), "FOO");
});

test("needsSwapAnyway: a token with a tag on either side", () => {
  assert.equal(needsSwapAnyway([{ verified: true }, { verified: true }]), false);
  assert.equal(needsSwapAnyway([{ verified: true }, { verified: false }]), true);
  assert.equal(needsSwapAnyway([{ verified: true, lookalikeOf: REAL }, undefined]), true);
  assert.equal(needsSwapAnyway([undefined, undefined]), false);
});

test("reviewFacts: an unverified token shows its symbol, tag, address, and that it has no USD price", () => {
  const f = reviewFacts({ symbol: "FOO", mint: MINT, verified: false, lookalikeOf: null }, { priced: false });
  assert.equal(f.tag, "Unverified");
  assert.equal(f.address, MINT);
  assert.deepEqual(f.lines, ["No USD price"]);
});

test("reviewFacts: a look-alike says it has the same symbol as the listed token", () => {
  const f = reviewFacts({ symbol: "USDC", mint: MINT, verified: false, lookalikeOf: REAL }, { priced: false, listedSymbol: "USDC" });
  assert.equal(f.tag, "Look-alike");
  assert.deepEqual(f.lines, ["Same symbol as listed USDC. Different token.", "No USD price"]);
});

test("reviewFacts: no USD line when the token has a price", () => {
  const f = reviewFacts({ symbol: "FOO", mint: MINT, verified: false, lookalikeOf: null }, { priced: true });
  assert.deepEqual(f.lines, []);
});

test("reviewTokenBlocks: a tagged token has a block; an unlisted pool has one for its unconfigured tokens even when verified", () => {
  const sol = { verified: true, configured: true }, zed = { verified: true, configured: false }, foo = { verified: false, configured: false };
  assert.deepEqual(reviewTokenBlocks([zed, sol], false), [false, false]); // listed, both verified
  assert.deepEqual(reviewTokenBlocks([sol, foo], false), [false, true]);
  assert.deepEqual(reviewTokenBlocks([zed, sol], true), [true, false]); // unlisted, both verified
  assert.deepEqual(reviewTokenBlocks([sol, foo], true), [false, true]);
  assert.deepEqual(reviewTokenBlocks([sol, { verified: true, configured: true }], true), [true, true]); // unlisted, both configured: both
  assert.deepEqual(reviewTokenBlocks([undefined, undefined], true), [false, false]);
});
