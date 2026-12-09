// swapCheck.mjs — the check an EVM-lane swap runs BEFORE its first wallet
// prompt. The lane may send several transactions in a row (setup steps such as
// create_ata, then the swap); a shortfall found at the
// last step costs the person the earlier ones. This decides, from numbers the
// caller has already read, whether the whole sequence can be paid for, and says
// why in plain words when it cannot. Pure; the reads live in swapPrecheck.ts.
// (Not named swapCheck.ts alongside; see txWait.mjs.)

import { fmtShort } from "./amounts.mjs";
import { gasLimitFromEstimate } from "./gasEstimate.mjs";

/**
 * Gas limit assumed for the MAIN transaction when it cannot be estimated yet
 * because an account it needs is created by a setup step that has not run
 * (the missing token account).
 * One bound per operation, each the limit the app itself would send for the
 * estimate measured below (gasLimitFromEstimate = estimate x 1.3).
 *
 * Measured on Hadrian (chain 200010) with eth_estimateGas from the
 * funded test wallet; Rome returns max(gas, 21,000) for every call through the CPI
 * precompile, and every one of these returned 0x5208 = 21,000:
 *   direct swap exact-in A to B and B to A, direct swap exact-out, and the helper
 *   create_ata. A swap whose output account does not exist yet cannot be estimated
 *   up front, which is why the bound exists.
 * 21,000 x 1.3 = 27,300. The fee is the gas price at the time of the send
 * (Hadrian's base fee read 10.4 gwei at the time, so 27,300 gas is about
 * 0.00028 of the gas token); the bound is a gas LIMIT, not a fee.
 * One place: change it here and in swapCheck.test.mjs.
 */
export const MEASURED_MAIN_STEP_ESTIMATE = 21_000n;
export const DIRECT_SWAP_GAS_LIMIT_BOUND = gasLimitFromEstimate({ result: "0x" + MEASURED_MAIN_STEP_ESTIMATE.toString(16) });

/**
 * The same bound for the liquidity operations (deposit, withdraw).
 * MEASURED on Hadrian (200010) from real deposits and withdrawals sent through dex.devnet's screens by a funded
 * test wallet on the direct path (the CPI precompile, as on mainnet): each was estimated at 21,000 and sent with gas limit
 * 27,300 (gas used 10,001), the same as the swap. Deposits 0x915f8a79aa70cf9f9a47013a2d946d82f200f84b1bcec12f0d1e69c265dbc07f
 * and 0x0908774db9cd38e55ed3674defd22f91896b5fa519cc9c77b2edbd18bb731035; withdrawal 0x52ac65f8c31bbe0e3a22d6e3f66c67c7345de0825659c9dc3b5eb06b92998798.
 * The one-time account setup before a deposit is far larger (0xd7dfee0793a5de1b8e195115b6c5a92b54a5aa3910360af470add87afae05dd7: limit 1,947,973, used
 * 1,498,441); it is always estimated live, never bounded here.
 */
export const MEASURED_LIQ_STEP_ESTIMATE = 21_000n;
export const DEPOSIT_GAS_LIMIT_BOUND = gasLimitFromEstimate({ result: "0x" + MEASURED_LIQ_STEP_ESTIMATE.toString(16) });
export const WITHDRAW_GAS_LIMIT_BOUND = gasLimitFromEstimate({ result: "0x" + MEASURED_LIQ_STEP_ESTIMATE.toString(16) });

/** The bound for the main step for `action` ("swap" by default; "deposit" / "withdrawal" for liquidity). */
export function mainStepGasBound(action = "swap") {
  if (action === "deposit") return DEPOSIT_GAS_LIMIT_BOUND;
  if (action === "withdrawal") return WITHDRAW_GAS_LIMIT_BOUND;
  return DIRECT_SWAP_GAS_LIMIT_BOUND;
}

/**
 * Every transaction the flow will send, setup steps first, the main one last.
 * setup: estimated steps [{ gasLimit, maxFeePerGas }] (create_ata).
 * main:  the main step's estimate, or null when it cannot be estimated yet.
 * With setup steps still to run the main step is NOT estimated (an account it needs does not exist yet):
 * it takes `bound` at the fee of the first setup step. With no setup it is the estimate itself.
 */
export function sequenceSteps({ setup, main, bound }) {
  if (setup.length === 0) {
    if (!main) throw new Error("the main step needs an estimate when there is no setup");
    return [main];
  }
  return [...setup, { gasLimit: bound, maxFeePerGas: setup[0].maxFeePerGas }];
}

/** Gas-token wei the sequence reserves: the sum over every step of gasLimit x maxFeePerGas. */
export function gasSum(steps) {
  let total = 0n;
  for (const s of steps) total += BigInt(s.gasLimit) * BigInt(s.maxFeePerGas);
  return total;
}

export const BALANCE_NOT_READ_TEXT = "Your balance could not be read, so nothing was sent. Try again in a moment.";

/**
 * inputs: [{ symbol, decimals, balance: bigint|null, spend: bigint }], one per token the main transaction
 *   may take (a swap has one; adding liquidity has two). spend = the most it may take (exact-in amountIn,
 *   exact-out maxIn, an add's maxA / maxB).
 * gas:   { symbol, decimals, balance: bigint|null, steps: [{ gasLimit, maxFeePerGas }] }
 *   steps = every transaction the flow will send, setup steps first, the main one last.
 * action: the noun in the reason texts: "swap" (default), "deposit", "withdrawal".
 * Returns { ok: true } or { ok: false, code, reason }; reason is shown as is.
 * @param {{ inputs: { symbol: string, decimals: number, balance: bigint|null, spend: bigint }[],
 *           gas: { symbol: string, decimals: number, balance: bigint|null, steps: { gasLimit: bigint, maxFeePerGas: bigint }[] },
 *           action?: "swap"|"deposit"|"withdrawal" }} args
 * @returns {{ ok: true } | { ok: false, code: "unreadable"|"token"|"gas", reason: string }}
 */
export function checkEvmSequence({ inputs, gas, action = "swap" }) {
  if (gas.balance == null || inputs.some((i) => i.balance == null)) {
    return { ok: false, code: "unreadable", reason: BALANCE_NOT_READ_TEXT };
  }
  for (const input of inputs) {
    if (input.spend > input.balance) {
      return {
        ok: false, code: "token",
        reason: `Not enough ${input.symbol}: you have ${fmtShort(input.balance, input.decimals, 6, "down")}, this ${action} may use ${fmtShort(input.spend, input.decimals, 6, "up")}.`,
      };
    }
  }
  const need = gasSum(gas.steps);
  if (need > gas.balance) {
    const n = gas.steps.length;
    const needs = n === 1 ? `this ${action} needs` : `the ${n} steps need`;
    return {
      ok: false, code: "gas",
      reason: `Not enough ${gas.symbol} for network fees: you have ${fmtShort(gas.balance, gas.decimals, 6, "down")}, ${needs} about ${fmtShort(need, gas.decimals, 6, "up")}.`,
    };
  }
  return { ok: true };
}
