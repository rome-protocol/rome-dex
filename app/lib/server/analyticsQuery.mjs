// analyticsQuery.mjs: what /api/analytics reads from the indexer's `actions` table, and how it becomes the response. The queries take a `query(text, params)` function (a pg pool in the app, anything in tests); shapeAnalytics is pure.
// Volume is the USD value of swaps (usd_value, priced when the swap was indexed); a pool's fees are that volume times
// its trade fee rate. Daily buckets are UTC days, oldest first, the last one today. Daily TVL is the last action of the
// day (reserves after, valued at index time), carried forward over quiet days.
// The configured simple pools' rows are in `actions` (Civitas reads that table); the concentrated pools' and the listed open pools' are in `pool_actions` (migration 007, switch
// analytics-pools). With extra pools the same five questions are asked of that table and the answers are added: the pool addresses differ, so nothing is counted twice.
export const DAY = 86_400;
export const DAYS = 30;
export const RECENT = 50;
const ORDER_NEWEST = "block_time DESC, slot DESC, solana_signature DESC, ix_index DESC";

const num = (v) => (v == null ? 0 : Number(v));

/** The five questions about one table's pools (`actions` or `pool_actions`: the same columns). */
function askTable(query, table, pools, nowSec, windowStart) {
  const swap = "kind = 'swap'";
  return Promise.all([
    query(
      `SELECT pool,
         count(*) FILTER (WHERE ${swap}) AS swaps,
         count(*) FILTER (WHERE ${swap} AND lane = 'evm') AS evm_swaps,
         count(*) FILTER (WHERE ${swap} AND lane = 'solana') AS sol_swaps,
         coalesce(sum(usd_value) FILTER (WHERE ${swap}), 0) AS vol_all,
         coalesce(sum(usd_value) FILTER (WHERE ${swap} AND lane = 'evm'), 0) AS evm_vol,
         coalesce(sum(usd_value) FILTER (WHERE ${swap} AND lane = 'solana'), 0) AS sol_vol,
         coalesce(sum(usd_value) FILTER (WHERE ${swap} AND block_time > $2 - ${DAY}), 0) AS vol_24h,
         coalesce(sum(usd_value) FILTER (WHERE ${swap} AND block_time > $2 - ${7 * DAY}), 0) AS vol_7d,
         coalesce(sum(usd_value) FILTER (WHERE ${swap} AND block_time > $2 - ${30 * DAY}), 0) AS vol_30d,
         min(block_time) AS first_time
       FROM ${table} WHERE pool = ANY($1) AND status = 'success' GROUP BY pool`,
      [pools, nowSec],
    ),
    query(
      `SELECT pool, block_time / ${DAY} AS day, coalesce(sum(usd_value), 0) AS vol
       FROM ${table} WHERE pool = ANY($1) AND status = 'success' AND ${swap} AND block_time >= $2 GROUP BY pool, day`,
      [pools, windowStart],
    ),
    query(
      `SELECT DISTINCT ON (pool, block_time / ${DAY}) pool, block_time / ${DAY} AS day, tvl_usd_after
       FROM ${table} WHERE pool = ANY($1) AND status = 'success' AND tvl_usd_after IS NOT NULL AND block_time >= $2
       ORDER BY pool, block_time / ${DAY}, slot DESC, solana_signature DESC, ix_index DESC`,
      [pools, windowStart],
    ),
    query(
      `SELECT DISTINCT ON (pool) pool, tvl_usd_after
       FROM ${table} WHERE pool = ANY($1) AND status = 'success' AND tvl_usd_after IS NOT NULL AND block_time < $2
       ORDER BY pool, slot DESC, solana_signature DESC, ix_index DESC`,
      [pools, windowStart],
    ),
    query(
      `SELECT block_time, slot, ix_index, pool, kind, lane, status, trader, token_a, amount_a::text AS amount_a, token_b, amount_b::text AS amount_b, usd_value, solana_signature, rubicon_tx_hash
       FROM ${table} WHERE pool = ANY($1) ORDER BY ${ORDER_NEWEST} LIMIT ${RECENT}`,
      [pools],
    ),
  ]);
}

// Newest first, the order of ORDER_NEWEST.
const newer = (a, b) => Number(b.block_time) - Number(a.block_time) || Number(b.slot ?? 0) - Number(a.slot ?? 0) || (a.solana_signature < b.solana_signature ? 1 : a.solana_signature > b.solana_signature ? -1 : 0) || Number(b.ix_index ?? 0) - Number(a.ix_index ?? 0);

