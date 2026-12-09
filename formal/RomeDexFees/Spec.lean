-- TRUSTED. The model of the simple AMM's fee schedule, exact-in and exact-out swaps and LP mint and burn: it mirrors program/src/curve/fees.rs,
-- program/src/curve/constant_product.rs, program/src/curve/base.rs, program/src/curve/calculator.rs (`map_zero_to_none`, `RoundDirection`,
-- `SwapWithoutFeesResult`, `TradingTokenResult`, `MINIMUM_LP_SUPPLY`) and the pure arithmetic of program/src/processor.rs (`lp_owned`,
-- `effective_lp_supply`, `to_u64` and the arithmetic of `process_deposit_all_token_types` and `process_withdraw_all_token_types`)
-- one function for one function, with the same names, the same rounding and the same order of operations. A checked operation that overflows u128 (or divides by zero, or goes below zero) makes the
-- function return `none`, as the Rust returns `None`. Nothing is imported: Lean's own library is all it needs.
-- It is held to the Rust by formal/RomeDexFees/SOURCE (the hash of each modelled file) and by the vectors Vectors.lean writes, which a
-- test in program/ replays against the real functions.
namespace RomeDexFees

/-- `u128::MAX`: a checked operation whose result is above this fails. -/
def U128_MAX : Nat := 2 ^ 128 - 1
/-- `u64::MAX`. -/
def U64_MAX : Nat := 2 ^ 64 - 1

/-- `a.checked_add(b)` on `u128`. -/
def checked_add (a b : Nat) : Option Nat := if a + b ≤ U128_MAX then some (a + b) else none
/-- `a.checked_sub(b)` on `u128`. -/
def checked_sub (a b : Nat) : Option Nat := if b ≤ a then some (a - b) else none
/-- `a.checked_mul(b)` on `u128`. -/
def checked_mul (a b : Nat) : Option Nat := if a * b ≤ U128_MAX then some (a * b) else none
/-- `a.checked_div(b)` on `u128`. -/
def checked_div (a b : Nat) : Option Nat := if b = 0 then none else some (a / b)
/-- `a.checked_rem(b)` on `u128`. -/
def checked_rem (a b : Nat) : Option Nat := if b = 0 then none else some (a % b)

/-- `map_zero_to_none` of the curve calculator. -/
def map_zero_to_none (x : Nat) : Option Nat := if x = 0 then none else some x

-- TRUSTED HAND MODEL 1 of 1: `CheckedCeilDiv::checked_ceil_div` for `u128`, from the `spl-math` crate the program depends on (version 0.3.0,
-- src/checked_ceil_div.rs). It is not part of this repository, so it is modelled here and replayed against the real crate by the same test
-- that replays the vectors. It returns `(quotient, divisor)`: the quotient rounded up, and the divisor that gives it with the least loss.
def checked_ceil_div (self rhs : Nat) : Option (Nat × Nat) :=
  match checked_div self rhs with
  | none => none
  | some quotient0 =>
    if quotient0 = 0 then none
    else
      match checked_rem self rhs with
      | none => none
      | some remainder =>
        if remainder > 0 then
          match checked_add quotient0 1 with
          | none => none
          | some quotient =>
            match checked_div self quotient with
            | none => none
            | some rhs1 =>
              match checked_rem self quotient with
              | none => none
              | some remainder1 =>
                if remainder1 > 0 then
                  match checked_add rhs1 1 with
                  | none => none
                  | some rhs2 => some (quotient, rhs2)
                else some (quotient, rhs1)
        else some (quotient0, rhs)

/-- `Fees`: the fee schedule (every field a `u64`). -/
structure Fees where
  trade_fee_numerator : Nat
  trade_fee_denominator : Nat
  owner_trade_fee_numerator : Nat
  owner_trade_fee_denominator : Nat
  owner_withdraw_fee_numerator : Nat
  owner_withdraw_fee_denominator : Nat
  host_fee_numerator : Nat
  host_fee_denominator : Nat

/-- `calculate_fee`: `amount * num / den` rounded down, at least 1 when `num` and `amount` are non-zero. -/
def calculate_fee (token_amount fee_numerator fee_denominator : Nat) : Option Nat :=
  if fee_numerator = 0 ∨ token_amount = 0 then some 0
  else
    match checked_mul token_amount fee_numerator with
    | none => none
    | some p =>
      match checked_div p fee_denominator with
      | none => none
      | some fee => if fee = 0 then some 1 else some fee

