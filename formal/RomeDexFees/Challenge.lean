-- TRUSTED. What the proof guarantees: the theorems below, each under the name it has in Proofs.lean, with `sorry` as its proof.
-- This file imports only the spec, so nothing of Proofs.lean is loaded while it is read. `lake comparator` (formal/comparator.json) builds
-- it on its own, then requires each theorem of Proofs.lean to have exactly this statement as a kernel term, to rest on no axiom but propext,
-- Classical.choice and Quot.sound, and to be accepted by Lean's kernel (formal/README.md, "How the statements are checked").
-- Every theorem is about all inputs of the types, under the hypotheses it states itself: the fee theorems of the exact-out and gross-up part take
-- `Fees::validate` (some also the combined-fee precondition), and the swap, LP and vault theorems take no condition on the fees. Most theorems speak about a call
-- that returned a value; `exact_in_zero_input_refused`, `exact_in_fees_exceed_input_refused` and `deposit_dust_refused` are about refusals. A call that overflows
-- u128 returns `none`, and the returned-value theorems do not cover it.
import RomeDexFees.Spec

namespace RomeDexFees.Proof
open RomeDexFees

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
    same two fees, or is refused only because the pool's k is below the new source reserve after both fees (the curve's dust guard): the
    exact-in is never refused for any other reason (a failed checked operation, a zero amount, a drained reserve). -/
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

/-- The curve's dust guard: an exact-in swap that returns had a new source reserve, after both fees, no larger than k. This theorem proves only that bound on a returned swap; the refusals are zero input, fees above the input, zero output, the dust guard and a u128 overflow. -/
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

end RomeDexFees.Proof
