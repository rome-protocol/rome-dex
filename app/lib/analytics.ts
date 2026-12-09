// analytics.ts: the /api/analytics answer for one chain. The numbers come from the DEX indexer's database
// (lib/server/analyticsQuery.mjs); nothing here reads the chain's transaction history. The pool's current TVL and LP supply
// come from the pool snapshot (lib/chain.ts) priced with Rome's oracle feeds. One answer per chain is kept for 60 seconds.
import { buildTiers, poolState, readSnapshot } from "./chain";
import { decodePool } from "./clmm-quote";
import { clmmPoolsView } from "./server/clmmView.mjs";
import { clmmTvl, poolTvl } from "./poolTvl.mjs";
import { fetchPrices } from "./oracle";
import { poolSetRules, withPoolSetPrices } from "./poolPrice.mjs";
import type { ChainConfig } from "./chains/types";
import { analyticsDb } from "./server/analyticsDb.mjs";
import { readAnalyticsRows, shapeAnalytics } from "./server/analyticsQuery.mjs";
import { analyticsExtraPools, withLiveTvl } from "./server/analyticsPools.mjs";
import { openPoolsServing } from "./server/openBook.mjs";
import { readChains } from "./chains/server.mjs";
import { featureOn } from "./features.mjs";
import { configuredMintSymbols } from "./priceByMint.mjs";

const TTL_MS = 60_000;

export interface PoolIndex {
  poolId: number;
  pairId: string;
  tier: string;
  bps: number;
  symbolA: string;
  symbolB: string;
  tvlUsd: number | null;
  tvlPartial: boolean;          // the value counts only the side with an oracle price
  tvlUnpriced: string | null;   // the token with no oracle price when tvlPartial
  volumeUsd24h: number;
  volumeUsd7d: number;
  volumeUsd30d: number;
  volumeUsdAll: number;
  feesUsd24h: number;
  feesUsd7d: number;
  feesUsd30d: number;
  feesUsdAll: number;
  aprPct: number | null;       // annualized fees_24h / TVL
  swapCount: number;
  evmSwaps: number;
  solSwaps: number;
  evmVolumeUsd: number;
  solVolumeUsd: number;
  dailyVolumeUsd: number[];    // 30 UTC days, oldest to newest (the last is today)
  dailyFeesUsd: number[];
  dailyTvlUsd: (number | null)[]; // the pool's TVL at the end of each of those days (the last action's reserves at index-time prices)
  lpSupply: string;            // effective LP supply (mint supply + the 1,000 locked units) — what the program prices LP on
  indexedSinceBlockTime: number | null;
  truncated: boolean;          // always false: the indexer reads the whole history
  kind?: "simple" | "clmm";    // concentrated pools are counted when the analytics-pools switch is on
  address?: string;            // the pool's address
  href?: string;               // the pool's page (concentrated pools and open pools)
}

/** One action in the recent list. */
export interface RecentAction {
  time: number;
  poolId: number;
  href?: string;               // the pool's page when it is not /pools/<poolId> (a concentrated pool, an open pool)
  pair: string;
  tier: string;
  kind: "swap" | "add_liquidity" | "remove_liquidity" | "create_pool";
  lane: "solana" | "evm";
  status: "success" | "failed";
  amountA: number | null;      // swap: what went in; liquidity and pool creation: the first token
  symbolA: string | null;
  amountB: number | null;
  symbolB: string | null;
  usdValue: number | null;
  trader: string;              // shortened
  signature: string;           // the Solana transaction, for the explorer
  evmTxHash: string | null;    // the EVM transaction hash of an EVM-wallet action (null for a Solana-wallet action)
}