/-- `ceil_div`: `(dividend + divisor - 1) / divisor`. -/
def ceil_div (dividend divisor : Nat) : Option Nat :=
  match checked_add dividend divisor with
  | none => none
  | some s =>
    match checked_sub s 1 with
    | none => none
    | some t => checked_div t divisor

/-- `pre_fee_amount`: the input that leaves `post_fee_amount` after one fee. -/
def pre_fee_amount (post_fee_amount fee_numerator fee_denominator : Nat) : Option Nat :=
  if fee_numerator = 0 ∨ fee_denominator = 0 then some post_fee_amount
  else if fee_numerator = fee_denominator ∨ post_fee_amount = 0 then some 0
  else
    match checked_mul post_fee_amount fee_denominator with
    | none => none
    | some numerator =>
      match checked_sub fee_denominator fee_numerator with
      | none => none
      | some denominator => ceil_div numerator denominator

/-- `validate_fraction`: `0/0`, or a numerator below the denominator. -/
def validate_fraction (numerator denominator : Nat) : Bool :=
  if denominator = 0 ∧ numerator = 0 then true
  else if numerator ≥ denominator then false
  else true

/-- `Fees::validate`. -/
def Fees.validate (f : Fees) : Bool :=
  validate_fraction f.trade_fee_numerator f.trade_fee_denominator
    && validate_fraction f.owner_trade_fee_numerator f.owner_trade_fee_denominator
    && validate_fraction f.owner_withdraw_fee_numerator f.owner_withdraw_fee_denominator
    && validate_fraction f.host_fee_numerator f.host_fee_denominator

/-- `Fees::trading_fee`. -/
def Fees.trading_fee (f : Fees) (trading_tokens : Nat) : Option Nat :=
  calculate_fee trading_tokens f.trade_fee_numerator f.trade_fee_denominator

/-- `Fees::owner_trading_fee`. -/
def Fees.owner_trading_fee (f : Fees) (trading_tokens : Nat) : Option Nat :=
  calculate_fee trading_tokens f.owner_trade_fee_numerator f.owner_trade_fee_denominator

/-- `Fees::pre_trading_fee_amount`: the input that leaves `post_fee_amount` after the trade and the owner fee, each at least 1. -/
def Fees.pre_trading_fee_amount (f : Fees) (post_fee_amount : Nat) : Option Nat :=
  if f.trade_fee_numerator = 0 ∨ f.trade_fee_denominator = 0 then
    pre_fee_amount post_fee_amount f.owner_trade_fee_numerator f.owner_trade_fee_denominator
  else if f.owner_trade_fee_numerator = 0 ∨ f.owner_trade_fee_denominator = 0 then
    pre_fee_amount post_fee_amount f.trade_fee_numerator f.trade_fee_denominator
  else
    match checked_mul f.trade_fee_numerator f.owner_trade_fee_denominator with
    | none => none
    | some a =>
      match checked_mul f.owner_trade_fee_numerator f.trade_fee_denominator with
      | none => none
      | some b =>
        match checked_add a b with
        | none => none
        | some combined_numerator =>
          match checked_mul f.trade_fee_denominator f.owner_trade_fee_denominator with
          | none => none
          | some combined_denominator =>
            match pre_fee_amount post_fee_amount combined_numerator combined_denominator with
            | none => none
            | some gross =>
              -- Each fee is at least 1 (`calculate_fee`).
              if gross = 0 then some 0
              else
                match checked_add post_fee_amount 2 with
                | none => none
                | some p => some (max gross p)

/-- The trade fee and the owner fee together are below 1 of the input (a disabled fee, denominator 0, counts as 0):
    the precondition of the gross-up, which `Fees::validate` does not check. -/
def Fees.combined_below_one (f : Fees) : Prop :=
  f.trade_fee_numerator * max f.owner_trade_fee_denominator 1
      + f.owner_trade_fee_numerator * max f.trade_fee_denominator 1
    < max f.trade_fee_denominator 1 * max f.owner_trade_fee_denominator 1

/-- `SwapWithoutFeesResult`. -/
structure SwapWithoutFeesResult where
  source_amount_swapped : Nat
  destination_amount_swapped : Nat

/-- `RoundDirection` of the curve calculator. -/
inductive RoundDirection where
  | Floor
  | Ceiling

/-- `TradingTokenResult`. -/
structure TradingTokenResult where
  (token_a_amount : Nat)
  (token_b_amount : Nat)

/-- `MINIMUM_LP_SUPPLY` of the curve calculator: the virtual LP lock, counted in the supply, never minted. -/
def MINIMUM_LP_SUPPLY : Nat := 1000

