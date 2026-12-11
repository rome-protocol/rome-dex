import { test } from "node:test";
import assert from "node:assert/strict";
import { setPriceData, clmmCreateMode, depositSetPrice, emptyPoolOffMarket, emptyPoolTolBpsOf, DEFAULT_EMPTY_POOL_TOL_BPS, parseStartPrice, enteredStart, depositPlan, startPriceSkipsRangeGate, poolPriceLabel } from "./clmmReprice.mjs";
import { decodePool } from "../../sdk/clmm-quote.mjs";
import * as q from "./clmm-quote.ts";

test("SetPrice data is tag 8 and the price as u128 little-endian (clmm/src/instruction/tests.rs set_price_roundtrip)", () => {
  assert.deepEqual([...setPriceData(1n << 64n)], [8, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
  const d = setPriceData(79226673515399013880257568879n);
  assert.equal(d.length, 17);
  assert.equal(d.readBigUInt64LE(1) | (d.readBigUInt64LE(9) << 64n), 79226673515399013880257568879n);
});

test("clmmCreateMode: a create reprices only an empty pool at another price", () => {
  const empty = { sqrtPrice: 5n, positionLiquidity: 0n };
  assert.equal(clmmCreateMode(null, 9n), "create");
  assert.equal(clmmCreateMode(empty, 9n), "reprice");
  assert.equal(clmmCreateMode(empty, 5n), "exists");
  assert.equal(clmmCreateMode({ sqrtPrice: 5n, positionLiquidity: 1n }, 9n), "exists");
});

test("emptyPoolOffMarket: an empty pool off the market by more than the tolerance blocks a deposit; a funded pool or an unknown market never does", () => {
  const empty = (price) => ({ price, positionLiquidity: 0n });
  assert.equal(emptyPoolOffMarket(empty(290), 145, 200), true, "twice the market");
  assert.equal(emptyPoolOffMarket(empty(72.5), 145, 200), true, "half the market");
  assert.equal(emptyPoolOffMarket(empty(147.5), 145, 200), false, "inside 200 bps");
  assert.equal(emptyPoolOffMarket(empty(148), 145, 200), true, "just outside 200 bps");
  assert.equal(emptyPoolOffMarket(empty(148), 145, 300), false, "the tolerance is the caller's");
  assert.equal(emptyPoolOffMarket({ price: 290, positionLiquidity: 1n }, 145, 200), false, "the price of a funded pool is the market's own");
  assert.equal(emptyPoolOffMarket(empty(290), null, 200), false, "no market price: nothing to compare with");
  assert.equal(emptyPoolOffMarket(empty(290), 0, 200), false);
});

test("emptyPoolTolBpsOf: the chain's clmm.emptyPoolTolBps, else the default", () => {
  assert.equal(DEFAULT_EMPTY_POOL_TOL_BPS, 200);
  assert.equal(emptyPoolTolBpsOf({ clmm: { emptyPoolTolBps: 50 } }), 50);
  assert.equal(emptyPoolTolBpsOf({ clmm: {} }), 200);
  assert.equal(emptyPoolTolBpsOf(undefined), 200);
});

test("decodePool reads the 378-byte layout: the fee growths and position_liquidity stay where they were and the tick-array bitmap is appended at 220", () => {
  const b = Buffer.alloc(378);
  b[0] = 1;
  const u128 = (off, v) => { b.writeBigUInt64LE(v & 0xffffffffffffffffn, off); b.writeBigUInt64LE(v >> 64n, off + 8); };
  u128(156, 11n); u128(172, 33n); u128(188, 44n); u128(204, 22n);
  b[220] = 0b0000_0101; b[377] = 0x80; // arrays 0 and 2, and the last bit of the 158-byte bitmap
  const p = decodePool(b);
  assert.deepEqual([p.liquidity, p.positionLiquidity, p.feeGrowthGlobal0, p.feeGrowthGlobal1], [11n, 22n, 33n, 44n]);
  assert.equal(p.tickArrayBitmap.length, 158);
  assert.deepEqual([p.tickArrayBitmap[0], p.tickArrayBitmap[157]], [0b0000_0101, 0x80]);
});

test("depositSetPrice: a deposit into a pool no position holds liquidity in re-asserts the price its preview used", () => {
  assert.equal(depositSetPrice({ sqrtPrice: 7n, positionLiquidity: 0n }), 7n);
  assert.equal(depositSetPrice({ sqrtPrice: 7n, positionLiquidity: 1n }), null);
});

// ── an empty pool whose pair has no market price: the depositor sets the starting price ──
const D0 = 9, D1 = 6; // SOL-like / USDC-like
const quote = { priceToTick: q.priceToTick, getSqrtPriceAtTick: q.getSqrtPriceAtTick, sqrtPriceToPrice: q.sqrtPriceToPrice };
const fmt = (n) => String(Number(n.toPrecision(4)));
const onChain = (tick, liq) => ({ sqrtPrice: q.getSqrtPriceAtTick(tick), currentTick: tick, price: q.tickToPrice(tick, D0, D1), positionLiquidity: liq });
const enter = (text, lo = 1, hi = 1000) => enteredStart({ text, decimals0: D0, decimals1: D1, lo, hi, fmt, quote });

test("parseStartPrice: a plain positive number, nothing else", () => {
  assert.equal(parseStartPrice("145"), 145);
  assert.equal(parseStartPrice(" 0.5 "), 0.5);
  assert.equal(parseStartPrice(".25"), 0.25);
  assert.equal(parseStartPrice("12."), 12);
  for (const bad of ["", "0", "0.0", "-1", "1e3", "abc", "1,5", "1.2.3", null, undefined]) assert.equal(parseStartPrice(bad), null, String(bad));
});

test("enteredStart: empty box is no price and no complaint; bad text, zero and a price outside the window are named", () => {
  assert.deepEqual(enter(""), { start: null, problem: null });
  assert.deepEqual(enter("   "), { start: null, problem: null });
  assert.equal(enter("0").problem, "Enter a price above 0.");
  assert.equal(enter("x").problem, "Enter a price above 0.");
  assert.equal(enter("0.5").problem, "Outside this pool's range, 1 to 1000.");
  assert.equal(enter("1001").problem, "Outside this pool's range, 1 to 1000.");
  assert.equal(enter("5", 0, 0).problem, "This pool has no price range to provide in yet.");
  assert.equal(enter("0.5").start, null);
});

test("enteredStart: the price is parsed with the token decimals; the pool is set to the exact price of the tick the typed price rounds to", () => {
  const { start, problem } = enter("145");
  assert.equal(problem, null);
  const tick = q.priceToTick(145, 1, D0, D1);
  assert.equal(start.tick, tick);
  assert.equal(start.sqrtPrice, q.getSqrtPriceAtTick(tick));
  assert.ok(Math.abs(start.price / 145 - 1) < 0.0001, "the tick's price is within one tick (0.01%) of the typed price");
  // with other decimals the same typed price is another tick: the raw price is price * 10^(d1 - d0)
  const other = enteredStart({ text: "145", decimals0: 6, decimals1: 6, lo: 1, hi: 1000, fmt, quote }).start;
  assert.notEqual(other.tick, start.tick);
  assert.ok(Math.abs(other.price / 145 - 1) < 0.0001);
});

test("depositPlan: an empty pool with no market price needs the depositor's price; nothing is sized or set until one is entered", () => {
  const pool = onChain(-14080, 0n);
  for (const mr of [null, 0, undefined]) {
    const p = depositPlan({ pool, marketRatio: mr, start: null });
    assert.deepEqual([p.mode, p.setPrice, p.base], ["manual", null, null]);
  }
});

test("depositPlan: the entered price is the one SetPrice sends and the one the pool is sized at, never the pool's price on chain", () => {
  const pool = onChain(-14080, 0n); // an attacker's price, say
  const { start } = enter("145");
  assert.notEqual(start.sqrtPrice, pool.sqrtPrice);
  const p = depositPlan({ pool, marketRatio: null, start });
  assert.equal(p.mode, "manual");
  assert.equal(p.setPrice, start.sqrtPrice);
  assert.equal(p.base.sqrtPrice, start.sqrtPrice);
  assert.equal(p.base.currentTick, start.tick);
  assert.equal(p.base.price, start.price);
  assert.equal(p.base.positionLiquidity, 0n);
  assert.equal(pool.sqrtPrice, q.getSqrtPriceAtTick(-14080), "the pool read is not changed");
});

test("depositPlan: the amount caps are sized at the entered price (Increase's max is +1% of what the band takes there), so a price moved between the EVM transactions reverts", () => {
  const pool = onChain(-14080, 0n);
  const { start } = enter("145");
  const { base } = depositPlan({ pool, marketRatio: null, start });
  const lower = Math.floor(q.priceToTick(130, 64, D0, D1) / 64) * 64, upper = Math.ceil(q.priceToTick(160, 64, D0, D1) / 64) * 64;
  const L = 10n ** 12n;
  const [n0, n1] = q.getAmountsForLiquidity(base.sqrtPrice, base.currentTick, lower, upper, L, true);
  const [p0, p1] = q.getAmountsForLiquidity(pool.sqrtPrice, pool.currentTick, lower, upper, L, true);
  assert.ok(base.currentTick > lower && base.currentTick < upper, "145 sits inside the 130-160 band");
  assert.ok(n0 > 0n && n1 > 0n, "an in-band price takes both tokens");
  assert.notDeepEqual([n0, n1], [p0, p1], "the pool's own price would size another deposit");
  // the price moves up between the transactions: token1 needed rises past the +1% cap, so Increase reverts rather than fill
  const cap1 = (n1 * 101n) / 100n;
  const [, moved1] = q.getAmountsForLiquidity(q.getSqrtPriceAtTick(base.currentTick + 400), base.currentTick + 400, lower, upper, L, true);
  assert.ok(moved1 > cap1);
});

test("depositPlan: while the prices are being read an empty pool waits (never treated as unpriced for a moment, never set)", () => {
  const p = depositPlan({ pool: onChain(-14080, 0n), marketRatio: null, pricesLoading: true, start: enter("145").start });
  assert.deepEqual([p.mode, p.setPrice, p.base], ["pending", null, null]);
});

test("depositPlan: priced pairs keep today's behaviour (the preview and SetPrice use the pool's price; an entered price is ignored)", () => {
  const pool = onChain(-14080, 0n);
  const { start } = enter("145");
  const p = depositPlan({ pool, marketRatio: 145, start });
  assert.equal(p.mode, "market");
  assert.equal(p.setPrice, depositSetPrice(pool));
  assert.equal(p.setPrice, pool.sqrtPrice);
  assert.equal(p.base, pool);
  assert.equal(depositPlan({ pool, marketRatio: 145, pricesLoading: true, start: null }).mode, "market");
});

test("depositPlan: a pool with liquidity is unchanged on both lanes (no SetPrice, its own price), priced or not", () => {
  const pool = onChain(-14080, 5n);
  const { start } = enter("145");
  for (const mr of [null, 145]) {
    const p = depositPlan({ pool, marketRatio: mr, pricesLoading: true, start });
    assert.deepEqual([p.mode, p.setPrice], ["funded", null]);
    assert.equal(p.base, pool);
  }
});

// ── the starting price decides the range, not the price on chain (anyone can move an empty pool's price to a tick with no range account) ──
const SPAN = 88 * 64;
const arrayAt = (starts) => (tick) => starts.includes(Math.floor(tick / SPAN) * SPAN);

test("enteredStart: a start tick whose price-range account is not known is refused, also inside the window; a known one is taken", () => {
  const t145 = q.priceToTick(145, 1, D0, D1);
  const here = Math.floor(t145 / SPAN) * SPAN;
  const withIt = enteredStart({ text: "145", decimals0: D0, decimals1: D1, lo: 1, hi: 1000, fmt, quote, hasArray: arrayAt([here]) });
  assert.equal(withIt.problem, null);
  assert.equal(withIt.start.tick, t145);
  // arrays elsewhere (a gap at 145's array, inside [lo, hi])
  const without = enteredStart({ text: "145", decimals0: D0, decimals1: D1, lo: 1, hi: 1000, fmt, quote, hasArray: arrayAt([here - 3 * SPAN, here + 3 * SPAN]) });
  assert.deepEqual(without, { start: null, problem: "This pool has no price range at that price." });
  // no callback: as before
  assert.equal(enter("145").problem, null);
});

test("startPriceSkipsRangeGate: an empty pool with no market price (or prices still read) skips the gate when it has price-range accounts; funded, priced and array-less pools keep it", () => {
  assert.equal(startPriceSkipsRangeGate("manual", 3), true);
  assert.equal(startPriceSkipsRangeGate("pending", 3), true);
  assert.equal(startPriceSkipsRangeGate("manual", 0), false);
  assert.equal(startPriceSkipsRangeGate("pending", 0), false);
  assert.equal(startPriceSkipsRangeGate("market", 3), false);
  assert.equal(startPriceSkipsRangeGate("funded", 3), false);
  assert.equal(startPriceSkipsRangeGate(undefined, 3), false);
});

test("depositPlan: an empty unpriced pool whose price sits at a tick with no range account still waits for the depositor's price (the price on chain decides nothing)", () => {
  const pool = onChain(5 * SPAN + 10, 0n); // a tick no array holds
  const p = depositPlan({ pool, marketRatio: null, start: null });
  assert.deepEqual([p.mode, p.setPrice, p.base], ["manual", null, null]);
  const { start } = enter("145");
  const q2 = depositPlan({ pool, marketRatio: null, start });
  assert.equal(q2.setPrice, start.sqrtPrice);
  assert.equal(q2.base.currentTick, start.tick);
});

test("poolPriceLabel: only an empty pool with no market price reads as a reference; priced, funded and still-reading pools keep 'Current price'", () => {
  const empty = { sqrtPrice: 5n, currentTick: 0, price: 1, positionLiquidity: 0n };
  const funded = { ...empty, positionLiquidity: 1n };
  const label = (pool, marketRatio, pricesLoading = false) => poolPriceLabel(depositPlan({ pool, marketRatio, pricesLoading, start: null }).mode);
  assert.equal(label(empty, null), "Pool price (no deposits yet)");
  assert.equal(label(empty, 0), "Pool price (no deposits yet)");
  assert.equal(label(empty, 145), "Current price", "priced pair");
  assert.equal(label(funded, null), "Current price", "a pool with liquidity");
  assert.equal(label(empty, null, true), "Current price", "prices still being read");
  assert.equal(poolPriceLabel(undefined), "Current price");
});
