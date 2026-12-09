-- The proofs about mod.rs (the multiply-and-divide helpers) and liquidity_math.rs (C4: the amount deltas bracket the exact value, with no overflow
-- of the 256-bit and 512-bit integers on the way).
import RomeDexClmm.ProofBasic

set_option exponentiation.threshold 1000

namespace RomeDexClmm.Proof
open RomeDexClmm

theorem mul_lt_pow {a b x y : Nat} (ha : a < 2 ^ x) (hb : b < 2 ^ y) : a * b < 2 ^ (x + y) := by
  rw [Nat.pow_add]; exact Nat.mul_lt_mul'' ha hb

theorem u128_lt {a : Nat} (h : a ≤ U128_MAX) : a < 2 ^ 128 := by unfold U128_MAX at h; omega

/-! mod.rs -/

theorem mul_shift_q64_eq {a b : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) :
    mul_shift_q64 a b = if a * b / 2 ^ 64 ≤ U128_MAX then some (a * b / 2 ^ 64) else none := by
  have h : a * b < 2 ^ 256 := mul_lt_pow (x := 128) (y := 128) (u128_lt ha) (u128_lt hb)
  unfold mul_shift_q64 Q64_RESOLUTION
  rw [u256_mul_some h]
  simp only
  unfold u128_try_from
  split <;> simp_all

theorem mul_div_floor_eq {a b d : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) :
    mul_div_floor a b d = if d = 0 then none else if a * b / d ≤ U128_MAX then some (a * b / d) else none := by
  have h : a * b < 2 ^ 256 := mul_lt_pow (x := 128) (y := 128) (u128_lt ha) (u128_lt hb)
  unfold mul_div_floor
  by_cases hd : d = 0
  · simp [hd]
  · simp only [hd, ite_false]
    rw [u256_mul_some h]
    simp only
    unfold u128_try_from
    split <;> simp_all

theorem mul_div_ceil_eq {a b d : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hd128 : d ≤ U128_MAX) :
    mul_div_ceil a b d = if d = 0 then none else if (a * b + (d - 1)) / d ≤ U128_MAX then some ((a * b + (d - 1)) / d) else none := by
  have h : a * b < 2 ^ 256 := mul_lt_pow (x := 128) (y := 128) (u128_lt ha) (u128_lt hb)
  unfold mul_div_ceil
  by_cases hd : d = 0
  · simp [hd]
  · simp only [hd, ite_false]
    rw [u256_mul_some h]
    simp only
    rw [u256_sub_some (by omega)]
    simp only
    have h2 : a * b + (d - 1) < 2 ^ 256 := by
      have h3 : a * b ≤ (U128_MAX) * (U128_MAX) := Nat.mul_le_mul ha hb
      have h4 : U128_MAX * U128_MAX + U128_MAX < 2 ^ 256 := by unfold U128_MAX; decide
      omega
    rw [u256_add_some h2]
    simp only
    unfold u128_try_from
    split <;> simp_all

theorem u512_div_floor_eq {n d : Nat} :
    u512_div_floor n d = if d = 0 then none else if n / d ≤ U128_MAX then some (n / d) else none := by
  unfold u512_div_floor
  by_cases hd : d = 0
  · simp [hd]
  · simp only [hd, ite_false]
    split <;> simp_all <;> omega

theorem u512_div_ceil_eq {n d : Nat} (h : n + (d - 1) < 2 ^ 512) :
    u512_div_ceil n d = if d = 0 then none else if (n + (d - 1)) / d ≤ U128_MAX then some ((n + (d - 1)) / d) else none := by
  unfold u512_div_ceil
  by_cases hd : d = 0
  · simp [hd]
  · simp only [hd, ite_false]
    rw [u512_sub_some (by omega)]
    simp only
    rw [u512_add_some h]
    simp only
    split <;> simp_all <;> omega

/-! liquidity_math.rs -/

theorem div_round_true (n d : Nat) : div_round true n d = (n + (d - 1)) / d := by simp [div_round]

theorem div_round_false (n d : Nat) : div_round false n d = n / d := by simp [div_round]

