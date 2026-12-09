import test from "node:test";
import assert from "node:assert/strict";
import * as sdk from "../../sdk/quote.mjs";
import * as ts from "./quote.ts";

const RESERVE = 1_000_000_000n;

// On the 25/5 tier a dust exact-out funds both min-1 fees, and exact-in of the quoted
// input delivers at least the requested output. The SDK and the TS mirror agree.
test("exact-out dust: gross-up funds the min-1 fees and round-trips through exact-in", () => {
  for (let out = 1n; out <= 400n; out++) {
    const a = sdk.quoteExactOut({ amountOut: out, reserveIn: RESERVE, reserveOut: RESERVE });
    const b = ts.quoteExactOut({ amountOut: out, reserveIn: RESERVE, reserveOut: RESERVE });
    assert.deepEqual(a, b);
    const inn = sdk.quoteExactIn({ amountIn: a.amountIn, reserveIn: RESERVE, reserveOut: RESERVE });
    assert.ok(inn.amountOut >= out, `out ${out}: exact-in of ${a.amountIn} delivers ${inn.amountOut}`);
    assert.deepEqual(inn, ts.quoteExactIn({ amountIn: a.amountIn, reserveIn: RESERVE, reserveOut: RESERVE }));
  }
});

test("exact-out of 1 unit costs 4: curve input 2 plus the two min-1 fees", () => {
  const q = sdk.quoteExactOut({ amountOut: 1n, reserveIn: RESERVE, reserveOut: RESERVE });
  assert.equal(q.amountIn, 4n);
  assert.equal(q.feePaid, 2n);
});
