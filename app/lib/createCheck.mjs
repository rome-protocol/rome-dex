// createCheck.mjs — the decisions of the create-pool forms (simple and concentrated), before anything is sent. Pure.
//   * what each greyed-out button says (createButtonState): the label is always the reason;
//   * what plain SOL a Solana-lane create can put in (createSpendableSol): plain + wSOL, minus the rent of every
//     account the one transaction creates and the fee reserve (same rule as the swap and liquidity screens);
//   * the gas of the whole EVM sequence (createSequenceSteps), summed by swapCheck.gasSum and checked by
//     swapCheck.checkEvmSequence BEFORE the first wallet prompt;
//   * the existing pool in either mint order (existingInEitherOrder).
// The reads live in createPrecheck.ts. (Not named createCheck.ts alongside; see txWait.mjs.)

import { sequenceSteps, checkEvmSequence, gasSum } from "./swapCheck.mjs";
import { fmtShort } from "./amounts.mjs";
import { gasLimitFromEstimate } from "./gasEstimate.mjs";
import { TOKEN_ACCOUNT_RENT_LAMPORTS, SOL_FEE_RESERVE_LAMPORTS } from "./spendable.mjs";
import { MAX_PRIORITY_FEE_LAMPORTS } from "./solPriorityFee.mjs";

// ── Solana lane: what plain SOL can go in ────────────────────────────────────
const LAMPORTS_PER_BYTE_YEAR = 3480n;
/** Rent-exempt minimum of an account of `len` bytes (2 years of rent, 128-byte account overhead). */
export const rentExempt = (len) => BigInt(128 + len) * LAMPORTS_PER_BYTE_YEAR * 2n;
export const POOL_STATE_LEN = 308; // SwapVersion::LATEST_LEN (swapState.mjs)
export const LP_MINT_LEN = 82;

/** Lamports the one create transaction keeps back: the pool state, the LP mint and the destination LP account that
 *  CreatePool makes, the vault accounts and the wSOL source account when they do not exist yet, the pool creation fee
 *  due (`feeLamports`, 0 when none), and the fee reserve. */
export function createSolReserve({ vaultsToCreate, sourcesToCreate, feeLamports = 0n }) {
  const accounts = 1n + BigInt(Math.max(0, vaultsToCreate)) + BigInt(Math.max(0, sourcesToCreate)); // 1 = the destination LP account
  return rentExempt(POOL_STATE_LEN) + rentExempt(LP_MINT_LEN) + accounts * TOKEN_ACCOUNT_RENT_LAMPORTS + SOL_FEE_RESERVE_LAMPORTS + (feeLamports ?? 0n);
}

// Account sizes of the concentrated pool (clmm/src/state.rs): the Solana rent check and the EVM bootstrap both use these.
export const CLMM_POOL_LEN = 378; // 220 bytes of fields + the 158-byte tick-array bitmap
export const CLMM_TICK_ARRAY_LEN = 38 + 88 * 64; // 5670
export const CLMM_VAULT_LEN = 165; // a token account (the pool's vault ATA)
/** The most one Solana transaction of the create pays in fees: the 5,000-lamport base fee of one signature plus the priority fee
 *  signAndSendSolana adds (the going price, capped at MAX_PRIORITY_FEE_LAMPORTS). */
export const CLMM_TX_FEE_LAMPORTS = 5_000n + BigInt(MAX_PRIORITY_FEE_LAMPORTS);

/** The chain's rent-exempt minimum of each account a concentrated create makes (getMinimumBalanceForRentExemption of
 *  CLMM_POOL_LEN, CLMM_TICK_ARRAY_LEN, CLMM_VAULT_LEN): the rate differs per cluster, so it is read, never assumed. `wallet` is the
 *  rent-exempt minimum of a plain account (getMinimumBalanceForRentExemption(0)): Solana refuses a transaction that leaves the fee
 *  payer above 0 and below it, so the create keeps it back.
 *  @typedef {{ pool: bigint, tickArray: bigint, vault: bigint, wallet: bigint }} ClmmRentRates */

/** What a Solana-lane concentrated create costs, counting only the accounts that will be created: the pool, the price-range
 *  accounts (`tickArrays`) and the vault ATAs that do not exist yet (`vaultsToCreate`) as rent, and the network fees apart,
 *  as a bound (the vaults and the pool in one transaction, then one per price-range account, each at most CLMM_TX_FEE_LAMPORTS),
 *  and what the wallet keeps (`keep`, its own rent-exempt minimum).
 *  @param {{ rates: ClmmRentRates, tickArrays: number, vaultsToCreate?: number }} a */
