import { test } from "node:test";
import assert from "node:assert/strict";
import {
  depositFromA, depositFromB, depositShown, maxLimitedBy, priceMovedText, withdrawalFor, maxDepositA, depositShortfall, decideFreshDeposit, decideFreshWithdrawal, movedRemoveSide,
  PRICE_MOVED_LIQ_TEXT, POOL_NOT_REFRESHED_TEXT, POOL_CANNOT_PRICE_TEXT, POOL_CANNOT_PAY_TEXT,
} from "./liqCheck.mjs";
import { parseHuman, fmtPlain } from "./amounts.mjs";
import { spendableSol, TOKEN_ACCOUNT_RENT_LAMPORTS } from "./spendable.mjs";
import {
  checkEvmSequence, gasSum, sequenceSteps, mainStepGasBound, MEASURED_LIQ_STEP_ESTIMATE,
  DEPOSIT_GAS_LIMIT_BOUND, WITHDRAW_GAS_LIMIT_BOUND, MEASURED_MAIN_STEP_ESTIMATE, DIRECT_SWAP_GAS_LIMIT_BOUND,
} from "./swapCheck.mjs";
import { gasLimitFromEstimate } from "./gasEstimate.mjs";

// A pool like the USDC / SOL one: 6 and 9 decimals, LP with 6.
const R = { rA: 200_000_000n, rB: 1_000_000_000n, lpS: 400_000_000n }; // 200 USDC, 1 SOL, 400 LP
const gwei = 10n ** 9n;

test("depositFromA: LP at the pool ratio, the matching B, and 1% headroom on both", () => {
  const d = depositFromA(10_000_000n, R); // 10 USDC
  assert.equal(d.lp, 20_000_000n); // 10/200 of 400 LP
  assert.equal(d.propB, 50_000_000n); // 0.05 SOL
  assert.equal(d.maxA, 10_100_000n);
  assert.equal(d.maxB, 50_500_000n);
});

test("depositFromA: null when it cannot be priced", () => {
  assert.equal(depositFromA(0n, R), null);
  assert.equal(depositFromA(null, R), null);
  assert.equal(depositFromA(10n, { ...R, rA: 0n }), null);
  assert.equal(depositFromA(10n, { ...R, lpS: 0n }), null);
  // so little A that no LP would be minted
  assert.equal(depositFromA(1n, { rA: 1000n, rB: 1000n, lpS: 100n }), null);
});

test("withdrawalFor: what the LP returns, and the 99% floor", () => {
  const w = withdrawalFor(40_000_000n, R); // 10% of the LP
  assert.deepEqual(w, { rawLp: 40_000_000n, outA: 20_000_000n, outB: 100_000_000n, minA: 19_800_000n, minB: 99_000_000n });
  assert.equal(withdrawalFor(0n, R), null);
  assert.equal(withdrawalFor(5n, { ...R, lpS: 0n }), null);
});

test("maxDepositA: the largest deposit both balances cover, headroom included (A is the limit)", () => {
  // 50 USDC and plenty of SOL: maxA = floor(rawA x 1.01) must fit 50 USDC.
  const rawA = maxDepositA({ spendA: 50_000_000n, spendB: 10n ** 12n, reserves: R });
  const d = depositFromA(rawA, R), over = depositFromA(rawA + 1n, R);
  assert.ok(d.maxA <= 50_000_000n && d.maxB <= 10n ** 12n);
  assert.ok(over.maxA > 50_000_000n, "one more unit of A no longer fits");
  assert.ok(rawA < 50_000_000n, "less than the balance: the headroom is kept back");
});

test("maxDepositA: B is the limit when the wallet holds little of it", () => {
  // 0.1 SOL against 1 SOL in the pool: at most 10% of the pool, i.e. about 20 USDC.
  const rawA = maxDepositA({ spendA: 10n ** 12n, spendB: 100_000_000n, reserves: R });
  const d = depositFromA(rawA, R), over = depositFromA(rawA + 1n, R);
  assert.ok(d.maxB <= 100_000_000n);
  assert.ok(over.maxB > 100_000_000n);
  assert.ok(rawA > 19_000_000n && rawA < 20_000_000n);
});

