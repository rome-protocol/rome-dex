-- TRUSTED. The model of the concentrated-liquidity pool's pure math: it mirrors clmm/src/curve/mod.rs, clmm/src/curve/tick_math.rs,
-- clmm/src/curve/liquidity_math.rs, clmm/src/curve/swap_math.rs and clmm/src/curve/fee_math.rs, one Lean function for each Rust function,
-- with the same names, the same rounding and the same order of operations. A step the Rust cannot take (a checked operation that fails, a
-- division by zero, a value that does not fit a `u128`, an overflow or an underflow of the 256-bit and 512-bit integers, which panics in the
-- `uint` crate) makes the Lean function return `none`; so does every `Err` of the Rust. Nothing is imported: Lean's own library is all it needs.
-- It is held to the Rust by formal/RomeDexClmm/SOURCE (the hash of each modelled file) and by the vectors Vectors.lean writes, which a test in
-- clmm/ replays against the real functions.
--
-- The last section is not Rust. It holds the mathematical definitions the statements in Challenge.lean are written with: the rounding direction
-- of a division, a bound on how far below its exact value a constant of the table is, and the product and the count of the constants a tick multiplies
-- by. The exact value a rounded amount is compared with is spelled out in the statements themselves.
namespace RomeDexClmm

/-- `u128::MAX`. -/
def U128_MAX : Nat := 2 ^ 128 - 1

-- TRUSTED HAND MODEL 1 of 3: the 256-bit and 512-bit unsigned integers (`spl_math::uint::U256`, and `U512` of `construct_uint!` in mod.rs), as exact
-- naturals below 2^256 and 2^512. Their `+`, `-` and `*` panic when the result does not fit; here the call returns `none`. `<<` drops the bits that
-- do not fit and never panics. `>>` and `/` are exact (a division by zero panics: the Rust checks the divisor first, or the model returns `none`).
-- The proofs show that none of these overflows is reachable (see `amount_0_delta_eq` and the other `_eq` theorems), so what is trusted is only that
-- the integer type does what its name says.
def u256_mul (a b : Nat) : Option Nat := if a * b < 2 ^ 256 then some (a * b) else none
def u256_add (a b : Nat) : Option Nat := if a + b < 2 ^ 256 then some (a + b) else none
def u256_sub (a b : Nat) : Option Nat := if b ≤ a then some (a - b) else none
def u512_mul (a b : Nat) : Option Nat := if a * b < 2 ^ 512 then some (a * b) else none
def u512_add (a b : Nat) : Option Nat := if a + b < 2 ^ 512 then some (a + b) else none
def u512_sub (a b : Nat) : Option Nat := if b ≤ a then some (a - b) else none
/-- `U512 << n`: the bits above 2^512 are dropped. -/
def u512_shl (a n : Nat) : Nat := (a * 2 ^ n) % 2 ^ 512

-- TRUSTED HAND MODEL 2 of 3: `u128::try_from(U256)` and `u128::try_from(U512)` (and `low_u128` after the range check): the value if it fits.
def u128_try_from (v : Nat) : Option Nat := if v ≤ U128_MAX then some v else none

-- TRUSTED HAND MODEL 3 of 3: `a.checked_add(b)` and `a.checked_sub(b)` on `u128`, and `wrapping_sub` on `u128` (for `a` and `b` below 2^128).
def checked_add (a b : Nat) : Option Nat := if a + b ≤ U128_MAX then some (a + b) else none
def checked_sub (a b : Nat) : Option Nat := if b ≤ a then some (a - b) else none
def wrapping_sub (a b : Nat) : Nat := (a + (2 ^ 128 - b)) % 2 ^ 128

/-! mod.rs -/

/-- `u512_div_floor`. -/
def u512_div_floor (num denom : Nat) : Option Nat :=
  if denom = 0 then none
  else
    let q := num / denom
    if q > U128_MAX then none else some q

/-- `u512_div_ceil`. -/
def u512_div_ceil (num denom : Nat) : Option Nat :=
  if denom = 0 then none
  else
    match u512_sub denom 1 with
    | none => none
    | some d1 =>
      match u512_add num d1 with
      | none => none
      | some s =>
        let q := s / denom
        if q > U128_MAX then none else some q