/-- `SwapResult`. -/
structure SwapResult where
  new_swap_source_amount : Nat
  new_swap_destination_amount : Nat
  source_amount_swapped : Nat
  destination_amount_swapped : Nat
  trade_fee : Nat
  owner_fee : Nat

namespace constant_product

/-- `constant_product::swap`: the exact-in curve step. -/
def swap (source_amount swap_source_amount swap_destination_amount : Nat) : Option SwapWithoutFeesResult :=
  match checked_mul swap_source_amount swap_destination_amount with
  | none => none
  | some invariant =>
    match checked_add swap_source_amount source_amount with
    | none => none
    | some new_swap_source_amount0 =>
      match checked_ceil_div invariant new_swap_source_amount0 with
      | none => none
      | some (new_swap_destination_amount, new_swap_source_amount) =>
        match checked_sub new_swap_source_amount swap_source_amount with
        | none => none
        | some source_amount_swapped =>
          match checked_sub swap_destination_amount new_swap_destination_amount with
          | none => none
          | some d =>
            match map_zero_to_none d with
            | none => none
            | some destination_amount_swapped => some ⟨source_amount_swapped, destination_amount_swapped⟩

/-- `constant_product::swap_to_exact_out`: the curve input for an exact output, rounded up; `none` if it would drain the reserve. -/
def swap_to_exact_out (destination_amount swap_source_amount swap_destination_amount : Nat) : Option SwapWithoutFeesResult :=
  if destination_amount ≥ swap_destination_amount then none
  else
    match checked_mul swap_source_amount swap_destination_amount with
    | none => none
    | some invariant =>
      match checked_sub swap_destination_amount destination_amount with
      | none => none
      | some new_swap_destination_amount =>
        match checked_ceil_div invariant new_swap_destination_amount with
        | none => none
        | some (new_swap_source_amount, _) =>
          match checked_sub new_swap_source_amount swap_source_amount with
          | none => none
          | some d =>
            match map_zero_to_none d with
            | none => none
            | some source_amount_swapped => some ⟨source_amount_swapped, destination_amount⟩

/-- `constant_product::pool_tokens_to_trading_tokens`: a pool-token amount as a share of both reserves, floored, or rounded up where the share is
    at least 1 (a share worth under 1 token stays 0). The Rust `+= 1` cannot overflow: a non-zero remainder means the quotient is below the product. -/
def pool_tokens_to_trading_tokens (pool_tokens pool_token_supply swap_token_a_amount swap_token_b_amount : Nat)
    (round_direction : RoundDirection) : Option TradingTokenResult :=
  match checked_mul pool_tokens swap_token_a_amount with
  | none => none
  | some pa =>
    match checked_div pa pool_token_supply with
    | none => none
    | some token_a_amount =>
      match checked_mul pool_tokens swap_token_b_amount with
      | none => none
      | some pb =>
        match checked_div pb pool_token_supply with
        | none => none
        | some token_b_amount =>
          match round_direction with
          | .Floor => some ⟨token_a_amount, token_b_amount⟩
          | .Ceiling =>
            match checked_rem pa pool_token_supply with
            | none => none
            | some token_a_remainder =>
              match checked_rem pb pool_token_supply with
              | none => none
              | some token_b_remainder =>
                some ⟨if token_a_remainder > 0 ∧ token_a_amount > 0 then token_a_amount + 1 else token_a_amount,
                  if token_b_remainder > 0 ∧ token_b_amount > 0 then token_b_amount + 1 else token_b_amount⟩

end constant_product

namespace SwapCurve

/-- `SwapCurve::swap` on the constant-product curve (the production build has no other): fees off the input, then the curve. -/
def swap (fees : Fees) (source_amount swap_source_amount swap_destination_amount : Nat) : Option SwapResult :=
  match fees.trading_fee source_amount with
  | none => none
  | some trade_fee =>
    match fees.owner_trading_fee source_amount with
    | none => none
    | some owner_fee =>
      match checked_add trade_fee owner_fee with
      | none => none
      | some total_fees =>
        match checked_sub source_amount total_fees with
        | none => none
        | some source_amount_less_fees =>
          match constant_product.swap source_amount_less_fees swap_source_amount swap_destination_amount with
          | none => none
          | some r =>
            match checked_add r.source_amount_swapped total_fees with
            | none => none
            | some source_amount_swapped =>
              match checked_add swap_source_amount source_amount_swapped with
              | none => none
              | some new_swap_source_amount =>
                match checked_sub swap_destination_amount r.destination_amount_swapped with
                | none => none
                | some new_swap_destination_amount =>
                  some ⟨new_swap_source_amount, new_swap_destination_amount, source_amount_swapped,
                    r.destination_amount_swapped, trade_fee, owner_fee⟩