/**
 * @param {(text: string, params: any[]) => Promise<{ rows: any[] }>} query
 * @param {string[]} pools swap state addresses of the chain's configured pools (table `actions`)
 * @param {number} nowSec
 * @param {string[]} [extraPools] the addresses of the chain's other pools (table `pool_actions`); none: that table is not asked
 */
export async function readAnalyticsRows(query, pools, nowSec, extraPools = []) {
  const windowStart = (Math.floor(nowSec / DAY) - (DAYS - 1)) * DAY;
  const [main, extra, through] = await Promise.all([
    askTable(query, "actions", pools, nowSec, windowStart),
    extraPools.length > 0 ? askTable(query, "pool_actions", extraPools, nowSec, windowStart) : Promise.resolve(null),
    query("SELECT slot, block_time FROM indexed_through LIMIT 1", []),
  ]);
  const [agg, daily, tvlDaily, tvlBefore, recent] = main.map((r, i) => [...r.rows, ...(extra ? extra[i].rows : [])]);
  return { agg, daily, tvlDaily, tvlBefore, recent: extra ? recent.sort(newer).slice(0, RECENT) : recent, through: through.rows[0] ?? null, windowStart };
}

const short = (trader) => (trader.length > 12 ? `${trader.slice(0, trader.startsWith("0x") ? 6 : 4)}…${trader.slice(-4)}` : trader);

/**
 * @param {{ poolId: number, pairId: string, tier: string, bps: number, symbolA: string, symbolB: string, decimalsA: number, decimalsB: number, mintA: string, mintB: string, swapState: string, feeTradeNum: number, feeTradeDen: number, tvlUsd: number | null, tvlPartial?: boolean, tvlUnpriced?: string | null, lpSupply: string }[]} pools the chain's pools with their live PRICED-value TVL (partial when a token has no oracle price, naming it) and LP supply
 * @param {Awaited<ReturnType<typeof readAnalyticsRows>>} rows
 * @param {number} nowSec
 */
