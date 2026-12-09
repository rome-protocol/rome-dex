// poolTvl.mjs: the one TVL rule for the browse screens, the listing and the analytics answer: PRICED VALUE. Prices passed in are ORACLE prices (a number or null).
// A side with an oracle price counts at that price; a side without one counts nothing and the figure says so (partial, naming the side). One priced side is never doubled.

const human = (raw, dec) => Number(raw) / 10 ** dec;
const known = (p) => p != null && Number.isFinite(p) && p > 0;

/**
 * The priced value of a simple pool: { usd, partial, unpriced }. Both sides priced: their sum. One side priced: that side alone, `partial` with `unpriced` the other side
 * ("A" or "B"). None priced: null.
 */
export function poolTvl({ reserveA, reserveB, decimalsA, decimalsB }, priceA, priceB) {
  const a = known(priceA) ? human(reserveA, decimalsA) * priceA : null;
  const b = known(priceB) ? human(reserveB, decimalsB) * priceB : null;
  if (a != null && b != null) return { usd: a + b, partial: false, unpriced: null };
  if (a != null) return { usd: a, partial: true, unpriced: "B" };
  if (b != null) return { usd: b, partial: true, unpriced: "A" };
  return null;
}

/** The priced value (poolTvl's usd), or null when no side is priced. The listing also needs both sides priced (`partial` false). */
export function pricedValueUsd(pool, priceA, priceB) {
  return poolTvl(pool, priceA, priceB)?.usd ?? null;
}

/** USD of a concentrated pool from its two vaults: both tokens need an oracle price (the two sides are not equal in a band), else null. */
export function clmmTvl({ vault0, vault1, decimals0, decimals1 }, price0, price1) {
  if (vault0 == null || vault1 == null || !known(price0) || !known(price1)) return null;
  return human(vault0, decimals0) * price0 + human(vault1, decimals1) * price1;
}