theorem div_round_bounds {up : Bool} {n d : Nat} (hd : 0 < d) :
    (up = false → div_round up n d * d ≤ n ∧ n < (div_round up n d + 1) * d) ∧
    (up = true → n ≤ div_round up n d * d ∧ div_round up n d * d < n + d) := by
  constructor
  · intro h; subst h
    have := floor_bounds (a := n) hd
    unfold div_round; simp only [Bool.false_eq_true, ite_false]
    rw [Nat.add_mul, Nat.one_mul]; exact this
  · intro h; subst h
    unfold div_round; simp only [ite_true]
    have := ceil_bounds (a := n) hd
    omega

theorem div_round_up_le_succ (n d : Nat) (hd : 0 < d) : div_round false n d ≤ div_round true n d ∧ div_round true n d ≤ div_round false n d + 1 := by
  have h1 := (div_round_bounds (up := false) (n := n) hd).1 rfl
  have h2 := (div_round_bounds (up := true) (n := n) hd).2 rfl
  generalize div_round false n d = f at *
  generalize div_round true n d = c at *
  rw [Nat.add_mul, Nat.one_mul] at h1
  constructor
  · rcases Nat.lt_or_ge c f with hl | hge
    · have : (c + 1) * d ≤ f * d := Nat.mul_le_mul_right d hl
      rw [Nat.add_mul, Nat.one_mul] at this
      omega
    · exact hge
  · rcases Nat.lt_or_ge (f + 1) c with hl | hge
    · have : (f + 1 + 1) * d ≤ c * d := Nat.mul_le_mul_right d hl
      rw [Nat.add_mul, Nat.add_mul, Nat.one_mul] at this
      omega
    · exact hge

theorem amount_0_delta_eq_le {a b l : Nat} (hab : a ≤ b) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX) (up : Bool) :
    get_amount_0_delta a b l up =
      if a = 0 then none else if l = 0 ∨ a = b then some 0
      else u128_try_from (div_round up (l * 2 ^ 64 * (b - a)) (a * b)) := by
  unfold get_amount_0_delta
  simp only [hab, ite_true]
  by_cases h0 : a = 0
  · simp [h0]
  · by_cases h1 : l = 0 ∨ a = b
    · have : l = 0 ∨ b = a := by omega
      simp [h0, h1, this]
    · have h2 : ¬ (l = 0 ∨ b = a) := by omega
      simp only [h0, h1, h2, ite_false]
      have hlo : 0 < a := by omega
      have hlh : a < b := by omega
      have hl' : l < 2 ^ 128 := u128_lt hl
      have hhi' : b < 2 ^ 128 := u128_lt hb
      have hlo' : a < 2 ^ 128 := by omega
      have h192 : l * 2 ^ 64 < 2 ^ 192 := by
        have := Nat.mul_lt_mul_of_pos_right hl' (show 0 < 2 ^ 64 by decide)
        rwa [← Nat.pow_add] at this
      have hsh : u512_shl l 64 = l * 2 ^ 64 := by
        unfold u512_shl; exact Nat.mod_eq_of_lt (by omega)
      have h320 : l * 2 ^ 64 * (b - a) < 2 ^ 320 := mul_lt_pow (x := 192) (y := 128) h192 (by omega)
      have h256 : a * b < 2 ^ 256 := mul_lt_pow (x := 128) (y := 128) hlo' hhi'
      have hpos : 0 < a * b := Nat.mul_pos hlo (by omega)
      have hne : a * b ≠ 0 := by omega
      rw [hsh, u512_mul_some (by omega), u512_mul_some (by omega)]
      simp only []
      cases up
      · simp only [Bool.false_eq_true, ite_false, u512_div_floor_eq, hne]
        simp only [div_round, Bool.false_eq_true, ite_false, u128_try_from]
      · simp only [ite_true]
        rw [u512_div_ceil_eq (by omega)]
        simp only [div_round, ite_true, u128_try_from, hne, ite_false]

theorem amount_0_delta_symm (a b l : Nat) (up : Bool) : get_amount_0_delta a b l up = get_amount_0_delta b a l up := by
  unfold get_amount_0_delta
  by_cases h1 : a ≤ b
  · by_cases h2 : b ≤ a
    · have : a = b := by omega
      subst this; rfl
    · simp [h1, h2]
  · have h2 : b ≤ a := by omega
    simp [h1, h2]

