import test from "node:test";
import assert from "node:assert/strict";
import { quoteKey, boundQuote } from "./quoteBinding.mjs";

const q = { amountOut: 90n, minOut: 89n };

test("quoteKey: pool, direction and raw amount each change the key", () => {
  const k = quoteKey("POOL1", "AtoB", 100n);
  assert.equal(k, quoteKey("POOL1", "AtoB", 100n));
  assert.notEqual(k, quoteKey("POOL2", "AtoB", 100n));
  assert.notEqual(k, quoteKey("POOL1", "BtoA", 100n));
  assert.notEqual(k, quoteKey("POOL1", "AtoB", 1000n));
});

test("boundQuote: the old quote is not usable for a new amount (debounce window)", () => {
  const held = { key: quoteKey("P", "AtoB", 1n), quote: q };
  assert.equal(boundQuote(held, quoteKey("P", "AtoB", 1n)), q);
  assert.equal(boundQuote(held, quoteKey("P", "AtoB", 100n)), null); // 1 -> 100 must not pair 100 with the minOut of 1
  assert.equal(boundQuote(held, quoteKey("P", "BtoA", 1n)), null);
  assert.equal(boundQuote(held, quoteKey("Q", "AtoB", 1n)), null);
  assert.equal(boundQuote(null, quoteKey("P", "AtoB", 1n)), null);
});

test("boundQuote: a quote that comes back late for an older key is never used", () => {
  const late = { key: quoteKey("P", "AtoB", 1n), quote: q };
  assert.equal(boundQuote(late, quoteKey("P", "AtoB", 2n)), null);
});
