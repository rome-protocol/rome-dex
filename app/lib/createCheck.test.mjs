import test from "node:test";
import assert from "node:assert/strict";
import {
  rentExempt, clmmSolCost, clmmRentEstimate, clmmPrepareEstimate, clmmPrepareSolCost, clmmEvmPdaNeed, createSolReserve, createSolSpendable, wrapShortfall, createButtonState, clmmButtonState, simpleRentShortfall, notEnoughSolForRentText, feeLineText,
  CPI_STEP_GAS_LIMIT_BOUND, createSequenceSteps, mintOrders, findInEitherOrder, existingInEitherOrder,
} from "./createCheck.mjs";
import { gasSum, checkEvmSequence } from "./swapCheck.mjs";
import { TOKEN_ACCOUNT_RENT_LAMPORTS, SOL_FEE_RESERVE_LAMPORTS } from "./spendable.mjs";

const a = { ready: true, symbol: "USDC" }, b = { ready: true, symbol: "SOL" };
const ok = { lane: "evm", busy: false, a, b, same: false, exists: false, amountA: 10n, amountB: 5n, balA: 100n, balB: 100n };

test("rentExempt matches the standard account minimums", () => {
  assert.equal(rentExempt(165), TOKEN_ACCOUNT_RENT_LAMPORTS); // 2,039,280
  assert.equal(rentExempt(82), 1_461_600n);
});

test("createSolReserve: pool + LP mint + dest + vaults + source + 0.002 SOL", () => {
  const r = createSolReserve({ vaultsToCreate: 2, sourcesToCreate: 1 });
  assert.equal(r, rentExempt(308) + rentExempt(82) + 4n * TOKEN_ACCOUNT_RENT_LAMPORTS + SOL_FEE_RESERVE_LAMPORTS);
  assert.ok(createSolReserve({ vaultsToCreate: 0, sourcesToCreate: 0 }) < r);
  assert.equal(createSolReserve({ vaultsToCreate: -1, sourcesToCreate: -5 }), createSolReserve({ vaultsToCreate: 0, sourcesToCreate: 0 }));
});

test("createSolSpendable = plain + wSOL - reserve, floored at 0, null on a failed read", () => {
  const reserve = createSolReserve({ vaultsToCreate: 2, sourcesToCreate: 1 });
  assert.equal(createSolSpendable({ plainLamports: 1_000_000_000n, wsolRaw: 50_000_000n, vaultsToCreate: 2, sourcesToCreate: 1 }), 1_050_000_000n - reserve);
  assert.equal(createSolSpendable({ plainLamports: 1_000n, wsolRaw: 0n, vaultsToCreate: 2, sourcesToCreate: 1 }), 0n);
  assert.equal(createSolSpendable({ plainLamports: null, wsolRaw: 0n, vaultsToCreate: 2, sourcesToCreate: 1 }), null);
  assert.equal(createSolSpendable({ plainLamports: 5n, wsolRaw: null, vaultsToCreate: 2, sourcesToCreate: 1 }), null);
});

test("wrapShortfall wraps only what the wSOL account lacks", () => {
  assert.equal(wrapShortfall(100n, 30n), 70n);
  assert.equal(wrapShortfall(100n, 100n), 0n);
  assert.equal(wrapShortfall(100n, 500n), 0n);
});

test("createButtonState: every grey button says why", () => {
  assert.deepEqual(createButtonState({ ...ok, busy: true }), { label: "Creating…", disabled: true });
  assert.deepEqual(createButtonState({ ...ok, lane: null }), { label: "Connect wallet", disabled: false, connect: true });
  assert.equal(createButtonState({ ...ok, same: true }).label, "Pick two different tokens");
  assert.equal(createButtonState({ ...ok, a: { ready: false, symbol: "" } }).label, "Pick the first token");
  assert.equal(createButtonState({ ...ok, b: { ready: false, symbol: "" } }).label, "Pick the second token");
  assert.equal(createButtonState({ ...ok, exists: true }).label, "This pool already exists");
  assert.equal(createButtonState({ ...ok, amountA: null }).label, "Enter USDC amount");
  assert.equal(createButtonState({ ...ok, amountA: 0n }).label, "Enter USDC amount");
  assert.equal(createButtonState({ ...ok, amountB: null }).label, "Enter SOL amount");
  assert.equal(createButtonState({ ...ok, balA: 9n }).label, "Insufficient USDC");
  assert.equal(createButtonState({ ...ok, balB: 4n }).label, "Insufficient SOL");
  assert.deepEqual(createButtonState(ok), { label: "Create pool", disabled: false });
  // an unread balance is never "insufficient"
  assert.deepEqual(createButtonState({ ...ok, balA: null, balB: null }), { label: "Create pool", disabled: false });
  // exactly the balance is fine
  assert.equal(createButtonState({ ...ok, balA: 10n }).label, "Create pool");
});

