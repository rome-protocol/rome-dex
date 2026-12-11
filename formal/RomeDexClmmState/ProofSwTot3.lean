-- The proofs about the state machine, part twenty-six: a monotone fraction.
import RomeDexClmm.ProofSwap

set_option exponentiation.threshold 1000

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- Fractions: if `A * u <= K * (c * t)` with `t = c + u`, then for `p <= u` and `n = c + p`, `A * p <= K * (c * n)`. -/
theorem sw_frac_mono {A c n t p u K : Nat} (hp : p ≤ u) (hn : n = c + p) (ht : t = c + u) (hb : A * u ≤ K * (c * t))
    (hct : 0 < c * t) : A * p ≤ K * (c * n) := by
  have h1 : p * t ≤ u * n := by
    subst hn
    subst ht
    calc p * (c + u) = p * c + p * u := Nat.mul_add _ _ _
      _ ≤ u * c + u * p := Nat.add_le_add (Nat.mul_le_mul_right c hp) (by rw [Nat.mul_comm p u]; exact Nat.le_refl _)
      _ = u * (c + p) := (Nat.mul_add _ _ _).symm
  have key : A * p * (c * t) ≤ K * (c * n) * (c * t) := by
    calc A * p * (c * t) = A * (p * t) * c := by grind
      _ ≤ A * (u * n) * c := Nat.mul_le_mul_right _ (Nat.mul_le_mul_left _ h1)
      _ = (A * u) * (c * n) := by grind
      _ ≤ (K * (c * t)) * (c * n) := Nat.mul_le_mul_right _ hb
      _ = K * (c * n) * (c * t) := by grind
  exact Nat.le_of_mul_le_mul_right key hct

end RomeDexClmmState.Proof
