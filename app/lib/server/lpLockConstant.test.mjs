import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MINIMUM_LP_SUPPLY as SDK } from "../../../sdk/quote.mjs";
import { MINIMUM_LP_SUPPLY as APP } from "./poolSnapshot.mjs";
import { MINIMUM_LP_SUPPLY as OPEN } from "../openLiquidity.mjs";

// The off-chain copies of the program's virtual LP lock must equal the program constant.
test("MINIMUM_LP_SUPPLY in the sdk and the app equals the program constant", () => {
  const src = readFileSync(fileURLToPath(new URL("../../../program/src/curve/calculator.rs", import.meta.url)), "utf8");
  const m = src.match(/pub const MINIMUM_LP_SUPPLY:\s*u64\s*=\s*([0-9_]+)\s*;/);
  assert.ok(m, "the program constant is found");
  const program = BigInt(m[1].replaceAll("_", ""));
  assert.equal(SDK, program);
  assert.equal(APP, program);
  assert.equal(OPEN, program); // the open pools' Add / Remove screen and Positions count the same lock
});
