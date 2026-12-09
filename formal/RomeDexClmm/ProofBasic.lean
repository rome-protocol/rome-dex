-- Facts about the checked operations and the integer types, and rounding on plain naturals. The helper lemmas are free: only the statements of
-- Challenge.lean are pinned.
import RomeDexClmm.Spec

set_option exponentiation.threshold 1000

namespace RomeDexClmm.Proof
open RomeDexClmm

theorem u128_try_from_some {v : Nat} (h : v ≤ U128_MAX) : u128_try_from v = some v := by
  unfold u128_try_from; simp [h]

theorem u128_try_from_eq {v w : Nat} (h : u128_try_from v = some w) : w = v ∧ v ≤ U128_MAX := by
  unfold u128_try_from at h; split at h <;> simp_all

theorem u256_mul_eq {a b c : Nat} (h : u256_mul a b = some c) : c = a * b ∧ a * b < 2 ^ 256 := by
  unfold u256_mul at h; split at h <;> simp_all

theorem u256_add_eq {a b c : Nat} (h : u256_add a b = some c) : c = a + b ∧ a + b < 2 ^ 256 := by
  unfold u256_add at h; split at h <;> simp_all

theorem u256_sub_eq {a b c : Nat} (h : u256_sub a b = some c) : b ≤ a ∧ c = a - b := by
  unfold u256_sub at h; split at h <;> simp_all

theorem u512_mul_eq {a b c : Nat} (h : u512_mul a b = some c) : c = a * b ∧ a * b < 2 ^ 512 := by
  unfold u512_mul at h; split at h <;> simp_all

theorem u512_add_eq {a b c : Nat} (h : u512_add a b = some c) : c = a + b ∧ a + b < 2 ^ 512 := by
  unfold u512_add at h; split at h <;> simp_all

theorem u512_sub_eq {a b c : Nat} (h : u512_sub a b = some c) : b ≤ a ∧ c = a - b := by
  unfold u512_sub at h; split at h <;> simp_all

theorem u256_mul_some {a b : Nat} (h : a * b < 2 ^ 256) : u256_mul a b = some (a * b) := by
  unfold u256_mul; simp [h]

theorem u256_add_some {a b : Nat} (h : a + b < 2 ^ 256) : u256_add a b = some (a + b) := by
  unfold u256_add; simp [h]

theorem u256_sub_some {a b : Nat} (h : b ≤ a) : u256_sub a b = some (a - b) := by
  unfold u256_sub; simp [h]

theorem u512_mul_some {a b : Nat} (h : a * b < 2 ^ 512) : u512_mul a b = some (a * b) := by
  unfold u512_mul; simp [h]

theorem u512_add_some {a b : Nat} (h : a + b < 2 ^ 512) : u512_add a b = some (a + b) := by
  unfold u512_add; simp [h]

theorem u512_sub_some {a b : Nat} (h : b ≤ a) : u512_sub a b = some (a - b) := by
  unfold u512_sub; simp [h]

theorem ca_eq {a b c : Nat} (h : checked_add a b = some c) : c = a + b ∧ a + b ≤ U128_MAX := by
  unfold checked_add at h; split at h <;> simp_all

theorem cs_eq {a b c : Nat} (h : checked_sub a b = some c) : b ≤ a ∧ c = a - b := by
  unfold checked_sub at h; split at h <;> simp_all

theorem ca_some {a b : Nat} (h : a + b ≤ U128_MAX) : checked_add a b = some (a + b) := by
  unfold checked_add; simp [h]

theorem cs_some {a b : Nat} (h : b ≤ a) : checked_sub a b = some (a - b) := by
  unfold checked_sub; simp [h]

/-! Rounding on plain naturals. -/

/-- `q = ceil(a / b)`, as two bounds: `a ≤ q * b < a + b`. -/
theorem ceil_bounds {a b : Nat} (hb : 0 < b) : a ≤ ((a + (b - 1)) / b) * b ∧ ((a + (b - 1)) / b) * b < a + b := by
  have h1 := Nat.div_add_mod (a + (b - 1)) b
  have h2 := Nat.mod_lt (a + (b - 1)) hb
  rw [Nat.mul_comm] at h1
  omega

theorem floor_bounds {a b : Nat} (hb : 0 < b) : (a / b) * b ≤ a ∧ a < (a / b) * b + b := by
  have h1 := Nat.div_add_mod a b
  have h2 := Nat.mod_lt a hb
  rw [Nat.mul_comm] at h1
  omega

/-- The least `q` with `a ≤ q * b` is at most any such `c`. -/
theorem ceil_least {a b q c : Nat} (h : q * b < a + b) (hc : a ≤ c * b) : q ≤ c := by
  rcases Nat.lt_or_ge c q with hlt | hge
  · have : (c + 1) * b ≤ q * b := Nat.mul_le_mul_right b hlt
    rw [Nat.add_mul] at this
    omega
  · exact hge

theorem floor_greatest {a b q c : Nat} (hb : 0 < b) (h : q * b ≤ a) (hc : a < c * b + b) : q ≤ c := by
  rcases Nat.lt_or_ge c q with hlt | hge
  · have : (c + 1) * b ≤ q * b := Nat.mul_le_mul_right b hlt
    rw [Nat.add_mul] at this
    omega
  · exact hge

end RomeDexClmm.Proof
