// pricing.mjs: the USD side of a row, priced when the row is indexed. USDC is 1; every other token comes from the Pyth push-oracle
// account on the chain's configured shard (indexer/pythPrice.mjs) when it is fresh, else from Rome's on-chain oracle gateway feeds
// (lib/oracleGateway.mjs); never from a Pyth web API. A token with no feed that the chain names in
// `pricing.poolPrices` is priced from that one pool's latest recorded reserves (lib/poolPrice.mjs); the feed always wins.
import { FeedDownError, SYMBOL_TO_PAIR } from "../lib/oracleGateway.mjs";
import { PYTH_FEED_IDS } from "../lib/pyth.mjs";
import { poolSetPrice, priceAViaPool } from "../lib/poolPrice.mjs";
import { clmmTvl, poolTvl } from "../lib/poolTvl.mjs";
const USDC = new Set(["USDC", "WUSDC"]);

/**
 * Prices of a pool's two tokens: a number, or null when the token has no feed or its feed is down (the adapter reverts, as it does when its own on-chain maxStaleness has
 * passed, or it has no round or a price of 0); `feedDown` then says so, and the row is written estimated (priceRow). The Pyth path applies the app's limit, PYTH_STALE_AFTER_SECONDS; the adapter
 * path sets none of its own: the adapter's on-chain maxStaleness is the judge. A read that fails any other way (RPC down, bad answer) throws, so the caller retries later instead of writing a row on a guess.
 * `byMint` stays strict (it throws FeedDownError) because the open-listing rule needs a real oracle price.
 * @param {{ fetchPrice: (symbol: string, rpc: string, feeds: Record<string, string>) => Promise<{ price: number } | null>, fetchPyth?: (pair: string, ctx: { solanaRpc: string, pythShard: number }, nowSec: number) => Promise<{ price: number, stale: boolean } | null>, latestReserves?: (pool: string) => Promise<{ reserveA: string, reserveB: string } | null>, ttlMs?: number, now?: () => number, onFeedDown?: (symbol: string, e: Error) => void, onPythDown?: (symbol: string, e: unknown) => void }} deps
 *   fetchPyth: the Pyth push account of the chain's shard (the app's parser and staleness limit). A fresh price wins; a stale or absent one, a price of 0 or a failed read
 *   (`onPythDown` hears of it) falls to `fetchPrice`, the adapter. It is read only for a token Pyth has a feed for, on a chain whose context names `solanaRpc` and `pythShard`.
 *   latestReserves: the store's recorded reserves of a named pool; absent, no token is priced from a pool.
 */
export function createPriceSource({ fetchPrice, fetchPyth, latestReserves, ttlMs = 30_000, now = Date.now, onFeedDown, onPythDown }) {
  const cache = new Map();
  async function one(symbol, pool) {
    if (USDC.has(symbol)) return 1;
    const key = `${pool.evmRpc}|${symbol}`;
    const hit = cache.get(key);
    if (hit && now() - hit.at < ttlMs) return hit.price;
    const pair = SYMBOL_TO_PAIR[symbol.toUpperCase()];
    if (fetchPyth && PYTH_FEED_IDS[pair] && pool.solanaRpc && Number.isInteger(pool.pythShard)) {
      const p = await fetchPyth(pair, pool, Math.floor(now() / 1000)).catch((e) => { onPythDown?.(symbol, e); return null; });
      if (p && !p.stale && p.price > 0) { cache.set(key, { at: now(), price: p.price }); return p.price; }
    }
    const down = (e) => { onFeedDown?.(symbol, e); return e; };
    const r = await fetchPrice(symbol, pool.evmRpc, pool.feeds).catch((e) => { throw e instanceof FeedDownError ? down(e) : e; });
    if (r && (r.updatedAt === 0 || !(r.price > 0))) throw down(new FeedDownError(`the ${symbol} price feed has no price`));
    const price = r ? r.price : null;
    cache.set(key, { at: now(), price });
    return price;
  }
  // The named-pool price of a token the feed does not price: its rule's pool reserves x the partner's feed price (null: no rule, no partner price, no reserves, too shallow).
  async function named(mint, ctx) {
    const rule = ctx.poolSet?.find((r) => r.mint === mint);
    if (!rule || !latestReserves) return null;
    const usdPartner = await one(rule.partner, ctx);
    const reserves = usdPartner > 0 ? await latestReserves(rule.pool) : null;
    return reserves ? poolSetPrice(rule, reserves, usdPartner) : null;
  }
  // A price, or null with feedDown set when that feed is down; every other error goes on to the caller.
  const tolerate = async (state, get) => {
    try { return await get(); } catch (e) { if (!(e instanceof FeedDownError)) throw e; state.feedDown = true; return null; }
  };
  return {
    /**
     * The USD price of a token by its MINT (open pools): only a mint the chain configures has a price, through the symbol the chains
     * file gives that exact mint. A token that merely calls itself "USDC" is not a configured mint and gets null. Never prices by a
     * symbol read from anywhere else.
     * @param {string} mint
     * @param {{ symbols: Map<string, string>, evmRpc: string, feeds: Record<string, string>, solanaRpc?: string, pythShard?: number, poolSet?: object[] }} ctx symbols: configured mint -> symbol; poolSet: the chain's poolSetRules
     * @returns {Promise<number | null>}
     */
    async byMint(mint, { symbols, evmRpc, feeds, solanaRpc, pythShard, poolSet }) {
      const symbol = symbols.get(mint);
      if (!symbol) return null;
      const ctx = { evmRpc, feeds, solanaRpc, pythShard, poolSet };
      return (await one(symbol, ctx)) ?? (await named(mint, ctx));
    },
    /** @returns {Promise<{ A: number | null, B: number | null, feedDown: boolean }>} */
    async forPool(pool) {
      const state = { feedDown: false };
      const A = await tolerate(state, async () => (await one(pool.symbolA, pool)) ?? (await named(pool.mintA, pool)));
      const B = await tolerate(state, async () => (await one(pool.symbolB, pool)) ?? (await named(pool.mintB, pool)));
      return { A, B, feedDown: state.feedDown };
    },
  };
}

