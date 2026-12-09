-- TRUSTED. What the proof guarantees: the theorems below, each under the name it has in Proofs.lean, with `sorry` as its proof.
-- This file imports only the spec, so nothing of Proofs.lean is loaded while it is read. `lake comparator` (formal/comparator.json) builds
-- it on its own, then requires each theorem of Proofs.lean to have exactly this statement as a kernel term, to rest on no axiom but propext,
-- Classical.choice and Quot.sound, and to be accepted by Lean's kernel (formal/README.md, "How the statements are checked").
-- The `witness_*` theorems at the end are not about all inputs: each is a concrete instance (the curated tiers, a pool of real size, from
-- RomeDexFees/Instances.lean) on which every hypothesis of the theorems it names holds together, and on which each call that a theorem calls
-- "returned" does return, with the amounts stated. They exist so that no theorem above is true only because its hypotheses can never all hold.
-- Every theorem is about all inputs of the types, under the hypotheses it states itself: the fee theorems of the exact-out and gross-up part take
-- `Fees::validate` (some also the combined-fee precondition), and the swap, LP and vault theorems take no condition on the fees. Most theorems speak about a call
-- that returned a value; `exact_in_zero_input_refused`, `exact_in_fees_exceed_input_refused` and `deposit_dust_refused` are about refusals. A call that overflows
-- u128 returns `none`, and the returned-value theorems do not cover it.
import RomeDexFees.Spec
import RomeDexFees.Instances

namespace RomeDexFees.Proof
open RomeDexFees
open RomeDexFees.Witness

-- The gross-up (`pre_trading_fee_amount`) and the two fees it pays.

/-- A3a. The trade fee and the owner fee charged on the grossed-up input together never exceed it. -/
theorem fees_within_gross (f : Fees) (hv : f.validate = true) (post gross trade_fee owner_fee : Nat)
    (hg : f.pre_trading_fee_amount post = some gross)
    (ht : f.trading_fee gross = some trade_fee) (ho : f.owner_trading_fee gross = some owner_fee) :
    trade_fee + owner_fee ≤ gross := sorry

/-- A3b. After both fees, including each fee's minimum of 1, the grossed-up input still holds the requested amount. -/
theorem gross_up_funds_fees (f : Fees) (hv : f.validate = true) (hc : f.combined_below_one)
    (post gross trade_fee owner_fee : Nat)
    (hg : f.pre_trading_fee_amount post = some gross)
    (ht : f.trading_fee gross = some trade_fee) (ho : f.owner_trading_fee gross = some owner_fee) :
    post + trade_fee + owner_fee ≤ gross := sorry

/-- A3c. Under the precondition (the combined fee is below 1), a positive amount with a fee that applies needs a strictly larger input. -/
theorem gross_up_exceeds_post (f : Fees) (hv : f.validate = true) (hc : f.combined_below_one)
    (hactive : (f.trade_fee_numerator ≠ 0 ∧ f.trade_fee_denominator ≠ 0) ∨
      (f.owner_trade_fee_numerator ≠ 0 ∧ f.owner_trade_fee_denominator ≠ 0))
    (post gross : Nat) (hpos : 0 < post) (hg : f.pre_trading_fee_amount post = some gross) :
    post < gross := sorry

/-- A3c, the other side of the precondition. When both fees apply and the combined fee is 1 or more, the gross-up returns 0 (or fails): the
    input for a positive amount is free. `Fees::validate` accepts such a configuration, and no curated tier is one. -/
theorem gross_up_free_at_full_rate (f : Fees) (hv : f.validate = true)
    (hboth : f.trade_fee_numerator ≠ 0 ∧ f.trade_fee_denominator ≠ 0 ∧
      f.owner_trade_fee_numerator ≠ 0 ∧ f.owner_trade_fee_denominator ≠ 0)
    (hn : ¬ f.combined_below_one) (post gross : Nat) (hpos : 0 < post)
    (hg : f.pre_trading_fee_amount post = some gross) :
    gross = 0 := sorry

-- The exact-out swap (`swap_for_exact_out`) as a whole.