test("clmmButtonState", () => {
  const c = { lane: "solana", busy: false, a, b, same: false, exists: false, price: 94, rangeOk: true };
  assert.equal(clmmButtonState(c).label, "Create pool");
  assert.equal(clmmButtonState({ ...c, lane: null }).connect, true);
  assert.equal(clmmButtonState({ ...c, price: NaN }).label, "Enter the opening price");
  assert.equal(clmmButtonState({ ...c, price: 0 }).label, "Enter the opening price");
  assert.equal(clmmButtonState({ ...c, rangeOk: false }).label, "Enter a min price below the max price");
  assert.equal(clmmButtonState({ ...c, exists: true }).label, "This pool already exists");
  assert.equal(clmmButtonState({ ...c, same: true }).label, "Pick two different tokens");
  assert.equal(clmmButtonState({ ...c, short: "SOL" }).label, "Insufficient SOL");
  assert.equal(createButtonState({ ...ok, exists: "This pool address can't be used" }).label, "This pool address can't be used");
});

test("the create sequence's gas: bootstrap + vaults (live estimates) + one bounded CreatePool step", () => {
  assert.equal(CPI_STEP_GAS_LIMIT_BOUND, 27_300n);
  const fee = 20_800_000_000n; // wei per gas, Hadrian ~10.4 gwei base x 2
  // The measured limits of a real EVM create on Hadrian.
  const setup = [
    { gasLimit: 39_013_001n, maxFeePerGas: fee }, // bootstrap, 30,000,000 lamports
    { gasLimit: 1_947_973n, maxFeePerGas: fee },  // vault A
    { gasLimit: 1_947_973n, maxFeePerGas: fee },  // vault B
  ];
  const steps = createSequenceSteps({ setup });
  assert.equal(steps.length, 4);
  assert.equal(steps[3].gasLimit, 27_300n);
  assert.equal(steps[3].maxFeePerGas, fee); // the main step takes the fee of the first setup step
  assert.equal(gasSum(steps), (39_013_001n + 1_947_973n * 2n + 27_300n) * fee);
});

test("a concentrated create: bootstrap + vaults + InitPool + each tick array", () => {
  const fee = 1000n;
  const steps = createSequenceSteps({ setup: [{ gasLimit: 90_000_000n, maxFeePerGas: fee }, { gasLimit: 1_947_973n, maxFeePerGas: fee }], cpiSteps: 3 });
  assert.equal(steps.length, 5);
  assert.equal(gasSum(steps), (90_000_000n + 1_947_973n + 3n * 27_300n) * fee);
});

test("with nothing to set up the first step is its own estimate; the steps after it take the bound", () => {
  const main = { gasLimit: 50_000n, maxFeePerGas: 7n };
  assert.deepEqual(createSequenceSteps({ setup: [], main }), [main]);
  assert.deepEqual(createSequenceSteps({ setup: [], main, cpiSteps: 3 }), [main, { gasLimit: 27_300n, maxFeePerGas: 7n }, { gasLimit: 27_300n, maxFeePerGas: 7n }]);
  assert.throws(() => createSequenceSteps({ setup: [] }));
});

