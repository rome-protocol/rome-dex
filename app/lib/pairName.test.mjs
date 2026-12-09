import test from "node:test";
import assert from "node:assert/strict";
import { pairLabel, priceLine } from "./pairName.mjs";

test("the quote token is last: USDC, else SOL", () => {
  assert.equal(pairLabel("USDC", "SOL"), "SOL / USDC");
  assert.equal(pairLabel("SOL", "USDC"), "SOL / USDC");
  assert.equal(pairLabel("USDC", "ETH"), "ETH / USDC");
  assert.equal(pairLabel("tROME", "SOL"), "tROME / SOL");
  assert.equal(pairLabel("SOL", "mSOL"), "mSOL / SOL");
  assert.equal(pairLabel("tRDA", "tRDB"), "tRDA / tRDB");
});

test("a price is written 1 first = N second, turned round when the pair is named the other way", () => {
  const f = (n) => String(Number(n.toPrecision(4)));
  assert.equal(priceLine("SOL", "USDC", 200.12, f), "1 SOL = 200.1 USDC");
  assert.equal(priceLine("USDC", "SOL", 0.01, f), "1 SOL = 100 USDC");
  assert.equal(priceLine("USDC", "SOL", 0, f), "");
});