/-- The result's fields are what the call asked for: the requested output leaves, the reserves move by the input and the output. -/
theorem exact_out_result (f : Fees) (destination_amount swap_source_amount swap_destination_amount : Nat) (r : SwapResult)
    (hr : SwapCurve.swap_for_exact_out f destination_amount swap_source_amount swap_destination_amount = some r) :
    r.destination_amount_swapped = destination_amount ∧
    r.new_swap_destination_amount = swap_destination_amount - destination_amount ∧
    r.new_swap_source_amount = swap_source_amount + r.source_amount_swapped ∧
    destination_amount < swap_destination_amount := sorry

/-- A3b at the swap. What is left of the input after both fees covers the curve input. -/
theorem exact_out_funds_curve_input (f : Fees) (hv : f.validate = true) (hc : f.combined_below_one)
    (destination_amount swap_source_amount swap_destination_amount : Nat) (c : SwapWithoutFeesResult) (r : SwapResult)
    (hcurve : constant_product.swap_to_exact_out destination_amount swap_source_amount swap_destination_amount = some c)
    (hr : SwapCurve.swap_for_exact_out f destination_amount swap_source_amount swap_destination_amount = some r) :
    c.source_amount_swapped + r.trade_fee + r.owner_fee ≤ r.source_amount_swapped := sorry

/-- A2. Exact-out never lowers k on the LP-owned reserves (the owner fee leaves the LP side through the protocol-fee counter). -/
theorem exact_out_keeps_k (f : Fees) (hv : f.validate = true) (hc : f.combined_below_one)
    (destination_amount swap_source_amount swap_destination_amount : Nat) (r : SwapResult)
    (hr : SwapCurve.swap_for_exact_out f destination_amount swap_source_amount swap_destination_amount = some r) :
    swap_source_amount * swap_destination_amount ≤
      (r.new_swap_source_amount - r.owner_fee) * r.new_swap_destination_amount := sorry

/-- Parity, in both directions. Sending the quoted input of an exact-out as an exact-in either delivers at least the requested output, with the
    same two fees, or is refused, and then the pool's k is below the new source reserve after both fees (the condition of the curve's dust guard). -/
theorem exact_out_matches_exact_in (f : Fees) (hv : f.validate = true) (hc : f.combined_below_one)
    (destination_amount swap_source_amount swap_destination_amount : Nat) (r : SwapResult)
    (hr : SwapCurve.swap_for_exact_out f destination_amount swap_source_amount swap_destination_amount = some r) :
    (∀ back : SwapResult, SwapCurve.swap f r.source_amount_swapped swap_source_amount swap_destination_amount = some back →
      destination_amount ≤ back.destination_amount_swapped ∧
      back.trade_fee = r.trade_fee ∧ back.owner_fee = r.owner_fee) ∧
    (SwapCurve.swap f r.source_amount_swapped swap_source_amount swap_destination_amount = none →
      swap_source_amount * swap_destination_amount <
        swap_source_amount + (r.source_amount_swapped - (r.trade_fee + r.owner_fee))) := sorry

-- Exact-in swap (A1), LP-owned reserves and the handler arithmetic of LP mint and burn (A4, A5).

/-- A1. An exact-in swap never lowers k on the LP-owned reserves, for any fee configuration: the owner fee leaves the LP side through the protocol-fee counter. -/
theorem exact_in_keeps_k (f : Fees) (a s t : Nat) (r : SwapResult)
    (hr : SwapCurve.swap f a s t = some r) :
    r.owner_fee ≤ r.new_swap_source_amount ∧
    s * t ≤ (r.new_swap_source_amount - r.owner_fee) * r.new_swap_destination_amount := sorry

/-- An exact-in swap that returns pays out a positive amount, strictly below the destination reserve, and leaves a positive reserve. -/
theorem exact_in_never_drains (f : Fees) (a s t : Nat) (r : SwapResult)
    (hr : SwapCurve.swap f a s t = some r) :
    0 < r.destination_amount_swapped ∧ r.destination_amount_swapped < t ∧
    r.new_swap_destination_amount = t - r.destination_amount_swapped ∧ 0 < r.new_swap_destination_amount := sorry

