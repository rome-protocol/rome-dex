import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PRICE_SCALE, priceToMinOut, marketRateOf, priceText, effectivePrice, limitVsMarket, receiveAtLeastText,
  orderAccountsToCreate, isInsufficient, orderFailText, fillsNow, amountAfterKeeperFee, invertPrice, flipPrice,
  fmtSpan, fmtEvery, dcaRunSecs, dcaTooLong, orderButtonLabel, vsMarketWarning, orderLiveText, dcaTrancheIn, dcaFloorMinOut, minOutToPrice,
} from "./orderView.mjs";
import { CONFIRMING_TEXT, STOPPED_TEXT } from "./txWait.mjs";
import { quoteOut, quoteTranche } from "../keeper/orders.mjs";
import { DEFAULT_DCA_FLOOR_BPS, dcaFloorBpsOf } from "./ordersProgram.mjs";
import { solReserve, spendableSol } from "./spendable.mjs";

test("receive-at-least maths is exact BigInt at several decimals", () => {
  // 1 SOL (9 dec) at 150.5 USDC (6 dec) per SOL
  assert.equal(priceToMinOut(1_000_000_000n, "150.5", 9, 6), 150_500_000n);
  // 25.5 USDC (6 dec) sold for SOL (9 dec) at 0.00667 SOL per USDC
  assert.equal(priceToMinOut(25_500_000n, "0.00667", 6, 9), 170_085_000n);
  // 0-decimal source, 6-decimal destination
  assert.equal(priceToMinOut(7n, "2.5", 0, 6), 17_500_000n);
  // 18 decimals both sides
  assert.equal(priceToMinOut(3n * 10n ** 18n, "0.333333333333", 18, 18), 999_999_999_999_000_000n);
  // rounds down, never up
  assert.equal(priceToMinOut(1n, "0.5", 6, 6), 0n);
  assert.equal(priceToMinOut(3n, "0.5", 6, 6), 1n);
  // a price with more than 12 decimals is cut at 12, as before
  assert.equal(priceToMinOut(10n ** 12n, "0.1234567890129", 0, 0), 123_456_789_012n);
});

test("no floor without an amount or a price", () => {
  assert.equal(priceToMinOut(0n, "1", 6, 6), 0n);
  assert.equal(priceToMinOut(5n, "", 6, 6), 0n);
  assert.equal(priceToMinOut(5n, "0", 6, 6), 0n);
  assert.equal(priceToMinOut(5n, ".", 6, 6), 0n);
  assert.equal(priceToMinOut(null, "1", 6, 6), 0n);
});

test("receive-at-least text keeps small amounts and rounds down", () => {
  assert.equal(receiveAtLeastText(170_085_000n, 9), "0.170085");
  assert.equal(receiveAtLeastText(1n, 9), "0.000000001");
  assert.equal(receiveAtLeastText(150_500_000n, 6), "150.5");
  assert.equal(receiveAtLeastText(0n, 6), "—");
});

test("market rate in human units from the raw spot", () => {
  // USDC (6) -> SOL (9): 6.6 lamports per micro-USDC is 0.0066 SOL per USDC
  assert.ok(Math.abs(marketRateOf(6.6, 6, 9) - 0.0066) < 1e-12);
  // SOL (9) -> USDC (6): 0.15 micro-USDC per lamport is 150 USDC per SOL
  assert.ok(Math.abs(marketRateOf(0.15, 9, 6) - 150) < 1e-9);
  assert.equal(marketRateOf(0, 6, 9), undefined);
  assert.equal(marketRateOf(undefined, 6, 9), undefined);
  assert.equal(marketRateOf(NaN, 6, 9), undefined);
});

