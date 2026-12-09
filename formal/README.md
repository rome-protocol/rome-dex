# formal/: Lean proofs of the simple AMM's fee, swap and LP mint and burn math, and of the concentrated-liquidity pool's pure math

The method every change here follows, and T6 will follow, is in [`METHOD.md`](METHOD.md).

Two Lean libraries sit side by side, built the same way: `RomeDexFees` (the simple AMM, described first) and `RomeDexClmm` (the concentrated-liquidity pool's tick, price, amount, swap-step and fee-growth math, described in the last section, "The concentrated-liquidity pool's math").

This folder holds a Lean 4 model of the fee schedule, the exact-in and exact-out swaps, the LP-owned reserves and the arithmetic of LP mint and burn
(deposit and withdraw of both tokens) of the simple AMM, and proofs about the model for every input that meets each theorem's stated hypotheses. The model is written by hand, one Lean function for each Rust function, and it is held to the real Rust by test vectors that the Lean
model writes and the program's own test replays. No program byte changes: the Rust is the shipped code and the Lean is a check beside it.

| Rust (program/src/curve/) | Lean (RomeDexFees/Spec.lean) |
|---|---|
| `fees.rs`: `calculate_fee`, `ceil_div`, `pre_fee_amount`, `validate_fraction`, `Fees::{validate, trading_fee, owner_trading_fee, pre_trading_fee_amount}` | the same names, the same rounding, the same order of operations |
| `constant_product.rs`: `swap`, `swap_to_exact_out`, `pool_tokens_to_trading_tokens` (`ConstantProductCurve::swap_without_fees` only calls `swap`) | `constant_product.swap`, `constant_product.swap_to_exact_out`, `constant_product.pool_tokens_to_trading_tokens` |
| `calculator.rs`: `map_zero_to_none`, `SwapWithoutFeesResult`, `TradingTokenResult`, `RoundDirection`, `MINIMUM_LP_SUPPLY` | the same names |
| `base.rs`: `SwapCurve::{swap, swap_for_exact_out}` | `SwapCurve.swap`, `SwapCurve.swap_for_exact_out` (the constant-product curve: the production build has no other) |
| `processor.rs`: `lp_owned`, `effective_lp_supply`, `to_u64`, and the arithmetic of `process_deposit_all_token_types` and `process_withdraw_all_token_types` | `Processor.lp_owned`, `Processor.effective_lp_supply`, `Processor.to_u64`, `Processor.deposit_all`, `Processor.withdraw_all` (the amounts the vaults take in and pay out; see "What is trusted" for what is left out) |

`Processor.deposit_all` and `Processor.withdraw_all` take the pool-token amount, the minted supply, both vault balances and both protocol-fee counters, and return what the
depositor pays or the withdrawer receives, or nothing for any refusal: a counter above its vault (`lp_owned` fails closed), a division by zero, an overflow, an amount
above `u64`, a zero amount on a deposit, a zero amount on a side that still has LP-owned reserve on a withdrawal.

Every checked operation of the Rust (`checked_add`, `checked_sub`, `checked_mul`, `checked_div`, `checked_rem` on `u128`) is a Lean function that returns `none`
where the Rust returns `None`. An overflow is a failed call, as it is in the program (the release profile keeps overflow checks on). A theorem about a call speaks
about a call that returned a value, except the ones that state a refusal (`exact_in_zero_input_refused`, `exact_in_fees_exceed_input_refused`, `deposit_dust_refused` and the second part of `exact_out_matches_exact_in`).

## What is proven

The theorems are in `RomeDexFees/Challenge.lean` (the statements, pinned) and `RomeDexFees/Proofs.lean` (the proofs). Each theorem holds for every value of the types that meets
the hypotheses its own row below lists, and says nothing about any other value. Three kinds of hypothesis recur:

- **"valid"**: `Fees::validate` accepts the fee configuration (each of the four fractions is 0/0 or has a numerator below its denominator).
- **"combined fee below 1"**: `Fees.combined_below_one`, the trade rate plus the owner rate is below 100% of the input. `Fees::validate` checks each fraction on its own and does not
  check the sum; no curated tier (0.05%, 0.30%, 1.00%) comes near it. Five theorems need it: `gross_up_funds_fees`, `gross_up_exceeds_post`, `exact_out_funds_curve_input`,
  `exact_out_keeps_k` and `exact_out_matches_exact_in`. The exact-in swap, LP and vault theorems need no condition on the fees at all.
- **"returned"**: the call returned a value (`some`), not a refusal. A theorem about a returned call says nothing about a call that failed; a failed call is a refusal, and the
  theorems that state a refusal are `exact_in_zero_input_refused`, `exact_in_fees_exceed_input_refused`, `deposit_dust_refused` and the second part of `exact_out_matches_exact_in`.

The last column names the witness (below, "Witnesses"): a concrete instance on which all the hypotheses of the row hold together, with the amounts each call the row calls "returned" returns on it.

| Theorem | Hypotheses (all of them) | What it says | Witness |
|---|---|---|---|
| `fees_within_gross` | valid; the gross-up of `post` returned `gross`; the trade fee of `gross` returned; the owner fee of `gross` returned | The trade fee and the owner fee charged on the grossed-up input together are at most that input. | `witness_gross_up` |
| `gross_up_funds_fees` | valid; combined fee below 1; the gross-up of `post` returned `gross`; the trade fee and the owner fee of `gross` returned | After both fees, each at least 1 where its rate applies, the grossed-up input holds the amount asked for: `post + trade_fee + owner_fee <= gross`. This covers the minimum-1 fee case for every configuration that is valid with a combined fee below 1, and every amount, not for a range of amounts. | `witness_gross_up` |
| `gross_up_exceeds_post` | valid; combined fee below 1; at least one of the two fees applies (numerator and denominator both non-zero); `post` is above 0; the gross-up of `post` returned `gross` | The input is strictly larger than the amount asked for: `post < gross`. | `witness_gross_up` |
| `gross_up_free_at_full_rate` | valid; both fees apply; the combined fee is not below 1; `post` is above 0; the gross-up of `post` returned `gross` | The gross-up is 0: the input for a positive amount would be free. This is the other side of "combined fee below 1". `Fees::validate` admits such a configuration (witness `witness_gross_up_free`); none of the curated tiers is one. | `witness_gross_up_free` |
| `exact_out_result` | the exact-out swap returned `r` (any fees, any reserves) | The result delivers exactly the requested output, leaves `reserve - output` in the output reserve, adds the input to the input reserve, and the output is below the output reserve. | `witness_exact_out` |
| `exact_out_funds_curve_input` | valid; combined fee below 1; the curve step to the exact output returned `c`; the exact-out swap returned `r` | What is left of the input after both fees covers the curve input: `curve_input + trade_fee + owner_fee <= source_amount_swapped`. | `witness_exact_out` |
| `exact_out_keeps_k` | valid; combined fee below 1; the exact-out swap returned `r` | Exact-out does not lower k on the LP-owned reserves: `src * dst <= (new_src - owner_fee) * new_dst`. The owner fee leaves the LP side through the protocol-fee counter, so the claim is about the LP-owned side, not the vault. | `witness_exact_out` |
| `exact_out_matches_exact_in` | valid; combined fee below 1; the exact-out swap returned `r` | Send the quoted input of that exact-out as an exact-in. Part one: if that exact-in returned, it delivers at least the requested output, with the same trade fee and owner fee. Part two: if it returned nothing, then k is below the new source reserve after both fees (`src * dst < src + (gross - trade_fee - owner_fee)`), which is the condition of the curve's dust guard. | `witness_exact_out` (part one), `witness_exact_out_then_exact_in_refused` (part two) |
| `exact_in_keeps_k` (A1) | the exact-in swap returned `r` (any fees, any reserves) | The owner fee is at most the new source reserve, and k on the LP-owned reserves does not fall: `src * dst <= (new_src - owner_fee) * new_dst`, with the owner fee leaving the LP side through the protocol-fee counter. | `witness_exact_in` |
| `exact_in_keeps_k_lp_owned` (A1) | the LP-owned reserve of each vault (vault minus counter) returned; the exact-in swap on those two reserves returned `r` | With the vaults moving by the amounts swapped and the owner fee going into the source counter, the LP-owned reserves after the swap are defined and have a product at least that of before. No Token-2022 transfer fee is in it. | `witness_exact_in_lp_owned` |
| `exact_in_never_drains` | the exact-in swap returned `r` | It pays out a positive amount, strictly below the destination reserve, and leaves a positive reserve behind. | `witness_exact_in` |
| `exact_in_input_bounds` | the exact-in swap returned `r` | It charges at least 1 and at most the offered input, and both fees are part of the charge. | `witness_exact_in` |
| `exact_in_zero_input_refused` | none (any fees, any reserves) | An input of 0 returns nothing. A zero output is refused too, by `exact_in_never_drains`. | none needed (no hypothesis that can fail) |
| `exact_in_fees_exceed_input_refused` | the trade fee of the input `a` returned; the owner fee of `a` returned; `a` is below their sum | The exact-in swap of `a` returns nothing, for any reserves. The minimum fee of 1 on each makes this reachable on a tiny input (on the 0.30% tier, an input of 1 pays 1 + 1). | `witness_exact_in_fees_exceed_input` |
| `exact_in_dust_guard` | the exact-in swap returned `r` | The new source reserve after both fees is at most k. This theorem proves only that bound on a returned swap. It does not list the refusals: others exist (for example zero input, fees above the input, zero output, overflow, a division by zero) and this theorem does not state them. | `witness_exact_in` |
| `lp_owned_splits_vault` | the LP-owned reserve of a vault returned `x` | The LP-owned reserve plus the protocol-fee counter is the vault. | `witness_lp_owned` |
| `effective_lp_supply_floor` | none | The supply an LP computation divides by is at least `MINIMUM_LP_SUPPLY` (1,000), so never 0. | none needed (no hypothesis that can fail) |
| `deposit_rounds_up` (A4) | the deposit returned `d` | For each token, the amount paid is the share of the LP-owned reserve rounded up and at least 1: `pt * reserve <= paid * S < pt * reserve + S` with `S` the effective supply. Each share is worth at least 1 token before rounding. | `witness_deposit_then_withdraw` |
| `deposit_dust_refused` (A4) | the LP-owned reserve of each vault returned; pool tokens times one of the reserves is below the effective supply | The deposit returns nothing. The curve alone returns 0 there, not 1, and the handler's zero check refuses it. | `witness_deposit_dust` |
| `withdraw_rounds_down` (A4) | the withdrawal returned `w` | For each token, the amount paid is its share rounded down: `paid * S <= pt * reserve < paid * S + S`. A side that has reserve is never paid 0. If `pt` is at most the minted supply, neither amount is above the LP-owned reserve. | `witness_withdraw` |
| `deposit_then_withdraw_returns_no_more` (A4) | a deposit of `pt` returned `d`; then a withdrawal of the same `pt`, from the pool after the deposit (supply and vaults raised by what the deposit added), returned `w` | The withdrawal returns at most `d` of each token. | `witness_deposit_then_withdraw` |
| `deposit_value_per_share` (A5) | the deposit returned `d` | Each token's LP-owned reserve per effective pool token is at least where it was (`reserve / S` does not fall), and so the product form `reserve_a * reserve_b / S^2`. | `witness_deposit_then_withdraw` |
| `withdraw_value_per_share` (A5) | `pt` is at most the minted supply; the withdrawal returned `w` | The same for a withdrawal. | `witness_withdraw` |

Two theorems have no hypothesis (`exact_in_zero_input_refused`, `effective_lp_supply_floor`), so they cannot be true only because the hypotheses never hold, and they need no witness.

### Witnesses

A theorem that is true only because its hypotheses can never all hold says nothing. For every theorem that has hypotheses, the file `RomeDexFees/Challenge.lean` pins a `witness_*` theorem
(and `comparator.json` lists it, so `lake comparator` checks it like the others): a closed statement on concrete values, built from the curated tiers (`RomeDexFees/Instances.lean`) and a pool of
real size (1,000,000 USDC and 6,000 SOL, 1.5 USDC of protocol fees, 2,449,489,742,783 LP tokens minted), that holds **every** hypothesis of the theorems it names, and states the amounts that
each call the theorems call "returned" does return. Each is proven by kernel evaluation of the model (`decide +kernel`, no `native_decide`). The instances:

| Witness | Names | Instance |
|---|---|---|
| `witness_gross_up` | `fees_within_gross`, `gross_up_funds_fees`, `gross_up_exceeds_post` | 0.30% tier, `post` = 1,000 USDC (10^9), gross-up returns 1,003,009,028 with a trade fee of 2,507,522 and an owner fee of 501,504 |
| `witness_gross_up_free` | `gross_up_free_at_full_rate` | trade 1/2 and owner 1/2 (valid, combined fee exactly 1), `post` = 10^9, gross-up returns 0 |
| `witness_exact_out` | `exact_out_result`, `exact_out_funds_curve_input`, `exact_out_keeps_k`, `exact_out_matches_exact_in` (part one) | 0.30% tier, USDC/SOL pool, exact-out of 1 SOL (10^9): curve input 166,694,450, input 167,196,039, fees 417,990 and 83,598; the quoted input sent as exact-in returns 1,000,000,011 SOL units |
| `witness_exact_out_then_exact_in_refused` | `exact_out_matches_exact_in` (part two) | 0.30% tier, a pool of 1 and 1,000 units, exact-out of 999 returns an input of 1,003; the exact-in of 1,003 returns nothing |
| `witness_exact_in` | `exact_in_keeps_k`, `exact_in_never_drains`, `exact_in_input_bounds`, `exact_in_dust_guard` | 0.30% tier, USDC/SOL pool, exact-in of 1,000 USDC returns 5,976,041,886 SOL units, fees 2,500,000 and 500,000 |
| `witness_exact_in_fees_exceed_input` | `exact_in_fees_exceed_input_refused` | 0.30% tier, input of 1: trade fee 1, owner fee 1, 1 < 2, the swap returns nothing |
| `witness_lp_owned` | `lp_owned_splits_vault` | USDC vault of 1,000,001,500,000 with a counter of 1,500,000 returns 1,000,000,000,000 |
| `witness_exact_in_lp_owned` | `exact_in_keeps_k_lp_owned` | both LP-owned reserves of the pool returned, then the exact-in of 1,000 USDC as in `witness_exact_in` |
| `witness_deposit_then_withdraw` | `deposit_rounds_up`, `deposit_value_per_share`, `deposit_then_withdraw_returns_no_more` | pool tokens 10^10 into the pool: pays 4,082,482,903 USDC and 24,494,897,418 SOL units; withdrawing 10^10 after that pays 4,082,482,902 and 24,494,897,417 |
| `witness_deposit_dust` | `deposit_dust_refused` | 1 pool token of the pool is worth under 1 USDC (10^12 < 2,449,489,743,783), the deposit returns nothing |
| `witness_withdraw` | `withdraw_rounds_down`, `withdraw_value_per_share` | 10^10 pool tokens (below the minted supply) withdrawn from the pool pay 4,082,482,902 USDC and 24,494,897,417 SOL units |

## What is trusted

A proof is only as good as what it is about. These are assumed, not proven:

1. **Lean's kernel and the checkers `lake comparator --paranoid` runs**, at the release in `TOOLS` (version, archive SHA-256 and commit are pinned).
2. **The model (`RomeDexFees/Spec.lean`) is the Rust.** Method: the model mirrors the Rust, the vector file replays it against the Rust, and `RomeDexFees/SOURCE`
   pins the SHA-256 of the five modelled Rust files. A Rust path that no vector reaches can still differ from the model; the vectors cover 0, 1, the `u64` and
   `u128` maxima, the gross-up of every amount from 1 to 400 on the 0.30% tier, every curated tier, odd configurations (including a combined fee of 100% or more) and
   seeded random cases, and the replay demands the same result, `none` included. `Fees::validate` has its own rows (every fraction alone in each of the four slots, every pair of fractions in the trade and owner slots, and every fee configuration of the other rows, with `0/0`, `n/0`, `1/1`, `1/2` and the `u64` edges), replayed against the real function. For LP mint and burn the vectors cover pools of every size (reserves 0 to the `u64` maximum, minted supplies 0 to the `u64` maximum), counters at, above and
   far below the vault, pool-token amounts from 0 to the `u64` maximum, and every rounding direction.
3. **One hand model of code that is not in this repository:** `checked_ceil_div` for `u128`, from the `spl-math` crate the program depends on (version 0.3.0).
   It is the first declared trusted piece, marked `TRUSTED HAND MODEL` in `Spec.lean`, and the same replay test runs the real crate's function on the vector rows
   (`checked_ceil_div` rows). No `uint` big-integer type is used by these functions: every product is a checked `u128` product.
4. **The handlers are run by the replay, up to what is outside the model.** For each `deposit_all` and `withdraw_all` row, `processor::tests::lean_vectors` sets the pool of the row
   (both vault balances, both protocol-fee counters, the minted supply) in the program's own test harness and runs the real `process_deposit_all_token_types` and
   `process_withdraw_all_token_types` through the instruction path (no slippage bound, no transfer fee), then compares what the vaults took in or paid out, and the pool tokens
   minted or burned, with the model's amounts. A row the model refuses must be refused by the handler. A change to a zero check or to the rounding direction fails the replay, and so does a payout guard that stops paying a positive amount (`<`, `==`).
   The payout guard turned to `>=` sends a zero-amount transfer, which the token program accepts to an ordinary account, so the replay cannot see it;
   `test_withdraw_drained_side_{a,b}_needs_no_transfer_to_a_frozen_destination` catches it. Outside the model and outside the rows: the account unpacking and checks, the slippage bounds and the Token-2022 transfer-fee gross-up. A row the
   model returns and the token program itself refuses (a deposit that takes a vault or the supply above `u64::MAX`, a burn above the supply) must be refused by the handler and is not compared
   further; the test prints how many rows that is (about 400 of the 2,900 handler rows). The model assumes the token program mints and burns as asked (`withdraw_value_per_share` assumes `pt <= minted`).
5. **The statements.** A theorem can be true and still say the wrong thing. `RomeDexFees/Challenge.lean` holds the statements as the proof must state them; whoever
   reviews the change reads each one in plain words (the table above). The proofs do not matter once the statements and the model are right and the checker is sound.
6. **The checker's own scripts** (`check.sh`, `guard.sh`, `tests/`), the build files, `Spec.lean`, `Challenge.lean`: listed in `TRUSTED` with their SHA-256, so a change to any of them is
   a visible change to `TRUSTED`. The CI workflow file that runs `check.sh` is outside this folder: it is reviewed like any workflow.

No axiom is added. The proofs rest on `propext`, `Classical.choice` and `Quot.sound` only, and no `sorry`; `comparator.json` states the list and the checker refuses anything else.

## What is not covered

The handlers' account logic (fee-split booking beyond the owner fee going to the source counter, which accounts a call may touch, the slippage bounds), the compute budget, Token-2022 transfer fees, single-sided
deposit and withdraw (they use `PreciseNumber::sqrt`, which is not modelled), the off-chain quote mirrors (they are checked against the Rust by their own differential tests), the Solana runtime and the
compiler's output. The theorems are about the arithmetic of the functions above.

## How the statements are checked

`lake comparator --paranoid --config comparator.json` builds `Challenge.lean` (the statements, each with `sorry` as its proof) on its own, then builds `Solution.lean`
(which imports `RomeDexFees/Proofs.lean`) in a sandbox, exports both, and requires every theorem named in `comparator.json` to have exactly the pinned statement as a
kernel term, to use no axiom but the three, and to be accepted by Lean's kernel and the other kernels the release bundles. Because it compares kernel terms, it
rejects a proof that changes what `<=` means (an instance, a notation, an elaborator), a weaker statement (an extra hypothesis), an axiom, `sorry`, `native_decide`, a
declaration added with the kernel's check off, and a proof about redefined constants. `tests/attacks.sh` keeps a sample of each in `tests/attacks/Attack/` and requires
the checker to reject every one, each for its reason. `guard.sh` requires `formal/` to hold the files of `FILES` and nothing else (no `lakefile.lean`, which Lake would
read in place of the pinned `lakefile.toml`, no `.lake` build output, no symbolic link), and `tests/guard.sh` tests the guard.

## How to run it

CI runs `formal/check.sh proof-fees`, `formal/check.sh proof-clmm` and `formal/check.sh vectors` as three jobs on three fresh machines (one CI job per part), and there is no part that runs two of them. Each verdict builds a `Proofs.lean`, which a pull request controls, and the build writes `formal/.lake`, whose output Lake takes as built when its `.trace` and `.hash` files match: a second verdict on the same machine could take outputs the first build planted, such as a challenge of weakened statements. `vectors` runs `Vectors.lean`, which a pull request also controls and `TRUSTED` does not pin, so on the machine of a verdict it could replace the installed Lean tools or `comparator.json` and restore them after the check. Locally, on Linux x86_64 with `curl`, `zstd`, `git` and `bwrap` (bubblewrap, with user namespaces allowed), run each part on a fresh checkout (`FORMAL_CLEAN=1` removes `formal/.lake` only, not what a build wrote elsewhere):

```
formal/check.sh static       # no Lean: the guard, TRUSTED, SOURCE and PINS agree
formal/check.sh vectors      # builds the specs; both vector files are what the models make (no verdict on the proofs)
formal/check.sh proof-fees   # installs the pinned Lean, judges the simple-AMM proofs, runs the checker's tests
formal/check.sh proof-clmm   # installs the pinned Lean, judges the concentrated-liquidity proofs
```

Lean needs no Mathlib here: the model and the proofs use Lean's own library only, so there is no package to fetch and no build cache. The Rust side:

```
cd program && cargo test --lib lean_vectors
```

Two tests run: `curve::base::test::lean_vectors` (the fee, curve, swap and `Fees::validate` rows) and `processor::tests::lean_vectors` (the LP rows, through the real handlers); CI requires both to have run.

## How to change it

- **A modelled Rust file changes** (`fees.rs`, `constant_product.rs`, `base.rs`, `calculator.rs`, `processor.rs`): `check.sh static` fails until `RomeDexFees/SOURCE` holds the new SHA-256. In the same
  change, follow the change in `Spec.lean`, regenerate the vectors (below), and make the proofs pass; the Rust replay test fails if the model and the code differ.
- **The model or the vector generator changes**: `lake env lean --run RomeDexFees/Vectors.lean > ../contracts/test/vectors/lean-fees.json` from `formal/`, then put the new SHA-256
  of the file in `PINS`.
- **A file is added to or removed from `formal/`**: `git ls-files formal | LC_ALL=C sort > formal/FILES`, then update `TRUSTED` for the files it lists
  (`cd` to the repository root and `sha256sum` each file named in `TRUSTED`).
- **A statement changes**: edit `RomeDexFees/Challenge.lean` and `comparator.json` together with `Proofs.lean`, and read the new statement in plain words; it is a change to `TRUSTED`. A change to a theorem's hypotheses changes its row in "What is proven" and its witness (`witness_*`, with `RomeDexFees/Instances.lean`).
- **The checklist every change to `formal/` follows is in [`METHOD.md`](METHOD.md).**

# The concentrated-liquidity pool's math (RomeDexClmm)

The second library is a hand-written Lean 4 model of the pure math of the concentrated-liquidity pool (`clmm/src/curve/`), 17 functions, and proofs about the model for every input that meets each theorem's stated hypotheses. The method is the one of the first part: one Lean function for each Rust function, the same rounding and order of operations, every checked operation an `Option`; test vectors the model writes and the Rust replays; the statements pinned and the proofs judged by `lake comparator`. No program byte changes.

| Rust (clmm/src/curve/) | Lean (RomeDexClmm/Spec.lean) |
|---|---|
| `mod.rs`: `u512_div_floor`, `u512_div_ceil`, `mul_shift_q64`, `mul_div_floor`, `mul_div_ceil`, `Q64`, `FEE_DENOM` | the same names |
| `tick_math.rs`: `mul_shift`, `get_sqrt_price_at_tick`, `get_tick_at_sqrt_price`, the 20 `SQRT_RATIOS`, the tick and price limits | the same names (`sqrt_ratio i` is `SQRT_RATIOS[i]`; the loop is `tick_loop`, the binary search `tick_search`) |
| `liquidity_math.rs`: `get_amount_0_delta`, `get_amount_1_delta`, `add_liquidity_delta` | the same names |
| `swap_math.rs`: `next_sqrt_price_from_amount_0_in`, `next_sqrt_price_from_amount_1_in`, `SwapStep`, `compute_swap_step` | the same names |
| `fee_math.rs`: `fee_growth_delta`, `fee_growth_inside`, `fees_owed` | the same names |

A call that returns an error in the Rust, or panics in it (an overflow of the 256-bit and 512-bit integers of the `uint` crate), returns `none` in the model. The 20 constants and the limits are the Rust values. The curve has no exact-out step: `compute_swap_step` is exact-in only, so there is no exact-out theorem here.

## What is proven (RomeDexClmm)

The statements are in `RomeDexClmm/Challenge.lean` (pinned) and the proofs in `RomeDexClmm/Proof*.lean`. Each theorem holds for every value of the types that meets the hypotheses of its own row, and says nothing about any other value. The `u128` bounds a statement takes are listed in its row; an argument that its row does not bound is unbounded; "returned" means the call returned a value (`some`), not a refusal. Prices are Q64.64 square roots, `c` is the current price, `t` the target, `n` the next price, `L` the liquidity.

| Theorem | Hypotheses (all of them) | In plain words | Witness |
|---|---|---|---|
| **tick_math.rs: C1 (tick to price), C2 (price to tick), C3 (the constants)** |  | |
| `sqrt_price_total` | the tick is in the band [MIN_TICK, MAX_TICK] | C1. Every tick of the band [MIN_TICK, MAX_TICK] has a sqrt price: the call never fails (no overflow, no division by zero) on any tick of the band. | `witness_sqrt_price_at_tick` |
| `sqrt_price_out_of_range` | the tick is below MIN_TICK or above MAX_TICK | A tick outside the band is refused. | `witness_out_of_range` |
| `sqrt_price_at_min_tick` | none | C1. The lowest tick maps to exactly MIN_SQRT_PRICE. | none needed (no hypothesis that can fail) |
| `sqrt_price_at_max_tick` | none | C1. The highest tick maps to exactly MAX_SQRT_PRICE. | none needed (no hypothesis that can fail) |
| `sqrt_price_at_zero_tick` | none | Tick 0 maps to exactly 1.0 in Q64.64 (2^64). | none needed (no hypothesis that can fail) |
| `sqrt_price_strictly_increasing` | two ticks `t1 < t2`; the price call returned `v1` at `t1` and `v2` at `t2` | C1. The sqrt price is strictly increasing in the tick over the whole band, zero included: for any two ticks `t1 < t2`, the price at `t1` is below the price at `t2`. | `witness_sqrt_price_at_tick` |
| `sqrt_price_in_band` | the price call returned `v` at the tick `t` | A price the call returned is between MIN_SQRT_PRICE and MAX_SQRT_PRICE. | `witness_sqrt_price_at_tick` |
| `sqrt_price_negative_inverse` | `n` is above 0; the price call returned `v` at `-n` and `r` at `n` | C1. The price at a negative tick `-n` is `floor(2^128 / price(n))`, the inverse the Rust takes; with the strict increase above, the inverse keeps the order across zero. | `witness_sqrt_price_at_tick` |
| `tick_at_sqrt_price_total` | the price is in [MIN_SQRT_PRICE, MAX_SQRT_PRICE] | C2. Every price in [MIN_SQRT_PRICE, MAX_SQRT_PRICE] has a tick: the binary search never fails. | `witness_tick_at_sqrt_price` |
| `tick_at_sqrt_price_out_of_range` | the price is below MIN_SQRT_PRICE or above MAX_SQRT_PRICE | A price outside [MIN_SQRT_PRICE, MAX_SQRT_PRICE] is refused. | `witness_out_of_range` |
| `tick_at_sqrt_price_bounds` | the tick search returned `t` for the price `p` | C2. The tick `t` found for a price `p` satisfies `sqrt(t) <= p < sqrt(t+1)`, for a price the search returned a tick for (the search returns for every `p` in range, by `tick_at_sqrt_price_total`). At the top tick there is no `t+1` in the band, and `p` is then exactly MAX_SQRT_PRICE. | `witness_tick_at_sqrt_price` |
| `tick_at_sqrt_price_largest` | the tick search returned `t` for `p`; the price call returned `v'` at a tick `t'`; `v'` is at most `p` | C2. It is the largest such tick: no tick whose price is at or below `p` is greater than `t`. | `witness_tick_at_sqrt_price` |
| `tick_at_sqrt_price_round_trip` | the price call returned `v` at the tick `t` | C2. The tick found for the price of a tick is that tick. | `witness_tick_at_sqrt_price` |
| `sqrt_ratio_chain` | the index `i` is below 19 (the table has 20 entries) | C3. The 20 constants of the table: each is the one before it squared, divided by 2^64 and rounded down (so the table is a chain of rounded-down squarings, not a table of correctly rounded values). | `witness_sqrt_ratio_index` |
| `sqrt_ratio_zero_exact` | none | C3. The first constant is `sqrt(1.0001) * 2^64` rounded down, exactly: `c^2 * 10000 <= 10001 * 2^128 < (c + 1)^2 * 10000`. | none needed (no hypothesis that can fail) |
| `sqrt_ratio_sq_below` | the index `i` is below 20 | C3. No constant of the table is above its exact value `x_i`, where `x_0 = sqrt(1.0001) * 2^64` and `x_i = 1.0001^(2^(i-1)) * 2^64`: in squared form, `c_i^2 * 10000^(2^i) <= 10001^(2^i) * 2^128`. | `witness_sqrt_ratio_index` |
| `sqrt_ratio_sq_above` | the index `i` is below 20 | C3. Nor is a constant far below it: the exact value is under the constant plus a gap (`ratio_gap` of the spec, 1 for the first constant and following the squaring), `10001^(2^i) * 2^128 < (c_i + gap_i)^2 * 10000^(2^i)`. | `witness_sqrt_ratio_index` |
| `ratio_gap_le` | the index `i` is below 20 | C3. The gap is small: at most `c_i / 2^(63-i) + 1`, a relative error of at most about `2^(i-63)` that doubles with each squaring (about 5.7e-14 for the last constant; the measured distance is 3.4e-14). | `witness_sqrt_ratio_index` |
| `sqrt_price_below_exact` | the tick `t` is 0 or more; the price call returned `v` at `t` | C3. The price the loop computes at a tick of 0 or more is never above the exact value: `price^2 * 10000^t <= 10001^t * 2^128`. | `witness_sqrt_price_at_tick` |
| `sqrt_price_loop_error` | the tick `t` is 0 or more; the price call returned `v` at `t` | C3. The accumulated error of the loop. Let `P` be `Q64` times the product of the table constants of the set bits of the tick and `k` the number of set bits. The loop divides by 2^64 once per multiplication and rounds down each time, so `price * 2^(64 k) <= P`, and `P * (2^64 - k) <= price * 2^(64 k) * 2^64`: the price is below the exact quotient by at most `k / 2^64` of itself. | `witness_sqrt_price_at_tick` |
| **mod.rs: the multiply-and-divide helpers** |  | |
| `mul_shift_q64_eq` | `a` and `b` are at most `u128::MAX` | `mul_shift_q64` is `floor(a * b / 2^64)` through a 256-bit product that cannot overflow for `u128` arguments; it fails only when the quotient does not fit a `u128`. | `witness_mul_div` |
| `mul_div_floor_eq` | `a` and `b` are at most `u128::MAX` | `mul_div_floor` is `floor(a * b / d)`; it fails only for `d = 0` or a quotient that does not fit a `u128` (the 256-bit product cannot overflow). | `witness_mul_div` |
| `mul_div_ceil_eq` | `a`, `b` and `d` are at most `u128::MAX` | `mul_div_ceil` is `ceil(a * b / d)`; it fails only for `d = 0` or a quotient that does not fit a `u128` (neither the 256-bit product nor the added `d - 1` can overflow). | `witness_mul_div` |
| `u512_div_floor_eq` | none | `u512_div_floor` is `floor(n / d)`; it fails only for `d = 0` or a quotient that does not fit a `u128`. | none needed (no hypothesis that can fail) |
| `u512_div_ceil_eq` | `n + (d - 1)` is below 2^512 | `u512_div_ceil` is `ceil(n / d)` when `n + (d - 1)` fits 512 bits; it fails only for `d = 0` or a quotient that does not fit a `u128`. | `witness_mul_div` |
| **liquidity_math.rs: C4 (the amount deltas)** |  | |
| `amount_0_delta_eq` | both prices and the liquidity are at most `u128::MAX` | C4. `get_amount_0_delta` is exactly the integer arithmetic of `L * 2^64 * (hi - lo) / (lo * hi)` with the asked rounding, and fails only when the lower price is 0 or the quotient does not fit a `u128`. No overflow of the 512-bit integers on the way is reachable: the numerator is below 2^320, the denominator below 2^256, and the added `denominator - 1` of the round-up keeps the sum below 2^512. | `witness_amounts` |
| `amount_1_delta_eq` | both prices and the liquidity are at most `u128::MAX` | C4. `get_amount_1_delta` is exactly `L * (hi - lo) / 2^64` with the asked rounding, and fails only when the quotient does not fit a `u128`. No overflow of the 256-bit and 512-bit integers on the way is reachable. | `witness_amounts` |
| `amount_0_delta_round_down` | both prices and the liquidity are at most `u128::MAX`; the call rounding down returned `x` | C4. The rounded-down `amount0` is the floor of the exact value: `x * (lo * hi) <= L * 2^64 * (hi - lo) < (x + 1) * (lo * hi)`. | `witness_amounts` |
| `amount_0_delta_round_up` | both prices and the liquidity are at most `u128::MAX`; the call rounding up returned `x` | C4. The rounded-up `amount0` is the ceiling of the exact value: `L * 2^64 * (hi - lo) <= x * (lo * hi) < L * 2^64 * (hi - lo) + lo * hi`. | `witness_amounts` |
| `amount_0_delta_gap` | both prices and the liquidity are at most `u128::MAX`; the call rounding up returned `u` and the call rounding down returned `d` | C4. Round-down is at most round-up, and round-up exceeds round-down by at most 1. | `witness_amounts` |
| `amount_1_delta_round_down` | both prices and the liquidity are at most `u128::MAX`; the call rounding down returned `x` | C4. The rounded-down `amount1` is the floor of the exact value: `x * 2^64 <= L * (hi - lo) < (x + 1) * 2^64`. | `witness_amounts` |
| `amount_1_delta_round_up` | both prices and the liquidity are at most `u128::MAX`; the call rounding up returned `x` | C4. The rounded-up `amount1` is the ceiling of the exact value: `L * (hi - lo) <= x * 2^64 < L * (hi - lo) + 2^64`. | `witness_amounts` |
| `amount_1_delta_gap` | both prices and the liquidity are at most `u128::MAX`; the call rounding up returned `u` and the call rounding down returned `d` | C4. Round-down is at most round-up, and round-up exceeds round-down by at most 1. | `witness_amounts` |
| `add_liquidity_delta_eq` | the liquidity is at most `u128::MAX` | `add_liquidity_delta` returns `liquidity + delta` exactly when that sum is between 0 and `u128::MAX`, and fails otherwise. | `witness_amounts` |
| **swap_math.rs: C5 (the swap step)** |  | |
| `next_sqrt_price_0_in_not_above` | the liquidity is at most `u128::MAX`; the call returned `n` | Token0 in moves the price down or leaves it: the new sqrt price is not above the current one. | `witness_next_price` |
| `next_sqrt_price_1_in_not_below` | the amount is at most `u128::MAX`; the call returned `n` | Token1 in moves the price up or leaves it: the new sqrt price is not below the current one. | `witness_next_price` |
| `swap_step_funds_input` | the current price, the target, the liquidity and the remaining amount are at most `u128::MAX`; the step returned `s` | C5 (i). The input the step takes plus its fee never exceed what it was given: `amount_in + fee <= amount_remaining`, in both directions. | `witness_swap_step` |
| `swap_step_price_between` | the same four bounds; the step returned `s` | C5 (ii). The next sqrt price lies between the current price and the target: the step never overshoots the target (the caller passes the price limit or the next tick as the target), in both directions. | `witness_swap_step` |
| `swap_step_input_within_budget` | the same four bounds; the step returned `s` | C5 (iv). The input is at most `amount_less_fee = floor(amount_remaining * (1000000 - fee) / 1000000)`, in both directions and in both branches (in the branch short of the target, it is the recomputed input that is at most the budget). | `witness_swap_step` |
| `swap_step_rounds_for_pool_token0_in` | the same four bounds; the target is at most the current price (token0 in); the step returned `s` | C5 (iii). Token0 in: the input is at least the exact input for the move from the current to the next price (`L * 2^64 * (c - n) / (n * c)`), and the output at most the exact output (`L * (c - n) / 2^64`): rounding favours the pool. | `witness_swap_step` |
| `swap_step_rounds_for_pool_token1_in` | the same four bounds; the target is above the current price (token1 in); the step returned `s` | C5 (iii). Token1 in: the input is at least the exact input for the move (`L * (n - c) / 2^64`), and the output at most the exact output (`L * 2^64 * (n - c) / (c * n)`): rounding favours the pool. | `witness_swap_step` |
| `swap_step_spends_all_unless_target` | the same four bounds; the step returned `s`; its next price is not the target | C5. A step that does not end at the target has consumed the whole remaining amount: `amount_in + fee = amount_remaining` (the fee of that branch is the rest of the input). | `witness_swap_step` |
| **fee_math.rs: fee growth** |  | |
| `fee_growth_delta_eq` | the fee is at most `u128::MAX` | `fee_growth_delta` is `floor(fee * 2^64 / L)`; it fails only for `L = 0` or a quotient that does not fit a `u128`. | `witness_fee_growth` |
| `fee_growth_delta_floor` | the fee is at most `u128::MAX`; the call returned `d` | The growth rounds down: `d * L <= fee * 2^64 < (d + 1) * L`, so the fees credited to the liquidity never exceed the fee paid. | `witness_fee_growth` |
| `fees_owed_floor` | the liquidity is at most `u128::MAX`; the call returned `x` | `fees_owed` rounds down: `x * 2^64 <= L * delta < (x + 1) * 2^64`, with `delta` the growth since the checkpoint, taken modulo 2^128. | `witness_fee_growth` |
| `fee_growth_inside_lt` | none | `fee_growth_inside` returns a value below 2^128. | none needed (no hypothesis that can fail) |
| `fee_growth_inside_correct` | the global counter and both outside counters are below 2^128; if the current tick is at or above the lower tick, the lower outside counter is the growth below (modulo 2^128), otherwise it plus the growth below is the global counter; if the current tick is below the upper tick, the upper outside counter is the growth above, otherwise it plus the growth above is the global counter; growth below + above + inside is the global counter, modulo 2^128 | The pure part of the fee accounting (C7). Given what the outside counters mean (each holds the growth on the far side of its tick while the current tick is on the near side, and the global counter less that growth after a crossing) and that the growth below, above and inside add up to the global counter modulo 2^128, the wrapping arithmetic `global - below - above` returns exactly the growth inside, modulo 2^128, in every position of the current tick. | `witness_fee_growth_inside` |

Six theorems have no hypothesis (the three end-tick facts, `sqrt_ratio_zero_exact`, `u512_div_floor_eq` and `fee_growth_inside_lt`), so they cannot be true only because their hypotheses never hold, and they need no witness. Every other theorem has one (for the four whose only hypothesis is an index inside the table, `witness_sqrt_ratio_index`), in `RomeDexClmm/Challenge.lean` (the `witness_*` theorems, listed in `comparator-clmm.json`, so `lake comparator` checks them like the others).

### Witnesses (RomeDexClmm)

Each witness is a closed statement on concrete values (`RomeDexClmm/Instances.lean`): a SOL/USDC pool at about 160 USDC per SOL (tick -18304 at the tick spacing 64, a raw price of about 0.16), the 0.30% tier (3,000 of 1,000,000), a position over four spacings (-18432 to -18176) with liquidity 10^13. It holds every hypothesis of the theorems it names and states the value of each call they call "returned". Each is proven by kernel evaluation of the model (`decide +kernel`, no `native_decide`); the tick search is not evaluated (it is not structurally recursive), so `witness_tick_at_sqrt_price` takes its value from the proven `tick_at_sqrt_price_round_trip` at the price of the tick.

| Witness | Instance |
|---|---|
| `witness_sqrt_price_at_tick` | ticks -18304, -18240, 18304 and the band; the sqrt price at -18304 is 7,387,088,203,867,221,566 and at 18304 is 46,064,478,659,236,384,660 (the price at -18304 is `floor(2^128 / the price at 18304)`) |
| `witness_tick_at_sqrt_price` | the price of tick -18304 is returned for that tick, in range, and the tick search returns -18304 for it; the tick -18368 has price 7,363,488,481,274,878,057, at or below it |
| `witness_sqrt_ratio_index` | index 0 is below 19 and below 20, index 19 is below 20; the first two constants are 18,447,666,387,855,959,850 and 18,448,588,748,116,922,569 |
| `witness_out_of_range` | tick 443637 and price MAX_SQRT_PRICE + 1 are refused |
| `witness_mul_div` | `mul_shift_q64(10^12, price)` = 400,454,853,948; `mul_div_floor(10^9, 997000, 10^6)` = 997,000,000; `mul_div_ceil(159876614, 3000, 997000)` = 481,074; `u512_div_ceil` of the token0 numerator over the upper half of the position = 159,299,996,506 |
| `witness_amounts` | token0 from the price to the upper tick: 159,299,996,506 rounded up, 159,299,996,505 down; token1 from the lower tick to the price: 25,545,998,985 up, 25,545,998,984 down; liquidity 10^13 less 10^12 = 9 * 10^12 |
| `witness_next_price` | 1 SOL (10^9) in at the pool's price: 7,386,792,396,180,205,363; 160 USDC (1.6 * 10^8) in: 7,387,383,351,772,400,918 |
| `witness_swap_step` | 1 SOL in toward tick -18368 stops short (in 997,000,000, out 159,876,614, fee 3,000,000); 160 USDC in toward tick -18240 stops short (in 159,520,000, out 994,696,791, fee 480,000); 10^12 reaches the target in each direction (down: in 80,033,115,644, out 12,793,435,252, fee 240,821,813; up: in 12,834,437,765, out 79,777,431,769, fee 38,619,171) |
| `witness_fee_growth` | `fee_growth_delta(500000, 10^13)` = 922,337,203,685; `fees_owed(10^13, 5, 2^128 - 10^19)` = 5,421,010,862,427 (the counter has wrapped) |
| `witness_fee_growth_inside` | global counter 10^18 with the current tick inside (-18304), below (-18560) and above (-18176) the position: growth inside 8.5 * 10^17, 2 * 10^17 and 2 * 10^17 |


### What the table of constants is

The 20 constants are not the correctly rounded values of `sqrt(1.0001)^(2^i) * 2^64`; the comment above the table in `tick_math.rs` used to say `round(...)` and now says what the table is. The proven fact is `sqrt_ratio_chain`: constant 0 is `sqrt(1.0001) * 2^64` rounded down, and each next constant is the one before it squared, divided by 2^64 and rounded down. So every constant is at or below its exact value (`sqrt_ratio_sq_below`), by a relative error that doubles with each squaring: at most `2^(i-63)` of itself plus one unit (`sqrt_ratio_sq_above`, `ratio_gap_le`), which is 5.7e-14 for the last constant (the actual distance, computed exactly, is 3.4e-14). The price at a tick of 0 or more is therefore never above the exact `1.0001^(t/2) * 2^64` (`sqrt_price_below_exact`), and `sqrt_price_loop_error` bounds what the loop's own rounding adds to the product of the constants. What is not proven is the sum of the two: a bound on the distance of the computed price from the exact price (measured on the extreme tick: the price at the highest tick is about 2.9e-14 below the exact value). Prices and ticks are consistent with each other, and monotone, by the theorems above; the distance to the exact price is a matter of fidelity, not of solvency.

## What is trusted (RomeDexClmm)

1. **Lean's kernel and the checkers `lake comparator --paranoid` runs**, at the release in `TOOLS`.
2. **The model (`RomeDexClmm/Spec.lean`) is the Rust.** The model mirrors the Rust; `RomeDexClmm/SOURCE` pins the SHA-256 of the five modelled Rust files; the vector file `contracts/test/vectors/lean-clmm.json` (pinned in `PINS`) holds about 24,000 rows (the end ticks, the ticks around every power of two on both sides, a tick every 1,999 ticks with the prices around it, prices around the end prices, zero and maximal liquidity, both directions of the swap step with the input around what reaches the target, every fee up to and past `FEE_DENOM`, fee-growth counters on both sides of 2^128, and seeded random rows), and `clmm/src/curve/lean_vectors.rs` replays every row against the real functions and demands the same result, a panic counting as `none`. `cargo test --lib` in `clmm/` runs it, and the test fails when an operation has too few rows of either kind, or is missing.
3. **Three hand models of code that is not in this repository** (`TRUSTED HAND MODEL` in `Spec.lean`), all replayed by the same test: the 256-bit and 512-bit unsigned integers (`u256_*`, `u512_*`: exact naturals, and a call that would overflow returns `none`), `u128::try_from` (the value if it fits), and the checked and wrapping `u128` operations. The proofs show that no overflow of the wide integers is reachable (the `*_eq` theorems), so what is trusted is only that the integer types do what their names say.
4. **The binary search is modelled on `Int`.** The Rust runs it on `i32`; the midpoint `lo + (hi - lo + 1) / 2` stays inside the tick band, so no `i32` operation overflows, and the division is of a positive number, so truncation and flooring agree.
5. **The statements.** A theorem can be true and still say the wrong thing; `RomeDexClmm/Challenge.lean` holds the statements as the proof must state them, and the table above reads each in plain words. The theorems about a returned step speak about calls that returned a value; the vectors hold thousands of such calls in each direction.
6. **The checker's own scripts**, `Spec.lean`, `Challenge.lean`, `ChallengeClmm.lean`, `SolutionClmm.lean` and `comparator-clmm.json`: listed in `TRUSTED` with their SHA-256.

No axiom is added. The proofs rest on `propext`, `Classical.choice` and `Quot.sound` only, no `sorry`, no `native_decide`; the numeric checks (the table of constants, the two end ticks, the 20 carry cases of the tick loop) are kernel evaluations (`decide +kernel`), which the checker replays on every kernel the release bundles.

## What is not covered (RomeDexClmm)

- The state machine: `engine.rs`, `state.rs`, the bitmap, positions, the vault's solvency and the fee-growth bookkeeping across crossings (only the pure arithmetic of `fee_math.rs` is here, and `fee_growth_inside_correct` is conditional on what the outside counters mean). The pure functions' use in the engine is not checked here.
- The distance of the computed price from the exact `1.0001^(t/2)` price (see "What the table of constants is"). This is checked only by `matches_float_oracle` in `clmm/src/curve/tick_math/tests.rs`: every 521st tick, within a relative tolerance of 1e-7, which is about a million times looser than the 3e-14 error discussed above, so it would catch a wrong constant but not the drift itself. The exhaustive tick sweep (`exhaustive_tick_sweep`, every tick, ignored by default) checks strict increase, the two end constants and the exact inverse, not the distance to the exact price, and the reference values in the replay vectors come from the same table, so they say nothing about it. The gap otherwise stays open.
- The off-chain quote mirrors (`sdk/clmm-quote.mjs`, `app/lib/clmm-quote.ts`): they are checked against the Rust by their own tests.
- The compute budget, the Solana runtime and the compiler's output.

## How to run it (RomeDexClmm)

Three parts of `formal/check.sh` run it: `static` checks the pins, `vectors` builds `RomeDexClmm/Spec.lean` and requires `contracts/test/vectors/lean-clmm.json` to be what the model makes, `proof-clmm` runs `lake comparator --paranoid --config comparator-clmm.json` on its own machine, never after the verdict of the simple AMM. The Rust side:

```
cd clmm && cargo test --lib lean_vectors
```

One test runs: `curve::lean_vectors::rust_returns_what_the_lean_model_returns`; CI requires it to have run.

## How to change it (RomeDexClmm)

- **A modelled Rust file changes** (`mod.rs`, `tick_math.rs`, `liquidity_math.rs`, `swap_math.rs`, `fee_math.rs`): `check.sh static` fails until `RomeDexClmm/SOURCE` holds the new SHA-256. In the same change, follow the change in `Spec.lean`, regenerate the vectors, and make the proofs pass.
- **The model or the vector generator changes**: `lake env lean --run RomeDexClmm/Vectors.lean > ../contracts/test/vectors/lean-clmm.json` from `formal/`, then put the new SHA-256 in `PINS`.
- **A statement changes**: edit `RomeDexClmm/Challenge.lean` and `comparator-clmm.json` together with the proof, and read the new statement in plain words; it is a change to `TRUSTED`. A change to a theorem's hypotheses changes its row in "What is proven (RomeDexClmm)" and its witness (`witness_*`, with `RomeDexClmm/Instances.lean`, proven in `RomeDexClmm/ProofWitness.lean`).
- **A file is added to or removed from `formal/`**: as in the first part (`FILES`, then `TRUSTED`).