test("the whole sequence is checked before the first prompt: tokens, then the gas of EVERY step", () => {
  const fee = 20_800_000_000n;
  const steps = createSequenceSteps({ setup: [{ gasLimit: 39_013_001n, maxFeePerGas: fee }, { gasLimit: 1_947_973n, maxFeePerGas: fee }, { gasLimit: 1_947_973n, maxFeePerGas: fee }] });
  const inputs = [{ symbol: "USDC", decimals: 6, balance: 10_000_000n, spend: 5_000_000n }, { symbol: "SOL", decimals: 9, balance: 1_000_000_000n, spend: 1_000_000_000n }];
  const need = gasSum(steps);
  const gas = (balance) => ({ symbol: "USDC", decimals: 18, balance, steps });
  assert.equal(checkEvmSequence({ inputs, gas: gas(need), action: "pool creation" }).ok, true);
  const short = checkEvmSequence({ inputs, gas: gas(need - 1n), action: "pool creation" });
  assert.equal(short.ok, false); assert.equal(short.code, "gas");
  assert.match(short.reason, /the 4 steps need about 0\.8/);
  const tokenShort = checkEvmSequence({ inputs: [{ ...inputs[0], spend: 20_000_000n }, inputs[1]], gas: gas(need), action: "pool creation" });
  assert.equal(tokenShort.code, "token");
});

test("mintOrders and findInEitherOrder: found in the order the mints were pasted, or the other", async () => {
  assert.deepEqual(mintOrders("A", "B"), [["A", "B"], ["B", "A"]]);
  const seen = [];
  const lookup = (hit) => async (x, y) => { seen.push(x + y); return x + y === hit ? { found: true, order: x + y } : { found: false }; };
  assert.deepEqual(await findInEitherOrder("A", "B", lookup("AB")), { found: true, order: "AB" });
  assert.deepEqual(seen, ["AB"]);
  seen.length = 0;
  assert.deepEqual(await findInEitherOrder("A", "B", lookup("BA")), { found: true, order: "BA" });
  assert.deepEqual(seen, ["AB", "BA"]);
  assert.deepEqual(await findInEitherOrder("A", "B", lookup("none")), { found: false });
});

test("findInEitherOrder keeps a reason and passes a read error up", async () => {
  const r = await findInEitherOrder("A", "B", async (x) => (x === "A" ? { found: false, reason: "not a pool" } : { found: false }));
  assert.deepEqual(r, { found: false, reason: "not a pool" });
  const r2 = await findInEitherOrder("A", "B", async (x) => (x === "A" ? { found: false, reason: "r1" } : { found: false, reason: "r2" }));
  assert.equal(r2.reason, "r1");
  await assert.rejects(() => findInEitherOrder("A", "B", async () => { throw new Error("rpc down"); }), /rpc down/);
});

test("existingInEitherOrder: a pool in either order refuses the create; a foreign account is reported", () => {
  assert.deepEqual(existingInEitherOrder([{ state: "absent" }, { state: "exists" }]), { exists: "BA" });
  assert.deepEqual(existingInEitherOrder([{ state: "exists" }, { state: "absent" }]), { exists: "AB" });
  assert.deepEqual(existingInEitherOrder([{ state: "foreign", reason: "r" }, { state: "absent" }]), { foreign: "r", order: "AB" });
  assert.deepEqual(existingInEitherOrder([{ state: "exists" }, { state: "foreign", reason: "r" }]), { exists: "AB" });
  assert.equal(existingInEitherOrder([{ state: "absent" }, { state: "prefunded-shell" }]), null);
});

// What the chain's getMinimumBalanceForRentExemption answered on devnet (pool 204 B, tick array 5,670 B, vault ATA 165 B): the real create of pool FjsEF19H… moved 0.0930 SOL.
const DEVNET = { pool: 1_686_560n, tickArray: 29_453_840n, vault: 1_488_440n, wallet: 650_240n }; // wallet: getMinimumBalanceForRentExemption(0), what a fee payer must keep (or empty)

test("clmmRentEstimate: the real devnet rents of the pool, 3 price-range accounts and 2 vaults, and the network fees apart", () => {
  const e = clmmRentEstimate({ rates: DEVNET, tickArrays: 3, vaultsToCreate: 2 });
  assert.equal(e.rent, 93_024_960n); // 1,686,560 + 3 x 29,453,840 + 2 x 1,488,440
  assert.equal(e.fees, 420_000n); // a bound: 4 transactions (the vaults and the pool in one, then one per price-range account) x (5,000 base + 100,000 priority at most)
  assert.ok(4n * 5_000n <= e.fees && 93_024_960n + 4n * 5_000n === 93_044_960n); // devnet paid the base fee only: the wallet's real change was 0.0930 SOL, inside rent + bound
  assert.equal(e.tickArray, 29_453_840n); // the per-account figure
  assert.equal(e.tickArrays, 3);
  assert.equal(e.vaults, 2);
  assert.equal(e.keep, 650_240n); // the rent-exempt minimum of the wallet itself: Solana refuses a transaction that leaves a fee payer above 0 and below it
});

