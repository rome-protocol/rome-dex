import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createPriceSource, priceRow } from "./pricing.mjs";
import { createPythReader } from "./pythPrice.mjs";
import { FeedDownError } from "../lib/oracleGateway.mjs";
import { PYTH_FEED_IDS, PYTH_STALE_AFTER_SECONDS, decodePriceUpdateV2, pythFeedAccount } from "../lib/pyth.mjs";
import { POOL30, USDC, WSOL } from "./helpers.mjs";

// Real PriceUpdateV2 accounts (lib/fixtures): the reader parses the bytes with the app's own pythPriceFromAccount.
const FX = JSON.parse(fs.readFileSync(new URL("../lib/fixtures/pyth-price-updates.devnet.json", import.meta.url), "utf8"));
const sol = FX.accounts["SOL/USD"];
const solBytes = Buffer.from(sol.data, "base64");
const publishedAt = decodePriceUpdateV2(solBytes).publishTime;
const solUsd = decodePriceUpdateV2(solBytes).price;

const POOL = { ...POOL30, solanaRpc: "http://sol.invalid", pythShard: 1 };
const fresh = (price = 150) => ({ price, decimals: 8, updatedAt: 1000, stale: false, source: "pyth" });

test("the Pyth reader asks for the account of the pool's shard and prices it with the app's parser", async () => {
  const asked = [];
  const rpcFor = () => ({ accountsInfo: async (keys) => { asked.push(...keys); return { slot: 1, accounts: [{ data: solBytes, owner: sol.owner }] }; } });
  const read = createPythReader(rpcFor);
  const r = await read("SOL/USD", { solanaRpc: "http://sol.invalid", pythShard: 1 }, publishedAt + 10);
  assert.deepEqual(asked, [pythFeedAccount(PYTH_FEED_IDS["SOL/USD"], 1).toBase58()]);
  assert.equal(r.price, solUsd);
  assert.equal(r.stale, false);
  assert.equal((await read("SOL/USD", { solanaRpc: "x", pythShard: 1 }, publishedAt + PYTH_STALE_AFTER_SECONDS + 1)).stale, true);
});

test("the Pyth reader: no account, an account of another program, or another feed's bytes is no price", async () => {
  const read = (account) => createPythReader(() => ({ accountsInfo: async () => ({ slot: 1, accounts: [account] }) }))("SOL/USD", { solanaRpc: "x", pythShard: 1 }, publishedAt);
  assert.equal(await read(null), null);
  assert.equal(await read({ data: solBytes, owner: "11111111111111111111111111111111" }), null);
  assert.equal(await read({ data: Buffer.from(FX.accounts["ETH/USD"].data, "base64"), owner: sol.owner }), null);
});

test("a fresh Pyth push price wins; the adapter is not even asked", async () => {
  const asked = [];
  const source = createPriceSource({
    fetchPyth: async (pair, ctx, nowSec) => { asked.push([pair, ctx.solanaRpc, ctx.pythShard, nowSec]); return fresh(150); },
    fetchPrice: async () => { throw new Error("the adapter must not be read"); },
    now: () => 5_000_000,
  });
  assert.deepEqual(await source.forPool(POOL), { A: 1, B: 150, feedDown: false });
  assert.deepEqual(asked, [["SOL/USD", "http://sol.invalid", 1, 5000]]);
});

test("Pyth wins over an adapter that answers a different price", async () => {
  const source = createPriceSource({ fetchPyth: async () => fresh(150), fetchPrice: async () => ({ price: 99, updatedAt: 9 }) });
  assert.equal((await source.forPool(POOL)).B, 150);
});

test("a stale Pyth price falls back to the adapter", async () => {
  const source = createPriceSource({ fetchPyth: async () => ({ ...fresh(150), stale: true }), fetchPrice: async () => ({ price: 99, updatedAt: 9 }) });
  assert.deepEqual(await source.forPool(POOL), { A: 1, B: 99, feedDown: false });
});

test("no Pyth account or a price of 0 falls back to the adapter; a failed Pyth read does too and is reported", async () => {
  const gateway = async () => ({ price: 99, updatedAt: 9 });
  for (const fetchPyth of [async () => null, async () => fresh(0)]) {
    assert.equal((await createPriceSource({ fetchPyth, fetchPrice: gateway }).forPool(POOL)).B, 99);
  }
  const logged = [];
  const source = createPriceSource({ fetchPyth: async () => { throw new Error("rpc down"); }, fetchPrice: gateway, onPythDown: (sym, e) => logged.push([sym, e.message]) });
  assert.equal((await source.forPool(POOL)).B, 99);
  assert.deepEqual(logged, [["SOL", "rpc down"]]);
});

test("Pyth stale and the adapter down: the pool estimate, flagged, and the pass goes on", async () => {
  const source = createPriceSource({ fetchPyth: async () => ({ ...fresh(150), stale: true }), fetchPrice: async () => { throw new FeedDownError("execution reverted, StalePriceFeed"); } });
  const prices = await source.forPool({ ...POOL, symbolB: "ETH", decimalsB: 9 });
  assert.deepEqual(prices, { A: 1, B: null, feedDown: true });
  const r = priceRow({ status: "success", kind: "swap", token_a: USDC, amount_a: "2500000", token_b: WSOL, amount_b: "15000000", reserve_a_after: "100000000", reserve_b_after: "2000000000" }, { ...POOL, decimalsB: 9 }, prices);
  assert.equal(r.price_estimated, true);
  assert.equal(r.usd_value, "2.500000");
});

test("a chain with no Pyth shard or Solana RPC in its context, a token Pyth has no feed for, and USDC never read Pyth", async () => {
  const asked = [];
  const source = createPriceSource({ fetchPyth: async (pair) => { asked.push(pair); return fresh(150); }, fetchPrice: async (sym) => (sym === "ODD" ? { price: 7, updatedAt: 9 } : { price: 99, updatedAt: 9 }) });
  assert.equal((await source.forPool({ ...POOL30 })).B, 99); // no solanaRpc / pythShard (the chain was not configured for it)
  assert.deepEqual(asked, []);
  assert.equal((await source.forPool({ ...POOL, symbolB: "ODD", evmRpc: "http://e2.invalid" })).B, 7); // no Pyth feed id for ODD
  assert.deepEqual(asked, []);
  assert.equal((await source.forPool({ ...POOL, evmRpc: "http://e3.invalid" })).A, 1);
  assert.deepEqual(asked, ["SOL/USD"]); // USDC is 1, not read
});

test("byMint (open pools) takes the fresh Pyth price too", async () => {
  const source = createPriceSource({ fetchPyth: async () => fresh(150), fetchPrice: async () => { throw new FeedDownError("execution reverted"); } });
  const symbols = new Map([[WSOL, "SOL"]]);
  assert.equal(await source.byMint(WSOL, { symbols, evmRpc: "e", feeds: {}, solanaRpc: "http://sol.invalid", pythShard: 1 }), 150);
});

test("the Pyth price is cached like the adapter's: one read inside the ttl", async () => {
  let reads = 0, clock = 0;
  const source = createPriceSource({ now: () => clock, ttlMs: 1000, fetchPyth: async () => { reads++; return fresh(150); }, fetchPrice: async () => null });
  await source.forPool(POOL); await source.forPool(POOL);
  assert.equal(reads, 1);
  clock = 2000;
  await source.forPool(POOL);
  assert.equal(reads, 2);
});
