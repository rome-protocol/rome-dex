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

/** A starting price typed into the box: a plain positive number, else null. */
export function parseStartPrice(text) {
  const t = String(text ?? "").trim();
  if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** The starting price in the box, checked against the pool's providable price window [lo, hi] (human price, token1 per token0). `quote` is clmm-quote
 *  (priceToTick, getSqrtPriceAtTick, sqrtPriceToPrice): the typed price goes to a tick, with the token decimals, and the pool is set to that tick's exact
 *  price, which is also the price the screen then works with. { start: null, problem: null } while the box is empty.
 *  `hasArray(tick)` says whether the pool has a price-range (tick array) account holding that tick: a start tick with none is refused, so the pool is
 *  always moved into a range that exists (the window [lo, hi] can have gaps).
 *  @param {{ text: string, decimals0: number, decimals1: number, lo: number, hi: number, fmt: (n: number) => string, quote: { priceToTick: Function, getSqrtPriceAtTick: Function, sqrtPriceToPrice: Function }, hasArray?: (tick: number) => boolean }} a
 *  @returns {{ start: { price: number, sqrtPrice: bigint, tick: number } | null, problem: string | null }} */
export function enteredStart({ text, decimals0, decimals1, lo, hi, fmt, quote, hasArray = () => true }) {
  if (!String(text ?? "").trim()) return { start: null, problem: null };
  const price = parseStartPrice(text);
  if (price == null) return { start: null, problem: "Enter a price above 0." };
  if (!(hi > lo) || price < lo || price > hi) return { start: null, problem: hi > lo ? `Outside this pool's range, ${fmt(lo)} to ${fmt(hi)}.` : "This pool has no price range to provide in yet." };
  const tick = quote.priceToTick(price, 1, decimals0, decimals1);
  if (!hasArray(tick)) return { start: null, problem: "This pool has no price range at that price." };
  const sqrtPrice = quote.getSqrtPriceAtTick(tick);
  return { start: { price: quote.sqrtPriceToPrice(sqrtPrice, decimals0, decimals1), sqrtPrice, tick }, problem: null };
}

/** What a deposit does about the pool's price, and the pool the deposit is sized against.
 *   funded : a position holds liquidity: the price is the market's own, nothing is set (setPrice null).
 *   market : empty, and the pair has a market price: SetPrice puts back the price the preview used (the off-market guard is the screen's).
 *   manual : empty, and the pair has NO market price: the depositor sets the starting price. The pool's price on chain is never taken as the
 *            deposit's price; until a valid price is entered there is nothing to deposit against (base null, setPrice null).
 *   pending: empty, and the prices are not read yet: the same wait, so the pair is never treated as unpriced for a moment.
 *  `base` is the pool as the preview and the amount caps see it: for manual it carries the entered price, so an Increase that has to pay more than
 *  the cap at that price reverts when the price was moved between the transactions.
 *  @param {{ pool: { sqrtPrice: bigint, currentTick: number, price: number, positionLiquidity: bigint }, marketRatio: number | null, pricesLoading?: boolean, start: { price: number, sqrtPrice: bigint, tick: number } | null }} a */
export function depositPlan({ pool, marketRatio, pricesLoading = false, start }) {
  if (pool.positionLiquidity !== 0n) return { mode: "funded", setPrice: null, base: pool };
  if (marketRatio > 0) return { mode: "market", setPrice: depositSetPrice(pool), base: pool };
  if (pricesLoading) return { mode: "pending", setPrice: null, base: null };
  if (!start) return { mode: "manual", setPrice: null, base: null };
  return { mode: "manual", setPrice: start.sqrtPrice, base: { ...pool, sqrtPrice: start.sqrtPrice, currentTick: start.tick, price: start.price } };
}

/** True when the screen does not ask for the pool's price-range account at its on-chain price: an empty pool with no market price (or prices still being read) is
 *  moved to the depositor's starting price, so that price, not the one on chain (anyone can move it while the pool is empty), decides the range; the pool must have
 *  price-range accounts at all (`arrayCount` > 0). Funded and priced pools, and a pool with none, keep the gate.
 *  @param {string | undefined} mode a depositPlan mode @param {number} arrayCount */
export function startPriceSkipsRangeGate(mode, arrayCount) {
  return (mode === "manual" || mode === "pending") && arrayCount > 0;
}

/** The label of the pool card's price row: an empty pool with no market price (a depositPlan "manual" pool) has no price of its own, so its price reads as a reference;
 *  every other pool keeps "Current price".
 *  @param {string | undefined} mode a depositPlan mode */
export function poolPriceLabel(mode) {
  return mode === "manual" ? "Pool price (no deposits yet)" : "Current price";
}