export function clmmRentEstimate({ rates, tickArrays, vaultsToCreate = 2 }) {
  const ta = Math.max(0, tickArrays), v = Math.max(0, vaultsToCreate);
  return {
    rent: rates.pool + BigInt(ta) * rates.tickArray + BigInt(v) * rates.vault,
    fees: BigInt(1 + ta) * CLMM_TX_FEE_LAMPORTS,
    keep: rates.wallet,
    pool: rates.pool, tickArray: rates.tickArray, vault: rates.vault, tickArrays: ta, vaults: v,
  };
}

/** Lamports a Solana-lane concentrated create must find in plain SOL before the first signature: exactly the three figures the
 *  screen shows, the rent of what will be created, the network fee bound and what the wallet keeps (its own rent-exempt minimum),
 *  so the check and the copy agree (no hidden reserve). */
export function clmmSolCost(a) {
  const e = clmmRentEstimate(a);
  return e.rent + e.fees + e.keep;
}

/** What making ONE missing price-range account of an existing pool costs on the Solana lane: its rent, one transaction's fee bound,
 *  and what the wallet keeps (its own rent-exempt minimum). The same three figures as a create, for one account.
 *  @param {{ rates: ClmmRentRates }} a */
export function clmmPrepareEstimate({ rates }) {
  return { rent: rates.tickArray, fees: CLMM_TX_FEE_LAMPORTS, keep: rates.wallet, tickArray: rates.tickArray };
}
/** Lamports of plain SOL that must be there before the signature (the sum of the three figures shown). */
export function clmmPrepareSolCost(a) {
  const e = clmmPrepareEstimate(a);
  return e.rent + e.fees + e.keep;
}

/** EVM lane: lamports the external_auth PDA holds before the create: the pool and the price-range accounts it pays through
 *  the CPI, plus the margin. The vault ATAs are made by the helper and paid in gas, not from the PDA.
 *  @param {{ rates: ClmmRentRates, tickArrays: number, margin: bigint }} a */
export function clmmEvmPdaNeed({ rates, tickArrays, margin }) {
  return rates.pool + BigInt(Math.max(0, tickArrays)) * rates.tickArray + margin;
}

/** A simple pool pays the rent of its accounts in plain SOL, whatever the pair (the pool state, the LP mint, the
 *  destination LP account and both vaults, plus fees; with a SOL side also the wSOL account when it is missing, since
 *  wSOL held in an existing account cannot pay rent): { have, need } when plain SOL cannot cover it, else null (null too
 *  when the read failed: an unread balance is never "insufficient"). */
export function simpleRentShortfall(plainLamports, sourcesToCreate = 0, feeLamports = 0n) {
  if (plainLamports == null) return null;
  const need = createSolReserve({ vaultsToCreate: 2, sourcesToCreate, feeLamports });
  return plainLamports < need ? { have: plainLamports, need } : null;
}

/** The refusal text before signing, for a shortfall from simpleRentShortfall (`feeLamports`: the creation fee due, named when > 0). */
export function notEnoughSolForRentText({ have, need }, feeLamports = 0n) {
  const what = feeLamports > 0n ? "the creation fee, the rent of the pool's accounts and network fees" : "the rent of the pool's accounts and network fees";
  return `Not enough SOL: you have ${fmtShort(have, 9, 4, "down")}, creating this pool needs about ${fmtShort(need, 9, 4, "up")} SOL for ${what}.`;
}

/** The creation fee as a terse fact for the form ("Pool creation fee: 1 SOL"); null when there is none. */
export function createFeeFact(feeLamports) {
  if (feeLamports == null || feeLamports <= 0n) return null;
  return `Pool creation fee: ${fmtShort(feeLamports, 9, 9, "up")} SOL`;
}

/** EVM lane: lamports the one gas-to-lamports top-up converts so the external_auth PDA can pay the account rents (`bootstrap`)
 *  and the creation fee due: rents + fee - what it already holds; 0 when it holds enough. */
/** @param {{ have: bigint, bootstrap: bigint, feeDue?: bigint | null }} a
 *  @returns {bigint} */
export function evmTopUpLamports({ have, bootstrap, feeDue }) {
  const need = bootstrap + (feeDue ?? 0n);
  return need > have ? need - have : 0n;
}

/** Spendable SOL (lamports) for a seed of SOL: plain + wSOL - reserve, never below 0; null when either read failed. */
export function createSolSpendable({ plainLamports, wsolRaw, vaultsToCreate, sourcesToCreate, feeLamports = 0n }) {
  if (plainLamports == null || wsolRaw == null) return null;
  const total = plainLamports + wsolRaw - createSolReserve({ vaultsToCreate, sourcesToCreate, feeLamports });
  return total > 0n ? total : 0n;
}