test("maxDepositA: zero when no deposit fits, null when a balance is unknown", () => {
  assert.equal(maxDepositA({ spendA: 0n, spendB: 10n ** 12n, reserves: R }), 0n);
  assert.equal(maxDepositA({ spendA: 10n ** 12n, spendB: 0n, reserves: R }), 0n);
  assert.equal(maxDepositA({ spendA: null, spendB: 5n, reserves: R }), null);
  assert.equal(maxDepositA({ spendA: 5n, spendB: null, reserves: R }), null);
  assert.equal(maxDepositA({ spendA: 5n, spendB: 5n, reserves: { ...R, lpS: 0n } }), 0n);
});

test("Max at a Solana-lane SOL balance counts the accounts the deposit creates (LP, A, B)", () => {
  // 3 SOL plain, no wSOL, nothing created yet: 3 accounts x rent + 0.002 SOL fees are kept back.
  const spendB = spendableSol({ plainLamports: 3_000_000_000n, wsolRaw: 0n, accountsToCreate: 3 });
  assert.equal(spendB, 3_000_000_000n - 3n * TOKEN_ACCOUNT_RENT_LAMPORTS - 2_000_000n);
  // SOL is token B here; with the pool at 1 SOL / 200 USDC and 1,000 USDC held the SOL side is the limit.
  const big = { rA: 200_000_000_000n, rB: 1_000_000_000_000n, lpS: 400_000_000_000n };
  const rawA = maxDepositA({ spendA: 10n ** 12n, spendB, reserves: big });
  assert.ok(depositFromA(rawA, big).maxB <= spendB);
  assert.ok(depositFromA(rawA + 1n, big).maxB > spendB);
  // A failed read of either side is never a zero balance.
  assert.equal(spendableSol({ plainLamports: null, wsolRaw: 0n, accountsToCreate: 3 }), null);
});

test("depositShortfall: names the first side that cannot be covered; an unread balance is not 'insufficient'", () => {
  const d = depositFromA(10_000_000n, R);
  assert.equal(depositShortfall({ deposit: d, spendA: 10_000_000n, spendB: 50_000_000n }), null); // exactly what it takes: no hidden 1% asked of the wallet
  assert.equal(depositShortfall({ deposit: d, spendA: 9_999_999n, spendB: 50_500_000n }), "A");
  assert.equal(depositShortfall({ deposit: d, spendA: 10_100_000n, spendB: 49_999_999n }), "B");
  assert.equal(depositShortfall({ deposit: d, spendA: null, spendB: 50_500_000n }), null);
  assert.equal(depositShortfall({ deposit: d, spendA: 10_100_000n, spendB: null }), null);
  assert.equal(depositShortfall({ deposit: null, spendA: 0n, spendB: 0n }), null);
});

test("the Max a person gets is not Insufficient; a deposit below the balance is not either, even inside the 1% room", () => {
  const spendA = 87_654_321n, spendB = 300_000_000n;
  const rawA = maxDepositA({ spendA, spendB, reserves: R });
  assert.equal(depositShortfall({ deposit: depositFromA(rawA, R), spendA, spendB }), null);
  // 0.5% below the balance: the transaction's limit (1% over) is above the balance, but the deposit itself is covered
  const near = depositFromA(59_000_000n, R);
  assert.ok(near.maxA > 59_500_000n, "the limit is above the balance");
  assert.equal(depositShortfall({ deposit: near, spendA: 59_500_000n, spendB: 400_000_000n }), null);
  // more than the balance is short
  assert.equal(depositShortfall({ deposit: depositFromA(spendA + 1n, R), spendA, spendB }), "A");
});

// ---- fresh pool, add ----
test("fresh deposit: the pool did not move -> send the same limits, with the fresh LP amount", () => {
  const shown = depositFromA(10_000_000n, R);
  const d = decideFreshDeposit({ shown, fresh: R });
  assert.equal(d.kind, "ok");
  assert.equal(d.lp, shown.lp);
  assert.equal(d.maxA, shown.maxA);
  assert.equal(d.maxB, shown.maxB);
});

test("fresh deposit: B now costs more than the shown maxB -> price moved, nothing sent, new numbers returned", () => {
  const shown = depositFromA(10_000_000n, R);
  const d = decideFreshDeposit({ shown, fresh: { ...R, rB: 1_020_000_000n } }); // 2% more B per A
  assert.equal(d.kind, "moved");
  assert.equal(d.fresh.propB, 51_000_000n);
});