/-- `SwapCurve::swap_for_exact_out` on the constant-product curve: the curve input for the output, grossed up for both fees. -/
def swap_for_exact_out (fees : Fees) (destination_amount swap_source_amount swap_destination_amount : Nat) : Option SwapResult :=
  match constant_product.swap_to_exact_out destination_amount swap_source_amount swap_destination_amount with
  | none => none
  | some r =>
    match fees.pre_trading_fee_amount r.source_amount_swapped with
    | none => none
    | some source_amount_swapped =>
      match fees.trading_fee source_amount_swapped with
      | none => none
      | some trade_fee =>
        match fees.owner_trading_fee source_amount_swapped with
        | none => none
        | some owner_fee =>
          match checked_add swap_source_amount source_amount_swapped with
          | none => none
          | some new_swap_source_amount =>
            match checked_sub swap_destination_amount r.destination_amount_swapped with
            | none => none
            | some new_swap_destination_amount =>
              some ⟨new_swap_source_amount, new_swap_destination_amount, source_amount_swapped,
                r.destination_amount_swapped, trade_fee, owner_fee⟩

end SwapCurve

namespace Processor

/-- `Processor::lp_owned`: the LP-owned reserve, the vault minus the protocol-fee counter; below zero fails closed. -/
def lp_owned (vault_amount protocol_fees : Nat) : Option Nat := checked_sub vault_amount protocol_fees

/-- `Processor::effective_lp_supply`: the minted supply plus the virtual lock. -/
def effective_lp_supply (minted_supply : Nat) : Nat := minted_supply + MINIMUM_LP_SUPPLY

/-- `to_u64`. -/
def to_u64 (x : Nat) : Option Nat := if x ≤ U64_MAX then some x else none

/-- The arithmetic of `process_deposit_all_token_types`, from the pool's accounts to the amounts the depositor pays into the vaults: the LP-owned
    reserves, the effective supply, the curve with rounding up, the `u64` conversions and the two zero checks. The slippage maximums and the
    Token-2022 transfer-fee gross-up are not in it (no transfer fee: the transfer is the amount). Any refusal is `none`. -/
def deposit_all (pool_token_amount minted_supply vault_a vault_b protocol_fees_a protocol_fees_b : Nat) : Option TradingTokenResult :=
  match lp_owned vault_a protocol_fees_a with
  | none => none
  | some lp_a =>
    match lp_owned vault_b protocol_fees_b with
    | none => none
    | some lp_b =>
      match constant_product.pool_tokens_to_trading_tokens pool_token_amount (effective_lp_supply minted_supply) lp_a lp_b
          RoundDirection.Ceiling with
      | none => none
      | some results =>
        match to_u64 results.token_a_amount with
        | none => none
        | some token_a_amount =>
          if token_a_amount = 0 then none
          else
            match to_u64 results.token_b_amount with
            | none => none
            | some token_b_amount =>
              if token_b_amount = 0 then none else some ⟨token_a_amount, token_b_amount⟩

/-- The arithmetic of `process_withdraw_all_token_types` (the production build), to the amounts the vaults pay out: the curve with rounding down,
    the `u64` conversions, and the zero checks (a side with LP-owned reserve must not pay 0). The slippage minimums and the transfer fee are not in it. -/
def withdraw_all (pool_token_amount minted_supply vault_a vault_b protocol_fees_a protocol_fees_b : Nat) : Option TradingTokenResult :=
  match lp_owned vault_a protocol_fees_a with
  | none => none
  | some lp_a =>
    match lp_owned vault_b protocol_fees_b with
    | none => none
    | some lp_b =>
      match constant_product.pool_tokens_to_trading_tokens pool_token_amount (effective_lp_supply minted_supply) lp_a lp_b
          RoundDirection.Floor with
      | none => none
      | some results =>
        match to_u64 results.token_a_amount with
        | none => none
        | some token_a_amount =>
          if token_a_amount = 0 ∧ lp_a ≠ 0 then none
          else
            match to_u64 results.token_b_amount with
            | none => none
            | some token_b_amount =>
              if token_b_amount = 0 ∧ lp_b ≠ 0 then none else some ⟨token_a_amount, token_b_amount⟩

end Processor

end RomeDexFees
