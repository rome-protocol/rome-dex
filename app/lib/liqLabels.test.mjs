import { test } from "node:test";
import assert from "node:assert/strict";
import { addButtonLabel, removeButtonLabel, hasNonZeroDigit, fmtPrice, poolPrice } from "./liqLabels.mjs";

const base = { noWallet: false, busy: false, shortSide: null, symA: "USDC", symB: "SOL", typedNonZero: false, hasDeposit: false, poolPriced: true };

test("add button: the reason in the same order as the checks", () => {
  assert.equal(addButtonLabel({ ...base, noWallet: true }), "Connect wallet");
  assert.equal(addButtonLabel({ ...base, busy: true }), "Adding…");
  assert.equal(addButtonLabel({ ...base, shortSide: "A", hasDeposit: true }), "Insufficient USDC");
  assert.equal(addButtonLabel({ ...base, shortSide: "B", hasDeposit: true }), "Insufficient SOL");
  assert.equal(addButtonLabel({ ...base, hasDeposit: true, typedNonZero: true }), "Add liquidity");
  assert.equal(addButtonLabel(base), "Enter an amount");
  assert.equal(addButtonLabel({ ...base, typedNonZero: true }), "Amount too small");
  assert.equal(addButtonLabel({ ...base, typedNonZero: true, poolPriced: false }), "Pool has no liquidity yet");
  assert.equal(addButtonLabel({ ...base, poolPriced: false }), "Pool has no liquidity yet");
});

test("remove button: the reason in the same order as the checks", () => {
  const r = { noWallet: false, busy: false, lpShort: false, typedNonZero: false, hasWithdrawal: false, poolPriced: true };
  assert.equal(removeButtonLabel({ ...r, noWallet: true }), "Connect wallet");
  assert.equal(removeButtonLabel({ ...r, busy: true }), "Removing…");
  assert.equal(removeButtonLabel({ ...r, lpShort: true, hasWithdrawal: true }), "Insufficient LP");
  assert.equal(removeButtonLabel({ ...r, hasWithdrawal: true, typedNonZero: true }), "Remove liquidity");
  assert.equal(removeButtonLabel(r), "Enter an amount");
  assert.equal(removeButtonLabel({ ...r, typedNonZero: true }), "Amount too small");
  assert.equal(removeButtonLabel({ ...r, poolPriced: false }), "Pool has no liquidity yet");
  assert.equal(removeButtonLabel({ ...r, typedNonZero: true, poolPriced: false }), "Pool has no liquidity yet");
});

test("hasNonZeroDigit: zero, dot and empty are 'nothing entered'", () => {
  for (const t of ["", ".", "0", "0.", "0.000", "00", "1.2.3", "1..", "..5"]) assert.equal(hasNonZeroDigit(t, ""), false, t);
  for (const t of ["1", "0.0000001", ".5"]) assert.equal(hasNonZeroDigit("", t), true, t);
});

test("fmtPrice: four significant digits", () => {
  assert.equal(fmtPrice(200), "200");
  assert.equal(fmtPrice(0.005), "0.005");
  assert.equal(fmtPrice(1 / 300), "0.003333");
  assert.equal(fmtPrice(1234.5678), "1,234.57");
  assert.equal(fmtPrice(2.5), "2.5");
  assert.equal(fmtPrice(0), null);
  assert.equal(fmtPrice(NaN), null);
});

test("poolPrice: 200 USDC and 1 SOL -> 1 USDC = 0.005 SOL, 1 SOL = 200 USDC", () => {
  assert.deepEqual(poolPrice({ rA: 200_000_000n, rB: 1_000_000_000n }, 6, 9), { perA: "0.005", perB: "200" });
  assert.equal(poolPrice({ rA: 0n, rB: 1n }, 6, 9), null);
  assert.equal(poolPrice({ rA: 1n, rB: 0n }, 6, 9), null);
});

test("remove button: an amount whose slices would pay 0 of a token (dust) says so, after the checks that come before it", () => {
  const r = { noWallet: false, busy: false, lpShort: false, typedNonZero: true, hasWithdrawal: true, poolPriced: true, dust: true };
  assert.equal(removeButtonLabel(r), "Amount too small");
  assert.equal(removeButtonLabel({ ...r, lpShort: true }), "Insufficient LP");
  assert.equal(removeButtonLabel({ ...r, busy: true }), "Removing…");
  assert.equal(removeButtonLabel({ ...r, noWallet: true }), "Connect wallet");
  assert.equal(removeButtonLabel({ ...r, dust: false }), "Remove liquidity");
});