test("fresh deposit: B costs a little more but inside the shown maxB -> sent with the SHOWN maxB, never looser", () => {
  const shown = depositFromA(10_000_000n, R); // propB 50,000,000, maxB 50,500,000
  const fresh = { ...R, rB: 1_008_000_000n }; // propB 50,400,000, maxB 50,904,000: looser than shown
  const d = decideFreshDeposit({ shown, fresh });
  assert.equal(d.kind, "ok");
  assert.equal(d.maxB, shown.maxB);
  assert.equal(d.maxA, shown.maxA);
});

test("fresh deposit: B now costs less -> the tighter FRESH maxB is sent", () => {
  const shown = depositFromA(10_000_000n, R);
  const fresh = { ...R, rB: 900_000_000n };
  const d = decideFreshDeposit({ shown, fresh });
  assert.equal(d.kind, "ok");
  assert.ok(d.maxB < shown.maxB);
  assert.equal(d.maxB, depositFromA(10_000_000n, fresh).maxB);
});

test("fresh deposit: never looser than shown, whatever the fresh pool says", () => {
  const shown = depositFromA(10_000_000n, R);
  for (const rB of [500_000_000n, 900_000_000n, 1_000_000_000n, 1_005_000_000n, 1_009_000_000n, 1_011_000_000n, 2_000_000_000n]) {
    for (const rA of [150_000_000n, 200_000_000n, 250_000_000n]) {
      const d = decideFreshDeposit({ shown, fresh: { rA, rB, lpS: 400_000_000n } });
      if (d.kind === "ok") { assert.ok(d.maxA <= shown.maxA && d.maxB <= shown.maxB, `rA ${rA} rB ${rB}`); }
    }
  }
});

test("fresh deposit: no fresh read (or an emptied pool) sends nothing", () => {
  const shown = depositFromA(10_000_000n, R);
  assert.deepEqual(decideFreshDeposit({ shown, fresh: null }), { kind: "stale" });
  assert.deepEqual(decideFreshDeposit({ shown, fresh: { ...R, lpS: 0n } }), { kind: "unpriced" });
  assert.deepEqual(decideFreshDeposit({ shown: null, fresh: R }), { kind: "stale" });
});

// ---- fresh pool, remove ----
test("fresh withdrawal: unchanged -> the shown minimums", () => {
  const shown = withdrawalFor(40_000_000n, R);
  const d = decideFreshWithdrawal({ shown, fresh: R });
  assert.equal(d.kind, "ok");
  assert.equal(d.minA, shown.minA);
  assert.equal(d.minB, shown.minB);
});

test("fresh withdrawal: it would return less than the shown minimum -> price moved, nothing sent", () => {
  const shown = withdrawalFor(40_000_000n, R); // minB 99,000,000
  const d = decideFreshWithdrawal({ shown, fresh: { ...R, rB: 980_000_000n } }); // B out 98,000,000 < 99,000,000
  assert.equal(d.kind, "moved");
  assert.equal(d.fresh.outB, 98_000_000n);
});

test("fresh withdrawal: a little less but above the shown minimum -> sent with the SHOWN (higher) minimum", () => {
  const shown = withdrawalFor(40_000_000n, R);
  const d = decideFreshWithdrawal({ shown, fresh: { ...R, rB: 995_000_000n } }); // out 99,500,000 >= 99,000,000
  assert.equal(d.kind, "ok");
  assert.equal(d.minB, shown.minB); // fresh min 98,505,000 is lower: not used
  assert.equal(d.minA, shown.minA);
});

test("fresh withdrawal: it would return more -> the tighter, higher FRESH minimum is sent", () => {
  const shown = withdrawalFor(40_000_000n, R);
  const fresh = { ...R, rB: 1_100_000_000n };
  const d = decideFreshWithdrawal({ shown, fresh });
  assert.equal(d.kind, "ok");
  assert.ok(d.minB > shown.minB);
  assert.equal(d.minB, withdrawalFor(40_000_000n, fresh).minB);
});