/-- `Q64_RESOLUTION`, `Q64`, `FEE_DENOM`. -/
def Q64_RESOLUTION : Nat := 64
def Q64 : Nat := 2 ^ 64
def FEE_DENOM : Nat := 1000000

/-- `mul_shift_q64`: `floor(a * b / 2^64)` through a 256-bit product. -/
def mul_shift_q64 (a b : Nat) : Option Nat :=
  match u256_mul a b with
  | none => none
  | some p => u128_try_from (p / 2 ^ Q64_RESOLUTION)

/-- `mul_div_floor`: `floor(a * b / denom)` through a 256-bit product. -/
def mul_div_floor (a b denom : Nat) : Option Nat :=
  if denom = 0 then none
  else
    match u256_mul a b with
    | none => none
    | some p => u128_try_from (p / denom)

/-- `mul_div_ceil`: `ceil(a * b / denom)` through a 256-bit product. -/
def mul_div_ceil (a b denom : Nat) : Option Nat :=
  if denom = 0 then none
  else
    match u256_mul a b with
    | none => none
    | some num =>
      match u256_sub denom 1 with
      | none => none
      | some d1 =>
        match u256_add num d1 with
        | none => none
        | some s => u128_try_from (s / denom)

/-! tick_math.rs -/

def MIN_TICK : Int := -443636
def MAX_TICK : Int := 443636
def MIN_SQRT_PRICE : Nat := 4295048016
def MAX_SQRT_PRICE : Nat := 79226673515399013880257568879

/-- `SQRT_RATIOS`, in the order of the Rust array. -/
def SQRT_RATIOS : List Nat :=
  [ 18447666387855959850,
    18448588748116922569,
    18450433606991734259,
    18454123878217468671,
    18461506635090006683,
    18476281010653910107,
    18505865242158249966,
    18565175891880433370,
    18684368066214940275,
    18925053041275764047,
    19415764168677885645,
    20435687552633174797,
    22639080592224297029,
    27784196929998385068,
    41848122137994941923,
    94936283578220170147,
    488590176327620415397,
    12941056668319120408908,
    9078618265828695359366874,
    4468068147272989105925714484762 ]

/-- `SQRT_RATIOS[i]`. -/
def sqrt_ratio (i : Nat) : Nat := SQRT_RATIOS.getD i 0

/-- `mul_shift` of tick_math.rs. -/
def mul_shift (acc ratio : Nat) : Option Nat :=
  match u256_mul acc ratio with
  | none => none
  | some p => u128_try_from (p / 2 ^ 64)

/-- The loop `while bit < 20 { if (abs >> bit) & 1 == 1 { r = mul_shift(r, SQRT_RATIOS[bit])?; } bit += 1; }`: `fuel` iterations remain. -/
def tick_loop (abs : Nat) : Nat → Nat → Nat → Option Nat
  | 0, _, r => some r
  | fuel + 1, bit, r =>
    if (abs >>> bit) % 2 = 1 then
      match mul_shift r (sqrt_ratio bit) with
      | none => none
      | some r' => tick_loop abs fuel (bit + 1) r'
    else tick_loop abs fuel (bit + 1) r

/-- `get_sqrt_price_at_tick`. -/
def get_sqrt_price_at_tick (tick : Int) : Option Nat :=
  if ¬ (MIN_TICK ≤ tick ∧ tick ≤ MAX_TICK) then none
  else
    match tick_loop tick.natAbs 20 0 Q64 with
    | none => none
    | some r =>
      if tick < 0 then
        -- `(U256::from(1u8) << 128) / U256::from(r)`: a zero `r` would panic.
        if r = 0 then none else u128_try_from (2 ^ 128 / r)
      else some r

/-- The binary search of `get_tick_at_sqrt_price`: `while lo < hi { mid = lo + (hi - lo + 1) / 2; ... }`, then `lo`. -/
def tick_search (sqrt_price : Nat) (lo hi : Int) : Option Int :=
  if _h : lo < hi then
    match get_sqrt_price_at_tick (lo + (hi - lo + 1) / 2) with
    | none => none
    | some v =>
      if v ≤ sqrt_price then tick_search sqrt_price (lo + (hi - lo + 1) / 2) hi
      else tick_search sqrt_price lo (lo + (hi - lo + 1) / 2 - 1)
  else some lo
