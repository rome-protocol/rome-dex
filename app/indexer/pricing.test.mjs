import { test } from "node:test";
import assert from "node:assert/strict";
import { createPriceSource, priceRow } from "./pricing.mjs";
import { FeedDownError, fetchGatewayPrice } from "../lib/oracleGateway.mjs";
import { POOL30, USDC, WSOL } from "./helpers.mjs";

const row = (over) => ({ status: "success", kind: "swap", token_a: USDC, amount_a: "2500000", token_b: WSOL, amount_b: "15000000", reserve_a_after: "100000000", reserve_b_after: "2000000000", ...over });

test("a swap is worth what went in, whichever token that is", () => {
  const prices = { A: 1, B: 150 };
  assert.equal(priceRow(row(), POOL30, prices).usd_value, "2.500000");
  assert.equal(priceRow(row({ token_a: WSOL, amount_a: "1000000000", token_b: USDC, amount_b: "150000000" }), POOL30, prices).usd_value, "150.000000");
});

test("liquidity and pool creation add both sides up; TVL is the reserves after, in USD", () => {
  const r = priceRow(row({ kind: "add_liquidity", token_a: USDC, token_b: WSOL, amount_a: "1000000", amount_b: "2000000000" }), POOL30, { A: 1, B: 150 });
  assert.equal(r.usd_value, "301.000000");
  assert.equal(r.tvl_usd_after, "400.000000"); // 100 USDC + 2 SOL x 150
  assert.equal(priceRow(row({ kind: "create_pool" }), POOL30, { A: 1, B: 150 }).usd_value, "4.750000"); // 2.5 USDC + 0.015 SOL x 150
});

test("TVL is the priced value: a token with no feed counts nothing and the priced side is never doubled", () => {
  // 100 USDC against 2 units of a coin with no feed: the pool's TVL history is the $100 that has a price.
  const r = priceRow(row(), POOL30, { A: 1, B: null });
  assert.equal(r.tvl_usd_after, "100.000000");
  assert.equal(priceRow(row(), POOL30, { A: null, B: 150 }).tvl_usd_after, "300.000000"); // 2 x 150 on the priced side only
  // the volume figure keeps the pool estimate for the unpriced side
  assert.equal(priceRow(row({ kind: "add_liquidity", token_a: USDC, token_b: WSOL, amount_a: "1000000", amount_b: "2000000000" }), POOL30, { A: 1, B: null }).usd_value, "101.000000");
});

test("no price for either token, or a failed row: no USD, never a made-up number", () => {
  assert.equal(priceRow(row(), POOL30, { A: 1, B: null }).usd_value, "2.500000"); // the input side is USDC
  assert.equal(priceRow(row(), POOL30, { A: null, B: null }).tvl_usd_after, null);
  assert.equal(priceRow(row({ reserve_a_after: null, reserve_b_after: null }), POOL30, { A: 1, B: null }).tvl_usd_after, null);
  const failed = priceRow(row({ status: "failed", amount_a: null }), POOL30, { A: 1, B: 150 });
  assert.deepEqual([failed.usd_value, failed.tvl_usd_after], [null, null]);
});

test("USDC is 1 without a feed; other tokens read the gateway feed and are cached; no feed is null; a read error throws", async () => {
  let reads = 0;
  let clock = 0;
  const source = createPriceSource({ now: () => clock, ttlMs: 1000, fetchPrice: async (symbol) => { reads++; if (symbol === "SOL") return { price: 150 }; if (symbol === "BAD") throw new Error("down"); return null; } });
  assert.deepEqual(await source.forPool(POOL30), { A: 1, B: 150, feedDown: false });
  await source.forPool(POOL30);
  assert.equal(reads, 1);
  clock = 2000;
  await source.forPool(POOL30);
  assert.equal(reads, 2);
  assert.deepEqual(await source.forPool({ ...POOL30, symbolB: "ODD" }), { A: 1, B: null, feedDown: false });
  await assert.rejects(source.forPool({ ...POOL30, symbolB: "BAD" }), /down/);
});

const ETH_POOL = { ...POOL30, symbolB: "ETH", decimalsB: 9 }; // 100 USDC against 2 ETH in the reserves of row()
const revert = () => { throw new FeedDownError("eth_call 0xfeed: execution reverted, StalePriceFeed"); };

test("a reverting feed does not throw: the side has no price, the pool's own rate prices the row, and the row is flagged estimated", async () => {
  const source = createPriceSource({ fetchPrice: async () => revert() });
  const prices = await source.forPool(ETH_POOL);
  assert.deepEqual(prices, { A: 1, B: null, feedDown: true });
  const r = priceRow(row({ kind: "add_liquidity", token_a: USDC, token_b: WSOL, amount_a: "1000000", amount_b: "2000000000" }), ETH_POOL, prices);
  assert.equal(r.price_estimated, true);
  assert.equal(r.usd_value, "101.000000"); // 1 USDC + 2 ETH at the pool's rate of 50 USDC
  assert.equal(r.tvl_usd_after, null); // never half a pool
  assert.equal(priceRow(row(), ETH_POOL, prices).usd_value, "2.500000");
});