test("fresh withdrawal: never looser than shown; no fresh read sends nothing", () => {
  const shown = withdrawalFor(40_000_000n, R);
  for (const rA of [100_000_000n, 199_000_000n, 200_000_000n, 300_000_000n]) {
    for (const rB of [900_000_000n, 1_000_000_000n, 1_500_000_000n]) {
      const d = decideFreshWithdrawal({ shown, fresh: { rA, rB, lpS: 400_000_000n } });
      if (d.kind === "ok") assert.ok(d.minA >= shown.minA && d.minB >= shown.minB);
    }
  }
  assert.deepEqual(decideFreshWithdrawal({ shown, fresh: null }), { kind: "stale" });
});

test("the stop texts", () => {
  assert.equal(PRICE_MOVED_LIQ_TEXT, "The price moved. Review the new numbers.");
  assert.equal(POOL_NOT_REFRESHED_TEXT, "The pool could not be read again, so nothing was sent. Try again in a moment.");
  assert.equal(POOL_CANNOT_PRICE_TEXT, "This pool cannot take this amount right now, so nothing was sent.");
  assert.equal(POOL_CANNOT_PAY_TEXT, "This pool cannot pay out this amount right now, so nothing was sent.");
});

test("fresh deposit: the program takes B rounded UP, so a remainder at the shown maxB is a move", () => {
  // rawA 100 at rA 233, lpS 7 mints 3 LP; B for 3 LP is 300/7 = 42.86: the preview floors to 42, the program takes 43.
  const fresh = { rA: 233n, rB: 100n, lpS: 7n };
  const shown = { rawA: 100n, lp: 3n, propB: 42n, maxA: 101n, maxB: 42n };
  assert.equal(depositFromA(100n, fresh).propB, 42n); // the floored preview equals the shown maxB ...
  assert.equal(decideFreshDeposit({ shown, fresh }).kind, "moved"); // ... but the program would take 43
  // with no remainder (rB 98: 3*98/7 = 42 exactly) it is fine
  assert.equal(decideFreshDeposit({ shown, fresh: { rA: 233n, rB: 98n, lpS: 7n } }).kind, "ok");
});

// ---- chips and typed values at 1,000 LP and above ----
test("a value put into the Remove input is plain text that parses back to the same amount, also at 1,000 LP and above", () => {
  const held = 1_234_567_890n; // 1,234.56789 LP (6 decimals)
  for (const pct of [25n, 50n, 75n, 100n]) {
    const raw = (held * pct) / 100n;
    const text = fmtPlain(raw, 6);
    assert.ok(!text.includes(","), text);
    assert.equal(parseHuman(text, 6), raw);
  }
  assert.equal(fmtPlain(held, 6), "1234.56789");
  assert.equal(parseHuman("1,234.56789", 6), held); // a pasted, grouped value still parses
});

// ---- the gas bounds for the liquidity operations ----
test("the liquidity bounds are the limit the app sends for the estimate taken from the swap measurement (21,000 -> 27,300)", () => {
  assert.equal(MEASURED_LIQ_STEP_ESTIMATE, 21_000n); // measured on Hadrian from real deposits and a withdrawal (tx hashes in swapCheck.mjs)
  const sent = gasLimitFromEstimate({ result: "0x" + MEASURED_LIQ_STEP_ESTIMATE.toString(16) });
  assert.equal(sent, 27_300n);
  assert.equal(DEPOSIT_GAS_LIMIT_BOUND, sent);
  assert.equal(WITHDRAW_GAS_LIMIT_BOUND, sent);
  assert.equal(mainStepGasBound("deposit"), DEPOSIT_GAS_LIMIT_BOUND);
  assert.equal(mainStepGasBound("withdrawal"), WITHDRAW_GAS_LIMIT_BOUND);
  // swap behaviour unchanged
  assert.equal(mainStepGasBound(), DIRECT_SWAP_GAS_LIMIT_BOUND);
  assert.equal(mainStepGasBound("swap"), DIRECT_SWAP_GAS_LIMIT_BOUND);
});

const usdc = (balance, spend) => ({ symbol: "USDC", decimals: 6, balance, spend });
const sol = (balance, spend) => ({ symbol: "SOL", decimals: 9, balance, spend });
const gasOf = (balance, steps) => ({ symbol: "ETH", decimals: 18, balance, steps });

