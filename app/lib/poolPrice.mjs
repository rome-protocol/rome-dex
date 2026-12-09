// The one USD rule for tokens, shared by the server (/api/price), every screen (UsdValue / usePrice) and the indexer.
// A token with an oracle feed (SOL, USDC, ETH today) uses the oracle. A token without one (tROME, mSOL, test tokens) gets an
// approximate price from the deepest configured pool that pairs it with a token that has an oracle price:
// pool rate x that token's oracle price. The answer is an estimate and is always shown with "≈".
// A token the chain names in chains.yaml `pricing.poolPrices` (ROME at launch) is priced from that one pool only (source "pool-set"), before the estimate.
// Pure: pools are { symbolA, symbolB, reserveA, reserveB, decimalsA, decimalsB } (reserves raw, bigint or digit strings).

import { configuredMintSymbols } from "./priceByMint.mjs";

const human = (raw, dec) => Number(raw) / 10 ** dec;

const flip = (p) => ({ reserveA: p.reserveB, reserveB: p.reserveA, decimalsA: p.decimalsB, decimalsB: p.decimalsA });

/** USD of the A token from this one pool, given the USD of the B token: A = B x (reserveB per reserveA). null when empty. */
export function priceAViaPool({ reserveA, reserveB, decimalsA, decimalsB }, usdB) {
  if (!(usdB > 0)) return null;
  const a = human(reserveA, decimalsA), b = human(reserveB, decimalsB);
  if (!(a > 0) || !(b > 0)) return null;
  const p = (b / a) * usdB;
  return Number.isFinite(p) && p > 0 ? p : null;
}

/**
 * Approximate USD for each symbol in `symbols` that has no oracle price, from the deepest pool pairing it with an oracle-priced token.
 * `oracle` maps symbol to a USD number or null. Depth = the oracle-priced side's reserve in USD.
 * @returns {Record<string, { price: number, via: string } | null>} one entry per requested symbol that the oracle does not price
 */
export function approxPrices({ symbols, oracle, pools }) {
  const out = {};
  for (const sym of symbols) {
    if (oracle[sym] != null && oracle[sym] > 0) continue;
    let best = null;
    for (const p of pools) {
      const sides = p.symbolA === sym ? { me: "A", other: p.symbolB } : p.symbolB === sym ? { me: "B", other: p.symbolA } : null;
      if (!sides) continue;
      const usdOther = oracle[sides.other];
      if (!(usdOther > 0)) continue;
      const flipped = sides.me === "A" ? p : flip(p);
      const price = priceAViaPool(flipped, usdOther);
      if (price == null) continue;
      const depth = human(flipped.reserveB, flipped.decimalsB) * usdOther;
      if (!best || depth > best.depth) best = { price, depth, via: sides.other };
    }
    out[sym] = best ? { price: best.price, via: best.via } : null;
  }
  return out;
}

/**
 * The chain's named-pool rules (`pricing.poolPrices`, already validated by the chain loader), each with the token's symbol, the oracle-priced partner's
 * symbol and the pool's side and decimals. Shared by the server and the indexer.
 * @returns {{ mint: string, symbol: string, partner: string, pool: string, minDepthUsd: number, mintA: string, decimalsA: number, decimalsB: number }[]}
 */
export function poolSetRules(chain) {
  const symbols = configuredMintSymbols(chain);
  return (chain?.pricing?.poolPrices ?? []).map((r) => {
    const t = chain.dex.tiers.find((x) => x.swapState === r.pool);
    const other = r.mint === t.mintA ? t.mintB : t.mintA;
    return { mint: r.mint, symbol: symbols.get(r.mint), partner: symbols.get(other), pool: r.pool, minDepthUsd: r.minDepthUsd, mintA: t.mintA, decimalsA: t.decimalsA, decimalsB: t.decimalsB };
  });
}

/**
 * The USD price of a rule's token from its named pool's spot reserves: rate x the partner's oracle price. null when the partner has no price, the pool is
 * empty, or the partner side is worth less than the rule's minDepthUsd.
 * @param {ReturnType<typeof poolSetRules>[number]} rule
 * @param {{ reserveA: bigint|string, reserveB: bigint|string }} reserves raw, in the pool's A/B order
 * @param {number | null} usdPartner
 */
export function poolSetPrice(rule, { reserveA, reserveB }, usdPartner) {
  if (!(usdPartner > 0)) return null;
  const pool = { reserveA, reserveB, decimalsA: rule.decimalsA, decimalsB: rule.decimalsB };
  const mine = rule.mint === rule.mintA ? pool : flip(pool);
  if (!(human(mine.reserveB, mine.decimalsB) * usdPartner >= rule.minDepthUsd)) return null;
  return priceAViaPool(mine, usdPartner);
}

/**
 * A price map with each rule's token filled from its named pool where the map has no price (an oracle price always wins; the pool must be deep enough).
 * @param {Record<string, number | null>} prices by symbol
 * @param {(pool: string) => { reserveA: bigint|string, reserveB: bigint|string } | null} reservesOf the chain's current reserves of a pool, null when unreadable
 */
export function withPoolSetPrices(prices, chain, reservesOf) {
  const out = { ...prices };
  for (const r of poolSetRules(chain)) {
    if (out[r.symbol] != null) continue;
    const reserves = reservesOf(r.pool);
    out[r.symbol] = reserves ? poolSetPrice(r, reserves, out[r.partner] ?? null) : null;
  }
  return out;
}

/** A /api/price entry that counts as priced for TVL and the listing: an oracle price or the named pool's ("pool-set"). The generic pool estimate ("pool") does not. */
export const countsAsPriced = (entry) => entry != null && entry.price != null && entry.source !== "pool";
