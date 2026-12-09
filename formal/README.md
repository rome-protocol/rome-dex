# formal/: Lean proofs of the simple AMM's fee, swap and LP mint and burn math

This folder holds a Lean 4 model of the fee schedule, the exact-in and exact-out swaps, the LP-owned reserves and the arithmetic of LP mint and burn
(deposit and withdraw of both tokens) of the simple AMM, and proofs about the model for every input of the types. The model is written by hand, one Lean function for each Rust function, and it is held to the real Rust by test vectors that the Lean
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
about a call that returned a value, except the three that state a refusal (`exact_in_zero_input_refused`, `exact_in_fees_exceed_input_refused`, `deposit_dust_refused`).

## What is proven

The theorems are in `RomeDexFees/Challenge.lean` (the statements, pinned) and `RomeDexFees/Proofs.lean` (the proofs). Each holds for any reserves, any amounts and
any fee configuration that `Fees::validate` accepts (the exact-in swap, LP and vault theorems need no condition on the fees at all). "The combined fee is below 1" is the precondition written out as `Fees.combined_below_one`: the trade rate plus
the owner rate is below 100% of the input. `Fees::validate` checks each fraction on its own and does not check the sum, and no curated tier (0.05%, 0.30%, 1.00%)
comes near it.

| Theorem | In plain words |
|---|---|
| `fees_within_gross` | The trade fee and the owner fee charged on the grossed-up input together never exceed it, so the exact-in step on that input cannot underflow. |
| `gross_up_funds_fees` | After both fees, each at least 1 where its rate applies, the grossed-up input still holds the amount asked for: `post + trade_fee + owner_fee <= gross`. This covers the minimum-1 fee case, for every fee configuration and every amount, not for a range of amounts. |
| `gross_up_exceeds_post` | Under the precondition, a positive amount with a fee that applies needs a strictly larger input. |
| `gross_up_free_at_full_rate` | The other side of the precondition. When both fees apply and the combined fee is 100% or more, the gross-up returns 0 (or fails) for a positive amount: the input would be free. `Fees::validate` admits such a configuration. It is not reachable from a curated tier. |
| `exact_out_result` | A returned exact-out swap delivers exactly the requested output, leaves `reserve - output` in the output reserve, and adds the input to the input reserve. |
| `exact_out_funds_curve_input` | What is left of the input after both fees covers the curve input: `curve_input + trade_fee + owner_fee <= source_amount_swapped`. |
| `exact_out_keeps_k` | Exact-out never lowers k on the LP-owned reserves: `src * dst <= (new_src - owner_fee) * new_dst`. The owner fee leaves the LP side through the protocol-fee counter, so the claim is about the LP-owned side, not the vault. |
| `exact_out_matches_exact_in` | Sending the quoted input of an exact-out as an exact-in, in both directions. If the exact-in returns, it delivers at least the requested output with the same trade fee and owner fee. If it is refused (returns nothing), then k is below the new source reserve after both fees (`src * dst < src + (gross - trade_fee - owner_fee)`): the curve's dust guard is the only refusal, and no failed checked operation, zero amount or drained reserve refuses it. |
| `exact_in_keeps_k` (A1) | An exact-in swap never lowers k on the LP-owned reserves, for any fee configuration, after the fees and with the owner fee leaving the LP side through the protocol-fee counter: `src * dst <= (new_src - owner_fee) * new_dst`. |
| `exact_in_keeps_k_lp_owned` (A1) | The same on the vaults: with the vault and the counter of each token, the vaults moving by the amounts swapped and the owner fee going into the source counter, the LP-owned reserves (vault minus counter) after the swap still have a product at least that of before. No Token-2022 transfer fee is in it. |
| `exact_in_never_drains` | An exact-in swap that returns pays out a positive amount, strictly below the destination reserve, and leaves a positive reserve behind. |
| `exact_in_input_bounds` | An exact-in swap that returns charges at least 1 and at most the offered input, and both fees are part of the charge. |
| `exact_in_zero_input_refused` | A zero input is refused, for any fees and any reserves. A zero output is refused too: `exact_in_never_drains` says a returned swap pays a positive amount. |
| `exact_in_fees_exceed_input_refused` | Fees above the input are refused: when the trade fee and the owner fee on an input together exceed it, the exact-in swap returns nothing, for any reserves. The minimum fee of 1 on each makes it reachable on a tiny input (on the 0.30% tier, an input of 1 pays 1 + 1). |
| `exact_in_dust_guard` | One more refusal, the curve's dust guard: a returned exact-in swap had a new source reserve, after both fees, no larger than k. This theorem proves only that bound on a returned swap, not that it is the only refusal: the refusals are zero input, fees above the input, zero output, the dust guard and a u128 overflow. |
| `lp_owned_splits_vault` | The LP-owned reserve plus the protocol-fee counter is the vault. |
| `effective_lp_supply_floor` | The supply an LP computation divides by is at least `MINIMUM_LP_SUPPLY` (1,000), so never 0. |
| `deposit_rounds_up` (A4) | A returned deposit pays, for each token, its share of the LP-owned reserve rounded up and at least 1: `pt * reserve <= paid * S < pt * reserve + S` with `S` the effective supply. Each share is worth at least 1 token before rounding. |
| `deposit_dust_refused` (A4) | A deposit worth under 1 token of either side is refused. The curve alone returns 0 there, not 1, and the handler's zero check refuses it. |
| `withdraw_rounds_down` (A4) | A returned withdrawal pays, for each token, its share rounded down: `paid * S <= pt * reserve < paid * S + S`. A side that has reserve is never paid 0, and burning no more than the minted supply never pays more than the LP-owned reserve. |
| `deposit_then_withdraw_returns_no_more` (A4) | A deposit followed by a withdrawal of the same pool tokens never returns more of either token than the deposit paid in. |
| `deposit_value_per_share` (A5) | A returned deposit leaves each token's LP-owned reserve per effective pool token at least where it was (`reserve / S` does not fall), and so the product form `reserve_a * reserve_b / S^2`, the square of the value per share. |
| `withdraw_value_per_share` (A5) | The same for a returned withdrawal of no more than the minted supply. |

