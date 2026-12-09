// clmmReprice.mjs: SetPrice (clmm/src/instruction.rs tag 8) for a concentrated pool no position holds liquidity in. Pure and browser-safe.
// InitPool is permissionless, so anyone can open the one canonical pool of a (pair, fee) at a far-off price; while the pool is empty the next creator
// moves it with SetPrice instead of being refused.

/** SetPrice instruction data: tag 8, then sqrt_price as u128 little-endian. */
export function setPriceData(sqrtPrice) {
  const b = Buffer.alloc(17);
  b[0] = 8;
  b.writeBigUInt64LE(sqrtPrice & 0xffffffffffffffffn, 1);
  b.writeBigUInt64LE(sqrtPrice >> 64n, 9);
  return b;
}

/** The price a deposit sends SetPrice with, first in its own transaction: the one its preview used, while no position holds liquidity (so a
 *  price moved since the read is put back, and the amount caps still bound what the deposit pays). Null once a position holds liquidity.
 *  @param {{ sqrtPrice: bigint, positionLiquidity: bigint }} pool */
export function depositSetPrice(pool) {
  return pool.positionLiquidity === 0n ? pool.sqrtPrice : null;
}

/** What a create does at a pair and fee: "create" (no pool), "reprice" (the pool is empty at another price: SetPrice), or "exists".
 *  @param {{ sqrtPrice: bigint, positionLiquidity: bigint } | null} existing @param {bigint} wanted */
export function clmmCreateMode(existing, wanted) {
  if (!existing) return "create";
  return existing.positionLiquidity === 0n && existing.sqrtPrice !== wanted ? "reprice" : "exists";
}

/** How far (bps) an empty pool's price may sit from the market before a deposit into it is blocked. A chain overrides it with `clmm.emptyPoolTolBps`. */
export const DEFAULT_EMPTY_POOL_TOL_BPS = 200;
export const emptyPoolTolBpsOf = (chain) => chain?.clmm?.emptyPoolTolBps ?? DEFAULT_EMPTY_POOL_TOL_BPS;

/** True when no position holds liquidity (a deposit sends SetPrice with the price on chain, so nothing else sets it) and that price is more than `tolBps` from the market.
 *  Create pool reprices an empty pool to the market. False when the market price is unknown.
 *  @param {{ price: number, positionLiquidity: bigint }} pool token1 per token0 (human) @param {number | null} marketRatio token1 per token0 at the market @param {number} tolBps */
export function emptyPoolOffMarket(pool, marketRatio, tolBps) {
  if (pool.positionLiquidity !== 0n || !(marketRatio > 0)) return false;
  return Math.abs(pool.price / marketRatio - 1) * 10_000 > tolBps;
}