/-- An exact-in swap that returns charges at least 1 and at most the offered input, and the two fees are part of what is charged. -/
theorem exact_in_input_bounds (f : Fees) (a s t : Nat) (r : SwapResult)
    (hr : SwapCurve.swap f a s t = some r) :
    0 < r.source_amount_swapped ∧ r.source_amount_swapped ≤ a ∧ r.trade_fee + r.owner_fee ≤ r.source_amount_swapped := sorry

/-- A zero input is refused: an exact-in swap of 0 returns nothing, for any fees and any reserves. -/
theorem exact_in_zero_input_refused (f : Fees) (s t : Nat) :
    SwapCurve.swap f 0 s t = none := sorry

/-- Fees above the input are refused: when the trade fee and the owner fee charged on an input together exceed it, the exact-in swap returns nothing, for any reserves (the minimum fee of 1 on each makes this reachable on a tiny input). -/
theorem exact_in_fees_exceed_input_refused (f : Fees) (a s t trade_fee owner_fee : Nat)
    (ht : f.trading_fee a = some trade_fee) (ho : f.owner_trading_fee a = some owner_fee)
    (h : a < trade_fee + owner_fee) :
    SwapCurve.swap f a s t = none := sorry

/-- The curve's dust guard: an exact-in swap that returns had a new source reserve, after both fees, no larger than k. This theorem proves only that bound on a returned swap. It does not list the refusals: others exist (for example zero input, fees above the input, zero output, overflow, a division by zero) and this theorem does not state them. -/
theorem exact_in_dust_guard (f : Fees) (a s t : Nat) (r : SwapResult)
    (hr : SwapCurve.swap f a s t = some r) :
    s + (a - (r.trade_fee + r.owner_fee)) ≤ s * t := sorry

/-- The LP-owned reserve plus the protocol-fee counter is the vault, and a counter above the vault is refused. -/
theorem lp_owned_splits_vault (vault fees x : Nat) (h : Processor.lp_owned vault fees = some x) :
    x + fees = vault := sorry

/-- A1 on the vaults. With the vault and the counter of each token, an exact-in swap on the LP-owned reserves, the vaults moving by the amounts swapped and the owner fee going into the source counter, never lowers k of the LP-owned reserves (no Token-2022 transfer fee). -/
theorem exact_in_keeps_k_lp_owned (f : Fees) (vs vd ps pd a ls ld : Nat)
    (hs : Processor.lp_owned vs ps = some ls) (hd : Processor.lp_owned vd pd = some ld)
    (r : SwapResult) (hr : SwapCurve.swap f a ls ld = some r) :
    ∃ ls' ld', Processor.lp_owned (vs + r.source_amount_swapped) (ps + r.owner_fee) = some ls' ∧
      Processor.lp_owned (vd - r.destination_amount_swapped) pd = some ld' ∧
      ls * ld ≤ ls' * ld' := sorry

/-- The supply every LP computation divides by is never below the virtual lock, so it is never 0. -/
theorem effective_lp_supply_floor (minted : Nat) :
    MINIMUM_LP_SUPPLY ≤ Processor.effective_lp_supply minted ∧ 0 < Processor.effective_lp_supply minted := sorry

/-- A4, deposit. A deposit that returns pays, for each token, the share of the LP-owned reserve rounded up and at least 1, so pool tokens times reserve is at most the amount paid times the effective supply, and the amount paid is the least such: `pt * la <= paid * S < pt * la + S`. Each share is worth at least 1 token before rounding. -/
theorem deposit_rounds_up (pt minted va vb pa pb : Nat) (d : TradingTokenResult)
    (hd : Processor.deposit_all pt minted va vb pa pb = some d) :
    ∃ la lb, Processor.lp_owned va pa = some la ∧ Processor.lp_owned vb pb = some lb ∧
      0 < d.token_a_amount ∧ 0 < d.token_b_amount ∧
      Processor.effective_lp_supply minted ≤ pt * la ∧ Processor.effective_lp_supply minted ≤ pt * lb ∧
      pt * la ≤ d.token_a_amount * Processor.effective_lp_supply minted ∧
      d.token_a_amount * Processor.effective_lp_supply minted < pt * la + Processor.effective_lp_supply minted ∧
      pt * lb ≤ d.token_b_amount * Processor.effective_lp_supply minted ∧
      d.token_b_amount * Processor.effective_lp_supply minted < pt * lb + Processor.effective_lp_supply minted := sorry