export function shapeAnalytics(pools, rows, nowSec) {
  const aggBy = new Map(rows.agg.map((r) => [r.pool, r]));
  const todayIndex = Math.floor(nowSec / DAY);
  const bucketOf = (day) => Number(day) - (todayIndex - (DAYS - 1)); // 0 = 29 days ago, 29 = today
  const dailyVol = new Map(); // pool -> number[30]
  for (const r of rows.daily) {
    const b = bucketOf(r.day);
    if (b < 0 || b >= DAYS) continue;
    const a = dailyVol.get(r.pool) ?? new Array(DAYS).fill(0);
    a[b] += num(r.vol);
    dailyVol.set(r.pool, a);
  }
  const tvlOnDay = new Map(); // pool -> (bucket -> usd)
  for (const r of rows.tvlDaily) {
    const b = bucketOf(r.day);
    if (b < 0 || b >= DAYS) continue;
    tvlOnDay.set(r.pool, (tvlOnDay.get(r.pool) ?? new Map()).set(b, num(r.tvl_usd_after)));
  }
  const before = new Map(rows.tvlBefore.map((r) => [r.pool, num(r.tvl_usd_after)]));

  const totals = { tvlUsd: 0, tvlPartial: false, volumeUsd24h: 0, volumeUsd7d: 0, volumeUsd30d: 0, volumeUsdAll: 0, feesUsd24h: 0, feesUsd7d: 0, feesUsd30d: 0, feesUsdAll: 0, swapCount: 0, concentratedTvlUsd: 0 };
  const dailyVolumeUsd = new Array(DAYS).fill(0);
  const dailyFeesUsd = new Array(DAYS).fill(0);
  const dailyTvlSum = new Array(DAYS).fill(null);
  let evmSwaps = 0, solSwaps = 0, evmVol = 0, solVol = 0;
  let indexedSince = null;

  const out = pools.map((p) => {
    const a = aggBy.get(p.swapState);
    const rate = p.feeRate ?? p.feeTradeNum / p.feeTradeDen;
    const clmm = p.kind === "clmm";
    const vol = (k) => num(a?.[k]);
    const dv = dailyVol.get(p.swapState) ?? new Array(DAYS).fill(0);
    let carried = before.get(p.swapState) ?? null;
    const dailyTvlUsd = [];
    for (let i = 0; i < DAYS; i++) {
      const v = tvlOnDay.get(p.swapState)?.get(i);
      if (v !== undefined) carried = v;
      dailyTvlUsd.push(carried);
      if (carried !== null) dailyTvlSum[i] = (dailyTvlSum[i] ?? 0) + carried;
    }
    const first = a?.first_time == null ? null : Number(a.first_time);
    if (first !== null) indexedSince = indexedSince === null ? first : Math.min(indexedSince, first);
    const entry = {
      poolId: p.poolId, pairId: p.pairId, tier: p.tier, bps: p.bps, symbolA: p.symbolA, symbolB: p.symbolB,
      tvlUsd: p.tvlUsd, tvlPartial: p.tvlPartial === true, tvlUnpriced: p.tvlUnpriced ?? null,
      volumeUsd24h: vol("vol_24h"), volumeUsd7d: vol("vol_7d"), volumeUsd30d: vol("vol_30d"), volumeUsdAll: vol("vol_all"),
      feesUsd24h: vol("vol_24h") * rate, feesUsd7d: vol("vol_7d") * rate, feesUsd30d: vol("vol_30d") * rate, feesUsdAll: vol("vol_all") * rate,
      aprPct: !clmm && p.tvlUsd != null && p.tvlUsd > 0 && p.tvlPartial !== true ? ((vol("vol_24h") * rate * 365) / p.tvlUsd) * 100 : null,
      swapCount: vol("swaps"), evmSwaps: vol("evm_swaps"), solSwaps: vol("sol_swaps"), evmVolumeUsd: vol("evm_vol"), solVolumeUsd: vol("sol_vol"),
      dailyVolumeUsd: dv, dailyFeesUsd: dv.map((v) => v * rate), dailyTvlUsd,
      lpSupply: p.lpSupply,
      kind: p.kind ?? "simple", address: p.swapState, ...(p.href ? { href: p.href } : {}),
      indexedSinceBlockTime: first,
      truncated: false,
    };
    // The simple pools' TVL and the concentrated pools' are kept apart (the screens name their sum); a concentrated pool with an unpriced token adds nothing.
    if (clmm) totals.concentratedTvlUsd += entry.tvlUsd ?? 0;
    else totals.tvlUsd += entry.tvlUsd ?? 0;
    if (entry.tvlPartial) totals.tvlPartial = true;
    for (const k of ["volumeUsd24h", "volumeUsd7d", "volumeUsd30d", "volumeUsdAll", "feesUsd24h", "feesUsd7d", "feesUsd30d", "feesUsdAll", "swapCount"]) totals[k] += entry[k];
    for (let i = 0; i < DAYS; i++) { dailyVolumeUsd[i] += dv[i]; dailyFeesUsd[i] += dv[i] * rate; }
    evmSwaps += entry.evmSwaps; solSwaps += entry.solSwaps; evmVol += entry.evmVolumeUsd; solVol += entry.solVolumeUsd;
    return entry;
  });

  const totalSwaps = evmSwaps + solSwaps;
  let laneSplit = null;
  if (totalSwaps > 0) {
    const evmPct = evmVol + solVol > 0 ? Math.round((evmVol / (evmVol + solVol)) * 100) : Math.round((evmSwaps / totalSwaps) * 100);
    laneSplit = { evmSwaps, solSwaps, evmVolumeUsd: evmVol, solVolumeUsd: solVol, evmPct, solPct: 100 - evmPct };
  }

  const byState = new Map(pools.map((p) => [p.swapState, p]));
  const recent = rows.recent.map((r) => {
    const p = byState.get(r.pool);
    const side = (mint) => (mint === p.mintA ? { symbol: p.symbolA, decimals: p.decimalsA } : { symbol: p.symbolB, decimals: p.decimalsB });
    const amount = (raw, mint) => (raw == null || mint == null ? null : Number(raw) / 10 ** side(mint).decimals);
    return {
      time: Number(r.block_time), poolId: p.poolId, ...(p.href ? { href: p.href } : {}), pair: `${p.symbolA} / ${p.symbolB}`, tier: p.tier,
      kind: r.kind, lane: r.lane, status: r.status,
      amountA: amount(r.amount_a, r.token_a), symbolA: r.token_a == null ? null : side(r.token_a).symbol,
      amountB: amount(r.amount_b, r.token_b), symbolB: r.token_b == null ? null : side(r.token_b).symbol,
      usdValue: r.usd_value == null ? null : Number(r.usd_value),
      trader: short(r.trader), signature: r.solana_signature, evmTxHash: r.rubicon_tx_hash ?? null,
    };
  });

  const through = rows.through
    ? { slot: Number(rows.through.slot), blockTime: rows.through.block_time == null ? null : Number(rows.through.block_time), lagSeconds: rows.through.block_time == null ? null : Math.max(0, nowSec - Number(rows.through.block_time)) }
    : null;

  return {
    ok: true,
    pools: out,
    totals,
    dailyVolumeUsd,
    dailyFeesUsd,
    dailyTvlUsd: dailyTvlSum,
    laneSplit,
    recent,
    indexedThrough: through,
    indexedSinceBlockTime: indexedSince,
    truncated: false,
    generatedAt: nowSec,
  };
}