test("priceText has enough digits for small and large prices and no exponent", () => {
  assert.equal(priceText(150.123456789), "150.1235");
  assert.equal(priceText(0.00667123456), "0.006671235");
  assert.equal(priceText(0.0000123456789), "0.00001234568");
  assert.equal(priceText(1234567.891), "1234568");
  assert.equal(priceText(1), "1");
  assert.equal(priceText(0.5), "0.5");
  assert.equal(priceText(0), "");
  assert.equal(priceText(NaN), "");
  assert.equal(priceText(undefined), "");
  // never a long float tail, never an exponent
  assert.ok(!/e/i.test(priceText(1e-9)));
  assert.equal(priceText(1e-13), "");
  // a real price never reads 0.000000
  assert.notEqual(priceText(0.00000314), "0.000000");
  assert.equal(priceText(0.00000314), "0.00000314");
});

test("the price text parses back to nearly the rate it came from", () => {
  for (const r of [150.5, 0.00667, 0.0000314, 98765.4321]) {
    assert.ok(Math.abs(Number(priceText(r)) / r - 1) < 1e-6, String(r));
  }
});

test("refill-until-edited: the box shows the market until the person types, then their value", () => {
  assert.equal(effectivePrice(null, "150.5"), "150.5");
  assert.equal(effectivePrice(null, ""), "");
  assert.equal(effectivePrice(null, undefined), "");
  // the market changes (pair, direction or tier changed): an unedited box follows it
  assert.equal(effectivePrice(null, "0.00667"), "0.00667");
  // edited: their value is kept whatever the market is
  assert.equal(effectivePrice("160", "150.5"), "160");
  assert.equal(effectivePrice("160", "0.00667"), "160");
  // cleared by the person: stays empty (edited), it does not refill under their hands
  assert.equal(effectivePrice("", "150.5"), "");
});

test("limit versus market: above, at, below", () => {
  assert.equal(limitVsMarket("153", 150).text, "2.0% above market");
  assert.equal(limitVsMarket("150", 150).text, "at market");
  assert.equal(limitVsMarket("150.05", 150).text, "at market"); // 0.033%
  assert.equal(limitVsMarket("147.75", 150, true).text, "1.5% below market — fills at once, like a swap");
  assert.equal(limitVsMarket("147.75", 150, true).kind, "below-fills");
});

test("a price far from the market is flagged: amber from 10% away, red from 50%, one plain sentence each way", () => {
  assert.equal(vsMarketWarning(limitVsMarket("150", 150)), null);
  assert.equal(vsMarketWarning(limitVsMarket("160", 150)), null); // 6.7%
  assert.equal(vsMarketWarning(limitVsMarket("135", 150)).level, "warn"); // 10% below
  assert.equal(vsMarketWarning(limitVsMarket("0.0001", 150)).level, "bad");
  assert.match(vsMarketWarning(limitVsMarket("0.0001", 150)).text, /^Your price is far below the market, so it gives no protection/);
  const up = vsMarketWarning(limitVsMarket("1500", 150)); // 900% above
  assert.equal(up.level, "bad");
  assert.equal(up.text, "Fills only if the price rises 900% within 7 days.");
  assert.equal(vsMarketWarning(limitVsMarket("170", 150)).level, "warn"); // 13.3% above
  assert.equal(vsMarketWarning(null), null);
});

test("limit versus market: the fills claim needs the keeper's own answer; unknown or false shows only the percentage", () => {
  for (const fills of [null, undefined, false]) {
    const r = limitVsMarket("147.75", 150, fills);
    assert.equal(r.kind, "below");
    assert.equal(r.text, "1.5% below market");
  }
  // a limit above or at market never claims a fill, whatever fills says
  assert.equal(limitVsMarket("153", 150, true).kind, "above");
  assert.equal(limitVsMarket("150", 150, true).kind, "at");
});

// The keeper's rule (keeper/orders.mjs quoteTranche): the pool's quote of (amount - keeper fee) must reach the floor.
const FEES_030 = { tradeNum: 25n, tradeDen: 10_000n, ownerNum: 5n, ownerDen: 10_000n }; // 0.30% tier
const USDC = 10n ** 6n, SOL = 10n ** 9n;
const POOL = { reserveIn: 10_000n * USDC, reserveOut: 69n * SOL, fees: FEES_030 }; // 10,000 USDC / 69 SOL
const keeperSays = (amount, price) => {
  const quote = quoteOut({ amountIn: amountAfterKeeperFee(amount, 10), ...POOL });
  return fillsNow({ quoteOut: quote, minOut: priceToMinOut(amount, price, 6, 9) });
};