test("neither side priced: null USD and the flag, no throw", async () => {
  const source = createPriceSource({ fetchPrice: async () => revert() });
  const both = { ...ETH_POOL, symbolA: "SOL" };
  const prices = await source.forPool(both);
  assert.deepEqual(prices, { A: null, B: null, feedDown: true });
  const r = priceRow(row(), both, prices);
  assert.deepEqual([r.usd_value, r.tvl_usd_after, r.price_estimated], [null, null, true]);
});

test("a feed that never published (updatedAt 0) or answers 0 is down; a read error of any other kind still throws", async () => {
  const log = [];
  const never = createPriceSource({ fetchPrice: async () => ({ price: 150, updatedAt: 0 }), onFeedDown: (sym) => log.push(sym) });
  assert.equal((await never.forPool(POOL30)).feedDown, true);
  assert.deepEqual(log, ["SOL"]);
  const zero = createPriceSource({ fetchPrice: async () => ({ price: 0, updatedAt: 5 }) });
  assert.equal((await zero.forPool(POOL30)).B, null);
  const rpcDown = createPriceSource({ fetchPrice: async () => { throw new Error("fetch failed"); } });
  await assert.rejects(rpcDown.forPool(POOL30), /fetch failed/);
});

test("the feed recovers: the real price is used and the row is not estimated", async () => {
  let down = true;
  let clock = 0;
  const source = createPriceSource({ now: () => clock, ttlMs: 1000, fetchPrice: async () => (down ? revert() : { price: 3000, updatedAt: 9 }) });
  assert.equal((await source.forPool(ETH_POOL)).feedDown, true);
  down = false;
  const prices = await source.forPool(ETH_POOL); // a down answer is never cached
  assert.deepEqual(prices, { A: 1, B: 3000, feedDown: false });
  const r = priceRow(row({ kind: "add_liquidity", token_a: USDC, token_b: WSOL, amount_a: "1000000", amount_b: "2000000000" }), ETH_POOL, prices);
  assert.deepEqual([r.price_estimated, r.usd_value], [false, "6001.000000"]);
});

test("a feed that has not updated for 1,800 s but is within the adapter's limit prices normally: the indexer has no cap of its own", async () => {
  const word = (n) => BigInt(n).toString(16).padStart(64, "0");
  const real = globalThis.fetch;
  const at = Math.floor(Date.now() / 1000) - 1800;
  globalThis.fetch = async (_url, init) => {
    const data = JSON.parse(init.body).params[0].data;
    return { json: async () => ({ result: data === "0xfeaf968c" ? "0x" + word(1) + word(15_000_000_000) + word(at) + word(at) + word(1) : "0x" + word(8) }) };
  };
  try {
    const source = createPriceSource({ fetchPrice: fetchGatewayPrice });
    assert.deepEqual(await source.forPool({ ...POOL30, evmRpc: "http://rpc.invalid", feeds: { "SOL/USD": "0x01" } }), { A: 1, B: 150, feedDown: false });
  } finally {
    globalThis.fetch = real;
  }
});

test("a reverting eth_call is a FeedDownError, any other JSON-RPC error is an ordinary failure", async () => {
  const real = globalThis.fetch;
  const feeds = { "SOL/USD": "0x01" };
  try {
    globalThis.fetch = async () => ({ json: async () => ({ error: { code: 3, message: "execution reverted: ", data: "0x1087e109" } }) });
    await assert.rejects(fetchGatewayPrice("SOL", "http://rpc.invalid", feeds), FeedDownError);
    globalThis.fetch = async () => ({ json: async () => ({ error: { code: -32000, message: "rate limited" } }) });
    await assert.rejects(fetchGatewayPrice("SOL", "http://rpc.invalid", feeds), (e) => !(e instanceof FeedDownError));
  } finally {
    globalThis.fetch = real;
  }
});

test("a swap of a token with no feed is worth what the priced token paid out, not the post-swap pool rate", () => {
  // 100 tokens / 100 USDC; selling 50 tokens pays 33.33 USDC and leaves 150 tokens / 66.67 USDC (post-swap rate would say $22.22).
  const pool = { ...POOL30, decimalsA: 6, decimalsB: 6 }; // A = USDC (priced), B = the unpriced token
  const sell = row({ token_a: WSOL, amount_a: "50000000", token_b: USDC, amount_b: "33333333", reserve_a_after: "66666667", reserve_b_after: "150000000" });
  const r = priceRow(sell, pool, { A: 1, B: null });
  assert.equal(r.usd_value, "33.333333");
  // the other direction: the priced token goes in, so it is worth what went in
  const buy = row({ token_a: USDC, amount_a: "33333333", token_b: WSOL, amount_b: "50000000", reserve_a_after: "133333333", reserve_b_after: "50000000" });
  assert.equal(priceRow(buy, pool, { A: 1, B: null }).usd_value, "33.333333");
});
