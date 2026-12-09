// USD prices for the app. Two sources, one shape:
//   1. Pyth, read on the SOLANA side from the chain's own RPC (lib/pyth.mjs —
//      the push oracle's PriceUpdateV2 accounts). Primary.
//   2. Rome's Chainlink-compatible Oracle Gateway feeds via eth_call on the
//      EVM RPC (the code below; TypeScript twin of sdk/oracle.mjs, which stays
//      gateway-only for external EVM consumers). Fallback.
// `fetchPrices` reads both and picks per symbol (pyth.mjs::choosePrice): a
// fresh Pyth price wins, a fresh gateway price beats a stale Pyth one, the
// freshest available is shown flagged stale, else null (no USD, swaps
// unaffected). A chain whose cluster has no push oracle just falls back.
//
// Gateway details:
// Chainlink AggregatorV3: latestRoundData() 0xfeaf968c → 5 uint256 words
// (roundId, answer, startedAt, updatedAt, answeredInRound); decimals() 0x313ce567.
// Feed addresses come from the active ChainConfig (cfg.oracle.feeds, keyed by
// pair like "SOL/USD"), canonical in registry chains/<id>/oracle.json.

import { PYTH_FEED_IDS, fetchPythPrices, choosePrice } from "./pyth.mjs";
import { STALE_AFTER_SECONDS, SYMBOL_TO_PAIR, feedFor, fetchGatewayPrice } from "./oracleGateway.mjs";

export { STALE_AFTER_SECONDS, feedFor };

export interface PriceResult {
  price: number;
  decimals: number;
  updatedAt: number;
  stale: boolean;
  answer: string;
  address: string;
  /** Which source produced this figure. */
  source?: "pyth" | "gateway";
  /** Pyth only: the publisher confidence interval, in price units. */
  conf?: number;
}

// Read a live price for a feed pair OR token symbol (lib/oracleGateway.mjs). Returns null when no feed
// maps to the symbol (graceful: the caller renders no USD value).
export const fetchPrice = fetchGatewayPrice as (symbolOrPair: string, rpc: string, feeds: Record<string, string>) => Promise<PriceResult | null>;

/// Gateway-only map (per-feed containment: a reverting adapter costs exactly
/// its own figure — one dead feed took down the whole analytics page).
async function fetchGatewayPrices(symbols: string[], rpc: string, feeds: Record<string, string>): Promise<Record<string, PriceResult | null>> {
  const out: Record<string, PriceResult | null> = {};
  await Promise.all(symbols.map(async (s) => {
    try {
      out[s] = await fetchPrice(s, rpc, feeds);
    } catch {
      out[s] = null;
    }
  }));
  return out;
}

/// The "X/USD" pair a symbol prices as (feed-table independent — Pyth feeds
/// are keyed by pair too). Null when the symbol is not one we price.
export function pairFor(symbol: string | null | undefined): string | null {
  if (!symbol) return null;
  const s = String(symbol).trim();
  if (s.includes("/")) return s;
  return (SYMBOL_TO_PAIR as Record<string, string>)[s.toUpperCase()] ?? null;
}

/// Does the app price this symbol at all (Pyth feed OR gateway feed)?
export function isPriced(symbol: string | null | undefined, feeds: Record<string, string>): boolean {
  const pair = pairFor(symbol);
  return feedFor(symbol, feeds) != null || (pair != null && pair in PYTH_FEED_IDS);
}

/** Live USD prices for `symbols`: Pyth from the Solana RPC (when given) and
 *  the gateway from the EVM RPC (when the chain has feeds), chosen per symbol
 *  by `choosePrice`. Without `solanaRpc` this is the gateway-only read.
 *  `pythShard` is the chain's push-oracle shard (chains.yaml oracle.pythShard), required with `solanaRpc`.
 *  `solanaFetch` sends the Pyth read; the server passes the routed fetch (lib/server/solanaRpc.mjs). */
export async function fetchPrices(symbols: string[], rpc: string, feeds: Record<string, string>, solanaRpc?: string, pythShard?: number, solanaFetch?: typeof fetch): Promise<Record<string, PriceResult | null>> {
  const [gateway, pyth] = await Promise.all([
    fetchGatewayPrices(symbols, rpc, feeds),
    solanaRpc && pythShard !== undefined ? fetchPythPrices(Array.from(new Set(symbols.map(pairFor).filter((p): p is string => p != null))), solanaRpc, pythShard, undefined, solanaFetch) : Promise.resolve({} as Record<string, PriceResult | null>),
  ]);
  const out: Record<string, PriceResult | null> = {};
  for (const s of symbols) {
    const pair = pairFor(s);
    out[s] = choosePrice(pair ? (pyth[pair] ?? null) : null, gateway[s] ?? null) as PriceResult | null;
  }
  return out;
}