test("flip rule: typed price inverts, flipping straight back restores it exactly, an edit in between is theirs", () => {
  const a = flipPrice("0.0072", null);
  assert.equal(a.price, "138.8889");
  const back = flipPrice(a.price, a.origin);
  assert.equal(back.price, "0.0072");
  assert.equal(back.origin, null);
  // edited after the flip: no restore, the edited value inverts
  const edited = flipPrice("140", a.origin);
  assert.equal(edited.price, "0.007142857");
  // an unedited or empty box has nothing to carry
  assert.deepEqual(flipPrice(null, null), { price: null, origin: null });
  assert.deepEqual(flipPrice("", null), { price: "", origin: null });
  // a typed zero has no inverse: the box empties (their own empty)
  assert.deepEqual(flipPrice("0", null), { price: "", origin: null });
});

test("fillsNow: inside the keeper-fee band the limit does not fill, though it is below market x (1 - pool fee)", () => {
  // market 0.0069 SOL per USDC; 0.006875 is 0.4% below it and above the pool-fee line (0.0069 x 0.997 = 0.00687930)
  assert.equal(keeperSays(10n * USDC, "0.006875"), false); // out 68,655,825 < floor 68,750,000
  assert.equal(limitVsMarket("0.006875", 0.0069, keeperSays(10n * USDC, "0.006875")).text, "0.4% below market");
});

test("fillsNow: a high-impact amount does not fill though its price is well below market", () => {
  assert.equal(keeperSays(1_000n * USDC, "0.0068"), false); // out ~6.25 SOL < floor 6.8 SOL
});

test("fillsNow: a limit clear of fees and impact fills", () => {
  assert.equal(keeperSays(10n * USDC, "0.0065"), true);
  const r = limitVsMarket("0.0065", 0.0069, keeperSays(10n * USDC, "0.0065"));
  assert.equal(r.text, "5.8% below market — fills at once, like a swap");
});

test("fillsNow: unknown quote or no floor is no answer", () => {
  assert.equal(fillsNow({ quoteOut: null, minOut: 5n }), null);
  assert.equal(fillsNow({ quoteOut: undefined, minOut: 5n }), null);
  assert.equal(fillsNow({ quoteOut: 5n, minOut: 0n }), null);
  assert.equal(fillsNow({ quoteOut: 0n, minOut: 1n }), false);
  assert.equal(fillsNow({ quoteOut: "7", minOut: 7n }), true); // the route answers amounts as strings
});

test("amount after the keeper fee: the fee is taken out of the input, rounded down", () => {
  assert.equal(amountAfterKeeperFee(10_000_000n, 10), 9_990_000n);
  assert.equal(amountAfterKeeperFee(999n, 10), 999n); // 0.999 rounds the fee down to 0
  assert.equal(amountAfterKeeperFee(1_000n, 10), 999n);
});

test("flip keeps the same price in the other direction's units", () => {
  assert.equal(invertPrice("0.0072"), "138.8889");
  assert.equal(invertPrice("150.5"), "0.006644518");
  assert.equal(invertPrice("2"), "0.5");
  // no usable price: nothing to carry across
  assert.equal(invertPrice(""), "");
  assert.equal(invertPrice("0"), "");
  assert.equal(invertPrice("."), "");
  assert.equal(invertPrice(null), "");
});

test("limit versus market: unknown on either side is no line", () => {
  assert.equal(limitVsMarket("", 150), null);
  assert.equal(limitVsMarket("0", 150), null);
  assert.equal(limitVsMarket("150", undefined), null);
  assert.equal(limitVsMarket("150", 0), null);
});

test("limit versus market: small prices compare right", () => {
  assert.equal(limitVsMarket("0.0000033", 0.000003).text, "10.0% above market");
});