export interface AnalyticsResult {
  ok: true;
  pools: PoolIndex[];
  totals: {
    tvlUsd: number;
    tvlPartial: boolean;
    volumeUsd24h: number;
    volumeUsd7d: number;
    volumeUsd30d: number;
    volumeUsdAll: number;
    feesUsd24h: number;
    feesUsd7d: number;
    feesUsd30d: number;
    feesUsdAll: number;
    swapCount: number;
    concentratedTvlUsd?: number; // the priced concentrated pools' vaults; tvlUsd above counts simple pools only
  };
  dailyVolumeUsd: number[];    // protocol-wide, 30 UTC days oldest to newest
  dailyFeesUsd: number[];
  dailyTvlUsd: (number | null)[];
  laneSplit: {
    evmSwaps: number;
    solSwaps: number;
    evmVolumeUsd: number;
    solVolumeUsd: number;
    evmPct: number;            // by volume; falls back to count when volume is 0
    solPct: number;
  } | null;
  recent: RecentAction[];      // the 50 newest actions
  indexedThrough: { slot: number; blockTime: number | null; lagSeconds: number | null } | null;
  indexedSinceBlockTime: number | null;
  truncated: boolean;
  generatedAt: number;
  allPools?: boolean;          // true when the answer counts every pool (concentrated and listed open pools): the activity rows then name their wallet type
}

/** The site has no indexer database to read (local dev), or it cannot be read right now. The message is for the reader of the page. */
export class AnalyticsUnavailableError extends Error {}
/** The instance has no database behind it at all (as opposed to a database that cannot be read right now). */
export class AnalyticsNoDatabaseError extends AnalyticsUnavailableError {}

type PriceMap = Record<string, number | null>;

async function priceMap(cfg: ChainConfig): Promise<PriceMap> {
  const p = await fetchPrices(["USDC", "SOL", "ETH", ...poolSetRules(cfg).map((r) => r.symbol)], cfg.evmRpc, cfg.oracle.feeds);
  const out: PriceMap = {};
  for (const [k, v] of Object.entries(p)) out[k] = v?.price ?? null;
  out.WUSDC = out.USDC; out.WSOL = out.SOL; out.WETH = out.ETH; // wrapper aliases share the underlying feed
  // A token with no feed that the chain prices from one named pool (lib/poolPrice.mjs); a feed price wins, no snapshot for a moment is no price.
  return withPoolSetPrices(out, cfg, (pool) => { try { return readSnapshot(cfg).tiers.get(pool) ?? null; } catch { return null; } });
}

// One answer per chain, kept for TTL_MS; calls that arrive while one is being built share it.
const answers = new Map<string, { at: number; data: AnalyticsResult }>();
const building = new Map<string, Promise<AnalyticsResult>>();

async function build(cfg: ChainConfig, db: NonNullable<ReturnType<typeof analyticsDb>>): Promise<AnalyticsResult> {
  const nowSec = Math.floor(Date.now() / 1000);
  const tiers = buildTiers(cfg);
  const prices = await priceMap(cfg).catch((): PriceMap => ({}));
  const pools = await Promise.all(tiers.map(async (t) => {
    // The snapshot or a feed may be missing for a moment: the pool still shows its history, without a live TVL.
    const s = await poolState(cfg, t).catch(() => null);
    // PRICED VALUE (lib/poolTvl.mjs): the sides with an oracle price, never a price inferred from the pool; one unpriced side makes the figure partial.
    const pa = prices[t.symbolA ?? t.symbols?.A ?? ""] ?? null;
    const pb = prices[t.symbolB ?? t.symbols?.B ?? ""] ?? null;
    const val = s ? poolTvl({ reserveA: s.reserveA, reserveB: s.reserveB, decimalsA: t.decimalsA, decimalsB: t.decimalsB }, pa, pb) : null;
    const tvlUsd = val ? val.usd : null;
    const tvlUnpriced = val?.unpriced === "A" ? (s?.symbolA ?? t.symbols?.A ?? "A") : val?.unpriced === "B" ? (s?.symbolB ?? t.symbols?.B ?? "B") : null;
    return {
      poolId: t.poolId, pairId: t.pairId, tier: t.tier, bps: t.bps,
      symbolA: s?.symbolA ?? t.symbols?.A ?? "A", symbolB: s?.symbolB ?? t.symbols?.B ?? "B",
      decimalsA: t.decimalsA, decimalsB: t.decimalsB, mintA: t.mintA, mintB: t.mintB, swapState: t.swapState,
      feeTradeNum: t.feeTradeNum, feeTradeDen: t.feeTradeDen,
      tvlUsd, tvlPartial: val?.partial === true, tvlUnpriced, lpSupply: s?.lpSupply ?? "0",
    };
  }));
  // Switch analytics-pools: the chain's concentrated pools and the listed open pools join the answer. Off: the answer is exactly what it was.
  const all = analyticsPoolsOn();
  let extra: any[] = [];
  if (all) {
    const query = (text: string, params: unknown[]) => db.query(text, params);
    const symbols = configuredMintSymbols(cfg);
    const priceOfMint = (mint: string) => { const sym = symbols.get(mint); return sym ? prices[sym] ?? null : null; };
    const live = clmmLive(cfg, prices);
    extra = withLiveTvl(await analyticsExtraPools({ cfg, query, open: openPoolsServing(process.env) === "on", chains: readChains() }), priceOfMint).map((p: any) => {
      if (p.source !== "configured") return p;
      const v = live.get(p.swapState);
      const whole = v != null && v.usd != null;
      return { ...p, tvlUsd: whole ? v.usd : null, tvlPartial: !whole, tvlUnpriced: whole ? null : (priceOfMint(p.mintA) == null ? p.symbolA : p.symbolB) };
    });
  }
  const rows = await readAnalyticsRows((text, params) => db.query(text, params), tiers.map((t) => t.swapState), nowSec, extra.map((p) => p.swapState));
  const result = shapeAnalytics([...pools, ...extra], rows, nowSec) as AnalyticsResult;
  if (all) result.allPools = true;
  else result.totals.concentratedTvlUsd = concentratedTvl(cfg, prices);
  return result;
}