test("direct add with all three accounts missing: three create_ata at their estimate plus the deposit at the bound", () => {
  const fee = 20n * gwei;
  const setup = [1, 2, 3].map(() => ({ gasLimit: 130_000n, maxFeePerGas: fee }));
  const steps = sequenceSteps({ setup, main: null, bound: mainStepGasBound("deposit") });
  assert.equal(steps.length, 4);
  assert.equal(gasSum(steps), (3n * 130_000n + DEPOSIT_GAS_LIMIT_BOUND) * fee);
  const short = checkEvmSequence({ inputs: [usdc(10n ** 9n, 10_100_000n), sol(10n ** 12n, 50_500_000n)], gas: gasOf(10n ** 15n, steps), action: "deposit" });
  assert.equal(short.ok, false);
  assert.equal(short.code, "gas");
  assert.match(short.reason, /^Not enough ETH for network fees: you have 0\.001, the 4 steps need about 0\.0083/);
});

test("add: either token below its maxima is a plain reason before any fee read; names the deposit", () => {
  const r = checkEvmSequence({ inputs: [usdc(10_000_000n, 10_100_000n), sol(10n ** 12n, 50_500_000n)], gas: gasOf(10n ** 18n, []), action: "deposit" });
  assert.equal(r.ok, false);
  assert.equal(r.code, "token");
  assert.equal(r.reason, "Not enough USDC: you have 10, this deposit may use 10.1.");
  const rb = checkEvmSequence({ inputs: [usdc(10n ** 9n, 10_100_000n), sol(50_000_000n, 50_500_000n)], gas: gasOf(10n ** 18n, []), action: "deposit" });
  assert.equal(rb.reason, "Not enough SOL: you have 0.05, this deposit may use 0.0505.");
});

test("remove: LP below the amount is a plain reason naming the withdrawal; one transaction names itself", () => {
  const lp = (balance, spend) => ({ symbol: "LP", decimals: 6, balance, spend });
  const r = checkEvmSequence({ inputs: [lp(1_000_000n, 2_500_000n)], gas: gasOf(10n ** 18n, []), action: "withdrawal" });
  assert.equal(r.reason, "Not enough LP: you have 1, this withdrawal may use 2.5.");
  const one = checkEvmSequence({ inputs: [lp(5_000_000n, 2_500_000n)], gas: gasOf(10n ** 14n, [{ gasLimit: 130_000n, maxFeePerGas: 20n * gwei }]), action: "withdrawal" });
  assert.equal(one.code, "gas");
  assert.equal(one.reason, "Not enough ETH for network fees: you have 0.0001, this withdrawal needs about 0.0026.");
  const unread = checkEvmSequence({ inputs: [lp(null, 1n)], gas: gasOf(10n ** 18n, []), action: "withdrawal" });
  assert.equal(unread.code, "unreadable");
});

test("maxDepositA: a dust deposit under twice the 1-LP threshold is still found", () => {
  const d = maxDepositA({ spendA: 121n, spendB: 10n ** 9n, reserves: { rA: 1000n, rB: 1000n, lpS: 10n } });
  assert.equal(d, 120n); // maxA = 120 x 101 / 100 = 121 fits; 121 would need 122
  assert.ok(depositFromA(121n, { rA: 1000n, rB: 1000n, lpS: 10n }).maxA > 121n);
  assert.notEqual(depositFromA(d, { rA: 1000n, rB: 1000n, lpS: 10n }), null);
});

test("decideFresh*: a pool that was read but cannot price the amount is 'unpriced', not 'stale'", () => {
  const shown = depositFromA(1_000_000n, R);
  assert.deepEqual(decideFreshDeposit({ shown, fresh: { ...R, rA: 0n } }), { kind: "unpriced" });
  const shownW = withdrawalFor(500n, R);
  assert.deepEqual(decideFreshWithdrawal({ shown: shownW, fresh: { ...R, lpS: 0n } }), { kind: "unpriced" });
});

test("tiny deposits: shown limits always cover what the program takes, so unchanged reserves never loop on \"moved\"", () => {
  const R = { rA: 1000003n, rB: 7000001n, lpS: 999983n };
  for (let x = 1n; x <= 200n; x++) {
    const shown = depositFromA(x, R);
    if (!shown) continue;
    const hB = (shown.propB * 101n) / 100n;
    assert.ok(shown.maxB <= (hB > shown.propB + 1n ? hB : shown.propB + 1n), `rawA ${x}: maxB more than 1 unit over the headroom`);
    const d = decideFreshDeposit({ shown, fresh: R });
    assert.notEqual(d.kind, "moved", `rawA ${x}`);
    const needB = (d.lp * R.rB + R.lpS - 1n) / R.lpS;
    assert.ok(d.maxB >= needB, `rawA ${x}: maxB ${d.maxB} < need ${needB}`);
  }
});