/-- A deposit worth under 1 token of either side (pool tokens times that reserve below the effective supply) is refused, not rounded up to 1. -/
theorem deposit_dust_refused (pt minted va vb pa pb la lb : Nat)
    (hla : Processor.lp_owned va pa = some la) (hlb : Processor.lp_owned vb pb = some lb)
    (hdust : pt * la < Processor.effective_lp_supply minted ∨ pt * lb < Processor.effective_lp_supply minted) :
    Processor.deposit_all pt minted va vb pa pb = none := sorry

/-- A4, withdrawal. A withdrawal that returns pays, for each token, the share of the LP-owned reserve rounded down: `paid * S <= pt * la < paid * S + S`. A side with reserve is never paid 0, and burning no more than the minted supply never pays more than the LP-owned reserve. -/
theorem withdraw_rounds_down (pt minted va vb pa pb : Nat) (w : TradingTokenResult)
    (hw : Processor.withdraw_all pt minted va vb pa pb = some w) :
    ∃ la lb, Processor.lp_owned va pa = some la ∧ Processor.lp_owned vb pb = some lb ∧
      w.token_a_amount * Processor.effective_lp_supply minted ≤ pt * la ∧
      pt * la < w.token_a_amount * Processor.effective_lp_supply minted + Processor.effective_lp_supply minted ∧
      w.token_b_amount * Processor.effective_lp_supply minted ≤ pt * lb ∧
      pt * lb < w.token_b_amount * Processor.effective_lp_supply minted + Processor.effective_lp_supply minted ∧
      (w.token_a_amount = 0 → la = 0) ∧ (w.token_b_amount = 0 → lb = 0) ∧
      (pt ≤ minted → w.token_a_amount ≤ la ∧ w.token_b_amount ≤ lb) := sorry

/-- A4. A deposit followed by a withdrawal of the same pool tokens never returns more of either token than the deposit paid in. -/
theorem deposit_then_withdraw_returns_no_more (pt minted va vb pa pb : Nat) (d w : TradingTokenResult)
    (hd : Processor.deposit_all pt minted va vb pa pb = some d)
    (hw : Processor.withdraw_all pt (minted + pt) (va + d.token_a_amount) (vb + d.token_b_amount) pa pb = some w) :
    w.token_a_amount ≤ d.token_a_amount ∧ w.token_b_amount ≤ d.token_b_amount := sorry

/-- A5, deposit. A deposit that returns leaves each token's LP-owned reserve per effective pool token at least where it was, and so the product form (the square of the value per share): reserve_a / S and reserve_b / S never fall. -/
theorem deposit_value_per_share (pt minted va vb pa pb : Nat) (d : TradingTokenResult)
    (hd : Processor.deposit_all pt minted va vb pa pb = some d) :
    ∃ la lb la' lb', Processor.lp_owned va pa = some la ∧ Processor.lp_owned vb pb = some lb ∧
      Processor.lp_owned (va + d.token_a_amount) pa = some la' ∧
      Processor.lp_owned (vb + d.token_b_amount) pb = some lb' ∧
      la * Processor.effective_lp_supply (minted + pt) ≤ la' * Processor.effective_lp_supply minted ∧
      lb * Processor.effective_lp_supply (minted + pt) ≤ lb' * Processor.effective_lp_supply minted ∧
      la * lb * (Processor.effective_lp_supply (minted + pt) * Processor.effective_lp_supply (minted + pt)) ≤
        la' * lb' * (Processor.effective_lp_supply minted * Processor.effective_lp_supply minted) := sorry