termination_by (hi - lo).toNat
decreasing_by all_goals omega

/-- `get_tick_at_sqrt_price`. -/
def get_tick_at_sqrt_price (sqrt_price : Nat) : Option Int :=
  if ¬ (MIN_SQRT_PRICE ≤ sqrt_price ∧ sqrt_price ≤ MAX_SQRT_PRICE) then none
  else tick_search sqrt_price MIN_TICK MAX_TICK

/-! liquidity_math.rs -/

/-- `get_amount_0_delta`: `L * 2^64 * (hi - lo) / (lo * hi)`, the bounds in either order. -/
def get_amount_0_delta (sqrt_a sqrt_b liquidity : Nat) (round_up : Bool) : Option Nat :=
  let lo := if sqrt_a ≤ sqrt_b then sqrt_a else sqrt_b
  let hi := if sqrt_a ≤ sqrt_b then sqrt_b else sqrt_a
  if lo = 0 then none
  else if liquidity = 0 ∨ hi = lo then some 0
  else
    match u512_mul (u512_shl liquidity 64) (hi - lo) with
    | none => none
    | some num =>
      match u512_mul lo hi with
      | none => none
      | some denom => if round_up then u512_div_ceil num denom else u512_div_floor num denom

/-- `get_amount_1_delta`: `L * (hi - lo) / 2^64`, the bounds in either order. -/
def get_amount_1_delta (sqrt_a sqrt_b liquidity : Nat) (round_up : Bool) : Option Nat :=
  let lo := if sqrt_a ≤ sqrt_b then sqrt_a else sqrt_b
  let hi := if sqrt_a ≤ sqrt_b then sqrt_b else sqrt_a
  if liquidity = 0 ∨ hi = lo then some 0
  else if round_up then
    match u512_mul liquidity (hi - lo) with
    | none => none
    | some num => u512_div_ceil num Q64
  else mul_shift_q64 liquidity (hi - lo)

/-- `add_liquidity_delta`: `liquidity + delta`, checked. `delta` is an `i128`. -/
def add_liquidity_delta (liquidity : Nat) (delta : Int) : Option Nat :=
  if delta ≥ 0 then checked_add liquidity delta.toNat
  else checked_sub liquidity delta.natAbs

/-! swap_math.rs -/

/-- `next_sqrt_price_from_amount_0_in`. -/
def next_sqrt_price_from_amount_0_in (sqrt_price liquidity amount : Nat) : Option Nat :=
  if amount = 0 then some sqrt_price
  else if liquidity = 0 then none
  else do
    let numerator1 := u512_shl liquidity 64
    let ap ← u512_mul amount sqrt_price
    let denom ← u512_add numerator1 ap
    let num ← u512_mul numerator1 sqrt_price
    u512_div_ceil num denom

/-- `next_sqrt_price_from_amount_1_in`. -/
def next_sqrt_price_from_amount_1_in (sqrt_price liquidity amount : Nat) : Option Nat :=
  if amount = 0 then some sqrt_price
  else if liquidity = 0 then none
  else do
    let quotient ← mul_div_floor amount (2 ^ 64) liquidity
    checked_add sqrt_price quotient

/-- `SwapStep`. -/
structure SwapStep where
  sqrt_price_next : Nat
  amount_in : Nat
  amount_out : Nat
  fee_amount : Nat

/-- `compute_swap_step`. `fee_pips` is a `u32`. -/
def compute_swap_step (sqrt_current sqrt_target liquidity amount_remaining fee_pips : Nat) : Option SwapStep :=
  let zero_for_one := sqrt_current ≥ sqrt_target
  let fee := fee_pips
  if fee ≥ FEE_DENOM then none
  else do
    let amount_less_fee ← mul_div_floor amount_remaining (FEE_DENOM - fee) FEE_DENOM
    let amount_in_to_target ←
      (if zero_for_one then get_amount_0_delta sqrt_target sqrt_current liquidity true
       else get_amount_1_delta sqrt_current sqrt_target liquidity true)
    let reached_target := amount_less_fee ≥ amount_in_to_target
    let sqrt_price_next ←
      (if reached_target then some sqrt_target
       else if zero_for_one then next_sqrt_price_from_amount_0_in sqrt_current liquidity amount_less_fee
       else next_sqrt_price_from_amount_1_in sqrt_current liquidity amount_less_fee)
    let amounts ←
      (if zero_for_one then do
         let ain ← (if reached_target then some amount_in_to_target
                    else get_amount_0_delta sqrt_price_next sqrt_current liquidity true)
         let aout ← get_amount_1_delta sqrt_price_next sqrt_current liquidity false
         pure (ain, aout)
       else do
         let ain ← (if reached_target then some amount_in_to_target
                    else get_amount_1_delta sqrt_current sqrt_price_next liquidity true)
         let aout ← get_amount_0_delta sqrt_current sqrt_price_next liquidity false
         pure (ain, aout))
    let fee_amount ←
      (if !reached_target then checked_sub amount_remaining amounts.1
       else mul_div_ceil amounts.1 fee (FEE_DENOM - fee))
    pure ⟨sqrt_price_next, amounts.1, amounts.2, fee_amount⟩

