-- TRUSTED. The concrete instances the witness statements of Challenge.lean are written with: the curated fee tiers of the program
-- (program/src/constraints.rs, `CURATED_FEE_TIERS`) and one pool of real size, so a witness shows a theorem's hypotheses holding together on values
-- the program sees, not on a toy. Nothing here is a claim: a witness statement says what holds on them and Proofs.lean proves it.
import RomeDexFees.Spec

namespace RomeDexFees.Witness
open RomeDexFees

/-- The 0.05% tier: all of it to the LPs. -/
def tier_005 : Fees := ⟨5, 10000, 0, 10000, 0, 0, 0, 0⟩
/-- The 0.30% tier: 0.25% to the LPs and 0.05% to the protocol. -/
def tier_030 : Fees := ⟨25, 10000, 5, 10000, 0, 0, 0, 0⟩
/-- The 1.00% tier: all of it to the LPs. -/
def tier_100 : Fees := ⟨100, 10000, 0, 10000, 0, 0, 0, 0⟩
/-- A configuration `Fees::validate` accepts and no curated tier is: trade 50% and owner 50%, a combined fee of exactly 100%. -/
def fees_full : Fees := ⟨1, 2, 1, 2, 0, 0, 0, 0⟩

/-- A USDC/SOL pool: 1,000,000 USDC (6 decimals) in the source vault, net of the protocol-fee counter. -/
def usdc_reserve : Nat := 1000000000000
/-- The same pool's SOL: 6,000 SOL (9 decimals), a price of about 166.7 USDC per SOL. -/
def sol_reserve : Nat := 6000000000000
/-- 1.5 USDC of protocol fees accrued in the USDC vault. -/
def usdc_counter : Nat := 1500000
/-- LP tokens minted for that pool. -/
def lp_minted : Nat := 2449489742783

/-- The six fields of a swap result, as a tuple a statement can compare. -/
def swap_fields (r : SwapResult) : Nat × Nat × Nat × Nat × Nat × Nat :=
  (r.new_swap_source_amount, r.new_swap_destination_amount, r.source_amount_swapped, r.destination_amount_swapped, r.trade_fee, r.owner_fee)

/-- The two fields of a curve result. -/
def curve_fields (r : SwapWithoutFeesResult) : Nat × Nat := (r.source_amount_swapped, r.destination_amount_swapped)

/-- The two fields of an LP mint or burn result. -/
def pair_fields (r : TradingTokenResult) : Nat × Nat := (r.token_a_amount, r.token_b_amount)

end RomeDexFees.Witness
