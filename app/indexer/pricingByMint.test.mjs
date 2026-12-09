// A price follows the MINT, never a symbol. No chain call: the feed read is a fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPriceSource } from "./pricing.mjs";
import { FeedDownError } from "../lib/oracleGateway.mjs";
import { USDC, WSOL } from "./helpers.mjs";

const FAKE = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs"; // a token that calls itself USDC

test("byMint: only a mint the chain configures is priced, by the symbol the chains file gives that mint; a look-alike is not", async () => {
  const asked = [];
  const src = createPriceSource({ fetchPrice: async (sym) => { asked.push(sym); return sym === "SOL" ? { price: 150 } : null; } });
  const ctx = { evmRpc: "http://evm.invalid", feeds: {}, symbols: new Map([[USDC, "USDC"], [WSOL, "SOL"]]) };
  assert.equal(await src.byMint(USDC, ctx), 1);
  assert.equal(await src.byMint(WSOL, ctx), 150);
  assert.equal(await src.byMint(FAKE, ctx), null);
  assert.deepEqual(asked, ["SOL"]); // the fake asked nothing; USDC needs no feed
});

test("byMint: a configured token with no feed has no price", async () => {
  const src = createPriceSource({ fetchPrice: async () => null });
  assert.equal(await src.byMint(WSOL, { evmRpc: "x", feeds: {}, symbols: new Map([[WSOL, "tROME"]]) }), null);
});

test("byMint: a feed that is down still throws FeedDownError: only a real oracle price counts for the open-listing rule, never an estimate", async () => {
  const src = createPriceSource({ fetchPrice: async () => { throw new FeedDownError("execution reverted"); } });
  await assert.rejects(src.byMint(WSOL, { evmRpc: "x", feeds: {}, symbols: new Map([[WSOL, "SOL"]]) }), FeedDownError);
});
