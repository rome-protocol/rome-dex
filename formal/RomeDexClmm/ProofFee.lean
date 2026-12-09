-- The proofs about fee_math.rs: the growth per unit of liquidity rounds down, and the wrapping arithmetic of the growth inside a range is right modulo 2^128
-- given the meaning of the outside counters (the pure part of the fee accounting).
import RomeDexClmm.ProofAmount

set_option exponentiation.threshold 1000

namespace RomeDexClmm.Proof
open RomeDexClmm

theorem wrapping_sub_lt (a b : Nat) : wrapping_sub a b < 2 ^ 128 := by
  unfold wrapping_sub
  exact Nat.mod_lt _ (by decide)

theorem wrapping_sub_spec (a b : Nat) (ha : a < 2 ^ 128) (hb : b < 2 ^ 128) : (wrapping_sub a b + b) % 2 ^ 128 = a := by
  unfold wrapping_sub
  have h1 := Nat.mod_add_mod (a + (2 ^ 128 - b)) (2 ^ 128) b
  rw [h1]
  have : a + (2 ^ 128 - b) + b = a + 2 ^ 128 := by omega
  rw [this, Nat.add_mod_right, Nat.mod_eq_of_lt ha]

theorem fee_growth_delta_eq {f l : Nat} (hf : f ≤ U128_MAX) :
    fee_growth_delta f l = if l = 0 then none else if f * 2 ^ 64 / l ≤ U128_MAX then some (f * 2 ^ 64 / l) else none := by
  unfold fee_growth_delta
  by_cases hl : l = 0
  · rw [if_pos hl, if_pos hl]
  · rw [if_neg hl, if_neg hl]
    rw [mul_div_floor_eq hf (by decide : 2 ^ 64 ≤ U128_MAX)]
    simp only [hl, ite_false]

theorem fee_growth_delta_floor {f l d : Nat} (hf : f ≤ U128_MAX) (h : fee_growth_delta f l = some d) :
    l ≠ 0 ∧ d * l ≤ f * 2 ^ 64 ∧ f * 2 ^ 64 < (d + 1) * l := by
  rw [fee_growth_delta_eq hf] at h
  by_cases hl : l = 0
  · rw [if_pos hl] at h; exact nomatch h
  · rw [if_neg hl] at h
    by_cases hq : f * 2 ^ 64 / l ≤ U128_MAX
    · rw [if_pos hq] at h
      have := (Option.some.inj h).symm
      subst this
      have hb := floor_bounds (a := f * 2 ^ 64) (b := l) (Nat.pos_of_ne_zero hl)
      refine ⟨hl, hb.1, ?_⟩
      rw [Nat.add_mul, Nat.one_mul]; exact hb.2
    · rw [if_neg hq] at h; exact nomatch h

theorem fees_owed_eq {l now last : Nat} (hl : l ≤ U128_MAX) :
    fees_owed l now last =
      if l * wrapping_sub now last / 2 ^ 64 ≤ U128_MAX then some (l * wrapping_sub now last / 2 ^ 64) else none := by
  unfold fees_owed
  have hw : wrapping_sub now last ≤ U128_MAX := by
    have := wrapping_sub_lt now last
    unfold U128_MAX; omega
  rw [mul_div_floor_eq hl hw]
  simp only [show (2 : Nat) ^ 64 ≠ 0 by decide, ite_false]

theorem fees_owed_floor {l now last x : Nat} (hl : l ≤ U128_MAX) (h : fees_owed l now last = some x) :
    x * 2 ^ 64 ≤ l * wrapping_sub now last ∧ l * wrapping_sub now last < (x + 1) * 2 ^ 64 := by
  rw [fees_owed_eq hl] at h
  by_cases hq : l * wrapping_sub now last / 2 ^ 64 ≤ U128_MAX
  · rw [if_pos hq] at h
    have := (Option.some.inj h).symm
    subst this
    have hb := floor_bounds (a := l * wrapping_sub now last) (b := 2 ^ 64) (by decide)
    refine ⟨hb.1, ?_⟩
    rw [Nat.add_mul, Nat.one_mul]; exact hb.2
  · rw [if_neg hq] at h; exact nomatch h

/-- The growth inside a range is below 2^128, and is the real growth inside modulo 2^128. `b`, `a` and `i` are the growth that accrued below the lower tick,
    from the upper tick up, and between them (any naturals, taken modulo 2^128); the outside counters hold `b` and `a` when the current price is on the
    side of the tick the counter was kept for, and the global counter less them on the other side (the meaning the pool gives the counters), and the three
    parts add up to the global counter. -/
theorem fee_growth_inside_correct {tl tu tc : Int} {g lo up b a i : Nat}
    (hg : g < 2 ^ 128) (hlo : lo < 2 ^ 128) (hup : up < 2 ^ 128)
    (hlo1 : tl ≤ tc → lo % 2 ^ 128 = b % 2 ^ 128) (hlo2 : tc < tl → (lo + b) % 2 ^ 128 = g % 2 ^ 128)
    (hup1 : tc < tu → up % 2 ^ 128 = a % 2 ^ 128) (hup2 : tu ≤ tc → (up + a) % 2 ^ 128 = g % 2 ^ 128)
    (hsum : g % 2 ^ 128 = (b + a + i) % 2 ^ 128) :
    fee_growth_inside tl tu tc g lo up = i % 2 ^ 128 := by
  unfold fee_growth_inside wrapping_sub
  by_cases h1 : tl ≤ tc
  · by_cases h2 : tc < tu
    · have e1 := hlo1 h1
      have e2 := hup1 h2
      simp only [ge_iff_le, h1, h2, ite_true]
      omega
    · have h2' : tu ≤ tc := by omega
      have e1 := hlo1 h1
      have e2 := hup2 h2'
      simp only [ge_iff_le, h1, h2, ite_true, ite_false]
      omega
  · have h1' : tc < tl := by omega
    by_cases h2 : tc < tu
    · have e1 := hlo2 h1'
      have e2 := hup1 h2
      simp only [ge_iff_le, h1, h2, ite_true, ite_false]
      omega
    · have h2' : tu ≤ tc := by omega
      have e1 := hlo2 h1'
      have e2 := hup2 h2'
      simp only [ge_iff_le, h1, h2, ite_false]
      omega

theorem fee_growth_inside_lt (tl tu tc : Int) (g lo up : Nat) : fee_growth_inside tl tu tc g lo up < 2 ^ 128 := by
  unfold fee_growth_inside
  exact wrapping_sub_lt _ _

end RomeDexClmm.Proof
