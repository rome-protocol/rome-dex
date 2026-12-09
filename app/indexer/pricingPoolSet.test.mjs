// A token with no oracle feed that the chain names in pricing.poolPrices is priced from that one pool's latest recorded reserves. Fakes only: no chain, no database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPriceSource, priceRow, pricesForExtra } from "./pricing.mjs";
import { FeedDownError } from "../lib/oracleGateway.mjs";
import { createMemoryStore } from "./store.mjs";
import { buildPools } from "./pools.mjs";
import { configuredMintSymbols } from "../lib/priceByMint.mjs";
import { poolSetRules } from "../lib/poolPrice.mjs";
import { poolSetChain, FIX } from "../lib/fixtures/poolSetChain.mjs";

const { rome: ROME, sol: SOL } = FIX;
const chain = poolSetChain();
const poolSet = poolSetRules(chain);
const symbols = configuredMintSymbols(chain);
const ctx = { symbols, evmRpc: "x", feeds: chain.oracle.feeds, poolSet };
// 1000 ROME against 2000 USDC: ROME is $2 and the USDC side is $2000 deep (floor $1000)
const NAMED = { reserveA: "1000000000000", reserveB: "2000000000" };
const feed = async (sym) => (sym === "SOL" ? { price: 100 } : null);
const source = (over = {}) => createPriceSource({ fetchPrice: feed, latestReserves: async (pool) => (pool === FIX.namedPool ? NAMED : null), ...over });

test("byMint: a token with no feed is priced from its named pool's latest reserves; a feed price always wins", async () => {
  assert.equal(await source().byMint(FIX.rome, ctx), 2);
  assert.equal(await source({ fetchPrice: async (sym) => (sym === "ROME" ? { price: 7 } : null) }).byMint(FIX.rome, ctx), 7);
});

test("byMint: no rule, no reserves recorded, or a pool below minDepthUsd gives no price; a partner feed that is down still fails the read", async () => {
  assert.equal(await source().byMint(FIX.rome, { ...ctx, poolSet: [] }), null);
  assert.equal(await source({ latestReserves: async () => null }).byMint(FIX.rome, ctx), null);
  assert.equal(await source({ latestReserves: async () => ({ ...NAMED, reserveB: "999000000" }) }).byMint(FIX.rome, ctx), null);
  assert.equal(await createPriceSource({ fetchPrice: feed }).byMint(FIX.rome, ctx), null); // no reserves source wired
  const staleSet = poolSet.map((r) => ({ ...r, partner: "SOL" }));
  await assert.rejects(source({ fetchPrice: async () => { throw new FeedDownError("execution reverted"); } }).byMint(FIX.rome, { ...ctx, poolSet: staleSet }), FeedDownError);
});

test("byMint: only the named pool prices the token, and no other pool's reserves are asked for", async () => {
  const asked = [];
  await source({ latestReserves: async (pool) => { asked.push(pool); return NAMED; } }).byMint(FIX.rome, ctx);
  assert.deepEqual(asked, [FIX.namedPool]);
});

test("forPool: a configured pool holding the token gets both sides priced; priceRow then counts the token in tvl_usd_after", async () => {
  const [deep] = buildPools([chain]).filter((p) => p.swapState === FIX.deepPool); // ROME / SOL
  const prices = await source().forPool(deep);
  assert.deepEqual(prices, { A: 2, B: 100, feedDown: false });
  const row = { status: "success", kind: "add_liquidity", token_a: ROME, amount_a: "1000000000", token_b: SOL, amount_b: "1000000000", reserve_a_after: "5000000000000", reserve_b_after: "50000000000" };
  const priced = priceRow(row, deep, prices);
  assert.equal(priced.tvl_usd_after, "15000.000000"); // 5000 ROME x 2 + 50 SOL x 100
  assert.equal(priceRow(row, deep, await source({ latestReserves: async () => null }).forPool(deep)).tvl_usd_after, "5000.000000"); // without the rule's price: the SOL side only
});

test("pricesForExtra: a concentrated or open pool is priced through its chain's context, including the named pool", async () => {
  assert.deepEqual(await pricesForExtra(source(), { mintA: FIX.rome, mintB: FIX.usdc, priceCtx: ctx }), { A: 2, B: 1, feedDown: false });
});

test("buildPools carries the chain's rules for the pool's tokens", () => {
  assert.deepEqual(buildPools([chain])[0].poolSet, poolSet);
});

test("memory store latestReserves: the newest successful row of that pool, else null", async () => {
  const store = createMemoryStore();
  const row = (n, over) => ({ solana_signature: `s${n}`, ix_index: 0, slot: n, block_time: n, pool: FIX.namedPool, status: "success", reserve_a_after: `${n}`, reserve_b_after: `${n * 2}`, ...over });
  for (const r of [row(1), row(3), row(2), row(4, { status: "failed" }), row(5, { pool: FIX.deepPool }), row(6, { reserve_a_after: null })]) store.state.actions.set(`${r.solana_signature}:0`, r);
  assert.deepEqual(await store.latestReserves(FIX.namedPool), { reserveA: "3", reserveB: "6" });
  assert.equal(await store.latestReserves("nope"), null);
});
