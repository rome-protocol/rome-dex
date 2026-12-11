-- The proofs about the state machine, part twenty-six: the helpers of a step that returns (the products and quotients of the amounts fit).
import RomeDexClmm.ProofSwap

set_option exponentiation.threshold 1000

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem sw_ceil_le_of {n d x : Nat} (hd : 0 < d) (h : n ≤ x * d) : (n + (d - 1)) / d ≤ x :=
  RomeDexClmm.Proof.ceil_least (RomeDexClmm.Proof.ceil_bounds hd).2 h

theorem sw_floor_le_of {n d x : Nat} (h : n ≤ x * d) : n / d ≤ x := by
  apply Nat.div_le_of_le_mul
  rw [Nat.mul_comm] at h
  exact h

theorem sw_mdf_total {a b d : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hd : d ≠ 0) (hq : a * b / d ≤ U128_MAX) :
    mul_div_floor a b d = some (a * b / d) := by
  rw [RomeDexClmm.Proof.mul_div_floor_eq ha hb, if_neg hd, if_pos hq]

theorem sw_mdc_total {a b d : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hd128 : d ≤ U128_MAX) (hd : d ≠ 0)
    (hq : (a * b + (d - 1)) / d ≤ U128_MAX) : mul_div_ceil a b d = some ((a * b + (d - 1)) / d) := by
  rw [RomeDexClmm.Proof.mul_div_ceil_eq ha hb hd128, if_neg hd, if_pos hq]

/-- The amount of token 0 for a move between two prices, rounded as asked, returns a value at most `X` when the exact amount is at most `X` (`X` a `u128`). -/
theorem sw_a0_total {a b l X : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hlo : min a b ≠ 0) (hX : X ≤ U128_MAX) (up : Bool)
    (h : l * 2 ^ 64 * (max a b - min a b) ≤ X * (min a b * max a b)) :
    ∃ x, get_amount_0_delta a b l up = some x ∧ x ≤ X := by
  rw [RomeDexClmm.Proof.amount_0_delta_eq ha hb hl up, if_neg hlo]
  by_cases h0 : l = 0 ∨ a = b
  · rw [if_pos h0]
    exact ⟨0, rfl, Nat.zero_le _⟩
  · rw [if_neg h0]
    have hD : 0 < min a b * max a b := RomeDexClmm.Proof.min_max_pos hlo
    have hq : div_round up (l * 2 ^ 64 * (max a b - min a b)) (min a b * max a b) ≤ X := by
      cases up
      · rw [RomeDexClmm.Proof.div_round_false]
        exact sw_floor_le_of h
      · rw [RomeDexClmm.Proof.div_round_true]
        exact sw_ceil_le_of hD h
    exact ⟨_, RomeDexClmm.Proof.u128_try_from_some (Nat.le_trans hq hX), hq⟩

/-- The same for token 1. -/
theorem sw_a1_total {a b l X : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX) (hX : X ≤ U128_MAX) (up : Bool)
    (h : l * (max a b - min a b) ≤ X * 2 ^ 64) :
    ∃ x, get_amount_1_delta a b l up = some x ∧ x ≤ X := by
  rw [RomeDexClmm.Proof.amount_1_delta_eq ha hb hl up]
  by_cases h0 : l = 0 ∨ a = b
  · rw [if_pos h0]
    exact ⟨0, rfl, Nat.zero_le _⟩
  · rw [if_neg h0]
    have hD : 0 < 2 ^ 64 := Nat.two_pow_pos 64
    have hq : div_round up (l * (max a b - min a b)) (2 ^ 64) ≤ X := by
      cases up
      · rw [RomeDexClmm.Proof.div_round_false]
        exact sw_floor_le_of h
      · rw [RomeDexClmm.Proof.div_round_true]
        exact sw_ceil_le_of hD h
    exact ⟨_, RomeDexClmm.Proof.u128_try_from_some (Nat.le_trans hq hX), hq⟩

end RomeDexClmmState.Proof
