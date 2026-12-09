import { test } from "node:test";
import assert from "node:assert/strict";
import { marketFromSearch, searchForMarket } from "./swapUrl.mjs";

const pairs = [{ pairId: "USDC-SOL" }, { pairId: "tROME-SOL" }];

test("a link names the market and direction; anything else opens the default", () => {
  assert.deepEqual(marketFromSearch("?pair=tROME-SOL&dir=BtoA", pairs), { pairId: "tROME-SOL", dir: "BtoA" });
  assert.deepEqual(marketFromSearch("?pair=tROME-SOL", pairs), { pairId: "tROME-SOL", dir: "AtoB" });
  assert.equal(marketFromSearch("?pair=nope", pairs), null);
  assert.equal(marketFromSearch("", pairs), null);
});

test("the default market and direction keep the address clean; others are written, other parameters stay", () => {
  assert.equal(searchForMarket("", { pairId: "USDC-SOL", dir: "AtoB" }, "USDC-SOL"), "");
  assert.equal(searchForMarket("?pair=tROME-SOL&dir=BtoA", { pairId: "USDC-SOL", dir: "AtoB" }, "USDC-SOL"), "");
  assert.equal(searchForMarket("", { pairId: "tROME-SOL", dir: "BtoA" }, "USDC-SOL"), "pair=tROME-SOL&dir=BtoA");
  assert.equal(searchForMarket("?x=1&dir=BtoA", { pairId: "tROME-SOL", dir: "AtoB" }, "USDC-SOL"), "x=1&pair=tROME-SOL");
  assert.equal(searchForMarket("", { pairId: "USDC-SOL", dir: "BtoA" }, "USDC-SOL"), "pair=USDC-SOL&dir=BtoA");
});