test("depositFromB: typing the B box deposits exactly that B, the A side is derived", () => {
  const typed = parseHuman("0.0139", 9);
  const d = depositFromB(typed, R);
  assert.equal(d.side, "B");
  assert.equal(d.propB, typed); // the typed figure, not a B -> A -> B round trip
  assert.ok(d.needB <= typed);
  assert.ok(d.maxB >= typed && d.maxA >= d.needA);
  assert.equal(depositFromA(10n, R).side, "A");
  assert.equal(depositFromB(0n, R), null);
  assert.equal(depositFromB(1n, R), null); // too little to mint any LP
  assert.equal(depositFromB(10n, { ...R, rB: 0n }), null);
});

test("depositFromB: a fresh read keeps the typed side (decideFreshDeposit)", () => {
  const shown = depositFromB(parseHuman("0.5", 9), R);
  const ok = decideFreshDeposit({ shown, fresh: R });
  assert.equal(ok.kind, "ok");
  assert.equal(ok.fresh.propB, shown.propB);
  const dearer = decideFreshDeposit({ shown, fresh: { ...R, rA: 220_000_000n } }); // the A needed rises 10%
  assert.equal(dearer.kind, "moved");
});

test("maxLimitedBy: names the balance that stops Max", () => {
  assert.equal(maxLimitedBy({ spendA: 1_000_000_000n, spendB: 500_000_000n, reserves: R }), "B"); // 1000 USDC but 0.5 SOL
  assert.equal(maxLimitedBy({ spendA: 10_000_000n, spendB: 100_000_000_000n, reserves: R }), "A"); // 10 USDC but 100 SOL
  assert.equal(maxLimitedBy({ spendA: 0n, spendB: 5n, reserves: R }), null);
  assert.equal(maxLimitedBy({ spendA: null, spendB: 5n, reserves: R }), null);
});

test("priceMovedText: names the figure that changed", () => {
  assert.equal(priceMovedText({ symbol: "SOL", before: "0.8444", after: "0.8512", button: "Add" }), "Price moved: SOL needed 0.8444 → 0.8512. Press Add again to accept.");
  assert.equal(priceMovedText({ symbol: "USDC", before: "0.5", after: "0.49", button: "Remove" }), "Price moved: USDC you receive 0.5 → 0.49. Press Remove again to accept.");
  assert.equal(priceMovedText({ symbol: "SOL", before: "1", after: "1", button: "Add" }), PRICE_MOVED_LIQ_TEXT);
});

test("remove stop names the side whose payout fell below its minimum, even when both reserves moved", () => {
  const shown = withdrawalFor(40_000_000n, R);
  // A up, B down: only B is below its minimum
  const fresh = { ...R, rA: R.rA + R.rA / 20n, rB: R.rB - R.rB / 20n };
  const d = decideFreshWithdrawal({ shown, fresh });
  assert.equal(d.kind, "moved");
  assert.notEqual(d.fresh.outA, shown.outA); // A changed too: naming "the side that changed" picks A
  assert.equal(movedRemoveSide(shown, d.fresh), "B");
  // A down, B up: A
  const f2 = { ...R, rA: R.rA - R.rA / 20n, rB: R.rB + R.rB / 20n };
  assert.equal(movedRemoveSide(shown, decideFreshWithdrawal({ shown, fresh: f2 }).fresh), "A");
});

test("depositShown: the derived side is what the program takes (rounded up), the typed side stays as typed", () => {
  const R2 = { rA: 7_000_000n, rB: 3_000_001n, lpS: 1_000_000n }; // a ratio that is not whole: floor and round-up differ
  const a = depositFromA(1_000_000n, R2);
  assert.equal(a.propB, 428_571n); // floored
  assert.equal(a.needB, 428_572n); // what the program takes
  assert.deepEqual(depositShown(a), { a: 1_000_000n, b: 428_572n });
  const b = depositFromB(428_571n, R2);
  assert.deepEqual(depositShown(b), { a: b.needA, b: 428_571n });
  assert.equal(b.needA, b.rawA);
});
