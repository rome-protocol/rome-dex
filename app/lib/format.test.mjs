import test from "node:test";
import assert from "node:assert/strict";
import { fmtUsd, fmtShare } from "./format.ts";

test("table dollars: cents under 1,000, one decimal compact from 1,000", () => {
  assert.equal(fmtUsd(524.81), "$524.81");
  assert.equal(fmtUsd(999.99), "$999.99");
  assert.equal(fmtUsd(1742), "$1.7K");
  assert.equal(fmtUsd(17_432), "$17.4K");
  assert.equal(fmtUsd(8760), "$8.8K");
  assert.equal(fmtUsd(2_410_000), "$2.41M");
  assert.equal(fmtUsd(999_990), "$1.00M");
  assert.equal(fmtUsd(0), "$0.00");
  assert.equal(fmtUsd(0.004), "<$0.01");
  assert.equal(fmtUsd(NaN), "—");
});

test("a pool share: two decimals, and a tiny stake reads <0.01%", () => {
  assert.equal(fmtShare(12.3456), "12.35%");
  assert.equal(fmtShare(0.0001), "<0.01%");
  assert.equal(fmtShare(0.01), "0.01%");
  assert.equal(fmtShare(0), "0%");
});