theorem amount_0_delta_eq {a b l : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX) (up : Bool) :
    get_amount_0_delta a b l up =
      if min a b = 0 then none
      else if l = 0 ∨ a = b then some 0
      else u128_try_from (div_round up (l * 2 ^ 64 * (max a b - min a b)) (min a b * max a b)) := by
  by_cases hab : a ≤ b
  · rw [amount_0_delta_eq_le hab hb hl up, Nat.min_eq_left hab, Nat.max_eq_right hab]
  · have hba : b ≤ a := by omega
    rw [amount_0_delta_symm, amount_0_delta_eq_le hba ha hl up, Nat.min_eq_right hba, Nat.max_eq_left hba]
    by_cases h0 : b = 0
    · simp [h0]
    · by_cases hh : a = b
      · subst hh; simp
      · have hh' : ¬ b = a := fun h => hh h.symm
        simp [hh, hh', Nat.mul_comm]

theorem amount_1_delta_eq_le {a b l : Nat} (hab : a ≤ b) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX) (up : Bool) :
    get_amount_1_delta a b l up =
      if l = 0 ∨ a = b then some 0 else u128_try_from (div_round up (l * (b - a)) (2 ^ 64)) := by
  unfold get_amount_1_delta
  simp only [hab, ite_true]
  by_cases h1 : l = 0 ∨ a = b
  · have : l = 0 ∨ b = a := by omega
    simp [h1, this]
  · have h2 : ¬ (l = 0 ∨ b = a) := by omega
    simp only [h1, h2, ite_false]
    have hl' : l < 2 ^ 128 := u128_lt hl
    have hb' : b - a < 2 ^ 128 := by have := u128_lt hb; omega
    have h256 : l * (b - a) < 2 ^ 256 := mul_lt_pow (x := 128) (y := 128) hl' hb'
    have hU : l ≤ U128_MAX ∧ b - a ≤ U128_MAX := ⟨hl, by omega⟩
    cases up
    · simp only [Bool.false_eq_true, ite_false]
      rw [mul_shift_q64_eq hU.1 hU.2]
      simp only [div_round, Bool.false_eq_true, ite_false, u128_try_from]
    · simp only [ite_true]
      rw [u512_mul_some (by omega)]
      simp only []
      have : Q64 = 2 ^ 64 := rfl
      rw [this, u512_div_ceil_eq (by omega)]
      simp only [div_round, ite_true, u128_try_from]
      have hne : (2 : Nat) ^ 64 ≠ 0 := by decide
      simp [hne]

theorem amount_1_delta_symm (a b l : Nat) (up : Bool) : get_amount_1_delta a b l up = get_amount_1_delta b a l up := by
  unfold get_amount_1_delta
  by_cases h1 : a ≤ b
  · by_cases h2 : b ≤ a
    · have : a = b := by omega
      subst this; rfl
    · simp [h1, h2]
  · have h2 : b ≤ a := by omega
    simp [h1, h2]