/** Lamports the wrap transfers: what the seed needs beyond the wSOL already held. */
export const wrapShortfall = (seedRaw, wsolRaw) => (seedRaw > wsolRaw ? seedRaw - wsolRaw : 0n);

// ── The button ───────────────────────────────────────────────────────────────
/**
 * @param {{ lane: "evm"|"solana"|null, busy: boolean,
 *           a: { ready: boolean, symbol: string }, b: { ready: boolean, symbol: string }, same: boolean,
 *           exists: boolean|string, amountA: bigint|null, amountB: bigint|null,
 *           balA: bigint|null, balB: bigint|null, shortSol?: boolean, feeUnread?: boolean }} s
 *   a/b.ready: the token is chosen and its decimals are known. amountX: raw seed (null: empty or not a number).
 *   balX: what the wallet can put in (null: not read; an unread balance is never "insufficient").
 * @returns {{ label: string, disabled: boolean, connect?: boolean }}
 */
export function createButtonState({ lane, busy, a, b, same, exists, amountA, amountB, balA, balB, shortSol = false, feeUnread = false }) {
  if (busy) return { label: "Creating…", disabled: true };
  if (!lane) return { label: "Connect wallet", disabled: false, connect: true };
  if (same) return { label: "Pick two different tokens", disabled: true };
  if (!a.ready) return { label: "Pick the first token", disabled: true };
  if (!b.ready) return { label: "Pick the second token", disabled: true };
  if (exists) return { label: typeof exists === "string" ? exists : "This pool already exists", disabled: true };
  if (amountA == null || amountA <= 0n) return { label: `Enter ${a.symbol} amount`, disabled: true };
  if (amountB == null || amountB <= 0n) return { label: `Enter ${b.symbol} amount`, disabled: true };
  if (balA != null && amountA > balA) return { label: `Insufficient ${a.symbol}`, disabled: true };
  if (balB != null && amountB > balB) return { label: `Insufficient ${b.symbol}`, disabled: true };
  if (feeUnread) return { label: "Couldn't read the creation fee", disabled: true };
  if (shortSol) return { label: "Insufficient SOL", disabled: true };
  return { label: "Create pool", disabled: false };
}

/** The button of the concentrated form: no seed amounts, a price (and a range) instead. `short`: the symbol a balance cannot cover.
 *  @param {{ lane: "evm"|"solana"|null, busy: boolean, a: { ready: boolean, symbol: string }, b: { ready: boolean, symbol: string },
 *            same: boolean, exists: boolean|string, price: number, rangeOk: boolean, short?: string|null }} s
 *  @returns {{ label: string, disabled: boolean, connect?: boolean }} */
export function clmmButtonState({ lane, busy, a, b, same, exists, price, rangeOk, short = null }) {
  if (busy) return { label: "Creating…", disabled: true };
  if (!lane) return { label: "Connect wallet", disabled: false, connect: true };
  if (same) return { label: "Pick two different tokens", disabled: true };
  if (!a.ready) return { label: "Pick the first token", disabled: true };
  if (!b.ready) return { label: "Pick the second token", disabled: true };
  if (exists) return { label: typeof exists === "string" ? exists : "This pool already exists", disabled: true };
  if (!(price > 0)) return { label: "Enter the opening price", disabled: true };
  if (!rangeOk) return { label: "Enter a min price below the max price", disabled: true };
  if (short) return { label: `Insufficient ${short}`, disabled: true };
  return { label: "Create pool", disabled: false };
}

// ── EVM lane: the gas of the whole sequence ──────────────────────────────────
/**
 * Gas limit assumed for a CreatePool / InitPool / InitTickArray CPI step that cannot be estimated yet because an
 * account it needs is made by a setup step that has not run (the vaults). Each one is the limit the app itself sends for
 * the estimate Rome returns for a call through the CPI precompile: max(gas, 21,000) = 0x5208, x 1.3 = 27,300.
 * MEASURED on Hadrian (chain 200010):
 *   - real CreatePool sends through dex.devnet: limit 27,300, gas used 10,001
 *     (0xca633485d0e1637a0af6b206df65a9eebf91ab49b1df07833e61c6a47a1a013b, 0xe59eca7142ae90f4064d6d938cb779bda626f7ef0a3fdde2f9446a8f003490b4);
 *   - eth_estimateGas of an InitTickArray CPI on the CLMM proof pool: 0x5208.
 * The setup steps are NOT bounded: the account bootstrap (swap_gas_to_lamports) costs about one gas per lamport it
 * converts (0x2dad6117a4ecef17e51e51a89351aa6cdb95123bb7997dfae0c92f94f8850e8c: 30,000,000 lamports, limit 39,013,001, used 30,010,001),
 * and create_ata_for_key about 1.5M (0x927b552a90419837d3dde6dce0daab565e05f0c461a572e830629cc2f9832ff2: limit 1,947,973,
 * used 1,498,441); both are estimated live. One place: change it here and in createCheck.test.mjs.
 */
