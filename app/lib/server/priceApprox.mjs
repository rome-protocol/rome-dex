// The server half of the shared USD rule (lib/poolPrice.mjs): wraps the oracle resolver of /api/price so a token the oracle does not
// price gets a price from the chain's named pool (chains.yaml pricing.poolPrices, source "pool-set"), else an approximate price from the deepest
// configured pool that pairs it with an oracle-priced token (source "pool"). The screens show every such USD value with "≈"; an oracle entry is
// returned exactly as before, and always wins.
import { approxPrices, poolSetRules, poolSetPrice } from "../poolPrice.mjs";

/**
 * @param {(list: string[], cfg: any) => Promise<Record<string, any>>} resolve the oracle resolver
 * @param {(cfg: any) => Array<{ swapState?: string, symbolA: string, symbolB: string, reserveA: bigint|string, reserveB: bigint|string, decimalsA: number, decimalsB: number }>} poolsFor the chain's configured pools with their reserves ([] when unreadable)
 */
export function withPoolPrices(resolve, poolsFor) {
  return async function resolveWithPools(list, cfg) {
    const oracle = await resolve(list, cfg);
    const missing = list.filter((s) => !(oracle[s]?.price > 0));
    if (!missing.length) return oracle;
    const pools = poolsFor(cfg);
    // The partner tokens of the pools that hold a missing token: their oracle prices come from the same resolver (cached).
    const partners = new Set();
    for (const p of pools) {
      if (missing.includes(p.symbolA)) partners.add(p.symbolB);
      if (missing.includes(p.symbolB)) partners.add(p.symbolA);
    }
    for (const s of missing) partners.delete(s);
    const partnerPrices = partners.size ? await resolve([...partners], cfg) : {};
    const known = { ...Object.fromEntries(Object.entries(partnerPrices).map(([k, v]) => [k, v?.price ?? null])) };
    // The named pool first: only that pool, only above its depth floor.
    const named = {};
    for (const r of poolSetRules(cfg)) {
      const pool = missing.includes(r.symbol) ? pools.find((p) => p.swapState === r.pool) : null;
      const price = pool ? poolSetPrice(r, pool, known[r.partner]) : null;
      if (price != null) named[r.symbol] = { price, via: r.partner, source: "pool-set" };
    }
    const guess = approxPrices({ symbols: missing.filter((s) => !named[s]), oracle: known, pools });
    const out = { ...oracle };
    for (const s of missing) {
      const g = named[s] ?? (guess[s] ? { ...guess[s], source: "pool" } : null);
      if (!g) continue;
      const via = partnerPrices[g.via];
      out[s] = { price: g.price, decimals: null, updatedAt: via?.updatedAt ?? null, stale: via?.stale ?? null, source: g.source };
    }
    return out;
  };
}
