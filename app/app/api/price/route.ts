// Price API — pure read, no signing. Returns live USD prices: Pyth read on
// the chain's Solana RPC first (the push-oracle accounts of the chain's pythShard), Rome's Chainlink-compatible gateway feeds as
// the fallback (lib/oracle.ts::fetchPrices). A symbol neither source prices
// maps to null (graceful: the UI shows no USD value). Powers the app's USD
// wiring. Per-chain: feeds + both RPCs come from the active chain config.
//
// Resilience: the oracle read can be slow under load, which used to hang every
// price-dependent page. We serve a short-TTL in-memory cache (keyed per chain +
// symbol, bounded in size) and bound each upstream read with a timeout — a slow oracle returns the
// last-known price (or null) instead of stalling the page. Helps users + e2e.
// Only the chain's configured symbols are priced, at most PRICE_MAX_SYMBOLS per request (lib/server/priceRoute.mjs).
import { NextResponse } from "next/server";
import { fetchPrices } from "@/lib/oracle";
import { resolveChain } from "@/lib/chains/server.mjs";
import { routedFetch } from "@/lib/server/solanaRpc.mjs";
import { errorResponse } from "@/lib/server/apiError";
import { instrumentRoute } from "@/lib/server/appMetrics.mjs";
import { createPriceResolver } from "@/lib/server/priceResolve.mjs";
import { answerPrice } from "@/lib/server/priceRoute.mjs";
import { readPriceSettings } from "@/lib/server/apiSettings.mjs";
import { withPoolPrices } from "@/lib/server/priceApprox.mjs";
import { buildTiers, readSnapshot } from "@/lib/chain";
import type { ChainConfig } from "@/lib/chains/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Entry = Awaited<ReturnType<typeof fetchPrices>>[string];
const UPSTREAM_TIMEOUT_MS = 4_000;
const SETTINGS = readPriceSettings();
// The short cache, the single shared upstream read per set of symbols, the timeout and the stale-or-null fallback live in
// lib/server/priceResolve.mjs (tested there). The chain's Solana RPC goes through the router, as before.
const resolve = createPriceResolver<Entry>({
  fetchPrices: (symbols, evmRpc, feeds, solanaRpc, pythShard) => fetchPrices(symbols, evmRpc, feeds, solanaRpc, pythShard, routedFetch(solanaRpc) as typeof fetch),
  ttlMs: SETTINGS.ttlMs,
  maxEntries: SETTINGS.maxEntries,
  timeoutMs: UPSTREAM_TIMEOUT_MS,
});

// A token the oracle does not price gets its named pool's price (chains.yaml pricing.poolPrices, marked "pool-set"), else an approximate price from the
// deepest configured pool that pairs it with a priced token (lib/poolPrice.mjs, the one rule for every screen and the indexer; marked "pool").
// An unreadable snapshot just means no price.
function poolsOf(cfg: ChainConfig) {
  try {
    const snap = readSnapshot(cfg);
    return buildTiers(cfg).flatMap((t) => {
      const n = snap.tiers.get(t.swapState);
      return n ? [{ swapState: t.swapState, symbolA: t.symbols?.A ?? t.symbolA ?? "A", symbolB: t.symbols?.B ?? t.symbolB ?? "B", reserveA: n.reserveA, reserveB: n.reserveB, decimalsA: t.decimalsA, decimalsB: t.decimalsB }] : [];
    });
  } catch { return []; }
}
// The resolver takes the chain config, so priceApprox never handles the Solana address itself.
const resolveFor = (list: string[], cfg: ChainConfig) => resolve(list, cfg.chainId, cfg.evmRpc, cfg.oracle.feeds, cfg.solanaRpc, cfg.oracle.pythShard);
const resolveWithPools = withPoolPrices(resolveFor as never, poolsOf) as (list: string[], cfg: ChainConfig) => Promise<Record<string, Entry | null>>;

// GET /api/price?symbol=SOL&chain=<chainId>        → { symbol, price, decimals, updatedAt, stale }
// GET /api/price?symbols=SOL,USDC,ETH&chain=<chainId> → { prices: { SOL: {...}|null, ... } }
async function get(req: Request) {
  try {
    const url = new URL(req.url);
    const cfg = resolveChain(url.searchParams.get("chain"));
    const { status, body } = await answerPrice({ params: url.searchParams, cfg, resolve: (list) => resolveWithPools(list, cfg), maxSymbols: SETTINGS.maxSymbols });
    return NextResponse.json(body, { status });
  } catch (e: unknown) {
    return errorResponse(e);
  }
}

export const GET = instrumentRoute("/api/price", get);
