-- TRUSTED. The concrete instances the witness statements of Challenge.lean are written with: one pool of real shape, SOL/USDC at about 160 USDC per
-- SOL (token0 SOL with 9 decimals, token1 USDC with 6, so the raw price is about 0.16, tick -18304 at the tick spacing 64), the 0.30% tier (3,000
-- pips of 1,000,000) and a position over four spacings. The prices are what `get_sqrt_price_at_tick` returns at those ticks, which the witness
-- statements restate and Proofs.lean proves. Nothing here is a claim.
import RomeDexClmm.Spec

namespace RomeDexClmm.Witness
open RomeDexClmm

/-- The current tick of the pool (a multiple of the tick spacing 64). -/
def tick_now : Int := -18304
/-- The tick below it, one spacing down. -/
def tick_down : Int := -18368
/-- The tick above it, one spacing up. -/
def tick_up : Int := -18240
/-- The lower tick of a position, four spacings below the upper one. -/
def tick_lower : Int := -18432
/-- The upper tick of that position. -/
def tick_upper : Int := -18176

/-- The sqrt price at `tick_now`, `tick_down`, `tick_up`, `tick_lower`, `tick_upper` (Q64.64). -/
def price_now : Nat := 7387088203867221566
def price_down : Nat := 7363488481274878057
def price_up : Nat := 7410763562743624169
def price_lower : Nat := 7339964153329392020
def price_upper : Nat := 7434514800315726251
/-- The sqrt price at tick 18304, the mirror of `tick_now`. -/
def price_mirror : Nat := 46064478659236384660

/-- The liquidity of the position. -/
def liquidity : Nat := 10000000000000
/-- The 0.30% tier, in pips of `FEE_DENOM`. -/
def fee_pips : Nat := 3000

/-- The four fields of a swap step, as a tuple a statement can compare. -/
def step_fields (s : SwapStep) : Nat × Nat × Nat × Nat := (s.sqrt_price_next, s.amount_in, s.amount_out, s.fee_amount)

end RomeDexClmm.Witness