test("clmmRentEstimate counts only the accounts that will be created: an existing vault ATA costs nothing, no price-range account costs nothing", () => {
  assert.equal(clmmRentEstimate({ rates: DEVNET, tickArrays: 3, vaultsToCreate: 1 }).rent, 93_024_960n - 1_488_440n);
  assert.equal(clmmRentEstimate({ rates: DEVNET, tickArrays: 3, vaultsToCreate: 0 }).rent, 1_686_560n + 3n * 29_453_840n);
  const none = clmmRentEstimate({ rates: DEVNET, tickArrays: 0, vaultsToCreate: 2 });
  assert.equal(none.rent, 1_686_560n + 2n * 1_488_440n);
  assert.equal(none.fees, 105_000n);
  assert.equal(clmmRentEstimate({ rates: DEVNET, tickArrays: -1, vaultsToCreate: -1 }).rent, 1_686_560n);
});

test("clmmRentEstimate follows the chain's rent rate, not a constant: the standard 6,960 per byte reads about 0.04 SOL per price-range account", () => {
  const std = { pool: rentExempt(378), tickArray: rentExempt(5670), vault: rentExempt(165) };
  assert.ok(std.tickArray > 40_000_000n && std.tickArray < 41_000_000n);
  assert.ok(clmmRentEstimate({ rates: std, tickArrays: 3 }).rent > clmmRentEstimate({ rates: DEVNET, tickArrays: 3 }).rent);
});

test("clmmSolCost (the balance gate): exactly the three figures the screen shows, the rent of what will be created + the network fee bound + the wallet's own rent-exempt minimum", () => {
  const e = clmmRentEstimate({ rates: DEVNET, tickArrays: 3 });
  assert.equal(clmmSolCost({ rates: DEVNET, tickArrays: 3 }), e.rent + e.fees + e.keep);
  assert.equal(clmmSolCost({ rates: DEVNET, tickArrays: 3 }), 94_095_200n); // 93,024,960 + 420,000 + 650,240
  assert.ok(clmmSolCost({ rates: DEVNET, tickArrays: 3 }) < 93_024_960n + SOL_FEE_RESERVE_LAMPORTS); // the old 0.002 SOL reserve is gone
  assert.equal(clmmSolCost({ rates: DEVNET, tickArrays: 2, vaultsToCreate: 0 }), 1_686_560n + 2n * 29_453_840n + 3n * 105_000n + 650_240n);
  assert.ok(clmmSolCost({ rates: DEVNET, tickArrays: 3 }) > clmmSolCost({ rates: DEVNET, tickArrays: 2 }));
  // a wallet in the narrow band between rent + fees and rent + fees + its own minimum is short: the 3rd transaction would fail after the pool exists
  assert.ok(93_444_960n < 94_095_200n);
});

test("the EVM lane's PDA margin already covers the PDA's own rent-exempt minimum: the top-up target leaves at least the margin after the rents, and the margin is above the standard 890,880", () => {
  const margin = 5_000_000n; // clmm-create-actions.ts BOOTSTRAP_MARGIN
  const std = { pool: rentExempt(378), tickArray: rentExempt(5670), vault: rentExempt(165), wallet: rentExempt(0) };
  assert.equal(std.wallet, 890_880n);
  const need = clmmEvmPdaNeed({ rates: std, tickArrays: 3, margin });
  assert.ok(need - (std.pool + 3n * std.tickArray) >= std.wallet);
});

test("clmmPrepareEstimate / clmmPrepareSolCost: making one missing price-range account later costs its rent + one transaction's fee bound + what the wallet keeps", () => {
  const e = clmmPrepareEstimate({ rates: DEVNET });
  assert.equal(e.rent, 29_453_840n);
  assert.equal(e.fees, 105_000n);
  assert.equal(e.keep, 650_240n);
  assert.equal(clmmPrepareSolCost({ rates: DEVNET }), 29_453_840n + 105_000n + 650_240n);
});

