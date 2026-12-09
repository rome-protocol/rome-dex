// poolTags: one chip per kind on a pool row (not one per token), and liquidityReviewText: the facts line of the review of an add.
import test from "node:test";
import assert from "node:assert/strict";
import { poolTags, liquidityReviewText } from "./tokenLabel.mjs";

const REAL = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const unv = (symbol) => ({ symbol, mint: "M" + symbol, verified: false, lookalikeOf: null });
const ver = (symbol) => ({ symbol, mint: "M" + symbol, verified: true, lookalikeOf: null });
const look = (symbol) => ({ symbol, mint: "M" + symbol, verified: false, lookalikeOf: REAL });

test("poolTags: two unverified tokens give ONE Unverified chip, whose tooltip names both", () => {
  const tags = poolTags(unv("89uo…MBLD"), unv("Hzvx…hxHn"));
  assert.deepEqual(tags.map((t) => t.tag), ["Unverified"]);
  assert.equal(tags[0].tip, "89uo…MBLD and Hzvx…hxHn are unverified");
});

test("poolTags: one unverified token names it; verified tokens give no chip; a missing answer gives none", () => {
  assert.deepEqual(poolTags(unv("FOO"), ver("SOL")), [{ tag: "Unverified", tip: "FOO is unverified", look: false }]);
  assert.deepEqual(poolTags(ver("A"), ver("B")), []);
  assert.deepEqual(poolTags(undefined, null), []);
});

test("poolTags: Look-alike is its own chip next to Unverified, never merged into it", () => {
  const tags = poolTags(look("USDC (CLZW…kvVH)"), unv("FOO"));
  assert.deepEqual(tags.map((t) => t.tag), ["Look-alike", "Unverified"]);
  assert.equal(tags[0].tip, "USDC (CLZW…kvVH) is a look-alike");
  assert.equal(tags[0].look, true);
  assert.equal(poolTags(look("X"), look("Y"))[0].tip, "X and Y are look-alikes");
  assert.equal(poolTags(look("X"), look("Y")).length, 1);
});

const review = (unlisted, a, b) => Object.assign({ unlisted }, { tokenA: a }, { tokenB: b });
test("liquidityReviewText: the facts of an add, terse: not listed, and which token is unverified", () => {
  assert.equal(liquidityReviewText(review(true, unv("89uo…MBLD"), ver("SOL"))), "Not listed. 89uo…MBLD is unverified.");
  assert.equal(liquidityReviewText(review(true, ver("USDC"), ver("SOL"))), "Not listed.");
  assert.equal(liquidityReviewText(review(false, look("USDC (CLZW…kvVH)"), ver("SOL"))), "USDC (CLZW…kvVH) is a look-alike.");
  assert.equal(liquidityReviewText(review(true, unv("A"), unv("B"))), "Not listed. A and B are unverified.");
  assert.equal(liquidityReviewText(review(true, null, null)), "Not listed.");
});

test("liquidityReviewText: a listing that could not be checked is never called Not listed", () => {
  const r = (a, b) => ({ unlisted: false, listingUnknown: true, tokenA: a, tokenB: b });
  assert.equal(liquidityReviewText(r(ver("USDC"), ver("SOL"))), "Couldn't check the listing.");
  assert.equal(liquidityReviewText(r(unv("A"), ver("SOL"))), "Couldn't check the listing. A is unverified.");
  assert.equal(liquidityReviewText(r(null, null)), "Couldn't check the listing.");
});