/**
 * The prices of a pool that is followed beyond the chains file's tiers (a concentrated pool, a listed open pool): its two mints, priced through the chain it is
 * priced on (`pool.priceCtx`: that chain's configured mint symbols, EVM RPC and feeds). A mint the chain does not configure has no price.
 * @param {{ byMint(mint: string, ctx: object): Promise<number | null> }} source createPriceSource's result
 * @param {{ mintA: string, mintB: string, priceCtx: { symbols: Map<string, string>, evmRpc: string, feeds: Record<string, string>, solanaRpc?: string, pythShard?: number } }} pool
 * @returns {Promise<{ A: number | null, B: number | null, feedDown: boolean }>} a mint whose feed is down has no price and sets feedDown
 */
export async function pricesForExtra(source, pool) {
  let feedDown = false;
  const price = (mint) => source.byMint(mint, pool.priceCtx).catch((e) => { if (!(e instanceof FeedDownError)) throw e; feedDown = true; return null; });
  return { A: await price(pool.mintA), B: await price(pool.mintB), feedDown };
}

const usd = (raw, decimals, price) => (raw == null || price == null ? null : (Number(raw) / 10 ** decimals) * price);
const text = (n) => (n == null || !Number.isFinite(n) ? null : n.toFixed(6));

// The shared USD rule (lib/poolPrice.mjs): a token with no oracle feed is priced from this pool's own rate x the other token's oracle price. Used for the VOLUME figure (usd_value) only, never for TVL.
function withPoolEstimate(row, pool, prices) {
  const { A, B } = prices;
  if ((A == null) === (B == null)) return prices;
  const reserves = { reserveA: row.reserve_a_after, reserveB: row.reserve_b_after, decimalsA: pool.decimalsA, decimalsB: pool.decimalsB };
  if (reserves.reserveA == null || reserves.reserveB == null) return prices;
  if (A == null) return { A: priceAViaPool(reserves, B), B };
  return { A, B: priceAViaPool({ reserveA: reserves.reserveB, reserveB: reserves.reserveA, decimalsA: pool.decimalsB, decimalsB: pool.decimalsA }, A) };
}

/**
 * Fills usd_value, tvl_usd_after and price_estimated on a row. price_estimated is true on a successful row priced while a feed was down: its USD is the pool's own rate
 * against the other token's oracle price (or null when neither token has a price), and tvl_usd_after is null, never half a pool. A swap is worth what went in when that token has a feed, else what the
 * feed-priced token paid out; liquidity and pool creation are worth both sides. tvl_usd_after is the priced value of the reserves after (feed prices only).
 * @param {object} row an action row from parseDexTx
 * @param {{ mintA: string, decimalsA: number, decimalsB: number }} pool
 * @param {{ A: number | null, B: number | null }} prices
 */
export function priceRow(row, pool, prices) {
  const out = { ...row, usd_value: null, tvl_usd_after: null, price_estimated: false };
  if (row.status !== "success") return out;
  const feedDown = prices.feedDown === true;
  out.price_estimated = feedDown;
  const feed = prices;
  // A pool with `noEstimate` (an open pool, a concentrated pool) is never valued from its own rate: a side with no oracle price has no value.
  if (!pool.noEstimate) prices = withPoolEstimate(row, pool, prices);
  const side = (mint, p) => (mint === pool.mintA ? { d: pool.decimalsA, p: p.A } : { d: pool.decimalsB, p: p.B });
  if (row.kind === "swap") {
    // An input token with no feed is worth what the feed-priced token paid out for it (the pool's rate after the swap
    // has moved and would undervalue it). The pool estimate prices the volume figure (usd_value) only, never the TVL.
    const outFeed = side(row.token_b, feed);
    const payoutPriced = side(row.token_a, feed).p == null && outFeed.p != null;
    const s = payoutPriced ? outFeed : side(row.token_a, prices);
    out.usd_value = text(usd(payoutPriced ? row.amount_b : row.amount_a, s.d, s.p));
  } else {
    const a = usd(row.amount_a, pool.decimalsA, prices.A);
    const b = usd(row.amount_b, pool.decimalsB, prices.B);
    out.usd_value = a == null || b == null ? null : text(a + b);
  }
  if (feedDown) return out;
  // TVL is the PRICED VALUE (lib/poolTvl.mjs): the sides that have a feed price, never the pool estimate, never doubled; null when none has one.
  if (row.reserve_a_after != null && row.reserve_b_after != null && pool.kind === "clmm") {
    // A concentrated pool's two vaults are not equal in a band: its value needs both tokens priced (the same rule as the Pools page), else none.
    const v = clmmTvl({ vault0: row.reserve_a_after, vault1: row.reserve_b_after, decimals0: pool.decimalsA, decimals1: pool.decimalsB }, feed.A, feed.B);
    out.tvl_usd_after = text(v);
  } else if (row.reserve_a_after != null && row.reserve_b_after != null) {
    const t = poolTvl({ reserveA: row.reserve_a_after, reserveB: row.reserve_b_after, decimalsA: pool.decimalsA, decimalsB: pool.decimalsB }, feed.A, feed.B);
    out.tvl_usd_after = t ? text(t.usd) : null;
  }
  return out;
}