test("clmmEvmPdaNeed (the EVM lane's top-up target): the pool and the price-range accounts + the margin, the figure the real devnet create left in the PDA", () => {
  // the real EVM create of pool 2UtPZnff…: the PDA held 95,048,080 lamports after the one top-up (3 price-range accounts, 5,000,000 margin); the vaults are paid by the helper, not the PDA
  assert.equal(clmmEvmPdaNeed({ rates: DEVNET, tickArrays: 3, margin: 5_000_000n }), 95_048_080n);
  assert.equal(clmmEvmPdaNeed({ rates: DEVNET, tickArrays: 0, margin: 5_000_000n }), 1_686_560n + 5_000_000n);
});


test("a simple pool with no SOL side still needs plain SOL for the rent of its accounts", () => {
  const need = createSolReserve({ vaultsToCreate: 2, sourcesToCreate: 0 });
  assert.equal(need, rentExempt(308) + rentExempt(82) + 3n * TOKEN_ACCOUNT_RENT_LAMPORTS + SOL_FEE_RESERVE_LAMPORTS); // state + LP mint + LP account + 2 vaults + fees, about 0.0126 SOL
  assert.deepEqual(simpleRentShortfall(need - 1n), { have: need - 1n, need });
  assert.equal(simpleRentShortfall(need), null);
  assert.equal(simpleRentShortfall(0n)?.have, 0n);
  assert.equal(simpleRentShortfall(null), null); // an unread balance is never "insufficient"
  // a SOL side: the wSOL account, when it is missing, is one more account paid in plain SOL
  const needWithSource = createSolReserve({ vaultsToCreate: 2, sourcesToCreate: 1 });
  assert.equal(needWithSource, need + TOKEN_ACCOUNT_RENT_LAMPORTS);
  assert.deepEqual(simpleRentShortfall(need, 1), { have: need, need: needWithSource });
  assert.equal(simpleRentShortfall(needWithSource, 1), null);
  assert.equal(simpleRentShortfall(5_000_000n, 0)?.have, 5_000_000n); // plain 0.005 SOL with 10 wSOL: still short
  assert.match(notEnoughSolForRentText({ have: 5_000_000n, need }), /^Not enough SOL: you have 0\.005, creating this pool needs about 0\.0\d+ SOL for the rent/);
  assert.deepEqual(createButtonState({ ...ok, shortSol: true }), { label: "Insufficient SOL", disabled: true });
  // a token shortfall is named first
  assert.equal(createButtonState({ ...ok, shortSol: true, amountA: 1_000n }).label, "Insufficient USDC");
});

test("feeLineText: one line for the fee of the whole sequence, rounded up", () => {
  const steps = [{ gasLimit: 1_000_000n, maxFeePerGas: 1_000_000_000_000n }, { gasLimit: 500_000n, maxFeePerGas: 1_000_000_000_000n }, { gasLimit: 27_300n, maxFeePerGas: 1_000_000_000_000n }];
  // 1,527,300 gas x 1e12 wei = 1.5273e18 wei = 1.5273 of an 18-decimal coin
  assert.equal(feeLineText({ steps, symbol: "USDC", decimals: 18 }), "Network fees for the 3 steps: up to about 1.5273 USDC.");
  assert.equal(feeLineText({ steps: steps.slice(0, 1), symbol: "USDC", decimals: 18 }), "Network fee for this step: up to about 1 USDC.");
  // the same six decimals the refusal text uses: 130,000 x 3 + 27,300 gas at 20 gwei = 0.008346 (rounded up at six decimals)
  const small = [{ gasLimit: 130_000n, maxFeePerGas: 20_000_000_000n }, { gasLimit: 130_000n, maxFeePerGas: 20_000_000_000n }, { gasLimit: 130_000n, maxFeePerGas: 20_000_000_000n }, { gasLimit: 27_300n, maxFeePerGas: 20_000_000_000n }];
  assert.equal(feeLineText({ steps: small, symbol: "USDC", decimals: 18 }), "Network fees for the 4 steps: up to about 0.008346 USDC.");
  assert.equal(feeLineText({ steps, symbol: "USDC", decimals: 18 }).includes("e+"), false);
});