test("SOL kept back by a sell-SOL order: escrow and order account always, wSOL account when missing", () => {
  assert.equal(orderAccountsToCreate({ sellingSol: false, wsolMissing: true }), 2);
  assert.equal(orderAccountsToCreate({ sellingSol: true, wsolMissing: false }), 2);
  assert.equal(orderAccountsToCreate({ sellingSol: true, wsolMissing: true }), 3);
  // the owner's output account is made in the same transaction when it is missing
  assert.equal(orderAccountsToCreate({ sellingSol: true, wsolMissing: false, dstMissing: true }), 3);
  assert.equal(orderAccountsToCreate({ sellingSol: true, wsolMissing: true, dstMissing: true }), 4);
  // 1 SOL plain, no wSOL yet: 1 - (3 x 0.00203928 + 0.002) SOL spendable
  const n = orderAccountsToCreate({ sellingSol: true, wsolMissing: true });
  assert.equal(spendableSol({ plainLamports: 1_000_000_000n, wsolRaw: 0n, accountsToCreate: n }), 1_000_000_000n - solReserve(3));
  // a failed read is not a zero balance
  assert.equal(spendableSol({ plainLamports: null, wsolRaw: 0n, accountsToCreate: 2 }), null);
});

test("insufficient: only when the balance is known and smaller", () => {
  assert.equal(isInsufficient(10n, 5n), true);
  assert.equal(isInsufficient(5n, 5n), false);
  assert.equal(isInsufficient(10n, null), false);
  assert.equal(isInsufficient(null, 5n), false);
  assert.equal(isInsufficient(10n, 0n), true);
});

test("failure text: nothing sent says nothing moved; setup that landed never does", () => {
  assert.equal(orderFailText({ message: "Not enough USDC.", cancelled: false }), "Not enough USDC. Nothing moved.");
  assert.equal(orderFailText({ message: "x", cancelled: true }), "Cancelled in your wallet. Nothing moved.");
  const landed = orderFailText({ message: "Reverted: pool is paused", cancelled: false, setupLanded: 1 });
  assert.match(landed, /account setup went through/);
  assert.match(landed, /order itself was not placed/);
  assert.doesNotMatch(landed, /nothing moved/i);
  const cancelled = orderFailText({ message: "x", cancelled: true, setupLanded: 2 });
  assert.match(cancelled, /^Cancelled in your wallet\. Your account setup went through/);
  assert.doesNotMatch(cancelled, /nothing moved/i);
  const est = orderFailText({ message: "Nothing was sent: the network could not estimate this transaction. Refresh and try again.", cancelled: false, setupLanded: 1 });
  assert.match(est, /^The order was not sent: the network/);
  assert.doesNotMatch(est, /nothing was sent/i);
});