theorem amount_1_delta_eq {a b l : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX) (up : Bool) :
    get_amount_1_delta a b l up =
      if l = 0 ∨ a = b then some 0
      else u128_try_from (div_round up (l * (max a b - min a b)) (2 ^ 64)) := by
  by_cases hab : a ≤ b
  · rw [amount_1_delta_eq_le hab hb hl up, Nat.min_eq_left hab, Nat.max_eq_right hab]
  · have hba : b ≤ a := by omega
    rw [amount_1_delta_symm, amount_1_delta_eq_le hba ha hl up, Nat.min_eq_right hba, Nat.max_eq_left hba]
    by_cases hh : a = b
    · subst hh; simp
    · have hh' : ¬ b = a := fun h => hh h.symm
      simp [hh, hh']

/-! The brackets. -/

theorem try_from_div_round {up : Bool} {n d x : Nat} (h : u128_try_from (div_round up n d) = some x) : x = div_round up n d :=
  (u128_try_from_eq h).1

theorem min_max_pos {a b : Nat} (h : min a b ≠ 0) : 0 < min a b * max a b := by
  have h1 : min a b ≤ max a b := Nat.le_trans (Nat.min_le_left a b) (Nat.le_max_left a b)
  exact Nat.mul_pos (by omega) (by omega)

theorem amount_0_delta_round_down {a b l x : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (h : get_amount_0_delta a b l false = some x) :
    x * (min a b * max a b) ≤ l * 2 ^ 64 * (max a b - min a b) ∧
    l * 2 ^ 64 * (max a b - min a b) < (x + 1) * (min a b * max a b) := by
  rw [amount_0_delta_eq ha hb hl] at h
  by_cases hm : min a b = 0
  · simp [hm] at h
  · have hd := min_max_pos hm
    simp only [hm, ite_false] at h
    by_cases h1 : l = 0 ∨ a = b
    · simp only [h1, ite_true, Option.some.injEq] at h
      subst h
      have : l * 2 ^ 64 * (max a b - min a b) = 0 := by
        rcases h1 with h1 | h1
        · simp [h1]
        · subst h1; simp
      rw [this]; simp; exact hd
    · simp only [h1, ite_false] at h
      have := try_from_div_round h
      have hb := (div_round_bounds (up := false) (n := l * 2 ^ 64 * (max a b - min a b)) hd).1 rfl
      rw [this]; exact hb

theorem amount_0_delta_round_up {a b l x : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (h : get_amount_0_delta a b l true = some x) :
    l * 2 ^ 64 * (max a b - min a b) ≤ x * (min a b * max a b) ∧
    x * (min a b * max a b) < l * 2 ^ 64 * (max a b - min a b) + min a b * max a b := by
  rw [amount_0_delta_eq ha hb hl] at h
  by_cases hm : min a b = 0
  · simp [hm] at h
  · have hd := min_max_pos hm
    simp only [hm, ite_false] at h
    by_cases h1 : l = 0 ∨ a = b
    · simp only [h1, ite_true, Option.some.injEq] at h
      subst h
      have : l * 2 ^ 64 * (max a b - min a b) = 0 := by
        rcases h1 with h1 | h1
        · simp [h1]
        · subst h1; simp
      rw [this]; simp; exact hd
    · simp only [h1, ite_false] at h
      have := try_from_div_round h
      have hb := (div_round_bounds (up := true) (n := l * 2 ^ 64 * (max a b - min a b)) hd).2 rfl
      rw [this]; exact hb

theorem amount_0_delta_gap {a b l u d : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hu : get_amount_0_delta a b l true = some u) (hd : get_amount_0_delta a b l false = some d) : d ≤ u ∧ u ≤ d + 1 := by
  rw [amount_0_delta_eq ha hb hl] at hu hd
  by_cases hm : min a b = 0
  · simp [hm] at hu
  · have hp := min_max_pos hm
    simp only [hm, ite_false] at hu hd
    by_cases h1 : l = 0 ∨ a = b
    · simp only [h1, ite_true, Option.some.injEq] at hu hd
      omega
    · simp only [h1, ite_false] at hu hd
      rw [try_from_div_round hu, try_from_div_round hd]
      exact div_round_up_le_succ (l * 2 ^ 64 * (max a b - min a b)) (min a b * max a b) hp

theorem amount_1_delta_round_down {a b l x : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (h : get_amount_1_delta a b l false = some x) :
    x * 2 ^ 64 ≤ l * (max a b - min a b) ∧ l * (max a b - min a b) < (x + 1) * 2 ^ 64 := by
  rw [amount_1_delta_eq ha hb hl] at h
  by_cases h1 : l = 0 ∨ a = b
  · simp only [h1, ite_true, Option.some.injEq] at h
    subst h
    have : l * (max a b - min a b) = 0 := by
      rcases h1 with h1 | h1
      · simp [h1]
      · subst h1; simp
    rw [this]; simp
  · simp only [h1, ite_false] at h
    have := try_from_div_round h
    have hb := (div_round_bounds (up := false) (n := l * (max a b - min a b)) (d := 2 ^ 64) (by decide)).1 rfl
    rw [this]; exact hb

theorem amount_1_delta_round_up {a b l x : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (h : get_amount_1_delta a b l true = some x) :
    l * (max a b - min a b) ≤ x * 2 ^ 64 ∧ x * 2 ^ 64 < l * (max a b - min a b) + 2 ^ 64 := by
  rw [amount_1_delta_eq ha hb hl] at h
  by_cases h1 : l = 0 ∨ a = b
  · simp only [h1, ite_true, Option.some.injEq] at h
    subst h
    have : l * (max a b - min a b) = 0 := by
      rcases h1 with h1 | h1
      · simp [h1]
      · subst h1; simp
    rw [this]; simp
  · simp only [h1, ite_false] at h
    have := try_from_div_round h
    have hb := (div_round_bounds (up := true) (n := l * (max a b - min a b)) (d := 2 ^ 64) (by decide)).2 rfl
    rw [this]; exact hb

theorem amount_1_delta_gap {a b l u d : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hu : get_amount_1_delta a b l true = some u) (hd : get_amount_1_delta a b l false = some d) : d ≤ u ∧ u ≤ d + 1 := by
  rw [amount_1_delta_eq ha hb hl] at hu hd
  by_cases h1 : l = 0 ∨ a = b
  · simp only [h1, ite_true, Option.some.injEq] at hu hd
    omega
  · simp only [h1, ite_false] at hu hd
    rw [try_from_div_round hu, try_from_div_round hd]
    have := div_round_up_le_succ (l * (max a b - min a b)) (2 ^ 64) (by decide)
    exact ⟨this.1, this.2⟩

theorem add_liquidity_delta_eq {l : Nat} {delta : Int} (hl : l ≤ U128_MAX) :
    add_liquidity_delta l delta =
      if 0 ≤ (l : Int) + delta ∧ (l : Int) + delta ≤ (U128_MAX : Int) then some ((l : Int) + delta).toNat else none := by
  unfold add_liquidity_delta
  by_cases hd : delta ≥ 0
  · simp only [hd, ite_true]
    unfold checked_add
    by_cases h : l + delta.toNat ≤ U128_MAX
    · simp only [h, ite_true]
      have h1 : 0 ≤ (l : Int) + delta ∧ (l : Int) + delta ≤ (U128_MAX : Int) := by omega
      simp only [h1, and_self, ite_true, Option.some.injEq]
      omega
    · have h1 : ¬ (0 ≤ (l : Int) + delta ∧ (l : Int) + delta ≤ (U128_MAX : Int)) := by omega
      simp [h, h1]
  · have hd' : ¬ delta ≥ 0 := hd
    simp only [hd', ite_false]
    unfold checked_sub
    by_cases h : delta.natAbs ≤ l
    · simp only [h, ite_true]
      have h1 : 0 ≤ (l : Int) + delta ∧ (l : Int) + delta ≤ (U128_MAX : Int) := by omega
      simp only [h1, and_self, ite_true, Option.some.injEq]
      omega
    · have h1 : ¬ (0 ≤ (l : Int) + delta ∧ (l : Int) + delta ≤ (U128_MAX : Int)) := by omega
      simp [h, h1]

/-- A returned `amount0` delta is zero unless the liquidity is positive and the two prices differ, and the lower price is never zero. -/
theorem amount_0_delta_cases {a b l x : Nat} {up : Bool} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (h : get_amount_0_delta a b l up = some x) : min a b ≠ 0 ∧ ((l = 0 ∨ a = b) → x = 0) ∧ (x ≠ 0 → l ≠ 0 ∧ a ≠ b) := by
  rw [amount_0_delta_eq ha hb hl] at h
  by_cases hm : min a b = 0
  · rw [if_pos hm] at h; exact nomatch h
  · rw [if_neg hm] at h
    by_cases h1 : l = 0 ∨ a = b
    · rw [if_pos h1] at h
      have := (Option.some.inj h).symm
      subst this
      exact ⟨hm, fun _ => rfl, fun hx => absurd rfl hx⟩
    · refine ⟨hm, fun h2 => absurd h2 h1, fun _ => ?_⟩
      exact ⟨fun hl0 => h1 (Or.inl hl0), fun hab => h1 (Or.inr hab)⟩

theorem amount_1_delta_cases {a b l x : Nat} {up : Bool} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (h : get_amount_1_delta a b l up = some x) : ((l = 0 ∨ a = b) → x = 0) ∧ (x ≠ 0 → l ≠ 0 ∧ a ≠ b) := by
  rw [amount_1_delta_eq ha hb hl] at h
  by_cases h1 : l = 0 ∨ a = b
  · rw [if_pos h1] at h
    have := (Option.some.inj h).symm
    subst this
    exact ⟨fun _ => rfl, fun hx => absurd rfl hx⟩
  · refine ⟨fun h2 => absurd h2 h1, fun _ => ?_⟩
    exact ⟨fun hl0 => h1 (Or.inl hl0), fun hab => h1 (Or.inr hab)⟩

end RomeDexClmm.Proof