/-- A5, withdrawal. Burning no more than the minted supply, a withdrawal that returns leaves each token's LP-owned reserve per effective pool token at least where it was, and so the product form: reserve_a / S and reserve_b / S never fall. -/
theorem withdraw_value_per_share (pt minted va vb pa pb : Nat) (hpt : pt ≤ minted) (w : TradingTokenResult)
    (hw : Processor.withdraw_all pt minted va vb pa pb = some w) :
    ∃ la lb la' lb', Processor.lp_owned va pa = some la ∧ Processor.lp_owned vb pb = some lb ∧
      Processor.lp_owned (va - w.token_a_amount) pa = some la' ∧
      Processor.lp_owned (vb - w.token_b_amount) pb = some lb' ∧
      la * Processor.effective_lp_supply (minted - pt) ≤ la' * Processor.effective_lp_supply minted ∧
      lb * Processor.effective_lp_supply (minted - pt) ≤ lb' * Processor.effective_lp_supply minted ∧
      la * lb * (Processor.effective_lp_supply (minted - pt) * Processor.effective_lp_supply (minted - pt)) ≤
        la' * lb' * (Processor.effective_lp_supply minted * Processor.effective_lp_supply minted) := sorry

-- Witnesses. Each is a closed statement on concrete values: all the hypotheses of the theorems it names, and the value of every call they call returned.

/-- Witness for `fees_within_gross`, `gross_up_funds_fees` and `gross_up_exceeds_post`: the 0.30% tier, valid, below one, a fee that applies, and a gross-up of 1,000 USDC that returns. -/
theorem witness_gross_up :
    tier_030.validate = true ∧ tier_030.combined_below_one ∧
    ((tier_030.trade_fee_numerator ≠ 0 ∧ tier_030.trade_fee_denominator ≠ 0) ∨
      (tier_030.owner_trade_fee_numerator ≠ 0 ∧ tier_030.owner_trade_fee_denominator ≠ 0)) ∧
    0 < 1000000000 ∧
    tier_030.pre_trading_fee_amount 1000000000 = some 1003009028 ∧
    tier_030.trading_fee 1003009028 = some 2507522 ∧ tier_030.owner_trading_fee 1003009028 = some 501504 := sorry

/-- Witness for `gross_up_free_at_full_rate`: a configuration `Fees::validate` accepts (50% and 50%), both fees apply, the combined fee is not below 1, and the gross-up returns, as 0. -/
theorem witness_gross_up_free :
    fees_full.validate = true ∧
    (fees_full.trade_fee_numerator ≠ 0 ∧ fees_full.trade_fee_denominator ≠ 0 ∧
      fees_full.owner_trade_fee_numerator ≠ 0 ∧ fees_full.owner_trade_fee_denominator ≠ 0) ∧
    ¬ fees_full.combined_below_one ∧ 0 < 1000000000 ∧
    fees_full.pre_trading_fee_amount 1000000000 = some 0 := sorry

/-- Witness for `exact_out_result`, `exact_out_funds_curve_input`, `exact_out_keeps_k` and `exact_out_matches_exact_in` (its first part): the 0.30% tier on the USDC/SOL pool, an exact-out of 1 SOL that returns (its curve step returns too), and the quoted input sent as an exact-in, which returns the same fees and at least 1 SOL. -/
theorem witness_exact_out :
    tier_030.validate = true ∧ tier_030.combined_below_one ∧
    (constant_product.swap_to_exact_out 1000000000 usdc_reserve sol_reserve).map curve_fields = some (166694450, 1000000000) ∧
    (SwapCurve.swap_for_exact_out tier_030 1000000000 usdc_reserve sol_reserve).map swap_fields =
      some (1000167196039, 5999000000000, 167196039, 1000000000, 417990, 83598) ∧
    (SwapCurve.swap tier_030 167196039 usdc_reserve sol_reserve).map swap_fields =
      some (1000167196039, 5998999999989, 167196039, 1000000011, 417990, 83598) := sorry

/-- Witness for `exact_out_matches_exact_in` (its second part): a thin pool (1 and 1,000 units) on the 0.30% tier where the exact-out of 999 returns and the exact-in of its quoted input is refused, by the dust guard. -/
theorem witness_exact_out_then_exact_in_refused :
    tier_030.validate = true ∧ tier_030.combined_below_one ∧
    (SwapCurve.swap_for_exact_out tier_030 999 1 1000).map swap_fields = some (1004, 1, 1003, 999, 2, 1) ∧
    SwapCurve.swap tier_030 1003 1 1000 = none := sorry

