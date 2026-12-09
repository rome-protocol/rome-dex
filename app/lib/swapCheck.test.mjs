import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkEvmSequence, gasSum, sequenceSteps, mainStepGasBound, BALANCE_NOT_READ_TEXT,
  DIRECT_SWAP_GAS_LIMIT_BOUND, MEASURED_MAIN_STEP_ESTIMATE,
} from "./swapCheck.mjs";
import { gasLimitFromEstimate } from "./gasEstimate.mjs";

const E18 = 10n ** 18n;
const gwei = 10n ** 9n;
const usdc = (spend, balance) => ({ symbol: "USDC", decimals: 6, balance, spend });
const one = (spend, balance) => [usdc(spend, balance)];
const gasOf = (balance, steps) => ({ symbol: "USDC", decimals: 18, balance, steps });

test("each fixed bound is the limit the app sends for the estimate measured on Hadrian (21,000 -> 27,300)", () => {
  // Hadrian: eth_estimateGas returned 0x5208 for the direct swap and create_ata. Rome returns max(gas, 21,000).
  assert.equal(MEASURED_MAIN_STEP_ESTIMATE, 21_000n);
  const sent = gasLimitFromEstimate({ result: "0x5208" });
  assert.equal(sent, 27_300n);
  assert.equal(DIRECT_SWAP_GAS_LIMIT_BOUND, sent);
  assert.equal(mainStepGasBound(), DIRECT_SWAP_GAS_LIMIT_BOUND);
});

test("sequenceSteps: with setup to run the main step takes the bound at the first setup fee; without setup it is its own estimate", () => {
  const setup = [{ gasLimit: 27_300n, maxFeePerGas: 20n * gwei }, { gasLimit: 30_000n, maxFeePerGas: 21n * gwei }];
  assert.deepEqual(sequenceSteps({ setup, main: null, bound: 27_300n }), [...setup, { gasLimit: 27_300n, maxFeePerGas: 20n * gwei }]);
  const main = { gasLimit: 39_000n, maxFeePerGas: 20n * gwei };
  assert.deepEqual(sequenceSteps({ setup: [], main, bound: 27_300n }), [main]);
  // setup present: an estimated main step is ignored (it cannot be estimated before the setup ran)
  assert.equal(sequenceSteps({ setup: [setup[0]], main, bound: 5n }).length, 2);
  assert.throws(() => sequenceSteps({ setup: [], main: null, bound: 5n }));
});

test("gasSum: sum over every step of gasLimit x maxFeePerGas, including the fixed bound", () => {
  const fee = 20n * gwei;
  const steps = [
    { gasLimit: 27_300n, maxFeePerGas: fee },
    { gasLimit: 27_300n, maxFeePerGas: fee },
    { gasLimit: DIRECT_SWAP_GAS_LIMIT_BOUND, maxFeePerGas: fee },
  ];
  assert.equal(gasSum(steps), (27_300n + 27_300n + DIRECT_SWAP_GAS_LIMIT_BOUND) * fee);
  assert.equal(gasSum([]), 0n);
});

test("ok when the token and the gas both cover the sequence", () => {
  const r = checkEvmSequence({ inputs: one(5_000_000n, 10_000_000n), gas: gasOf(E18, [{ gasLimit: 27_300n, maxFeePerGas: 20n * gwei }]) });
  assert.deepEqual(r, { ok: true });
});

test("exactly the balance is allowed (Max)", () => {
  const r = checkEvmSequence({ inputs: one(10_000_000n, 10_000_000n), gas: gasOf(E18, [{ gasLimit: 1n, maxFeePerGas: 1n }]) });
  assert.equal(r.ok, true);
});

test("token shortfall: plain reason with what you have and what the swap may use", () => {
  const r = checkEvmSequence({ inputs: one(10_500_000n, 10_000_000n), gas: gasOf(E18, [{ gasLimit: 1n, maxFeePerGas: 1n }]) });
  assert.equal(r.ok, false);
  assert.equal(r.code, "token");
  assert.equal(r.reason, "Not enough USDC: you have 10, this swap may use 10.5.");
});

