-- The proofs about the state machine, part twenty-six: the next price for token 0 in returns.
import RomeDexClmm.ProofSwap
import RomeDexClmmState.ProofSwTot1
import RomeDexClmmState.ProofSwTot2b
import RomeDexClmmState.ProofSwTot2c

set_option exponentiation.threshold 1000

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- The next price for token 0 in returns, is not above the price, and is the rounded-up quotient. -/
theorem sw_next0_total {p l a : Nat} (hl : l ≤ U128_MAX) (hl0 : l ≠ 0) (hp : p ≤ U128_MAX) (ha : a ≤ U128_MAX) :
    ∃ n, next_sqrt_price_from_amount_0_in p l a = some n ∧ n ≤ p ∧ l * 2 ^ 64 * p ≤ n * (l * 2 ^ 64 + a * p) := by
  by_cases ha0 : a = 0
  · subst ha0
    refine ⟨p, ?_, Nat.le_refl _, ?_⟩
    · unfold next_sqrt_price_from_amount_0_in
      simp
    · have e : l * 2 ^ 64 * p = p * (l * 2 ^ 64 + 0 * p) := by grind
      exact Nat.le_of_eq e
  · obtain ⟨hsh, hap, hden, hnum, hsum⟩ := sw_next0_bounds hl hp ha
    have hD0 : 0 < l * 2 ^ 64 + a * p :=
      Nat.lt_of_lt_of_le (Nat.mul_pos (Nat.pos_of_ne_zero hl0) (Nat.two_pow_pos 64)) (Nat.le_add_right _ _)
    have hle : l * 2 ^ 64 * p ≤ p * (l * 2 ^ 64 + a * p) := by
      calc l * 2 ^ 64 * p = p * (l * 2 ^ 64) := Nat.mul_comm _ _
        _ ≤ p * (l * 2 ^ 64 + a * p) := Nat.mul_le_mul_left _ (Nat.le_add_right _ _)
    have hq : (l * 2 ^ 64 * p + (l * 2 ^ 64 + a * p - 1)) / (l * 2 ^ 64 + a * p) ≤ p :=
      sw_ceil_le_of hD0 hle
    have hdiv : u512_div_ceil (l * 2 ^ 64 * p) (l * 2 ^ 64 + a * p) =
        some ((l * 2 ^ 64 * p + (l * 2 ^ 64 + a * p - 1)) / (l * 2 ^ 64 + a * p)) := by
      rw [RomeDexClmm.Proof.u512_div_ceil_eq hsum, if_neg (Nat.pos_iff_ne_zero.mp hD0), if_pos (Nat.le_trans hq hp)]
    exact ⟨_, sw_next0_run hl0 ha0 hsh hap hden hnum hdiv, hq, (RomeDexClmm.Proof.ceil_bounds hD0 (a := l * 2 ^ 64 * p)).1⟩

end RomeDexClmmState.Proof
