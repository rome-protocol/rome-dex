-- TRUSTED. What the proofs of the concentrated-liquidity pool's math guarantee: the theorems below, each under the name it has in the proof files, with `sorry` as
-- its proof. This file imports only the spec, so nothing of the proofs is loaded while it is read. `lake comparator` (formal/comparator-clmm.json) builds it on
-- its own, then requires each theorem of Proofs.lean to have exactly this statement as a kernel term, to rest on no axiom but propext, Classical.choice and
-- Quot.sound, and to be accepted by Lean's kernel (formal/README.md, "How the statements are checked").
-- The `witness_*` theorems at the end are not about all inputs: each is a concrete instance (a SOL/USDC pool at about 160 USDC per SOL, the 0.30% tier, a
-- position over four tick spacings, from RomeDexClmm/Instances.lean) on which every hypothesis of the theorems it names holds together, and on which
-- each call that a theorem calls "returned" does return, with the value stated. A theorem with no hypothesis needs none.
-- Every theorem is about all inputs of the types, under the hypotheses it states itself (a `u128` argument is `<= U128_MAX`). A theorem about a call speaks about
-- a call that returned a value, except the ones that state exactly when a call fails (`*_eq`, `*_total`, `*_out_of_range`): a call fails only where the Rust returns
-- an error or panics, and those theorems say which inputs those are.
import RomeDexClmm.Spec
import RomeDexClmm.Instances

namespace RomeDexClmm.Proof
open RomeDexClmm
open RomeDexClmm.Witness

-- tick_math.rs: C1 (tick to price), C2 (price to tick), C3 (the constants)
/-- C1. Every tick of the band [MIN_TICK, MAX_TICK] has a sqrt price: the call never fails (no overflow, no division by zero) on any tick of the band. -/
theorem sqrt_price_total {t : Int} (h1 : MIN_TICK ≤ t) (h2 : t ≤ MAX_TICK) : ∃ v, get_sqrt_price_at_tick t = some v := sorry
/-- A tick outside the band is refused. -/
theorem sqrt_price_out_of_range {t : Int} (h : t < MIN_TICK ∨ MAX_TICK < t) : get_sqrt_price_at_tick t = none := sorry
/-- C1. The lowest tick maps to exactly MIN_SQRT_PRICE. -/
theorem sqrt_price_at_min_tick : get_sqrt_price_at_tick MIN_TICK = some MIN_SQRT_PRICE := sorry
/-- C1. The highest tick maps to exactly MAX_SQRT_PRICE. -/
theorem sqrt_price_at_max_tick : get_sqrt_price_at_tick MAX_TICK = some MAX_SQRT_PRICE := sorry
/-- Tick 0 maps to exactly 1.0 in Q64.64 (2^64). -/
theorem sqrt_price_at_zero_tick : get_sqrt_price_at_tick 0 = some Q64 := sorry
/-- C1. The sqrt price is strictly increasing in the tick over the whole band, zero included: for any two ticks `t1 < t2`, the price at `t1` is below the price at `t2`. -/
theorem sqrt_price_strictly_increasing {t1 t2 : Int} {v1 v2 : Nat} (h1 : get_sqrt_price_at_tick t1 = some v1)
    (h2 : get_sqrt_price_at_tick t2 = some v2) (h : t1 < t2) : v1 < v2 := sorry
/-- A price the call returned for a tick is between MIN_SQRT_PRICE and MAX_SQRT_PRICE. -/
theorem sqrt_price_in_band {t : Int} {v : Nat} (h : get_sqrt_price_at_tick t = some v) :
    MIN_SQRT_PRICE ≤ v ∧ v ≤ MAX_SQRT_PRICE := sorry
/-- C1. The price at a negative tick `-n` is `floor(2^128 / price(n))`, the inverse the Rust takes; with the strict increase above, the inverse keeps the order across zero. -/
theorem sqrt_price_negative_inverse {n : Nat} {v r : Nat} (hn : 0 < n) (hv : get_sqrt_price_at_tick (-(n : Int)) = some v)
    (hr : get_sqrt_price_at_tick (n : Int) = some r) : v = 2 ^ 128 / r := sorry
/-- C2. Every price in [MIN_SQRT_PRICE, MAX_SQRT_PRICE] has a tick: the binary search never fails. -/
theorem tick_at_sqrt_price_total {p : Nat} (h1 : MIN_SQRT_PRICE ≤ p) (h2 : p ≤ MAX_SQRT_PRICE) :
    ∃ t, get_tick_at_sqrt_price p = some t := sorry
