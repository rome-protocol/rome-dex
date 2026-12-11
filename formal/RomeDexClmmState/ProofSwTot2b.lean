-- The proofs about the state machine, part twenty-six: the sizes in the next price for token 0 in.
import RomeDexClmm.ProofSwap

set_option exponentiation.threshold 1000

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- The sizes in the arithmetic of the next price for token 0 in: nothing overflows 512 bits. -/
theorem sw_next0_bounds {p l a : Nat} (hl : l ≤ U128_MAX) (hp : p ≤ U128_MAX) (ha : a ≤ U128_MAX) :
    u512_shl l 64 = l * 2 ^ 64 ∧ a * p < 2 ^ 512 ∧ l * 2 ^ 64 + a * p < 2 ^ 512 ∧ l * 2 ^ 64 * p < 2 ^ 512 ∧
      l * 2 ^ 64 * p + (l * 2 ^ 64 + a * p - 1) < 2 ^ 512 := by
  have hl' : l < 2 ^ 128 := RomeDexClmm.Proof.u128_lt hl
  have hp' : p < 2 ^ 128 := RomeDexClmm.Proof.u128_lt hp
  have ha' : a < 2 ^ 128 := RomeDexClmm.Proof.u128_lt ha
  have h192 : l * 2 ^ 64 < 2 ^ 192 := by
    have := Nat.mul_lt_mul_of_pos_right hl' (show 0 < 2 ^ 64 by decide)
    exact Nat.lt_of_lt_of_le this (by decide)
  have hap : a * p < 2 ^ 256 := by
    have := RomeDexClmm.Proof.mul_lt_pow ha' hp'
    exact Nat.lt_of_lt_of_le this (by decide)
  have hnum : l * 2 ^ 64 * p < 2 ^ 320 := by
    have := RomeDexClmm.Proof.mul_lt_pow h192 hp'
    exact Nat.lt_of_lt_of_le this (by decide)
  have hl64 : l * 2 ^ 64 < 2 ^ 256 := Nat.lt_of_lt_of_le h192 (by decide)
  have hden : l * 2 ^ 64 + a * p < 2 ^ 257 :=
    calc l * 2 ^ 64 + a * p < 2 ^ 256 + 2 ^ 256 := Nat.add_lt_add hl64 hap
      _ = 2 ^ 257 := by decide
  have hden2 : l * 2 ^ 64 + a * p < 2 ^ 512 := Nat.lt_of_lt_of_le hden (by decide)
  have hnum2 : l * 2 ^ 64 * p < 2 ^ 512 := Nat.lt_of_lt_of_le hnum (by decide)
  have hsum : l * 2 ^ 64 * p + (l * 2 ^ 64 + a * p - 1) < 2 ^ 512 :=
    calc l * 2 ^ 64 * p + (l * 2 ^ 64 + a * p - 1) ≤ l * 2 ^ 64 * p + (l * 2 ^ 64 + a * p) := Nat.add_le_add_left (Nat.sub_le _ _) _
      _ < 2 ^ 320 + 2 ^ 257 := Nat.add_lt_add hnum hden
      _ ≤ 2 ^ 512 := by decide
  refine ⟨?_, Nat.lt_of_lt_of_le hap (by decide), hden2, hnum2, hsum⟩
  unfold u512_shl
  exact Nat.mod_eq_of_lt (Nat.lt_of_lt_of_le h192 (by decide))

end RomeDexClmmState.Proof