/** The switch as the server sees it: plainly on (a wallet list is off: the figures are the same for every viewer). */
function analyticsPoolsOn(): boolean {
  return featureOn(process.env, "analytics-pools");
}

// Each configured concentrated pool's value from its two vaults (the same rule as the Pools page: both tokens need an oracle price), by pool address.
function clmmLive(cfg: ChainConfig, prices: PriceMap): Map<string, { usd: number | null }> {
  const out = new Map<string, { usd: number | null }>();
  if (!cfg.clmm || cfg.clmm.pools.length === 0) return out;
  try {
    const view = clmmPoolsView(cfg.clmm.pools, readSnapshot(cfg).accounts, decodePool);
    cfg.clmm.pools.forEach((c, i) => {
      const v = view[i];
      out.set(c.pool, { usd: clmmTvl({ vault0: v?.vault0 ?? null, vault1: v?.vault1 ?? null, decimals0: c.decimals0, decimals1: c.decimals1 }, prices[c.symbol0] ?? null, prices[c.symbol1] ?? null) });
    });
  } catch { /* no snapshot for a moment: no figure for these pools this time */ }
  return out;
}

// The same two-vault sum the Pools page makes for a concentrated row (both tokens need an oracle price), so both pages name one TVL.
function concentratedTvl(cfg: ChainConfig, prices: PriceMap): number {
  if (!cfg.clmm || cfg.clmm.pools.length === 0) return 0;
  try {
    const view = clmmPoolsView(cfg.clmm.pools, readSnapshot(cfg).accounts, decodePool);
    return cfg.clmm.pools.reduce((sum, c, i) => {
      const v = view[i];
      const usd = clmmTvl({ vault0: v?.vault0 ?? null, vault1: v?.vault1 ?? null, decimals0: c.decimals0, decimals1: c.decimals1 }, prices[c.symbol0] ?? null, prices[c.symbol1] ?? null);
      return sum + (usd ?? 0);
    }, 0);
  } catch { return 0; } // no snapshot for a moment: the figure is simple pools only
}

/** The chain's analytics, from the indexer's database (cached 60 s per chain in this process). Throws AnalyticsUnavailableError when there is no database or it cannot be read. */
export async function getAnalytics(cfg: ChainConfig): Promise<AnalyticsResult> {
  const db = analyticsDb();
  if (!db) throw new AnalyticsNoDatabaseError("Analytics needs the indexer database, which is not set up on this server.");
  const hit = answers.get(cfg.chainId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.data;
  const inFlight = building.get(cfg.chainId);
  if (inFlight) return inFlight;
  const started = build(cfg, db)
    .then((data) => { answers.set(cfg.chainId, { at: Date.now(), data }); return data; })
    // Never the database's own text: it can name the host.
    .catch(() => { throw new AnalyticsUnavailableError("Analytics cannot be read right now."); })
    .finally(() => building.delete(cfg.chainId));
  building.set(cfg.chainId, started);
  return started;
}
