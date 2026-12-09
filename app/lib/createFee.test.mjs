// The pool creation fee in the create-pool decisions (createCheck.mjs) and the padded gas limit of the top-up call (gasEstimate.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import {
  createSolReserve, createSolSpendable, simpleRentShortfall, notEnoughSolForRentText, createButtonState, feeLineText,
  evmTopUpLamports, createFeeFact,
} from "./createCheck.mjs";
import { gasLimitFromEstimate, isGasEstimateError, EXACT_PAD_GAS, MAX_PADDED_GAS_LIMIT } from "./gasEstimate.mjs";

const ONE_SOL = 1_000_000_000n;
const a = { ready: true, symbol: "USDC" }, b = { ready: true, symbol: "SOL" };
const ok = { lane: "evm", busy: false, a, b, same: false, exists: false, amountA: 10n, amountB: 5n, balA: 100n, balB: 100n };

test("createSolReserve adds the creation fee; a zero fee changes nothing", () => {
  const base = createSolReserve({ vaultsToCreate: 2, sourcesToCreate: 1 });
  assert.equal(createSolReserve({ vaultsToCreate: 2, sourcesToCreate: 1, feeLamports: 0n }), base);
  assert.equal(createSolReserve({ vaultsToCreate: 2, sourcesToCreate: 1, feeLamports: ONE_SOL }), base + ONE_SOL);
});

test("simpleRentShortfall includes the fee: enough for the rents alone is short once a fee is due", () => {
  const rents = createSolReserve({ vaultsToCreate: 2, sourcesToCreate: 0 });
  assert.equal(simpleRentShortfall(rents, 0, 0n), null);
  assert.deepEqual(simpleRentShortfall(rents, 0, ONE_SOL), { have: rents, need: rents + ONE_SOL });
  assert.equal(simpleRentShortfall(rents + ONE_SOL, 0, ONE_SOL), null);
  assert.equal(simpleRentShortfall(null, 0, ONE_SOL), null); // an unread balance is never short
});

test("createSolSpendable takes the fee off what a SOL seed can use", () => {
  const args = { plainLamports: 3n * ONE_SOL, wsolRaw: 0n, vaultsToCreate: 2, sourcesToCreate: 1 };
  assert.equal(createSolSpendable({ ...args, feeLamports: ONE_SOL }), createSolSpendable(args) - ONE_SOL);
});

test("the shortfall text names the creation fee only when one is due", () => {
  const s = { have: 520_000_000n, need: 1_030_000_000n };
  assert.match(notEnoughSolForRentText(s, ONE_SOL), /needs about 1\.03 SOL for the creation fee, the rent of the pool's accounts and network fees\./);
  assert.match(notEnoughSolForRentText(s), /for the rent of the pool's accounts and network fees\./);
  assert.doesNotMatch(notEnoughSolForRentText(s), /creation fee/);
});

test("evmTopUpLamports: rents + fee - what the account holds, never below 0", () => {
  const rents = 30_000_000n;
  assert.equal(evmTopUpLamports({ have: 0n, bootstrap: rents, feeDue: ONE_SOL }), rents + ONE_SOL);
  assert.equal(evmTopUpLamports({ have: 10_000_000n, bootstrap: rents, feeDue: ONE_SOL }), rents + ONE_SOL - 10_000_000n);
  assert.equal(evmTopUpLamports({ have: rents + ONE_SOL, bootstrap: rents, feeDue: ONE_SOL }), 0n);
  assert.equal(evmTopUpLamports({ have: 5n * ONE_SOL, bootstrap: rents, feeDue: ONE_SOL }), 0n);
  // No fee due (fee 0 or admin): the rents alone.
  assert.equal(evmTopUpLamports({ have: 0n, bootstrap: rents, feeDue: 0n }), rents);
  assert.equal(evmTopUpLamports({ have: rents, bootstrap: rents, feeDue: 0n }), 0n);
});

test("createFeeFact: a terse fact, hidden when there is no fee", () => {
  assert.equal(createFeeFact(ONE_SOL), "Pool creation fee: 1 SOL");
  assert.equal(createFeeFact(500_000_000n), "Pool creation fee: 0.5 SOL");
  assert.equal(createFeeFact(0n), null);
  assert.equal(createFeeFact(null), null);
});

test("the EVM fee line says the creation fee is included", () => {
  const steps = [{ gasLimit: 1_000n, maxFeePerGas: 1_000_000_000_000n }];
  assert.match(feeLineText({ steps, symbol: "USDC", decimals: 18, feeLamports: ONE_SOL }), /, including the 1 SOL creation fee\.$/);
  assert.doesNotMatch(feeLineText({ steps, symbol: "USDC", decimals: 18 }), /creation fee/);
  assert.doesNotMatch(feeLineText({ steps, symbol: "USDC", decimals: 18, feeLamports: 0n }), /creation fee/);
});

test("createButtonState: an unreadable creation fee disables the button and says so", () => {
  assert.deepEqual(createButtonState({ ...ok, feeUnread: true }), { label: "Couldn't read the creation fee", disabled: true });
  assert.equal(createButtonState({ ...ok, feeUnread: false }).label, "Create pool");
  assert.equal(createButtonState({ ...ok, feeUnread: true, amountA: null }).label, "Enter USDC amount"); // a missing input still comes first
});

test("a pad replaces the x1.3 buffer: limit = estimate + pad (the top-up call only)", () => {
  assert.equal(EXACT_PAD_GAS, 100_000n);
  const est = { result: "0x" + 1_000_010_001n.toString(16) }; // 1 SOL of lamports + 10,001 (measured on Hadrian-LT)
  assert.equal(gasLimitFromEstimate(est, { pad: EXACT_PAD_GAS }), 1_000_110_001n);
  assert.equal(gasLimitFromEstimate({ result: "0x186a0" }, { pad: EXACT_PAD_GAS }), 200_000n);
  // The ordinary ceiling still applies to an unpadded limit; a padded one has its own, high enough for a few SOL.
  assert.throws(() => gasLimitFromEstimate(est), isGasEstimateError);
  assert.ok(MAX_PADDED_GAS_LIMIT >= 2_000_000_000n);
  assert.throws(() => gasLimitFromEstimate({ result: "0x" + MAX_PADDED_GAS_LIMIT.toString(16) }, { pad: 1n }), isGasEstimateError);
  assert.throws(() => gasLimitFromEstimate({ error: { message: "x" } }, { pad: 1n }), isGasEstimateError);
});
