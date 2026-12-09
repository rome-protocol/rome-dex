// analyticsPools.mjs: the pools Analytics counts beyond the configured simple ones (switch analytics-pools), as the chain's answer needs them:
//   - the chain's concentrated pools (cfg.clmm.pools)
//   - with open pools asked for: the LISTED open simple pools and the LISTED open concentrated pools of the chain, from the same listing the Pools page reads
//     (open_listing: both tokens verified and priced, priced value at or above the floor, not hidden). Unlisted, hidden, unverified and look-alike pools stay out.
// The listing is read once per answer (analytics.ts keeps an answer 60 s per chain). No Next.js imports: the query is passed in.
import { configuredMintSymbols, configuredTokenList } from "../priceByMint.mjs";
import { decodeSwapV2 } from "../swapState.mjs";
import { openPoolId, POOL_COLUMNS, POOL_JOINS, tierLabel, tokenFacts } from "./openBook.mjs";

// LP share of the trade fee by the pool's fee tier (program CURATED_FEE_TIERS): the 0.30% tier is 0.25% to LPs and 0.05% to the protocol.
const LP_BPS_BY_TIER = { 5: 5, 30: 25, 100: 100 };

/** The LP fee rate of a simple pool: its stored state's trade fee, else the tier's LP share; null when neither is known (the pool is left out, never guessed). */
function simpleFeeRate(state, bps) {
  try {
    const d = state ? decodeSwapV2(state) : null;
    if (d && d.isInitialized && Number(d.fees.tradeDen) > 0) return Number(d.fees.tradeNum) / Number(d.fees.tradeDen);
  } catch { /* an unreadable state falls back to the tier */ }
  return bps in LP_BPS_BY_TIER ? LP_BPS_BY_TIER[bps] / 10_000 : null;
}

const LISTED_SQL = `SELECT ${POOL_COLUMNS}, s.data AS state ${POOL_JOINS}
  LEFT JOIN pool_accounts s ON s.address = p.address
  WHERE l.chain_id = $1 AND l.status = 'listed' AND l.listed AND NOT l.hidden
  ORDER BY l.tvl_usd DESC NULLS LAST, p.address`;

/**
 * The extra pools of a chain, one entry each, in the shape shapeAnalytics takes (plus `source`, `listedTvlUsd` for an open pool and `href`, the pool's page).
 * @param {{ cfg: any, query: (text: string, params: unknown[]) => Promise<{ rows: any[] }>, open: boolean, chains?: any[] }} a open: the open-pools switch serves everyone, so listed open pools count;
 *   chains: every served chain (default: this one): a pool configured on ANY of them is left out of the open ones, as the indexer does (it writes that pool's rows to `actions`, not `pool_actions`)
 */
export async function analyticsExtraPools({ cfg, query, open, chains = [cfg] }) {
  const out = [];
  const configured = new Set();
  for (const c of cfg.clmm?.pools ?? []) {
    configured.add(c.pool);
    out.push({
      poolId: openPoolId(c.pool), pairId: `${c.mint0}-${c.mint1}`, tier: `${(c.feePips / 10_000).toFixed(2)}%`, bps: c.feePips / 100, feeRate: c.feePips / 1e6,
      symbolA: c.symbol0, symbolB: c.symbol1, decimalsA: c.decimals0, decimalsB: c.decimals1, mintA: c.mint0, mintB: c.mint1, swapState: c.pool,
      kind: "clmm", source: "configured", href: `/clmm?pool=${c.pool}`, lpSupply: "0",
    });
  }
  if (!open || !cfg.solanaCluster) return out;
  const symbols = configuredMintSymbols(cfg);
  const list = configuredTokenList(cfg);
  for (const c of [cfg, ...chains]) {
    for (const e of c.dex?.tiers ?? []) configured.add(e.swapState);
    for (const e of c.clmm?.pools ?? []) configured.add(e.pool);
  }
  const programs = [["simple", cfg.dex?.dexProgram], ["clmm", cfg.clmm?.program]];
  for (const [kind, program] of programs) {
    if (!program) continue;
    const { rows } = await query(LISTED_SQL, [String(cfg.chainId), cfg.solanaCluster, program]);
    for (const r of rows) {
      if (r.hidden === true || r.status !== "listed" || configured.has(r.address)) continue;
      const a = tokenFacts(r.mint_a, { sym: r.sym_a, name: r.name_a, dec: r.dec_a, tp: r.tp_a, ver: r.ver_a, look: r.look_a }, symbols, list);
      const b = tokenFacts(r.mint_b, { sym: r.sym_b, name: r.name_b, dec: r.dec_b, tp: r.tp_b, ver: r.ver_b, look: r.look_b }, symbols, list);
      if (!a.verified || !b.verified || a.lookalikeOf || b.lookalikeOf) continue; // nothing is headlined until it is listed, and a look-alike is never headlined
      if (a.decimals == null || b.decimals == null) continue;
      configured.add(r.address);
      const bps = Number(r.fee_bps);
      const feeRate = kind === "clmm" ? bps / 10_000 : simpleFeeRate(r.state, bps); // a concentrated pool has no protocol cut
      if (feeRate == null) continue;
      out.push({
        poolId: openPoolId(r.address), pairId: `${r.mint_a}-${r.mint_b}`, tier: tierLabel(bps), bps, feeRate,
        symbolA: a.symbol, symbolB: b.symbol, decimalsA: a.decimals, decimalsB: b.decimals, mintA: r.mint_a, mintB: r.mint_b, swapState: r.address,
        kind, source: "open", href: kind === "clmm" ? `/clmm?pool=${r.address}` : `/pools/${r.address}`, listedTvlUsd: r.tvl_usd == null ? null : Number(r.tvl_usd), lpSupply: "0",
      });
    }
  }
  return out;
}

/**
 * The live TVL of the open pools, from the listing's priced value and the oracle prices now. A simple pool counts the sides with a price (partial when one has none, naming it).
 * A concentrated pool counts only when BOTH tokens have a price (its two vaults are not equal in a band); otherwise it has no TVL, partial, naming the first unpriced token.
 * A configured pool keeps the figure it carries.
 * @param {any[]} pools from analyticsExtraPools
 * @param {(mint: string) => number | null} priceOf the oracle price of a mint (null: none)
 */
export function withLiveTvl(pools, priceOf) {
  const known = (v) => v != null && Number.isFinite(v) && v > 0;
  return pools.map((p) => {
    if (p.source !== "open") return p;
    const priced = [known(priceOf(p.mintA)), known(priceOf(p.mintB))];
    const unpriced = !priced[0] ? p.symbolA : !priced[1] ? p.symbolB : null;
    const value = p.listedTvlUsd ?? null;
    if (p.kind === "clmm") {
      const whole = priced[0] && priced[1];
      return { ...p, tvlUsd: whole ? value : null, tvlPartial: !whole, tvlUnpriced: whole ? null : unpriced };
    }
    const any = priced[0] || priced[1];
    return { ...p, tvlUsd: any ? value : null, tvlPartial: any && unpriced !== null, tvlUnpriced: any ? unpriced : null };
  });
}