/-- A price outside [MIN_SQRT_PRICE, MAX_SQRT_PRICE] is refused. -/
theorem tick_at_sqrt_price_out_of_range {p : Nat} (h : p < MIN_SQRT_PRICE ∨ MAX_SQRT_PRICE < p) : get_tick_at_sqrt_price p = none := sorry
/-- C2. The tick `t` found for a price `p` satisfies `sqrt(t) <= p < sqrt(t+1)`, for a price the search returned a tick for (the search returns for every `p` in range, by `tick_at_sqrt_price_total`). At the top tick there is no `t+1` in the band, and `p` is then exactly MAX_SQRT_PRICE. -/
theorem tick_at_sqrt_price_bounds {p : Nat} {t : Int} (h : get_tick_at_sqrt_price p = some t) :
    MIN_TICK ≤ t ∧ t ≤ MAX_TICK ∧ (∃ v, get_sqrt_price_at_tick t = some v ∧ v ≤ p) ∧
    (t < MAX_TICK → ∃ w, get_sqrt_price_at_tick (t + 1) = some w ∧ p < w) ∧ (t = MAX_TICK → p = MAX_SQRT_PRICE) := sorry
/-- C2. It is the largest such tick: no tick whose price is at or below `p` is greater than `t`. -/
theorem tick_at_sqrt_price_largest {p : Nat} {t : Int} (h : get_tick_at_sqrt_price p = some t) {t' : Int} {v' : Nat}
    (hv : get_sqrt_price_at_tick t' = some v') (hle : v' ≤ p) : t' ≤ t := sorry
/-- C2. The tick found for the price of a tick is that tick. -/
theorem tick_at_sqrt_price_round_trip {t : Int} {v : Nat} (hv : get_sqrt_price_at_tick t = some v) :
    get_tick_at_sqrt_price v = some t := sorry
/-- C3. The 20 constants of the table: each is the one before it squared, divided by 2^64 and rounded down (so the table is a chain of rounded-down squarings, not a table of correctly rounded values). -/
theorem sqrt_ratio_chain : ∀ i, i < 19 → sqrt_ratio (i + 1) = sqrt_ratio i * sqrt_ratio i / 2 ^ 64 := sorry
/-- C3. The first constant is `sqrt(1.0001) * 2^64` rounded down, exactly: `c^2 * 10000 <= 10001 * 2^128 < (c + 1)^2 * 10000`. -/
theorem sqrt_ratio_zero_exact :
    sqrt_ratio 0 ^ 2 * 10000 ≤ 10001 * 2 ^ 128 ∧ 10001 * 2 ^ 128 < (sqrt_ratio 0 + 1) ^ 2 * 10000 := sorry
/-- C3. No constant of the table is above its exact value `x_i`, where `x_0 = sqrt(1.0001) * 2^64` and `x_i = 1.0001^(2^(i-1)) * 2^64`: in squared form, `c_i^2 * 10000^(2^i) <= 10001^(2^i) * 2^128`. -/
theorem sqrt_ratio_sq_below : ∀ i, i < 20 → sqrt_ratio i ^ 2 * 10000 ^ (2 ^ i) ≤ 10001 ^ (2 ^ i) * 2 ^ 128 := sorry
/-- C3. Nor is a constant far below it: the exact value is under the constant plus a gap (`ratio_gap` of the spec, 1 for the first constant and following the squaring), `10001^(2^i) * 2^128 < (c_i + gap_i)^2 * 10000^(2^i)`. -/
theorem sqrt_ratio_sq_above : ∀ i, i < 20 →
    10001 ^ (2 ^ i) * 2 ^ 128 < (sqrt_ratio i + ratio_gap i) ^ 2 * 10000 ^ (2 ^ i) := sorry
/-- C3. The gap is small: at most `c_i / 2^(63-i) + 1`, a relative error of at most about `2^(i-63)` that doubles with each squaring (about 5.7e-14 for the last constant; the measured distance is 3.4e-14). -/
theorem ratio_gap_le : ∀ i, i < 20 → ratio_gap i ≤ (sqrt_ratio i >>> (63 - i)) + 1 := sorry
/-- C3. The price the loop computes at a tick of 0 or more is never above the exact value: `price^2 * 10000^t <= 10001^t * 2^128`. -/
theorem sqrt_price_below_exact {t : Int} {v : Nat} (h0 : 0 ≤ t) (hv : get_sqrt_price_at_tick t = some v) :
    v ^ 2 * 10000 ^ t.toNat ≤ 10001 ^ t.toNat * 2 ^ 128 := sorry
/-- C3. The accumulated error of the loop. Let `P` be `Q64` times the product of the table constants of the set bits of the tick and `k` the number of set bits. The loop divides by 2^64 once per multiplication and rounds down each time, so `price * 2^(64 k) <= P`, and `P * (2^64 - k) <= price * 2^(64 k) * 2^64`: the price is below the exact quotient by at most `k / 2^64` of itself. -/
theorem sqrt_price_loop_error {t : Int} {v : Nat} (h0 : 0 ≤ t) (hv : get_sqrt_price_at_tick t = some v) :
    v * 2 ^ (64 * set_bit_count t.natAbs) ≤ ratio_product t.natAbs ∧
    ratio_product t.natAbs * (2 ^ 64 - set_bit_count t.natAbs) ≤ v * 2 ^ (64 * set_bit_count t.natAbs) * 2 ^ 64 := sorry

-- mod.rs: the multiply-and-divide helpers
/-- `mul_shift_q64` is `floor(a * b / 2^64)` through a 256-bit product that cannot overflow for `u128` arguments; it fails only when the quotient does not fit a `u128`. -/
theorem mul_shift_q64_eq {a b : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) :
    mul_shift_q64 a b = if a * b / 2 ^ 64 ≤ U128_MAX then some (a * b / 2 ^ 64) else none := sorry
/-- `mul_div_floor` is `floor(a * b / d)`; it fails only for `d = 0` or a quotient that does not fit a `u128` (the 256-bit product cannot overflow). -/
theorem mul_div_floor_eq {a b d : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) :
    mul_div_floor a b d = if d = 0 then none else if a * b / d ≤ U128_MAX then some (a * b / d) else none := sorry
/-- `mul_div_ceil` is `ceil(a * b / d)`; it fails only for `d = 0` or a quotient that does not fit a `u128` (neither the 256-bit product nor the added `d - 1` can overflow). -/
theorem mul_div_ceil_eq {a b d : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hd128 : d ≤ U128_MAX) :
    mul_div_ceil a b d = if d = 0 then none else if (a * b + (d - 1)) / d ≤ U128_MAX then some ((a * b + (d - 1)) / d) else none := sorry
/-- `u512_div_floor` is `floor(n / d)`; it fails only for `d = 0` or a quotient that does not fit a `u128`. -/
theorem u512_div_floor_eq {n d : Nat} :
    u512_div_floor n d = if d = 0 then none else if n / d ≤ U128_MAX then some (n / d) else none := sorry
/-- `u512_div_ceil` is `ceil(n / d)` when `n + (d - 1)` fits 512 bits; it fails only for `d = 0` or a quotient that does not fit a `u128`. -/
theorem u512_div_ceil_eq {n d : Nat} (h : n + (d - 1) < 2 ^ 512) :
    u512_div_ceil n d = if d = 0 then none else if (n + (d - 1)) / d ≤ U128_MAX then some ((n + (d - 1)) / d) else none := sorry

-- liquidity_math.rs: C4 (the amount deltas)
/-- C4. `get_amount_0_delta` is exactly the integer arithmetic of `L * 2^64 * (hi - lo) / (lo * hi)` with the asked rounding, and fails only when the lower price is 0 or the quotient does not fit a `u128`. No overflow of the 512-bit integers on the way is reachable: the numerator is below 2^320, the denominator below 2^256, and the added `denominator - 1` of the round-up keeps the sum below 2^512. -/
theorem amount_0_delta_eq {a b l : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX) (up : Bool) :
    get_amount_0_delta a b l up =
      if min a b = 0 then none
      else if l = 0 ∨ a = b then some 0
      else u128_try_from (div_round up (l * 2 ^ 64 * (max a b - min a b)) (min a b * max a b)) := sorry
/-- C4. `get_amount_1_delta` is exactly `L * (hi - lo) / 2^64` with the asked rounding, and fails only when the quotient does not fit a `u128`. No overflow of the 256-bit and 512-bit integers on the way is reachable. -/
theorem amount_1_delta_eq {a b l : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX) (up : Bool) :
    get_amount_1_delta a b l up =
      if l = 0 ∨ a = b then some 0
      else u128_try_from (div_round up (l * (max a b - min a b)) (2 ^ 64)) := sorry
/-- C4. The rounded-down `amount0` is the floor of the exact value: `x * (lo * hi) <= L * 2^64 * (hi - lo) < (x + 1) * (lo * hi)`. -/
theorem amount_0_delta_round_down {a b l x : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (h : get_amount_0_delta a b l false = some x) :
    x * (min a b * max a b) ≤ l * 2 ^ 64 * (max a b - min a b) ∧
    l * 2 ^ 64 * (max a b - min a b) < (x + 1) * (min a b * max a b) := sorry
/-- C4. The rounded-up `amount0` is the ceiling of the exact value: `L * 2^64 * (hi - lo) <= x * (lo * hi) < L * 2^64 * (hi - lo) + lo * hi`. -/
theorem amount_0_delta_round_up {a b l x : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (h : get_amount_0_delta a b l true = some x) :
    l * 2 ^ 64 * (max a b - min a b) ≤ x * (min a b * max a b) ∧
    x * (min a b * max a b) < l * 2 ^ 64 * (max a b - min a b) + min a b * max a b := sorry
/-- C4. Round-down is at most round-up, and round-up exceeds round-down by at most 1. -/
theorem amount_0_delta_gap {a b l u d : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hu : get_amount_0_delta a b l true = some u) (hd : get_amount_0_delta a b l false = some d) : d ≤ u ∧ u ≤ d + 1 := sorry
/-- C4. The rounded-down `amount1` is the floor of the exact value: `x * 2^64 <= L * (hi - lo) < (x + 1) * 2^64`. -/
theorem amount_1_delta_round_down {a b l x : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (h : get_amount_1_delta a b l false = some x) :
    x * 2 ^ 64 ≤ l * (max a b - min a b) ∧ l * (max a b - min a b) < (x + 1) * 2 ^ 64 := sorry
/-- C4. The rounded-up `amount1` is the ceiling of the exact value: `L * (hi - lo) <= x * 2^64 < L * (hi - lo) + 2^64`. -/
theorem amount_1_delta_round_up {a b l x : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (h : get_amount_1_delta a b l true = some x) :
    l * (max a b - min a b) ≤ x * 2 ^ 64 ∧ x * 2 ^ 64 < l * (max a b - min a b) + 2 ^ 64 := sorry
/-- C4. Round-down is at most round-up, and round-up exceeds round-down by at most 1. -/
theorem amount_1_delta_gap {a b l u d : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hu : get_amount_1_delta a b l true = some u) (hd : get_amount_1_delta a b l false = some d) : d ≤ u ∧ u ≤ d + 1 := sorry
/-- `add_liquidity_delta` returns `liquidity + delta` exactly when that sum is between 0 and `u128::MAX`, and fails otherwise. -/
theorem add_liquidity_delta_eq {l : Nat} {delta : Int} (hl : l ≤ U128_MAX) :
    add_liquidity_delta l delta =
      if 0 ≤ (l : Int) + delta ∧ (l : Int) + delta ≤ (U128_MAX : Int) then some ((l : Int) + delta).toNat else none := sorry

-- swap_math.rs: C5 (the swap step)
/-- Token0 in moves the price down or leaves it: the new sqrt price is not above the current one. -/
theorem next_sqrt_price_0_in_not_above {p l a n : Nat} (hl : l ≤ U128_MAX) (h : next_sqrt_price_from_amount_0_in p l a = some n) : n ≤ p := sorry
/-- Token1 in moves the price up or leaves it: the new sqrt price is not below the current one. -/
theorem next_sqrt_price_1_in_not_below {p l a n : Nat} (ha : a ≤ U128_MAX) (h : next_sqrt_price_from_amount_1_in p l a = some n) : p ≤ n := sorry
/-- C5 (i). The input the step takes plus its fee never exceed what it was given: `amount_in + fee <= amount_remaining`, in both directions. -/
theorem swap_step_funds_input {c t l r f : Nat} {s : SwapStep} (hc : c ≤ U128_MAX) (ht : t ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hr : r ≤ U128_MAX) (h : compute_swap_step c t l r f = some s) : s.amount_in + s.fee_amount ≤ r := sorry
/-- C5 (ii). The next sqrt price lies between the current price and the target: the step never overshoots the target (the caller passes the price limit or the next tick as the target), in both directions. -/
theorem swap_step_price_between {c t l r f : Nat} {s : SwapStep} (hc : c ≤ U128_MAX) (ht : t ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hr : r ≤ U128_MAX) (h : compute_swap_step c t l r f = some s) :
    min c t ≤ s.sqrt_price_next ∧ s.sqrt_price_next ≤ max c t := sorry
/-- C5 (iv). The input is at most `amount_less_fee = floor(amount_remaining * (1000000 - fee) / 1000000)`, in both directions and in both branches (in the branch short of the target, it is the recomputed input that is at most the budget). -/
theorem swap_step_input_within_budget {c t l r f : Nat} {s : SwapStep} (hc : c ≤ U128_MAX) (ht : t ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hr : r ≤ U128_MAX) (h : compute_swap_step c t l r f = some s) : s.amount_in ≤ r * (FEE_DENOM - f) / FEE_DENOM := sorry
/-- C5 (iii). Token0 in: the input is at least the exact input for the move from the current to the next price (`L * 2^64 * (c - n) / (n * c)`), and the output at most the exact output (`L * (c - n) / 2^64`): rounding favours the pool. -/
theorem swap_step_rounds_for_pool_token0_in {c t l r f : Nat} {s : SwapStep} (hc : c ≤ U128_MAX) (ht : t ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hr : r ≤ U128_MAX) (hct : t ≤ c) (h : compute_swap_step c t l r f = some s) :
    l * 2 ^ 64 * (c - s.sqrt_price_next) ≤ s.amount_in * (s.sqrt_price_next * c) ∧
    s.amount_out * 2 ^ 64 ≤ l * (c - s.sqrt_price_next) := sorry
/-- C5 (iii). Token1 in: the input is at least the exact input for the move (`L * (n - c) / 2^64`), and the output at most the exact output (`L * 2^64 * (n - c) / (c * n)`): rounding favours the pool. -/
theorem swap_step_rounds_for_pool_token1_in {c t l r f : Nat} {s : SwapStep} (hc : c ≤ U128_MAX) (ht : t ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hr : r ≤ U128_MAX) (hct : ¬ t ≤ c) (h : compute_swap_step c t l r f = some s) :
    l * (s.sqrt_price_next - c) ≤ s.amount_in * 2 ^ 64 ∧
    s.amount_out * (c * s.sqrt_price_next) ≤ l * 2 ^ 64 * (s.sqrt_price_next - c) := sorry
/-- C5. A step that does not end at the target has consumed the whole remaining amount: `amount_in + fee = amount_remaining` (the fee of that branch is the rest of the input). -/
theorem swap_step_spends_all_unless_target {c t l r f : Nat} {s : SwapStep} (hc : c ≤ U128_MAX) (ht : t ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hr : r ≤ U128_MAX) (h : compute_swap_step c t l r f = some s) (hne : s.sqrt_price_next ≠ t) :
    s.amount_in + s.fee_amount = r := sorry

-- fee_math.rs: fee growth
/-- `fee_growth_delta` is `floor(fee * 2^64 / L)`; it fails only for `L = 0` or a quotient that does not fit a `u128`. -/
theorem fee_growth_delta_eq {f l : Nat} (hf : f ≤ U128_MAX) :
    fee_growth_delta f l = if l = 0 then none else if f * 2 ^ 64 / l ≤ U128_MAX then some (f * 2 ^ 64 / l) else none := sorry
/-- The growth rounds down: `d * L <= fee * 2^64 < (d + 1) * L`, so the fees credited to the liquidity never exceed the fee paid. -/
theorem fee_growth_delta_floor {f l d : Nat} (hf : f ≤ U128_MAX) (h : fee_growth_delta f l = some d) :
    l ≠ 0 ∧ d * l ≤ f * 2 ^ 64 ∧ f * 2 ^ 64 < (d + 1) * l := sorry
/-- `fees_owed` rounds down: `x * 2^64 <= L * delta < (x + 1) * 2^64`, with `delta` the growth since the checkpoint, taken modulo 2^128. -/
theorem fees_owed_floor {l now last x : Nat} (hl : l ≤ U128_MAX) (h : fees_owed l now last = some x) :
    x * 2 ^ 64 ≤ l * wrapping_sub now last ∧ l * wrapping_sub now last < (x + 1) * 2 ^ 64 := sorry
/-- `fee_growth_inside` returns a value below 2^128. -/
theorem fee_growth_inside_lt (tl tu tc : Int) (g lo up : Nat) : fee_growth_inside tl tu tc g lo up < 2 ^ 128 := sorry
/-- The pure part of the fee accounting (C7). Given what the outside counters mean (each holds the growth on the far side of its tick while the current tick is on the near side, and the global counter less that growth after a crossing) and that the growth below, above and inside add up to the global counter modulo 2^128, the wrapping arithmetic `global - below - above` returns exactly the growth inside, modulo 2^128, in every position of the current tick. -/
theorem fee_growth_inside_correct {tl tu tc : Int} {g lo up b a i : Nat}
    (hg : g < 2 ^ 128) (hlo : lo < 2 ^ 128) (hup : up < 2 ^ 128)
    (hlo1 : tl ≤ tc → lo % 2 ^ 128 = b % 2 ^ 128) (hlo2 : tc < tl → (lo + b) % 2 ^ 128 = g % 2 ^ 128)
    (hup1 : tc < tu → up % 2 ^ 128 = a % 2 ^ 128) (hup2 : tu ≤ tc → (up + a) % 2 ^ 128 = g % 2 ^ 128)
    (hsum : g % 2 ^ 128 = (b + a + i) % 2 ^ 128) :
    fee_growth_inside tl tu tc g lo up = i % 2 ^ 128 := sorry

-- Witnesses. Each is a closed statement on concrete values: all the hypotheses of the theorems it names, and the value of every call they call returned.

/-- Witness for `sqrt_price_total`, `sqrt_price_in_band`, `sqrt_price_strictly_increasing`, `sqrt_price_negative_inverse`, `sqrt_price_below_exact` and `sqrt_price_loop_error`: the tick of the SOL/USDC pool (-18304), the tick a spacing above it, and the mirror tick 18304, all in the band, with their sqrt prices returned. -/
theorem witness_sqrt_price_at_tick :
    MIN_TICK ≤ tick_now ∧ tick_now ≤ MAX_TICK ∧
    get_sqrt_price_at_tick tick_now = some price_now ∧
    tick_now < tick_up ∧ get_sqrt_price_at_tick tick_up = some price_up ∧
    0 < (18304 : Nat) ∧ get_sqrt_price_at_tick (-((18304 : Nat) : Int)) = some price_now ∧
    get_sqrt_price_at_tick ((18304 : Nat) : Int) = some price_mirror ∧ (0 : Int) ≤ ((18304 : Nat) : Int) := sorry

/-- Witness for `tick_at_sqrt_price_total`, `tick_at_sqrt_price_bounds`, `tick_at_sqrt_price_largest` and `tick_at_sqrt_price_round_trip`: the sqrt price of the pool's tick is in range and is returned for that tick (the hypothesis of the round trip), the search returns that tick, and the tick a spacing below has a price at or below it. -/
theorem witness_tick_at_sqrt_price :
    MIN_SQRT_PRICE ≤ price_now ∧ price_now ≤ MAX_SQRT_PRICE ∧
    get_sqrt_price_at_tick tick_now = some price_now ∧
    get_tick_at_sqrt_price price_now = some tick_now ∧
    get_sqrt_price_at_tick tick_down = some price_down ∧ price_down ≤ price_now := sorry

/-- Witness for `sqrt_ratio_chain`, `sqrt_ratio_sq_below`, `sqrt_ratio_sq_above` and `ratio_gap_le`, whose only hypothesis is an index inside the table: index 0 meets the bounds below 19 and below 20, so does the last index 19 for the bound below 20, and the first two constants are the Rust values. -/
theorem witness_sqrt_ratio_index :
    (0 : Nat) < 19 ∧ (0 : Nat) < 20 ∧ (19 : Nat) < 20 ∧
    sqrt_ratio 0 = 18447666387855959850 ∧ sqrt_ratio 1 = 18448588748116922569 := sorry

/-- Witness for `sqrt_price_out_of_range` and `tick_at_sqrt_price_out_of_range`: one tick above the band and one price above the band are refused. -/
theorem witness_out_of_range :
    (MAX_TICK + 1 < MIN_TICK ∨ MAX_TICK < MAX_TICK + 1) ∧ get_sqrt_price_at_tick (MAX_TICK + 1) = none ∧
    (MAX_SQRT_PRICE + 1 < MIN_SQRT_PRICE ∨ MAX_SQRT_PRICE < MAX_SQRT_PRICE + 1) ∧ get_tick_at_sqrt_price (MAX_SQRT_PRICE + 1) = none := sorry

/-- Witness for `mul_shift_q64_eq`, `mul_div_floor_eq`, `mul_div_ceil_eq` and `u512_div_ceil_eq`: the calls the swap step makes on the pool's values (the pool's price times 10^12 shifted down, the input net of the 0.30% fee, the fee on an input, the amount of token0 over the position's upper half), all returning. -/
theorem witness_mul_div :
    (1000000000000 : Nat) ≤ U128_MAX ∧ price_now ≤ U128_MAX ∧ mul_shift_q64 1000000000000 price_now = some 400454853948 ∧
    (1000000000 : Nat) ≤ U128_MAX ∧ (997000 : Nat) ≤ U128_MAX ∧ mul_div_floor 1000000000 997000 1000000 = some 997000000 ∧
    (159876614 : Nat) ≤ U128_MAX ∧ (3000 : Nat) ≤ U128_MAX ∧ (997000 : Nat) ≤ U128_MAX ∧ mul_div_ceil 159876614 3000 997000 = some 481074 ∧
    liquidity * 2 ^ 64 * (price_upper - price_now) + (price_now * price_upper - 1) < 2 ^ 512 ∧
    u512_div_ceil (liquidity * 2 ^ 64 * (price_upper - price_now)) (price_now * price_upper) = some 159299996506 := sorry

/-- Witness for `amount_0_delta_eq`, `amount_1_delta_eq`, the four rounding theorems and two gap theorems of the amounts, and `add_liquidity_delta_eq`: the position from tick -18432 to -18176 with the pool at -18304, the amount of token0 above the price and of token1 below it, each rounded down and up, all returning, and a liquidity change of -10^12. -/
theorem witness_amounts :
    price_lower ≤ U128_MAX ∧ price_now ≤ U128_MAX ∧ price_upper ≤ U128_MAX ∧ liquidity ≤ U128_MAX ∧
    get_amount_0_delta price_now price_upper liquidity true = some 159299996506 ∧
    get_amount_0_delta price_now price_upper liquidity false = some 159299996505 ∧
    get_amount_1_delta price_lower price_now liquidity true = some 25545998985 ∧
    get_amount_1_delta price_lower price_now liquidity false = some 25545998984 ∧
    add_liquidity_delta liquidity (-1000000000000) = some 9000000000000 := sorry

/-- Witness for `next_sqrt_price_0_in_not_above` and `next_sqrt_price_1_in_not_below`: 1 SOL in, and 160 USDC in, at the pool's price and liquidity, both returning. -/
theorem witness_next_price :
    liquidity ≤ U128_MAX ∧ next_sqrt_price_from_amount_0_in price_now liquidity 1000000000 = some 7386792396180205363 ∧
    (160000000 : Nat) ≤ U128_MAX ∧ next_sqrt_price_from_amount_1_in price_now liquidity 160000000 = some 7387383351772400918 := sorry

/-- Witness for the six swap-step theorems: the 0.30% tier on the pool, in both directions, in both branches. 1 SOL in toward the tick below stops short of it; 160 USDC in toward the tick above stops short of it; 10^12 of either reaches the target. All return. -/
theorem witness_swap_step :
    price_now ≤ U128_MAX ∧ price_down ≤ U128_MAX ∧ price_up ≤ U128_MAX ∧ liquidity ≤ U128_MAX ∧
    (1000000000 : Nat) ≤ U128_MAX ∧ (160000000 : Nat) ≤ U128_MAX ∧ (1000000000000 : Nat) ≤ U128_MAX ∧
    (price_down ≤ price_now ∧
      (compute_swap_step price_now price_down liquidity 1000000000 fee_pips).map step_fields =
        some (7386793283567837150, 997000000, 159876614, 3000000) ∧ (7386793283567837150 : Nat) ≠ price_down) ∧
    (price_down ≤ price_now ∧
      (compute_swap_step price_now price_down liquidity 1000000000000 fee_pips).map step_fields =
        some (7363488481274878057, 80033115644, 12793435252, 240821813)) ∧
    (¬ price_up ≤ price_now ∧
      (compute_swap_step price_now price_up liquidity 160000000 fee_pips).map step_fields =
        some (7387382466328685380, 159520000, 994696791, 480000) ∧ (7387382466328685380 : Nat) ≠ price_up) ∧
    (¬ price_up ≤ price_now ∧
      (compute_swap_step price_now price_up liquidity 1000000000000 fee_pips).map step_fields =
        some (7410763562743624169, 12834437765, 79777431769, 38619171)) := sorry

/-- Witness for `fee_growth_delta_eq`, `fee_growth_delta_floor` and `fees_owed_floor`: a fee of 500,000 over the position's liquidity, and fees owed across a wrap of the growth counter, both returning. -/
theorem witness_fee_growth :
    (500000 : Nat) ≤ U128_MAX ∧ fee_growth_delta 500000 liquidity = some 922337203685 ∧
    liquidity ≤ U128_MAX ∧ fees_owed liquidity 5 (2 ^ 128 - 10000000000000000000) = some 5421010862427 := sorry

/-- Witness for `fee_growth_inside_correct`: the position from tick -18432 to -18176 with the current tick inside it, below it and above it, each with outside counters that mean what the statement says, and the growth inside returned. -/
theorem witness_fee_growth_inside :
    ((1000000000000000000 : Nat) < 2 ^ 128 ∧ (100000000000000000 : Nat) < 2 ^ 128 ∧ (50000000000000000 : Nat) < 2 ^ 128 ∧
      (tick_lower ≤ tick_now → (100000000000000000 : Nat) % 2 ^ 128 = (100000000000000000 : Nat) % 2 ^ 128) ∧ (tick_now < tick_lower → ((100000000000000000 : Nat) + 100000000000000000) % 2 ^ 128 = (1000000000000000000 : Nat) % 2 ^ 128) ∧
      (tick_now < tick_upper → (50000000000000000 : Nat) % 2 ^ 128 = (50000000000000000 : Nat) % 2 ^ 128) ∧ (tick_upper ≤ tick_now → ((50000000000000000 : Nat) + 50000000000000000) % 2 ^ 128 = (1000000000000000000 : Nat) % 2 ^ 128) ∧
      (1000000000000000000 : Nat) % 2 ^ 128 = ((100000000000000000 : Nat) + 50000000000000000 + 850000000000000000) % 2 ^ 128 ∧
      fee_growth_inside tick_lower tick_upper tick_now 1000000000000000000 100000000000000000 50000000000000000 = (850000000000000000 : Nat) % 2 ^ 128) ∧
    ((1000000000000000000 : Nat) < 2 ^ 128 ∧ (300000000000000000 : Nat) < 2 ^ 128 ∧ (100000000000000000 : Nat) < 2 ^ 128 ∧
      (tick_lower ≤ (-18560 : Int) → (300000000000000000 : Nat) % 2 ^ 128 = (700000000000000000 : Nat) % 2 ^ 128) ∧ ((-18560 : Int) < tick_lower → ((300000000000000000 : Nat) + 700000000000000000) % 2 ^ 128 = (1000000000000000000 : Nat) % 2 ^ 128) ∧
      ((-18560 : Int) < tick_upper → (100000000000000000 : Nat) % 2 ^ 128 = (100000000000000000 : Nat) % 2 ^ 128) ∧ (tick_upper ≤ (-18560 : Int) → ((100000000000000000 : Nat) + 100000000000000000) % 2 ^ 128 = (1000000000000000000 : Nat) % 2 ^ 128) ∧
      (1000000000000000000 : Nat) % 2 ^ 128 = ((700000000000000000 : Nat) + 100000000000000000 + 200000000000000000) % 2 ^ 128 ∧
      fee_growth_inside tick_lower tick_upper (-18560 : Int) 1000000000000000000 300000000000000000 100000000000000000 = (200000000000000000 : Nat) % 2 ^ 128) ∧
    ((1000000000000000000 : Nat) < 2 ^ 128 ∧ (100000000000000000 : Nat) < 2 ^ 128 ∧ (300000000000000000 : Nat) < 2 ^ 128 ∧
      (tick_lower ≤ tick_upper → (100000000000000000 : Nat) % 2 ^ 128 = (100000000000000000 : Nat) % 2 ^ 128) ∧ (tick_upper < tick_lower → ((100000000000000000 : Nat) + 100000000000000000) % 2 ^ 128 = (1000000000000000000 : Nat) % 2 ^ 128) ∧
      (tick_upper < tick_upper → (300000000000000000 : Nat) % 2 ^ 128 = (700000000000000000 : Nat) % 2 ^ 128) ∧ (tick_upper ≤ tick_upper → ((300000000000000000 : Nat) + 700000000000000000) % 2 ^ 128 = (1000000000000000000 : Nat) % 2 ^ 128) ∧
      (1000000000000000000 : Nat) % 2 ^ 128 = ((100000000000000000 : Nat) + 700000000000000000 + 200000000000000000) % 2 ^ 128 ∧
      fee_growth_inside tick_lower tick_upper tick_upper 1000000000000000000 100000000000000000 300000000000000000 = (200000000000000000 : Nat) % 2 ^ 128) := sorry

end RomeDexClmm.Proof
