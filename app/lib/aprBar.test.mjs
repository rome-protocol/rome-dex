import { test } from "node:test";
import assert from "node:assert/strict";
import { aprFill } from "./aprBar.mjs";

test("the APR bar is a straight scale: 100% or more fills it, half of that is half", () => {
  assert.equal(aprFill(100), 1);
  assert.equal(aprFill(847), 1);
  assert.equal(aprFill(50), 0.5);
  assert.equal(aprFill(14), 0.14);
});

test("no figure, a zero, a negative or a non-number leaves the bar empty", () => {
  for (const v of [null, undefined, 0, -5, NaN, Infinity]) assert.equal(aprFill(v), 0);
});