/-! fee_math.rs -/

/-- `fee_growth_delta`. -/
def fee_growth_delta (fee_amount liquidity : Nat) : Option Nat :=
  if liquidity = 0 then none
  else mul_div_floor fee_amount (2 ^ 64) liquidity

/-- `fee_growth_inside`: `global - below - above`, wrapping. -/
def fee_growth_inside (tick_lower tick_upper tick_current : Int)
    (fee_growth_global lower_fee_growth_outside upper_fee_growth_outside : Nat) : Nat :=
  let below := if tick_current ≥ tick_lower then lower_fee_growth_outside
    else wrapping_sub fee_growth_global lower_fee_growth_outside
  let above := if tick_current < tick_upper then upper_fee_growth_outside
    else wrapping_sub fee_growth_global upper_fee_growth_outside
  wrapping_sub (wrapping_sub fee_growth_global below) above

/-- `fees_owed`. -/
def fees_owed (liquidity fee_growth_inside_now fee_growth_inside_last : Nat) : Option Nat :=
  mul_div_floor liquidity (wrapping_sub fee_growth_inside_now fee_growth_inside_last) (2 ^ 64)

/-! Not Rust: the definitions the statements of Challenge.lean are written with. -/

/-- A bound on how far below its exact value constant `i` of the table is, in whole units (`c_i <= x_i < c_i + ratio_gap i`, with `x_i` the exact value): the gap starts at 1
    for the first constant (`sqrt(1.0001) * 2^64` rounded down) and follows the squaring that makes the table, with the quotient rounded up. -/
def ratio_gap : Nat → Nat
  | 0 => 1
  | i + 1 => ((sqrt_ratio i + ratio_gap i) ^ 2 + (2 ^ 64 - 1)) / 2 ^ 64 - sqrt_ratio (i + 1)

/-- The quotient of `n` by `d`, rounded up or down: the value a rounding direction of the Rust computes before the `u128` check. -/
def div_round (up : Bool) (n d : Nat) : Nat := if up then (n + (d - 1)) / d else n / d

/-- `Q64` times the table constants of the set bits of `abs` (bits below `bit` are skipped, `fuel` bits are read): the numerator the loop of `get_sqrt_price_at_tick`
    divides by 2^64 once for each set bit. -/
def ratio_product_from (abs : Nat) : Nat → Nat → Nat → Nat
  | 0, _, p => p
  | fuel + 1, bit, p =>
    if (abs >>> bit) % 2 = 1 then ratio_product_from abs fuel (bit + 1) (p * sqrt_ratio bit)
    else ratio_product_from abs fuel (bit + 1) p

/-- The same loop, counting the set bits (the multiplications the loop makes). -/
def set_bit_count_from (abs : Nat) : Nat → Nat → Nat → Nat
  | 0, _, n => n
  | fuel + 1, bit, n =>
    if (abs >>> bit) % 2 = 1 then set_bit_count_from abs fuel (bit + 1) (n + 1)
    else set_bit_count_from abs fuel (bit + 1) n

/-- `Q64` times the product of the table constants of the set bits of `abs` (20 bits). -/
def ratio_product (abs : Nat) : Nat := ratio_product_from abs 20 0 Q64

/-- The number of set bits of `abs` among the 20 the loop reads. -/
def set_bit_count (abs : Nat) : Nat := set_bit_count_from abs 20 0 0

end RomeDexClmm