/-- Witness for `exact_in_keeps_k`, `exact_in_never_drains`, `exact_in_input_bounds` and `exact_in_dust_guard`: an exact-in of 1,000 USDC on the 0.30% tier on the USDC/SOL pool returns. -/
theorem witness_exact_in :
    (SwapCurve.swap tier_030 1000000000 usdc_reserve sol_reserve).map swap_fields =
      some (1001000000000, 5994023958114, 1000000000, 5976041886, 2500000, 500000) := sorry

/-- Witness for `exact_in_fees_exceed_input_refused`: an input of 1 on the 0.30% tier pays a trade fee of 1 and an owner fee of 1, which is more than the input, and the exact-in is refused. -/
theorem witness_exact_in_fees_exceed_input :
    tier_030.trading_fee 1 = some 1 ∧ tier_030.owner_trading_fee 1 = some 1 ∧ 1 < 1 + 1 ∧
    SwapCurve.swap tier_030 1 usdc_reserve sol_reserve = none := sorry

/-- Witness for `lp_owned_splits_vault`: the USDC vault of the pool, with 1.5 USDC of protocol fees in it, has an LP-owned reserve of 1,000,000 USDC. -/
theorem witness_lp_owned :
    Processor.lp_owned (usdc_reserve + usdc_counter) usdc_counter = some usdc_reserve := sorry

/-- Witness for `exact_in_keeps_k_lp_owned`: the vaults and counters of the pool, both LP-owned reserves defined, and the exact-in of 1,000 USDC on them returns. -/
theorem witness_exact_in_lp_owned :
    Processor.lp_owned (usdc_reserve + usdc_counter) usdc_counter = some usdc_reserve ∧
    Processor.lp_owned sol_reserve 0 = some sol_reserve ∧
    (SwapCurve.swap tier_030 1000000000 usdc_reserve sol_reserve).map swap_fields =
      some (1001000000000, 5994023958114, 1000000000, 5976041886, 2500000, 500000) := sorry

/-- Witness for `deposit_rounds_up`, `deposit_value_per_share` and `deposit_then_withdraw_returns_no_more`: a deposit of 10,000,000,000 pool tokens into the pool returns, and the withdrawal of the same pool tokens from the pool after it returns. -/
theorem witness_deposit_then_withdraw :
    (Processor.deposit_all 10000000000 lp_minted (usdc_reserve + usdc_counter) sol_reserve usdc_counter 0).map pair_fields =
      some (4082482903, 24494897418) ∧
    (Processor.withdraw_all 10000000000 (lp_minted + 10000000000) (usdc_reserve + usdc_counter + 4082482903)
      (sol_reserve + 24494897418) usdc_counter 0).map pair_fields = some (4082482902, 24494897417) := sorry

/-- Witness for `deposit_dust_refused`: one pool token of that pool is worth under 1 USDC, and the deposit is refused. -/
theorem witness_deposit_dust :
    Processor.lp_owned (usdc_reserve + usdc_counter) usdc_counter = some usdc_reserve ∧
    Processor.lp_owned sol_reserve 0 = some sol_reserve ∧
    (1 * usdc_reserve < Processor.effective_lp_supply lp_minted ∨ 1 * sol_reserve < Processor.effective_lp_supply lp_minted) ∧
    Processor.deposit_all 1 lp_minted (usdc_reserve + usdc_counter) sol_reserve usdc_counter 0 = none := sorry

/-- Witness for `withdraw_rounds_down` and `withdraw_value_per_share`: a withdrawal of 10,000,000,000 pool tokens, no more than the minted supply, returns. -/
theorem witness_withdraw :
    10000000000 ≤ lp_minted ∧
    (Processor.withdraw_all 10000000000 lp_minted (usdc_reserve + usdc_counter) sol_reserve usdc_counter 0).map pair_fields =
      some (4082482902, 24494897417) := sorry


end RomeDexFees.Proof