## What is trusted

A proof is only as good as what it is about. These are assumed, not proven:

1. **Lean's kernel and the checkers `lake comparator --paranoid` runs**, at the release in `TOOLS` (version, archive SHA-256 and commit are pinned).
2. **The model (`RomeDexFees/Spec.lean`) is the Rust.** Method: the model mirrors the Rust, the vector file replays it against the Rust, and `RomeDexFees/SOURCE`
   pins the SHA-256 of the five modelled Rust files. A Rust path that no vector reaches can still differ from the model; the vectors cover 0, 1, the `u64` and
   `u128` maxima, the gross-up of every amount from 1 to 400 on the 0.30% tier, every curated tier, odd configurations (including a combined fee of 100% or more) and
   seeded random cases, and the replay demands the same result, `none` included. For LP mint and burn the vectors cover pools of every size (reserves 0 to the `u64` maximum, minted supplies 0 to the `u64` maximum), counters at, above and
   far below the vault, pool-token amounts from 0 to the `u64` maximum, and every rounding direction.
3. **One hand model of code that is not in this repository:** `checked_ceil_div` for `u128`, from the `spl-math` crate the program depends on (version 0.3.0).
   It is the first declared trusted piece, marked `TRUSTED HAND MODEL` in `Spec.lean`, and the same replay test runs the real crate's function on the vector rows
   (`checked_ceil_div` rows). No `uint` big-integer type is used by these functions: every product is a checked `u128` product.
4. **The handlers' control flow is not run.** `Processor.deposit_all` and `Processor.withdraw_all` are the arithmetic of the two handlers, written by hand from their source: the same order of checks and the same
   refusals. Their pieces (`lp_owned`, `effective_lp_supply`, the curve, `to_u64`) are replayed against the real functions, and the replay test runs them in the handlers' order, but the handlers themselves
   (account unpacking, the slippage bounds, the Token-2022 transfer-fee gross-up, the token transfers, the mint and burn) are not run by the vectors: that the real handler computes what the model computes is checked by reading `processor.rs`, and `SOURCE` makes a change to the file visible.
   The model assumes the token program mints and burns as asked (a burn of more than the supply fails there, not here: `withdraw_value_per_share` assumes `pt <= minted`).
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

CI runs `formal/check.sh proof` and `formal/check.sh vectors` as two jobs on two fresh machines (one CI job per part), and there is no part that runs both: `vectors` runs `Vectors.lean`, which a pull request controls and `TRUSTED` does not pin, so on the machine of the verdict it could replace the installed Lean tools or `comparator.json` and restore them after the check. Locally, on Linux x86_64 with `curl`, `zstd`, `git` and `bwrap` (bubblewrap, with user namespaces allowed):

```
formal/check.sh static    # no Lean: the guard, TRUSTED, SOURCE and PINS agree
formal/check.sh vectors   # builds the spec; contracts/test/vectors/lean-fees.json is what the model makes (no verdict on the proofs)
formal/check.sh proof     # installs the pinned Lean, judges the proofs, runs the checker's tests (run it on a machine where `vectors` has not run)
```

Lean needs no Mathlib here: the model and the proofs use Lean's own library only, so there is no package to fetch and no build cache. The Rust side:

```
cd program && cargo test --lib lean_vectors
```

Two tests run: `curve::base::test::lean_vectors` (the fee, curve and swap rows) and `processor::tests::lean_vectors` (the LP rows); CI requires both to have run.

## How to change it

- **A modelled Rust file changes** (`fees.rs`, `constant_product.rs`, `base.rs`, `calculator.rs`, `processor.rs`): `check.sh static` fails until `RomeDexFees/SOURCE` holds the new SHA-256. In the same
  change, follow the change in `Spec.lean`, regenerate the vectors (below), and make the proofs pass; the Rust replay test fails if the model and the code differ.
- **The model or the vector generator changes**: `lake env lean --run RomeDexFees/Vectors.lean > ../contracts/test/vectors/lean-fees.json` from `formal/`, then put the new SHA-256
  of the file in `PINS`.
- **A file is added to or removed from `formal/`**: `git ls-files formal | LC_ALL=C sort > formal/FILES`, then update `TRUSTED` for the files it lists
  (`cd` to the repository root and `sha256sum` each file named in `TRUSTED`).
- **A statement changes**: edit `RomeDexFees/Challenge.lean` and `comparator.json` together with `Proofs.lean`, and read the new statement in plain words; it is a change to `TRUSTED`.