test("failure text: a read failure on the place step and the no-CPI message never say nothing moved once setup landed", () => {
  const read = orderFailText({ message: "The network could not be read, so nothing was sent. Try again in a moment.", cancelled: false, setupLanded: 1 });
  assert.match(read, /so the order was not sent\. Try again in a moment\. Your account setup went through/);
  assert.doesNotMatch(read, /nothing was sent|nothing moved/i);
  const cpi = orderFailText({ message: "This action isn't available from an EVM wallet yet. Nothing moved.", cancelled: false, setupLanded: 2 });
  assert.match(cpi, /^This action isn't available from an EVM wallet yet\. Your account setup went through/);
  assert.doesNotMatch(cpi, /nothing moved/i);
  // nothing landed: the same messages are told as they are
  assert.equal(orderFailText({ message: "The network could not be read, so nothing was sent.", cancelled: false }), "The network could not be read, so nothing was sent. Nothing moved.");
});

test("price scale is the one the form uses", () => {
  assert.equal(PRICE_SCALE, 12);
});

test("DCA schedule: how long it runs, and a schedule that outlasts the 7-day order", () => {
  const day = 86400;
  assert.equal(dcaRunSecs(4, 3 * day), 9 * day);
  assert.equal(fmtSpan(9 * day), "9 days");
  assert.equal(fmtSpan(day), "1 day");
  assert.equal(fmtSpan(3 * 3600), "3 hours");
  assert.equal(fmtSpan(30 * 60), "30 min");
  assert.equal(dcaTooLong(4, 3 * day), true);      // last tranche on day 9
  assert.equal(dcaTooLong(3, 3 * day), false);     // last tranche on day 6
  assert.equal(dcaTooLong(8, day), true);          // day 7 is the expiry: it never runs
  assert.equal(dcaTooLong(7, day), false);
  assert.equal(dcaTooLong(4, 3600), false);
  assert.equal(fmtEvery("3", "day"), "every 3 days");
  assert.equal(fmtEvery("1", "day"), "every 1 day");
  assert.equal(fmtEvery("2", "hour"), "every 2 hours");
  assert.equal(fmtEvery("15", "min"), "every 15 min");
});

test("order button: the first thing wrong is the one named", () => {
  const base = { kind: "dca", amountRaw: 3n, srcSym: "USDC", trancheCount: 4, intervalSecs: 3600n, priceSet: true, minOut: 5n };
  assert.equal(orderButtonLabel({ ...base, amountRaw: null }), "Enter an amount");
  assert.equal(orderButtonLabel({ ...base, insufficientBy: true }), "Insufficient USDC");
  assert.equal(orderButtonLabel({ ...base, trancheCount: 1 }), "Use 2+ tranches");
  assert.equal(orderButtonLabel({ ...base, intervalSecs: 0n }), "Set an interval");
  assert.equal(orderButtonLabel({ ...base, intervalSecs: 3n * 86400n }), "Schedule is longer than 7 days");
  assert.equal(orderButtonLabel(base), null);
  // a DCA needs a floor like a limit order does: no price (market unknown, none typed) is not placeable
  assert.equal(orderButtonLabel({ ...base, priceSet: false, minOut: 0n }), "Enter a min price");
  // limit: a price is in the box but the floor rounds to 0: not "Enter a limit price"
  const lim = { kind: "limit", amountRaw: 1n, srcSym: "SOL", trancheCount: 1, intervalSecs: 0n };
  assert.equal(orderButtonLabel({ ...lim, priceSet: true, minOut: 0n }), "Price too low"); // market unknown: the typed price is the problem
  assert.equal(orderButtonLabel({ ...lim, priceSet: true, minOut: 0n, marketMinOut: 12n }), "Price too low"); // the market would give something
  assert.equal(orderButtonLabel({ ...lim, priceSet: true, minOut: 0n, marketMinOut: 0n }), "Amount too small"); // even the market gives nothing
  assert.equal(orderButtonLabel({ ...lim, priceSet: false, minOut: 0n }), "Enter a limit price");
  assert.equal(orderButtonLabel({ ...lim, priceSet: true, minOut: 5n }), null);
  // dca with a price whose per-tranche floor rounds to 0
  assert.equal(orderButtonLabel({ ...base, priceSet: true, minOut: 0n }), "Price too low");
  assert.equal(orderButtonLabel({ ...base, priceSet: true, minOut: 0n, marketMinOut: 0n }), "Amount too small");
});

test("the live region says what the flow strip says, fallbacks included", () => {
  const hint = "Order placed.";
  assert.equal(orderLiveText({ phase: "success", note: null, successHint: hint }), hint);
  assert.equal(orderLiveText({ phase: "confirming", note: null, successHint: hint }), CONFIRMING_TEXT);
  assert.equal(orderLiveText({ phase: "confirming", note: "Waiting.", successHint: hint }), "Waiting.");
  assert.equal(orderLiveText({ phase: "error", note: null, successHint: hint }), STOPPED_TEXT);
  assert.equal(STOPPED_TEXT, "Stopped. Nothing moved.");
  assert.equal(orderLiveText({ phase: "error", note: "Not enough USDC. Nothing moved.", successHint: hint }), "Not enough USDC. Nothing moved.");
  assert.equal(orderLiveText({ phase: "running", note: "x", successHint: hint }), "");
  assert.equal(orderLiveText({ phase: "idle", note: null, successHint: hint }), "");
});

test("a DCA tranche rounds up, so the last tranche is never a rounding crumb that quotes to zero", () => {
  assert.equal(dcaTrancheIn(10n, 3), 4n);   // 4 + 4 + 2, not 3 + 3 + 3 + 1
  assert.equal(dcaTrancheIn(9n, 3), 3n);    // exact: unchanged
  assert.equal(dcaTrancheIn(1_000_001n, 4), 250_001n);
  assert.equal(dcaTrancheIn(5n, 1), 5n);
  assert.equal(dcaTrancheIn(0n, 3), null);
  assert.equal(dcaTrancheIn(null, 3), null);
  // the tranches the orders program takes (min(tranche, remaining)) never leave a zero, and the last is not more than a tranche
  for (const [total, n] of [[10n, 3], [1_000_003n, 7], [7n, 7], [100n, 8]]) {
    const t = dcaTrancheIn(total, n);
    let left = total, taken = 0;
    while (left > 0n) { const x = left < t ? left : t; assert.ok(x > 0n); left -= x; taken++; }
    assert.ok(taken <= n && t * BigInt(n) >= total);
  }
});

test("the DCA's default floor is the pool's quote less the setting, in bps", () => {
  assert.equal(dcaFloorMinOut(178_017_398n, 100), 176_237_224n);
  assert.equal(dcaFloorMinOut(1_000n, 0), 1_000n);
  assert.equal(dcaFloorMinOut(null, 100), null);
  assert.equal(dcaFloorMinOut(0n, 100), null);
  assert.equal(dcaFloorMinOut(1_000n, 10_000), null);
});

test("the DCA's default floor is never above what the keeper's own quote of a tranche pays, on every tier", () => {
  const tiers = { "0.05%": [5n, 0n], "0.30%": [25n, 5n], "1.00%": [100n, 0n] };
  const amountRaw = 100_000_000n, trancheCount = 4;
  const reserveIn = 1_000_000_000_000n, reserveOut = 7_200_000_000_000n;
  for (const [tier, [tradeNum, ownerNum]] of Object.entries(tiers)) {
    const fees = { tradeNum, tradeDen: 10_000n, ownerNum, ownerDen: 10_000n };
    const trancheIn = dcaTrancheIn(amountRaw, trancheCount);
    const quote = quoteOut({ amountIn: amountAfterKeeperFee(trancheIn, 10), reserveIn, reserveOut, fees });
    const floor = dcaFloorMinOut(quote, 100);
    const order = { remainingIn: amountRaw, trancheIn, minOutPerTranche: floor, keeperFeeBps: 10 };
    const q = quoteTranche(order, { fees, reserveIn, reserveOut });
    assert.equal(q.amountOut, quote, tier);
    assert.ok(q.amountOut >= q.floor, `${tier}: the keeper fills at the default floor`);
    // the price shown for the floor gives the same floor back, within the text's rounding
    const shown = priceToMinOut(trancheIn, minOutToPrice(floor, trancheIn, 6, 9), 6, 9);
    assert.ok(shown <= quote && shown >= floor - floor / 1_000_000n, tier);
  }
});

test("minOutToPrice is the price a floor stands for, empty without a floor or an amount", () => {
  assert.equal(minOutToPrice(150_500_000n, 1_000_000_000n, 9, 6), "150.5");
  assert.equal(minOutToPrice(0n, 1_000n, 6, 9), "");
  assert.equal(minOutToPrice(1_000n, null, 6, 9), "");
});

test("the DCA floor setting defaults to 1% and a chain can set its own", () => {
  assert.equal(DEFAULT_DCA_FLOOR_BPS, 100);
  assert.equal(dcaFloorBpsOf({ orders: { program: "P", dexProgram: "D" } }), 100);
  assert.equal(dcaFloorBpsOf({ orders: { program: "P", dexProgram: "D", dcaFloorBps: 0 } }), 0);
  assert.equal(dcaFloorBpsOf({ orders: { program: "P", dexProgram: "D", dcaFloorBps: 250 } }), 250);
  assert.equal(dcaFloorBpsOf(undefined), 100);
});