export const MEASURED_CPI_STEP_ESTIMATE = 21_000n;
export const CPI_STEP_GAS_LIMIT_BOUND = gasLimitFromEstimate({ result: "0x" + MEASURED_CPI_STEP_ESTIMATE.toString(16) });

/**
 * Every transaction of an EVM create, in order. setup: the estimated steps that run first
 * [{ gasLimit, maxFeePerGas }] (bootstrap, vault accounts). cpiSteps: how many CPI steps follow
 * (a simple pool: 1; a concentrated pool: InitPool + the tick arrays), each at the bound. With no setup, `main` is the
 * estimate of the first CPI step and the others take the bound at its fee.
 */
/** @param {{ setup: { gasLimit: bigint, maxFeePerGas: bigint }[], cpiSteps?: number, main?: { gasLimit: bigint, maxFeePerGas: bigint } | null }} args
 *  @returns {{ gasLimit: bigint, maxFeePerGas: bigint }[]} */
export function createSequenceSteps({ setup, cpiSteps = 1, main = null }) {
  if (setup.length === 0) {
    if (!main) throw new Error("the first step needs an estimate when there is no setup");
    // Nothing to set up: the first CPI step is estimable; the ones after it (they need what it creates) take the bound at its fee.
    return [main, ...Array.from({ length: Math.max(0, cpiSteps - 1) }, () => ({ gasLimit: CPI_STEP_GAS_LIMIT_BOUND, maxFeePerGas: main.maxFeePerGas }))];
  }
  const one = sequenceSteps({ setup, main: null, bound: CPI_STEP_GAS_LIMIT_BOUND });
  const tail = one[one.length - 1];
  return [...one, ...Array.from({ length: Math.max(0, cpiSteps - 1) }, () => tail)];
}

/** The check before the first prompt, worded for a pool create: swapCheck.checkEvmSequence with the "pool creation" noun
 *  ("this pool creation may use ...", "the 4 steps need about ...").
 *  @param {Omit<Parameters<typeof checkEvmSequence>[0], "action">} args */
export function checkCreateSequence(args) {
  return checkEvmSequence({ ...args, action: /** @type {any} */ ("pool creation") });
}

/** The one line shown before the first prompt of an EVM create: the network fee of the whole sequence.
 *  "Network fees for the 7 steps: up to about 1.9 USDC." / "Network fee for this step: up to about 0.01 USDC."
 *  The sum is the most the steps can take (gas limit x max fee), not the expected charge, so the line says "up to". */
export function feeLineText({ steps, symbol, decimals, feeLamports = 0n }) {
  const n = steps.length;
  const need = gasSum(steps);
  const incl = feeLamports > 0n ? `, including the ${fmtShort(feeLamports, 9, 9, "up")} SOL creation fee` : "";
  return `${n === 1 ? "Network fee for this step" : `Network fees for the ${n} steps`}: up to about ${fmtShort(need, decimals, 6, "up")} ${symbol}${incl}.`;
}

// ── The same pool in either mint order ───────────────────────────────────────
/** The two orders a pair can be derived in. */
export const mintOrders = (a, b) => [[a, b], [b, a]];

/**
 * Look a pool up in either order. lookup(x, y) -> { found: true, ... } | { found: false, reason? }.
 * The first order that finds one wins; else the first reason an order gave; else not found. A thrown read
 * error is passed up (a failed read is never "no pool").
 */
export async function findInEitherOrder(a, b, lookup) {
  let reason;
  for (const [x, y] of mintOrders(a, b)) {
    const r = await lookup(x, y);
    if (r.found) return r;
    if (r.reason && !reason) reason = r.reason;
  }
  return reason ? { found: false, reason } : { found: false };
}

/** From the classified accounts of the two derivations ([AB, BA], each { state } from swapState.classifyPoolAccount):
 *  { exists: "AB"|"BA" } when a pool sits at one, { foreign: reason } when something else does, else null. */
export function existingInEitherOrder(verdicts) {
  const names = ["AB", "BA"];
  for (let i = 0; i < verdicts.length; i++) if (verdicts[i]?.state === "exists") return { exists: names[i] };
  for (let i = 0; i < verdicts.length; i++) if (verdicts[i]?.state === "foreign") return { foreign: verdicts[i].reason, order: names[i] };
  return null;
}
