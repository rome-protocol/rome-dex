-- The kernel-checked witnesses of Challenge.lean: each statement is a concrete instance on which the hypotheses of the theorems it names all hold, proven by kernel evaluation of the model.
import RomeDexClmm.ProofBasic
import RomeDexClmm.ProofTick
import RomeDexClmm.ProofAmount
import RomeDexClmm.ProofSwap
import RomeDexClmm.ProofFee
import RomeDexClmm.Instances

set_option exponentiation.threshold 1000

namespace RomeDexClmm.Proof
open RomeDexClmm
open RomeDexClmm.Witness

theorem witness_sqrt_price_at_tick :
    MIN_TICK ≤ tick_now ∧ tick_now ≤ MAX_TICK ∧
    get_sqrt_price_at_tick tick_now = some price_now ∧
    tick_now < tick_up ∧ get_sqrt_price_at_tick tick_up = some price_up ∧
    0 < (18304 : Nat) ∧ get_sqrt_price_at_tick (-((18304 : Nat) : Int)) = some price_now ∧
    get_sqrt_price_at_tick ((18304 : Nat) : Int) = some price_mirror ∧ (0 : Int) ≤ ((18304 : Nat) : Int) := by
  and_intros <;> decide +kernel

theorem witness_tick_at_sqrt_price :
    MIN_SQRT_PRICE ≤ price_now ∧ price_now ≤ MAX_SQRT_PRICE ∧
    get_sqrt_price_at_tick tick_now = some price_now ∧
    get_tick_at_sqrt_price price_now = some tick_now ∧
    get_sqrt_price_at_tick tick_down = some price_down ∧ price_down ≤ price_now := by
  and_intros
  · decide +kernel
  · decide +kernel
  · decide +kernel
  · exact tick_at_sqrt_price_round_trip (by decide +kernel : get_sqrt_price_at_tick tick_now = some price_now)
  · decide +kernel
  · decide +kernel

theorem witness_sqrt_ratio_index :
    (0 : Nat) < 19 ∧ (0 : Nat) < 20 ∧ (19 : Nat) < 20 ∧
    sqrt_ratio 0 = 18447666387855959850 ∧ sqrt_ratio 1 = 18448588748116922569 := by
  and_intros <;> decide +kernel

theorem witness_out_of_range :
    (MAX_TICK + 1 < MIN_TICK ∨ MAX_TICK < MAX_TICK + 1) ∧ get_sqrt_price_at_tick (MAX_TICK + 1) = none ∧
    (MAX_SQRT_PRICE + 1 < MIN_SQRT_PRICE ∨ MAX_SQRT_PRICE < MAX_SQRT_PRICE + 1) ∧ get_tick_at_sqrt_price (MAX_SQRT_PRICE + 1) = none := by
  and_intros <;> decide +kernel

theorem witness_mul_div :
    (1000000000000 : Nat) ≤ U128_MAX ∧ price_now ≤ U128_MAX ∧ mul_shift_q64 1000000000000 price_now = some 400454853948 ∧
    (1000000000 : Nat) ≤ U128_MAX ∧ (997000 : Nat) ≤ U128_MAX ∧ mul_div_floor 1000000000 997000 1000000 = some 997000000 ∧
    (159876614 : Nat) ≤ U128_MAX ∧ (3000 : Nat) ≤ U128_MAX ∧ (997000 : Nat) ≤ U128_MAX ∧ mul_div_ceil 159876614 3000 997000 = some 481074 ∧
    liquidity * 2 ^ 64 * (price_upper - price_now) + (price_now * price_upper - 1) < 2 ^ 512 ∧
    u512_div_ceil (liquidity * 2 ^ 64 * (price_upper - price_now)) (price_now * price_upper) = some 159299996506 := by
  and_intros <;> decide +kernel

theorem witness_amounts :
    price_lower ≤ U128_MAX ∧ price_now ≤ U128_MAX ∧ price_upper ≤ U128_MAX ∧ liquidity ≤ U128_MAX ∧
    get_amount_0_delta price_now price_upper liquidity true = some 159299996506 ∧
    get_amount_0_delta price_now price_upper liquidity false = some 159299996505 ∧
    get_amount_1_delta price_lower price_now liquidity true = some 25545998985 ∧
    get_amount_1_delta price_lower price_now liquidity false = some 25545998984 ∧
    add_liquidity_delta liquidity (-1000000000000) = some 9000000000000 := by
  and_intros <;> decide +kernel

theorem witness_next_price :
    liquidity ≤ U128_MAX ∧ next_sqrt_price_from_amount_0_in price_now liquidity 1000000000 = some 7386792396180205363 ∧
    (160000000 : Nat) ≤ U128_MAX ∧ next_sqrt_price_from_amount_1_in price_now liquidity 160000000 = some 7387383351772400918 := by
  and_intros <;> decide +kernel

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
        some (7410763562743624169, 12834437765, 79777431769, 38619171)) := by
  and_intros <;> decide +kernel

theorem witness_fee_growth :
    (500000 : Nat) ≤ U128_MAX ∧ fee_growth_delta 500000 liquidity = some 922337203685 ∧
    liquidity ≤ U128_MAX ∧ fees_owed liquidity 5 (2 ^ 128 - 10000000000000000000) = some 5421010862427 := by
  and_intros <;> decide +kernel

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
      fee_growth_inside tick_lower tick_upper tick_upper 1000000000000000000 100000000000000000 300000000000000000 = (200000000000000000 : Nat) % 2 ^ 128) := by
  and_intros <;> decide +kernel

end RomeDexClmm.Proof