test("token reason rounds the balance down and the spend up", () => {
  const r = checkEvmSequence({ inputs: [{ symbol: "SOL", decimals: 9, balance: 1_234_567_891n, spend: 1_234_567_892n }], gas: gasOf(E18, []) });
  assert.equal(r.reason, "Not enough SOL: you have 1.234567, this swap may use 1.234568.");
});

test("gas shortfall across several steps names the step count and the total", () => {
  // two setup steps + the main step (bound), at 20 gwei: 3 x 27,300 x 20 gwei = 0.001638 gas token
  const fee = 20n * gwei;
  const steps = [
    { gasLimit: 27_300n, maxFeePerGas: fee },
    { gasLimit: 27_300n, maxFeePerGas: fee },
    { gasLimit: DIRECT_SWAP_GAS_LIMIT_BOUND, maxFeePerGas: fee },
  ];
  const r = checkEvmSequence({ inputs: one(1n, 10n), gas: gasOf(1_000_000_000_000_000n, steps) }); // 0.001
  assert.equal(r.ok, false);
  assert.equal(r.code, "gas");
  assert.equal(r.reason, "Not enough USDC for network fees: you have 0.001, the 3 steps need about 0.001638.");
});

test("gas shortfall for a single transaction reads 'this swap needs'", () => {
  const r = checkEvmSequence({ inputs: one(1n, 10n), gas: { symbol: "ETH", decimals: 18, balance: 0n, steps: [{ gasLimit: 27_300n, maxFeePerGas: 2000n }] } });
  assert.equal(r.reason, "Not enough ETH for network fees: you have 0, this swap needs about 0.000001.");
});

test("a gas total that is exactly the balance passes; one wei more fails", () => {
  const steps = [{ gasLimit: 100n, maxFeePerGas: 10n }];
  assert.equal(checkEvmSequence({ inputs: one(1n, 1n), gas: gasOf(1000n, steps) }).ok, true);
  assert.equal(checkEvmSequence({ inputs: one(1n, 1n), gas: gasOf(999n, steps) }).ok, false);
});

test("a failed read is never a shortfall of zero: it says it could not read", () => {
  const a = checkEvmSequence({ inputs: one(1n, null), gas: gasOf(E18, []) });
  const b = checkEvmSequence({ inputs: one(1n, 5n), gas: gasOf(null, []) });
  for (const r of [a, b]) { assert.equal(r.ok, false); assert.equal(r.code, "unreadable"); assert.equal(r.reason, BALANCE_NOT_READ_TEXT); }
});

test("the token is checked before the gas", () => {
  const r = checkEvmSequence({ inputs: one(9n, 1n), gas: gasOf(0n, [{ gasLimit: 1n, maxFeePerGas: 1n }]) });
  assert.equal(r.code, "token");
});

test("two inputs (an add of two tokens): each is checked, the first short one is named", () => {
  const inputs = [
    { symbol: "USDC", decimals: 6, balance: 10_000_000n, spend: 5_000_000n },
    { symbol: "SOL", decimals: 9, balance: 1_000_000_000n, spend: 2_000_000_000n },
  ];
  const r = checkEvmSequence({ inputs, gas: gasOf(E18, []), action: "deposit" });
  assert.equal(r.code, "token");
  assert.equal(r.reason, "Not enough SOL: you have 1, this deposit may use 2.");
  assert.equal(checkEvmSequence({ inputs: [inputs[0], { ...inputs[1], spend: 1n }], gas: gasOf(E18, []) }).ok, true);
  // one unreadable balance among several is unreadable
  assert.equal(checkEvmSequence({ inputs: [inputs[0], { ...inputs[1], balance: null }], gas: gasOf(E18, []) }).code, "unreadable");
});

test("the action noun follows into the gas reason for a single transaction", () => {
  const r = checkEvmSequence({ inputs: one(1n, 10n), gas: { symbol: "ETH", decimals: 18, balance: 0n, steps: [{ gasLimit: 27_300n, maxFeePerGas: 2000n }] }, action: "withdrawal" });
  assert.equal(r.reason, "Not enough ETH for network fees: you have 0, this withdrawal needs about 0.000001.");
});
