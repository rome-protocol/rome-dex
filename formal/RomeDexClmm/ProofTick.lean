-- The proofs about tick_math.rs: C1 (the price is strictly increasing in the tick), the end ticks, C2 (the tick of a price is the inverse bound),
-- C3 (the table of constants and the error of the loop).
import RomeDexClmm.ProofBasic

set_option exponentiation.threshold 1000

namespace RomeDexClmm.Proof
open RomeDexClmm

/-! The table. -/

theorem ratio_ge : ∀ i, i < 20 → 2 ^ 64 ≤ sqrt_ratio i := by decide +kernel
theorem ratio_lt : ∀ i, i < 20 → sqrt_ratio i < 2 ^ 128 := by decide +kernel

theorem ratio_lt_all (i : Nat) : sqrt_ratio i < 2 ^ 128 := by
  by_cases h : i < 20
  · exact ratio_lt i h
  · have hl : SQRT_RATIOS.length = 20 := rfl
    have : sqrt_ratio i = 0 := by
      unfold sqrt_ratio
      rw [List.getD_eq_getElem?_getD, List.getElem?_eq_none (by omega)]
      rfl
    omega

/-! The loop without overflow checks: `tl m i f r` has `m = abs >>> i` left to read, `f` steps to go, and starts at bit `i`. -/

def tl : Nat → Nat → Nat → Nat → Nat
  | _, _, 0, r => r
  | m, i, f + 1, r => if m % 2 = 1 then tl (m / 2) (i + 1) f (r * sqrt_ratio i / 2 ^ 64) else tl (m / 2) (i + 1) f r

theorem tl_zero (m i r : Nat) : tl m i 0 r = r := by simp [tl]

theorem tl_succ_odd {m i f r : Nat} (h : m % 2 = 1) :
    tl m i (f + 1) r = tl (m / 2) (i + 1) f (r * sqrt_ratio i / 2 ^ 64) := by simp [tl, h]

theorem tl_succ_even {m i f r : Nat} (h : m % 2 = 0) : tl m i (f + 1) r = tl (m / 2) (i + 1) f r := by
  simp [tl, h]

theorem mulshift_ge {r c : Nat} (hc : 2 ^ 64 ≤ c) : r ≤ r * c / 2 ^ 64 := by
  have : r * 2 ^ 64 ≤ r * c := Nat.mul_le_mul_left r hc
  exact (Nat.le_div_iff_mul_le (by decide)).2 this

/-- The loop never goes below where it started. -/
theorem tl_ge : ∀ f m i r, i + f ≤ 20 → r ≤ tl m i f r := by
  intro f
  induction f with
  | zero => intro m i r _; simp [tl_zero]
  | succ f ih =>
    intro m i r hi
    by_cases h : m % 2 = 1
    · rw [tl_succ_odd h]
      have h1 := ih (m / 2) (i + 1) (r * sqrt_ratio i / 2 ^ 64) (by omega)
      have h2 := mulshift_ge (r := r) (ratio_ge i (by omega))
      omega
    · rw [tl_succ_even (by omega)]
      exact ih (m / 2) (i + 1) r (by omega)

/-- The loop of `get_sqrt_price_at_tick` is `tl`, when nothing overflows. -/
theorem tick_loop_some : ∀ f abs bit r, bit + f ≤ 20 → r ≤ U128_MAX → tl (abs >>> bit) bit f r ≤ U128_MAX →
    tick_loop abs f bit r = some (tl (abs >>> bit) bit f r) := by
  intro f
  induction f with
  | zero => intro abs bit r _ _ _; simp [tick_loop, tl_zero]
  | succ f ih =>
    intro abs bit r hb hr hfin
    have hshift : abs >>> (bit + 1) = (abs >>> bit) / 2 := Nat.shiftRight_succ abs bit
    by_cases h : (abs >>> bit) % 2 = 1
    · rw [tl_succ_odd h, ← hshift] at hfin ⊢
      have hge := tl_ge f (abs >>> (bit + 1)) (bit + 1) (r * sqrt_ratio bit / 2 ^ 64) (by omega)
      have hmul : r * sqrt_ratio bit < 2 ^ 256 := by
        have h1 := ratio_lt_all bit
        have h2 : r < 2 ^ 128 := by unfold U128_MAX at hr; omega
        calc r * sqrt_ratio bit < 2 ^ 128 * 2 ^ 128 := Nat.mul_lt_mul'' h2 h1
          _ = 2 ^ 256 := by rw [← Nat.pow_add]
      have hms : mul_shift r (sqrt_ratio bit) = some (r * sqrt_ratio bit / 2 ^ 64) := by
        unfold mul_shift
        rw [u256_mul_some hmul]
        simp only
        exact u128_try_from_some (by omega)
      unfold tick_loop
      simp only [h, ite_true, hms]
      exact ih abs (bit + 1) _ (by omega) (by omega) hfin
    · have h0 : (abs >>> bit) % 2 = 0 := by omega
      rw [tl_succ_even h0, ← hshift] at hfin ⊢
      unfold tick_loop
      simp only [h, ite_false]
      exact ih abs (bit + 1) r (by omega) hr hfin

theorem mul_shift_eq {a c w : Nat} (h : mul_shift a c = some w) : w = a * c / 2 ^ 64 ∧ w ≤ U128_MAX := by
  unfold mul_shift at h
  split at h
  · simp at h
  · rename_i p hp
    have h1 := u256_mul_eq hp
    have h2 := u128_try_from_eq h
    constructor
    · rw [h2.1, h1.1]
    · exact h2.1 ▸ h2.2

/-- A loop that returned a value computed `tl`. -/
theorem tick_loop_eq : ∀ f abs bit r v, bit + f ≤ 20 → r ≤ U128_MAX → tick_loop abs f bit r = some v →
    v = tl (abs >>> bit) bit f r ∧ v ≤ U128_MAX := by
  intro f
  induction f with
  | zero => intro abs bit r v _ hr h; simp [tick_loop] at h; subst h; simp [tl_zero, hr]
  | succ f ih =>
    intro abs bit r v hb hr h
    have hshift : abs >>> (bit + 1) = (abs >>> bit) / 2 := Nat.shiftRight_succ abs bit
    by_cases hbit : (abs >>> bit) % 2 = 1
    · rw [tl_succ_odd hbit, ← hshift]
      unfold tick_loop at h
      simp only [hbit, ite_true] at h
      cases hm : mul_shift r (sqrt_ratio bit) with
      | none => simp [hm] at h
      | some w =>
        simp only [hm] at h
        obtain ⟨hw1, hw2⟩ := mul_shift_eq hm
        subst hw1
        exact ih abs (bit + 1) _ v (by omega) hw2 h
    · have h0 : (abs >>> bit) % 2 = 0 := by omega
      rw [tl_succ_even h0, ← hshift]
      unfold tick_loop at h
      simp only [hbit, ite_false] at h
      exact ih abs (bit + 1) r v (by omega) hr h

/-! The carry: the numbers `n` and `n + 1`. -/

/-- `n = o k x`: `n` has `k` low bits set, then a clear bit, then `x`. -/
def ones : Nat → Nat → Nat
  | 0, x => 2 * x
  | k + 1, x => 2 * ones k x + 1

/-- `n + 1 = pl k x`: the low `k` bits clear, then a set bit, then `x`. -/
def carried : Nat → Nat → Nat
  | 0, x => 2 * x + 1
  | k + 1, x => 2 * carried k x

theorem carried_ones (k x : Nat) : carried k x = ones k x + 1 := by
  induction k with
  | zero => simp [carried, ones]
  | succ k ih => simp only [carried, ones]; omega

theorem ones_ge (k x : Nat) : 2 ^ k ≤ ones k x + 1 := by
  induction k with
  | zero => simp [ones]
  | succ k ih => simp only [ones, Nat.pow_succ]; omega

theorem decomp (n : Nat) : ∃ k x, n = ones k x := by
  induction n using Nat.strongRecOn with
  | _ n ih =>
    by_cases h : n % 2 = 0
    · exact ⟨0, n / 2, by simp [ones]; omega⟩
    · obtain ⟨k, x, hx⟩ := ih (n / 2) (by omega)
      exact ⟨k + 1, x, by simp only [ones]; omega⟩

/-- The multiplications of the set low bits. -/
def foldmul : Nat → Nat → Nat → Nat
  | _, 0, r => r
  | i, k + 1, r => foldmul (i + 1) k (r * sqrt_ratio i / 2 ^ 64)

theorem carry_ones : ∀ k i f x r, tl (ones k x) i (f + (k + 1)) r = tl x (i + k + 1) f (foldmul i k r) := by
  intro k
  induction k with
  | zero =>
    intro i f x r
    simp only [ones, foldmul, Nat.add_zero]
    rw [tl_succ_even (by omega)]
    congr 1 <;> omega
  | succ k ih =>
    intro i f x r
    simp only [ones, foldmul]
    rw [show f + (k + 1 + 1) = (f + (k + 1)) + 1 from rfl, tl_succ_odd (by omega)]
    have : (2 * ones k x + 1) / 2 = ones k x := by omega
    rw [this, ih]
    congr 1 <;> omega

theorem carry_carried : ∀ k i f x r, tl (carried k x) i (f + (k + 1)) r = tl x (i + k + 1) f (r * sqrt_ratio (i + k) / 2 ^ 64) := by
  intro k
  induction k with
  | zero =>
    intro i f x r
    simp only [carried, Nat.add_zero]
    rw [tl_succ_odd (by omega)]
    congr 1 <;> omega
  | succ k ih =>
    intro i f x r
    simp only [carried]
    rw [show f + (k + 1 + 1) = (f + (k + 1)) + 1 from rfl, tl_succ_even (by omega)]
    have : 2 * carried k x / 2 = carried k x := by omega
    rw [this, ih]
    have e1 : i + 1 + k + 1 = i + (k + 1) + 1 := by omega
    have e2 : i + 1 + k = i + (k + 1) := by omega
    rw [e1, e2]

/-! The relative gap of two accumulators: `v` is above `u` by the fraction `d / 2^64` of `u`. Each multiplication loses at most 1 of it. -/

abbrev Gap (d u v : Nat) : Prop := u * (2 ^ 64 + d) ≤ v * 2 ^ 64

theorem gap_mono {d d' u v : Nat} (h : d' ≤ d) (g : Gap d u v) : Gap d' u v := by
  unfold Gap at *
  have : u * (2 ^ 64 + d') ≤ u * (2 ^ 64 + d) := Nat.mul_le_mul_left u (by omega)
  omega

theorem gap_step {d u v c : Nat} (hu : 2 ^ 64 ≤ u) (hc : 2 ^ 64 ≤ c) (g : Gap (d + 1) u v) :
    Gap d (u * c / 2 ^ 64) (v * c / 2 ^ 64) := by
  unfold Gap at g ⊢
  have h1 := (floor_bounds (a := u * c) (b := 2 ^ 64) (by decide)).1
  have h2 := (floor_bounds (a := v * c) (b := 2 ^ 64) (by decide)).2
  have hu'ge : 2 ^ 64 ≤ u * c / 2 ^ 64 := Nat.le_trans hu (mulshift_ge hc)
  have hQ : 0 < 2 ^ 64 := by decide
  generalize u * c / 2 ^ 64 = u' at *
  generalize v * c / 2 ^ 64 = v' at *
  generalize 2 ^ 64 = Q at *
  have h3 : u' * Q * (Q + (d + 1)) ≤ u * c * (Q + (d + 1)) := Nat.mul_le_mul_right _ h1
  have h5 : c * (u * (Q + (d + 1))) ≤ c * (v * Q) := Nat.mul_le_mul_left c g
  have h9 : u' * Q * (Q + (d + 1)) ≤ v * c * Q :=
    calc u' * Q * (Q + (d + 1)) ≤ u * c * (Q + (d + 1)) := h3
      _ = c * (u * (Q + (d + 1))) := by ac_rfl
      _ ≤ c * (v * Q) := h5
      _ = v * c * Q := by ac_rfl
  have h8 : u' * (Q + (d + 1)) * Q = u' * Q * (Q + (d + 1)) := by ac_rfl
  have hA : u' * (Q + (d + 1)) ≤ v * c := Nat.le_of_mul_le_mul_right (by omega) hQ
  have hB : u' * (Q + (d + 1)) = u' * (Q + d) + u' := by
    rw [← Nat.add_assoc, Nat.mul_succ]
  omega

theorem tl_gap : ∀ f m i u v d, i + f ≤ 20 → 2 ^ 64 ≤ u → Gap (d + f) u v → Gap d (tl m i f u) (tl m i f v) := by
  intro f
  induction f with
  | zero => intro m i u v d _ _ g; simpa [tl_zero] using g
  | succ f ih =>
    intro m i u v d hi hu g
    by_cases h : m % 2 = 1
    · rw [tl_succ_odd h, tl_succ_odd h]
      have hc := ratio_ge i (by omega)
      have g' : Gap (d + f) (u * sqrt_ratio i / 2 ^ 64) (v * sqrt_ratio i / 2 ^ 64) :=
        gap_step hu hc (by rwa [show d + (f + 1) = d + f + 1 from rfl] at g)
      exact ih (m / 2) (i + 1) _ _ d (by omega) (Nat.le_trans hu (mulshift_ge hc)) g'
    · rw [tl_succ_even (by omega), tl_succ_even (by omega)]
      exact ih (m / 2) (i + 1) u v d (by omega) hu (gap_mono (by omega) g)

/-- The 20 base cases: the accumulator of `k` set bits against the one constant of the carried bit, gap 2^44. -/
theorem base_gap : ∀ k, k < 20 → Gap (2 ^ 44) (foldmul 0 k Q64) (sqrt_ratio k) := by decide +kernel

theorem base_ge : ∀ k, k < 20 → 2 ^ 64 ≤ foldmul 0 k Q64 := by decide +kernel

/-- `px n`: the sqrt price of the tick `n >= 0`, without overflow checks. -/
def px (n : Nat) : Nat := tl n 0 20 Q64

theorem px_ge (n : Nat) : Q64 ≤ px n := tl_ge 20 n 0 Q64 (by omega)

theorem px_gap (n : Nat) (h : n + 1 < 2 ^ 20) : Gap (2 ^ 43) (px n) (px (n + 1)) := by
  obtain ⟨k, x, hn⟩ := decomp n
  have hk : k < 20 := by
    have := ones_ge k x
    rcases Nat.lt_or_ge k 20 with hc | hc
    · exact hc
    · have h20 : 2 ^ 20 ≤ 2 ^ k := Nat.pow_le_pow_right (by decide) hc
      omega
  have hn1 : n + 1 = carried k x := by rw [carried_ones, hn]
  have e1 : px n = tl x (0 + k + 1) (19 - k) (foldmul 0 k Q64) := by
    have := carry_ones k 0 (19 - k) x Q64
    rw [show 19 - k + (k + 1) = 20 by omega] at this
    unfold px; rw [hn]; exact this
  have e2 : px (n + 1) = tl x (0 + k + 1) (19 - k) (Q64 * sqrt_ratio (0 + k) / 2 ^ 64) := by
    have := carry_carried k 0 (19 - k) x Q64
    rw [show 19 - k + (k + 1) = 20 by omega] at this
    unfold px; rw [hn1]; exact this
  rw [e1, e2]
  have hb := base_gap k hk
  have hq : Q64 * sqrt_ratio (0 + k) / 2 ^ 64 = sqrt_ratio k := by
    unfold Q64; rw [Nat.zero_add, Nat.mul_comm, Nat.mul_div_cancel _ (by decide)]
  rw [hq]
  exact tl_gap (19 - k) x (0 + k + 1) _ _ (2 ^ 43) (by omega) (base_ge k hk)
    (gap_mono (by omega) hb)

/-! C1: the price is strictly increasing in the tick. -/

theorem px_lt (n : Nat) (h : n + 1 < 2 ^ 20) : px n < px (n + 1) := by
  have g := px_gap n h
  have hu := px_ge n
  unfold Gap at g
  unfold Q64 at hu
  have : px n * 2 ^ 64 < px (n + 1) * 2 ^ 64 := by
    have : px n * 2 ^ 43 > 0 := Nat.mul_pos (by omega) (by decide)
    rw [Nat.mul_add] at g
    omega
  exact Nat.lt_of_mul_lt_mul_right this

theorem px_strict : ∀ d a, a + d + 1 < 2 ^ 20 → px a < px (a + d + 1) := by
  intro d
  induction d with
  | zero => intro a h; exact px_lt a h
  | succ d ih =>
    intro a h
    have h1 := ih a (by omega)
    have h2 := px_lt (a + d + 1) (by omega)
    rw [show a + (d + 1) + 1 = a + d + 1 + 1 by omega]
    omega

theorem px_lt_of_lt {a b : Nat} (h : a < b) (hb : b < 2 ^ 20) : px a < px b := by
  have := px_strict (b - a - 1) a (by omega)
  rwa [show a + (b - a - 1) + 1 = b by omega] at this

theorem px_zero : px 0 = Q64 := by decide +kernel
theorem px_max : px 443636 = MAX_SQRT_PRICE := by decide +kernel
theorem px_min : 2 ^ 128 / px 443636 = MIN_SQRT_PRICE := by decide +kernel

theorem px_le_max {n : Nat} (h : n ≤ 443636) : px n ≤ MAX_SQRT_PRICE := by
  rcases Nat.lt_or_ge n 443636 with hl | hg
  · have := px_lt_of_lt hl (by decide)
    rw [px_max] at this; omega
  · have : n = 443636 := by omega
    subst this; rw [px_max]; omega

theorem max_lt : MAX_SQRT_PRICE < 2 ^ 97 := by decide
theorem max_le_u128 : MAX_SQRT_PRICE ≤ U128_MAX := by decide

/-- The arithmetic of `inv_strict`, on abstract numbers: `Q` stands for 2^64, `d` for the gap, `Q * Q` for 2^128. -/
theorem inv_abs {u v Q d : Nat} (hu : 0 < u) (hQ : 0 < Q) (g : u * (Q + d) ≤ v * Q) (hv : v ≤ d * Q) :
    Q * Q / v < Q * Q / u := by
  have huv : u ≤ v := by
    have : u * Q ≤ v * Q := by
      have : u * Q ≤ u * (Q + d) := Nat.mul_le_mul_left u (by omega)
      omega
    exact Nat.le_of_mul_le_mul_right this hQ
  obtain ⟨w, rfl⟩ : ∃ w, v = u + w := ⟨v - u, by omega⟩
  have hvpos : 0 < u + w := by omega
  have hg : u * d ≤ w * Q := by
    rw [Nat.mul_add, Nat.add_mul] at g
    omega
  have hkey : u * (u + w) ≤ Q * Q * w := by
    have h1 : u * (u + w) ≤ u * (d * Q) := Nat.mul_le_mul_left u hv
    have h2 : u * (d * Q) = u * d * Q := (Nat.mul_assoc _ _ _).symm
    have h3 : u * d * Q ≤ w * Q * Q := Nat.mul_le_mul_right _ hg
    have h4 : w * Q * Q = Q * Q * w := by ac_rfl
    omega
  have hq := (floor_bounds (a := Q * Q) (b := u + w) hvpos).1
  generalize Q * Q / (u + w) = q at *
  generalize Q * Q = D at *
  have h1 : q * (u + w) * u ≤ D * u := Nat.mul_le_mul_right u hq
  have h2 : D * (u + w) = D * u + D * w := Nat.mul_add D u w
  have h3 : (q + 1) * u * (u + w) ≤ D * (u + w) := by
    have e : (q + 1) * u * (u + w) = q * (u + w) * u + u * (u + w) := by
      rw [Nat.add_mul, Nat.add_mul, Nat.one_mul]; ac_rfl
    have e2 : D * w = w * D := Nat.mul_comm _ _
    omega
  have hD : (q + 1) * u ≤ D := Nat.le_of_mul_le_mul_right h3 hvpos
  have : q + 1 ≤ D / u := (Nat.le_div_iff_mul_le hu).2 hD
  omega

theorem inv_strict {u v : Nat} (hu : 0 < u) (g : Gap (2 ^ 43) u v) (hv : v < 2 ^ 97) : 2 ^ 128 / v < 2 ^ 128 / u := by
  have e : 2 ^ 128 = 2 ^ 64 * 2 ^ 64 := by decide
  have hle : v ≤ 2 ^ 43 * 2 ^ 64 := by
    have : 2 ^ 97 ≤ 2 ^ 43 * 2 ^ 64 := by decide
    omega
  rw [e]
  exact inv_abs hu (by decide) g hle

theorem inv_px_lt (n : Nat) (h : n + 1 ≤ 443636) : 2 ^ 128 / px (n + 1) < 2 ^ 128 / px n := by
  have hpos : 0 < px n := Nat.lt_of_lt_of_le (by decide) (px_ge n)
  exact inv_strict hpos (px_gap n (by omega)) (Nat.lt_of_le_of_lt (px_le_max h) max_lt)

theorem inv_px_strict : ∀ d a, a + d + 1 ≤ 443636 → 2 ^ 128 / px (a + d + 1) < 2 ^ 128 / px a := by
  intro d
  induction d with
  | zero => intro a h; exact inv_px_lt a h
  | succ d ih =>
    intro a h
    have h1 := ih a (by omega)
    have h2 := inv_px_lt (a + d + 1) (by omega)
    rw [show a + (d + 1) + 1 = a + d + 1 + 1 by omega]
    omega

/-! The price at a tick, as the model returns it. -/

/-- The value `get_sqrt_price_at_tick` returns for a tick in range. -/
def sp (t : Int) : Nat := if 0 ≤ t then px t.natAbs else 2 ^ 128 / px t.natAbs

theorem get_nonneg {t : Int} (h0 : 0 ≤ t) (h1 : t ≤ MAX_TICK) : get_sqrt_price_at_tick t = some (px t.natAbs) := by
  have hn : t.natAbs ≤ 443636 := by unfold MAX_TICK at h1; omega
  have hle := px_le_max hn
  have hq : Q64 ≤ U128_MAX := by decide
  have hl := tick_loop_some 20 t.natAbs 0 Q64 (by omega) hq (by rw [Nat.shiftRight_zero]; exact Nat.le_trans (by unfold px at hle; exact hle) max_le_u128)
  rw [Nat.shiftRight_zero] at hl
  unfold get_sqrt_price_at_tick
  have hr : ¬ (¬ (MIN_TICK ≤ t ∧ t ≤ MAX_TICK)) := by unfold MIN_TICK; omega
  simp only [hr, ite_false, hl]
  have : ¬ t < 0 := by omega
  simp [this, px]

theorem get_neg {t : Int} (h0 : MIN_TICK ≤ t) (h1 : t < 0) : get_sqrt_price_at_tick t = some (2 ^ 128 / px t.natAbs) := by
  have hn : t.natAbs ≤ 443636 := by unfold MIN_TICK at h0; omega
  have hle := px_le_max hn
  have hq : Q64 ≤ U128_MAX := by decide
  have hl := tick_loop_some 20 t.natAbs 0 Q64 (by omega) hq (by rw [Nat.shiftRight_zero]; exact Nat.le_trans (by unfold px at hle; exact hle) max_le_u128)
  rw [Nat.shiftRight_zero] at hl
  have hpx : tl t.natAbs 0 20 Q64 = px t.natAbs := rfl
  rw [hpx] at hl
  unfold get_sqrt_price_at_tick
  have hr : ¬ (¬ (MIN_TICK ≤ t ∧ t ≤ MAX_TICK)) := by unfold MAX_TICK; omega
  simp only [hr, ite_false, hl]
  have hge : Q64 ≤ px t.natAbs := px_ge _
  have hne : px t.natAbs ≠ 0 := by unfold Q64 at hge; omega
  have hdiv : 2 ^ 128 / px t.natAbs ≤ U128_MAX := by
    have : 2 ^ 128 / px t.natAbs ≤ 2 ^ 128 / 2 ^ 64 := Nat.div_le_div_left (by unfold Q64 at hge; exact hge) (by decide)
    have e : 2 ^ 128 / 2 ^ 64 = 2 ^ 64 := by decide
    unfold U128_MAX; omega
  simp [h1, hne, u128_try_from_some hdiv]

theorem get_range {t : Int} (h : MIN_TICK ≤ t ∧ t ≤ MAX_TICK) : get_sqrt_price_at_tick t = some (sp t) := by
  by_cases h0 : 0 ≤ t
  · rw [get_nonneg h0 h.2]; simp [sp, h0]
  · rw [get_neg h.1 (by omega)]; simp [sp, h0]

theorem get_out_of_range {t : Int} (h : ¬ (MIN_TICK ≤ t ∧ t ≤ MAX_TICK)) : get_sqrt_price_at_tick t = none := by
  unfold get_sqrt_price_at_tick; simp [h]

theorem get_eq_some {t : Int} {v : Nat} (h : get_sqrt_price_at_tick t = some v) : MIN_TICK ≤ t ∧ t ≤ MAX_TICK ∧ v = sp t := by
  by_cases hr : MIN_TICK ≤ t ∧ t ≤ MAX_TICK
  · rw [get_range hr] at h
    simp at h
    exact ⟨hr.1, hr.2, h.symm⟩
  · rw [get_out_of_range hr] at h; simp at h

theorem sp_zero : sp 0 = Q64 := by decide +kernel
theorem sp_min : sp MIN_TICK = MIN_SQRT_PRICE := by decide +kernel
theorem sp_max : sp MAX_TICK = MAX_SQRT_PRICE := by decide +kernel

theorem sp_neg_lt {t : Int} (h : MIN_TICK ≤ t) (h1 : t < 0) : sp t < Q64 := by
  have hn : 1 ≤ t.natAbs := by omega
  have hpx : px 0 < px t.natAbs := px_lt_of_lt (by omega) (by unfold MIN_TICK at h; omega)
  rw [px_zero] at hpx
  have h0 : ¬ 0 ≤ t := by omega
  simp only [sp, h0, ite_false]
  unfold Q64 at *
  exact (Nat.div_lt_iff_lt_mul (by omega)).2 (by
    have : 2 ^ 64 * (2 ^ 64 + 1) ≤ 2 ^ 64 * px t.natAbs := Nat.mul_le_mul_left _ hpx
    have e : 2 ^ 64 * 2 ^ 64 = 2 ^ 128 := by decide
    rw [Nat.mul_add] at this
    omega)

theorem sp_nonneg_ge {t : Int} (h : 0 ≤ t) : Q64 ≤ sp t := by
  simp only [sp, h, ite_true]; exact px_ge _

/-- C1: the price at a tick is strictly increasing over the whole band, across zero included. -/
theorem sp_strict {t1 t2 : Int} (h1 : MIN_TICK ≤ t1) (h2 : t2 ≤ MAX_TICK) (h : t1 < t2) : sp t1 < sp t2 := by
  by_cases a1 : 0 ≤ t1
  · have a2 : 0 ≤ t2 := by omega
    simp only [sp, a1, a2, ite_true]
    exact px_lt_of_lt (by omega) (by unfold MAX_TICK at h2; omega)
  · by_cases a2 : 0 ≤ t2
    · have := sp_neg_lt h1 (by omega)
      have := sp_nonneg_ge a2
      omega
    · simp only [sp, a1, a2, ite_false]
      have := inv_px_strict (t1.natAbs - t2.natAbs - 1) t2.natAbs (by unfold MIN_TICK at h1; omega)
      rwa [show t2.natAbs + (t1.natAbs - t2.natAbs - 1) + 1 = t1.natAbs by omega] at this

theorem sp_in_band {t : Int} (h : MIN_TICK ≤ t ∧ t ≤ MAX_TICK) : MIN_SQRT_PRICE ≤ sp t ∧ sp t ≤ MAX_SQRT_PRICE := by
  constructor
  · rcases Int.lt_or_eq_of_le h.1 with hl | he
    · have := sp_strict (Int.le_refl MIN_TICK) h.2 hl; rw [sp_min] at this; omega
    · rw [← he, sp_min]; omega
  · rcases Int.lt_or_eq_of_le h.2 with hl | he
    · have := sp_strict h.1 (Int.le_refl MAX_TICK) hl; rw [sp_max] at this; omega
    · rw [he, sp_max]; omega

/-! C2: the binary search. -/

theorem search_spec (p : Nat) : ∀ n : Nat, ∀ lo hi : Int, (hi - lo).toNat = n → MIN_TICK ≤ lo → lo ≤ hi → hi ≤ MAX_TICK →
    sp lo ≤ p → (hi = MAX_TICK ∨ p < sp (hi + 1)) →
    ∃ t, tick_search p lo hi = some t ∧ lo ≤ t ∧ t ≤ hi ∧ sp t ≤ p ∧ (t = MAX_TICK ∨ p < sp (t + 1)) := by
  have e1 : MIN_TICK = -443636 := rfl
  have e2 : MAX_TICK = 443636 := rfl
  intro n
  induction n using Nat.strongRecOn with
  | _ n ih =>
    intro lo hi hn hlo hlh hhi hsp hup
    by_cases hlt : lo < hi
    · have hmid : MIN_TICK ≤ lo + (hi - lo + 1) / 2 ∧ lo + (hi - lo + 1) / 2 ≤ MAX_TICK := by omega
      have hg := get_range hmid
      unfold tick_search
      simp only [hlt, dite_true, hg]
      by_cases hv : sp (lo + (hi - lo + 1) / 2) ≤ p
      · simp only [hv, ite_true]
        obtain ⟨t, h1, h2, h3, h4, h5⟩ := ih (hi - (lo + (hi - lo + 1) / 2)).toNat (by omega) _ hi rfl hmid.1 (by omega) hhi hv hup
        exact ⟨t, h1, by omega, h3, h4, h5⟩
      · simp only [hv, ite_false]
        have hv' : p < sp (lo + (hi - lo + 1) / 2) := by omega
        obtain ⟨t, h1, h2, h3, h4, h5⟩ := ih (lo + (hi - lo + 1) / 2 - 1 - lo).toNat (by omega) lo (lo + (hi - lo + 1) / 2 - 1) rfl hlo
          (by omega) (by omega) hsp
          (Or.inr (by rwa [show lo + (hi - lo + 1) / 2 - 1 + 1 = lo + (hi - lo + 1) / 2 by omega]))
        exact ⟨t, h1, h2, by omega, h4, h5⟩
    · have : lo = hi := by omega
      subst this
      unfold tick_search
      simp only [hlt, dite_false]
      exact ⟨lo, rfl, Int.le_refl _, Int.le_refl _, hsp, hup⟩

theorem tick_at_spec {p : Nat} (hr : MIN_SQRT_PRICE ≤ p ∧ p ≤ MAX_SQRT_PRICE) :
    ∃ t, get_tick_at_sqrt_price p = some t ∧ MIN_TICK ≤ t ∧ t ≤ MAX_TICK ∧ sp t ≤ p ∧ (t = MAX_TICK ∨ p < sp (t + 1)) := by
  have e1 : MIN_TICK = -443636 := rfl
  have e2 : MAX_TICK = 443636 := rfl
  obtain ⟨t, h1, h2, h3, h4, h5⟩ := search_spec p _ MIN_TICK MAX_TICK rfl (Int.le_refl _) (by omega) (Int.le_refl _)
    (by rw [sp_min]; exact hr.1) (Or.inl rfl)
  refine ⟨t, ?_, h2, h3, h4, h5⟩
  unfold get_tick_at_sqrt_price
  have : ¬ ¬ (MIN_SQRT_PRICE ≤ p ∧ p ≤ MAX_SQRT_PRICE) := fun h => h hr
  simp only [this, ite_false]
  exact h1

theorem tick_at_out_of_range {p : Nat} (h : ¬ (MIN_SQRT_PRICE ≤ p ∧ p ≤ MAX_SQRT_PRICE)) : get_tick_at_sqrt_price p = none := by
  unfold get_tick_at_sqrt_price; simp [h]

/-! C3: the table of constants. -/

/-- Each constant after the first is the previous one squared and divided by 2^64, rounded down. -/
theorem sqrt_ratio_chain : ∀ i, i < 19 → sqrt_ratio (i + 1) = sqrt_ratio i * sqrt_ratio i / 2 ^ 64 := by decide +kernel

/-- The first constant is the exact `sqrt(1.0001) * 2^64` rounded down: `c^2 * 10000 <= 10001 * 2^128 < (c + 1)^2 * 10000`. -/
theorem sqrt_ratio_zero_exact :
    sqrt_ratio 0 ^ 2 * 10000 ≤ 10001 * 2 ^ 128 ∧ 10001 * 2 ^ 128 < (sqrt_ratio 0 + 1) ^ 2 * 10000 := by decide +kernel

theorem sq_step {acc c Q K A B A2 B2 acc' : Nat} (hK : 0 < K) (hacc : acc' * Q ≤ acc * c) (hK2 : K = Q * Q)
    (h1 : acc ^ 2 * A ≤ A2 * K) (h2 : c ^ 2 * B ≤ B2 * K) : acc' ^ 2 * (A * B) ≤ A2 * B2 * K := by
  have h3 : (acc' * Q) ^ 2 ≤ (acc * c) ^ 2 := Nat.pow_le_pow_left hacc 2
  have h4 : acc' ^ 2 * K ≤ (acc * c) ^ 2 := by
    rw [hK2]; have : (acc' * Q) ^ 2 = acc' ^ 2 * (Q * Q) := by rw [Nat.mul_pow, Nat.pow_two Q]
    omega
  have h5 : acc' ^ 2 * K * (A * B) ≤ (acc * c) ^ 2 * (A * B) := Nat.mul_le_mul_right _ h4
  have h6 : (acc * c) ^ 2 * (A * B) = (acc ^ 2 * A) * (c ^ 2 * B) := by rw [Nat.mul_pow]; ac_rfl
  have h7 : (acc ^ 2 * A) * (c ^ 2 * B) ≤ (A2 * K) * (B2 * K) := Nat.mul_le_mul h1 h2
  have h8 : (A2 * K) * (B2 * K) = A2 * B2 * K * K := by ac_rfl
  have h9 : acc' ^ 2 * (A * B) * K ≤ A2 * B2 * K * K := by
    have : acc' ^ 2 * (A * B) * K = acc' ^ 2 * K * (A * B) := by ac_rfl
    omega
  exact Nat.le_of_mul_le_mul_right h9 hK

theorem pow_two_succ (b i : Nat) : b ^ (2 ^ (i + 1)) = b ^ (2 ^ i) * b ^ (2 ^ i) := by
  rw [Nat.pow_succ, Nat.pow_mul, Nat.pow_two]

/-- C3. In squared form, for every constant: it is not above its exact value, `c_i^2 * 10000^(2^i) <= 10001^(2^i) * 2^128`. -/
theorem sqrt_ratio_sq_below : ∀ i, i < 20 → sqrt_ratio i ^ 2 * 10000 ^ (2 ^ i) ≤ 10001 ^ (2 ^ i) * 2 ^ 128 := by
  intro i
  induction i with
  | zero => intro _; decide +kernel
  | succ i ih =>
    intro hi
    have h1 := ih (by omega)
    have hc := sqrt_ratio_chain i (by omega)
    have hf := (floor_bounds (a := sqrt_ratio i * sqrt_ratio i) (b := 2 ^ 64) (by decide)).1
    rw [← hc] at hf
    rw [pow_two_succ 10000 i, pow_two_succ 10001 i]
    exact sq_step (by decide) hf (by decide) h1 h1

theorem up_step {B K y z A Q : Nat} (hK : K = Q * Q) (hKpos : 0 < K) (hz : y * y ≤ z * Q) (ih : B * K < y ^ 2 * A) :
    B * B * K < z ^ 2 * (A * A) := by
  have h1 : (B * K) ^ 2 < (y ^ 2 * A) ^ 2 := Nat.pow_lt_pow_left ih (by decide)
  have h2 : (y * y) * (y * y) ≤ (z * Q) * (z * Q) := Nat.mul_le_mul hz hz
  have e1 : (B * K) ^ 2 = B * B * K * K := by simp only [Nat.pow_two]; ac_rfl
  have e2 : (y ^ 2 * A) ^ 2 = (y * y) * (y * y) * (A * A) := by simp only [Nat.pow_two]; ac_rfl
  have e3 : (z * Q) * (z * Q) = z ^ 2 * K := by rw [hK]; simp only [Nat.pow_two]; ac_rfl
  have h3 : (y * y) * (y * y) * (A * A) ≤ z ^ 2 * K * (A * A) := Nat.mul_le_mul_right _ (by rw [← e3]; exact h2)
  have h4 : B * B * K * K < z ^ 2 * (A * A) * K := by
    have : z ^ 2 * K * (A * A) = z ^ 2 * (A * A) * K := by ac_rfl
    omega
  exact Nat.lt_of_mul_lt_mul_right h4

theorem ratio_gap_le : ∀ i, i < 20 → ratio_gap i ≤ (sqrt_ratio i >>> (63 - i)) + 1 := by decide +kernel

/-- C3. In squared form, for every constant: the exact value is below the constant plus a gap, `10001^(2^i) * 2^128 < (c_i + gap_i)^2 * 10000^(2^i)`. -/
theorem sqrt_ratio_sq_above : ∀ i, i < 20 →
    10001 ^ (2 ^ i) * 2 ^ 128 < (sqrt_ratio i + ratio_gap i) ^ 2 * 10000 ^ (2 ^ i) := by
  intro i
  induction i with
  | zero => intro _; decide +kernel
  | succ i ih =>
    intro hi
    have h1 := ih (by omega)
    have hc := sqrt_ratio_chain i (by omega)
    have hceil := (ceil_bounds (a := (sqrt_ratio i + ratio_gap i) ^ 2) (b := 2 ^ 64) (by decide)).1
    have hcl : sqrt_ratio (i + 1) ≤ ((sqrt_ratio i + ratio_gap i) ^ 2 + (2 ^ 64 - 1)) / 2 ^ 64 := by
      rw [hc]
      have : sqrt_ratio i * sqrt_ratio i ≤ (sqrt_ratio i + ratio_gap i) ^ 2 := by
        rw [Nat.pow_two]; exact Nat.mul_le_mul (Nat.le_add_right _ _) (Nat.le_add_right _ _)
      have h2 : sqrt_ratio i * sqrt_ratio i / 2 ^ 64 ≤ (sqrt_ratio i + ratio_gap i) ^ 2 / 2 ^ 64 := Nat.div_le_div_right this
      have h3 : (sqrt_ratio i + ratio_gap i) ^ 2 / 2 ^ 64 ≤ ((sqrt_ratio i + ratio_gap i) ^ 2 + (2 ^ 64 - 1)) / 2 ^ 64 :=
        Nat.div_le_div_right (Nat.le_add_right _ _)
      exact Nat.le_trans h2 h3
    have hz : (sqrt_ratio i + ratio_gap i) * (sqrt_ratio i + ratio_gap i) ≤ (sqrt_ratio (i + 1) + ratio_gap (i + 1)) * 2 ^ 64 := by
      have e : sqrt_ratio (i + 1) + ratio_gap (i + 1) = ((sqrt_ratio i + ratio_gap i) ^ 2 + (2 ^ 64 - 1)) / 2 ^ 64 := by
        show sqrt_ratio (i + 1) + (((sqrt_ratio i + ratio_gap i) ^ 2 + (2 ^ 64 - 1)) / 2 ^ 64 - sqrt_ratio (i + 1)) = _
        omega
      rw [e, ← Nat.pow_two]; exact hceil
    rw [pow_two_succ 10000 i, pow_two_succ 10001 i]
    exact up_step (by decide) (by decide) hz h1

/-! The loop never rounds above the exact price. -/

theorem tl_below_exact (n : Nat) : ∀ f i acc, i + f ≤ 20 → acc ^ 2 * 10000 ^ (n % 2 ^ i) ≤ 10001 ^ (n % 2 ^ i) * 2 ^ 128 →
    (tl (n >>> i) i f acc) ^ 2 * 10000 ^ (n % 2 ^ (i + f)) ≤ 10001 ^ (n % 2 ^ (i + f)) * 2 ^ 128 := by
  intro f
  induction f with
  | zero => intro i acc _ h; simpa [tl_zero] using h
  | succ f ih =>
    intro i acc hi h
    have hbit : n % 2 ^ (i + 1) = n % 2 ^ i + 2 ^ i * (n >>> i % 2) := by
      rw [Nat.shiftRight_eq_div_pow]; exact Nat.mod_pow_succ
    have hshift : n >>> (i + 1) = (n >>> i) / 2 := Nat.shiftRight_succ n i
    have e : i + (f + 1) = (i + 1) + f := by omega
    rw [e]
    by_cases hb : (n >>> i) % 2 = 1
    · rw [tl_succ_odd hb, ← hshift]
      rw [hb, Nat.mul_one] at hbit
      have hnew : (acc * sqrt_ratio i / 2 ^ 64) ^ 2 * 10000 ^ (n % 2 ^ (i + 1)) ≤ 10001 ^ (n % 2 ^ (i + 1)) * 2 ^ 128 := by
        rw [hbit, Nat.pow_add, Nat.pow_add]
        exact sq_step (by decide) (floor_bounds (a := acc * sqrt_ratio i) (b := 2 ^ 64) (by decide)).1 (by decide) h
          (sqrt_ratio_sq_below i (by omega))
      exact ih (i + 1) _ (by omega) hnew
    · have h0 : (n >>> i) % 2 = 0 := by omega
      rw [tl_succ_even h0, ← hshift]
      rw [h0, Nat.mul_zero, Nat.add_zero] at hbit
      exact ih (i + 1) acc (by omega) (by rw [hbit]; exact h)

/-- The computed sqrt price at a positive tick is never above the exact value `1.0001^(n/2) * 2^64`: `price^2 * 10000^n <= 10001^n * 2^128`. -/
theorem px_below_exact {n : Nat} (hn : n < 2 ^ 20) : px n ^ 2 * 10000 ^ n ≤ 10001 ^ n * 2 ^ 128 := by
  have h := tl_below_exact n 20 0 Q64 (by omega) (by have : n % 2 ^ 0 = 0 := Nat.mod_one n; rw [this]; decide)
  rw [Nat.shiftRight_zero] at h
  have e : n % 2 ^ (0 + 20) = n := Nat.mod_eq_of_lt (by simpa using hn)
  rw [e] at h
  exact h

/-! The error of the loop against the product of the constants it multiplies by. -/

/-- One multiplication: the invariant `acc * Z <= P` and `P * t <= acc * Z * Q` (`t = Q - j` for `j` multiplications done), and `Z * Q <= P`. -/
theorem err_step {acc P c Z Q t s : Nat} (hQ : 0 < Q) (hZ : 0 < Z) (hts : t = s + 1) (h1 : acc * Z ≤ P) (h2 : P * t ≤ acc * Z * Q)
    (h3 : Z * Q ≤ P) (hc : Q ≤ c) :
    (acc * c / Q) * (Z * Q) ≤ P * c ∧ (P * c) * s ≤ (acc * c / Q) * (Z * Q) * Q ∧ Z * Q * Q ≤ P * c := by
  have hf := floor_bounds (a := acc * c) (b := Q) hQ
  have h3c : Z * Q * Q ≤ P * c := Nat.mul_le_mul h3 hc
  generalize acc * c / Q = a' at *
  refine ⟨?_, ?_, h3c⟩
  · have e : a' * (Z * Q) = a' * Q * Z := by ac_rfl
    have h4 : a' * Q * Z ≤ acc * c * Z := Nat.mul_le_mul_right Z hf.1
    have e2 : acc * c * Z = acc * Z * c := by ac_rfl
    have h5 : acc * Z * c ≤ P * c := Nat.mul_le_mul_right c h1
    omega
  · subst hts
    have h4 : P * (s + 1) * c ≤ acc * Z * Q * c := Nat.mul_le_mul_right c h2
    have h5 : acc * c * (Z * Q) < (a' * Q + Q) * (Z * Q) := Nat.mul_lt_mul_of_pos_right hf.2 (Nat.mul_pos hZ hQ)
    have e1 : (a' * Q + Q) * (Z * Q) = a' * (Z * Q) * Q + Z * Q * Q := by rw [Nat.add_mul]; ac_rfl
    have e2 : acc * Z * Q * c = acc * c * (Z * Q) := by ac_rfl
    have e3 : P * (s + 1) * c = P * c * s + P * c := by rw [Nat.mul_add, Nat.add_mul, Nat.mul_one]; ac_rfl
    omega

theorem set_bit_count_le : ∀ (abs f bit k : Nat), set_bit_count_from abs f bit k ≤ k + f := by
  intro abs f
  induction f with
  | zero => intro bit k; simp [set_bit_count_from]
  | succ f ih =>
    intro bit k
    unfold set_bit_count_from
    split
    · have := ih (bit + 1) (k + 1); omega
    · have := ih (bit + 1) k; omega

theorem ratio_product_ge : ∀ (abs f bit P k : Nat), bit + f ≤ 20 → 2 ^ (64 * (k + 1)) ≤ P →
    2 ^ (64 * (set_bit_count_from abs f bit k + 1)) ≤ ratio_product_from abs f bit P := by
  intro abs f
  induction f with
  | zero => intro bit P k _ h; simpa [ratio_product_from, set_bit_count_from] using h
  | succ f ih =>
    intro bit P k hb h
    unfold ratio_product_from set_bit_count_from
    split
    · refine ih (bit + 1) (P * sqrt_ratio bit) (k + 1) (by omega) ?_
      have hc := ratio_ge bit (by omega)
      have : 2 ^ (64 * (k + 1)) * 2 ^ 64 ≤ P * sqrt_ratio bit := Nat.mul_le_mul h hc
      rw [← Nat.pow_add] at this
      rw [show 64 * (k + 1 + 1) = 64 * (k + 1) + 64 by omega]
      exact this
    · exact ih (bit + 1) P k (by omega) h

theorem tl_err (abs : Nat) : ∀ f bit acc P k, bit + f ≤ 20 → k ≤ bit →
    acc * 2 ^ (64 * k) ≤ P → P * (2 ^ 64 - k) ≤ acc * 2 ^ (64 * k) * 2 ^ 64 → 2 ^ (64 * k) * 2 ^ 64 ≤ P →
    (tl (abs >>> bit) bit f acc) * 2 ^ (64 * set_bit_count_from abs f bit k) ≤ ratio_product_from abs f bit P ∧
    ratio_product_from abs f bit P * (2 ^ 64 - set_bit_count_from abs f bit k) ≤
      (tl (abs >>> bit) bit f acc) * 2 ^ (64 * set_bit_count_from abs f bit k) * 2 ^ 64 := by
  intro f
  induction f with
  | zero => intro bit acc P k _ _ h1 h2 _; simp [tl_zero, ratio_product_from, set_bit_count_from]; exact ⟨h1, h2⟩
  | succ f ih =>
    intro bit acc P k hb hk h1 h2 h3
    have hshift : abs >>> (bit + 1) = (abs >>> bit) / 2 := Nat.shiftRight_succ abs bit
    unfold ratio_product_from set_bit_count_from
    by_cases hbit : (abs >>> bit) % 2 = 1
    · simp only [hbit, ite_true]
      rw [tl_succ_odd hbit, ← hshift]
      have hc := ratio_ge bit (by omega)
      have hQ : 0 < 2 ^ 64 := by decide
      have hZ : 0 < 2 ^ (64 * k) := Nat.two_pow_pos _
      have hk20 : k + 1 ≤ 20 := by omega
      have hts : 2 ^ 64 - k = (2 ^ 64 - (k + 1)) + 1 := by
        have : k + 1 ≤ 2 ^ 64 := Nat.le_trans hk20 (by decide)
        omega
      obtain ⟨s1, s2, s3⟩ := err_step hQ hZ hts h1 h2 h3 hc
      have e : 2 ^ (64 * (k + 1)) = 2 ^ (64 * k) * 2 ^ 64 := by rw [← Nat.pow_add, Nat.mul_succ]
      exact ih (bit + 1) _ (P * sqrt_ratio bit) (k + 1) (by omega) (by omega) (by rw [e]; exact s1) (by rw [e]; exact s2)
        (by rw [e]; exact s3)
    · have h0 : (abs >>> bit) % 2 = 0 := by omega
      simp only [hbit, ite_false]
      rw [tl_succ_even h0, ← hshift]
      exact ih (bit + 1) acc P k (by omega) (by omega) h1 h2 h3

/-! The statements, as pinned in Challenge.lean. -/

theorem sqrt_price_total {t : Int} (h1 : MIN_TICK ≤ t) (h2 : t ≤ MAX_TICK) : ∃ v, get_sqrt_price_at_tick t = some v :=
  ⟨sp t, get_range ⟨h1, h2⟩⟩

theorem sqrt_price_out_of_range {t : Int} (h : t < MIN_TICK ∨ MAX_TICK < t) : get_sqrt_price_at_tick t = none :=
  get_out_of_range (by omega)

theorem sqrt_price_at_min_tick : get_sqrt_price_at_tick MIN_TICK = some MIN_SQRT_PRICE := by
  rw [get_range ⟨Int.le_refl _, by decide⟩, sp_min]

theorem sqrt_price_at_max_tick : get_sqrt_price_at_tick MAX_TICK = some MAX_SQRT_PRICE := by
  rw [get_range ⟨by decide, Int.le_refl _⟩, sp_max]

theorem sqrt_price_at_zero_tick : get_sqrt_price_at_tick 0 = some Q64 := by
  rw [get_range ⟨by decide, by decide⟩, sp_zero]

theorem sqrt_price_strictly_increasing {t1 t2 : Int} {v1 v2 : Nat} (h1 : get_sqrt_price_at_tick t1 = some v1)
    (h2 : get_sqrt_price_at_tick t2 = some v2) (h : t1 < t2) : v1 < v2 := by
  obtain ⟨a1, b1, c1⟩ := get_eq_some h1
  obtain ⟨a2, b2, c2⟩ := get_eq_some h2
  subst c1; subst c2
  exact sp_strict a1 b2 h

theorem sqrt_price_in_band {t : Int} {v : Nat} (h : get_sqrt_price_at_tick t = some v) :
    MIN_SQRT_PRICE ≤ v ∧ v ≤ MAX_SQRT_PRICE := by
  obtain ⟨a, b, c⟩ := get_eq_some h
  subst c
  exact sp_in_band ⟨a, b⟩

theorem sqrt_price_negative_inverse {n : Nat} {v r : Nat} (hn : 0 < n) (hv : get_sqrt_price_at_tick (-(n : Int)) = some v)
    (hr : get_sqrt_price_at_tick (n : Int) = some r) : v = 2 ^ 128 / r := by
  obtain ⟨a1, b1, c1⟩ := get_eq_some hv
  obtain ⟨a2, b2, c2⟩ := get_eq_some hr
  have e1 : MIN_TICK = -443636 := rfl
  have e2 : MAX_TICK = 443636 := rfl
  have h1 : MIN_TICK ≤ -(n : Int) := a1
  rw [get_neg h1 (by omega)] at hv
  rw [get_nonneg (by omega) b2] at hr
  simp at hv hr
  rw [← hv, ← hr]

theorem tick_at_sqrt_price_total {p : Nat} (h1 : MIN_SQRT_PRICE ≤ p) (h2 : p ≤ MAX_SQRT_PRICE) :
    ∃ t, get_tick_at_sqrt_price p = some t := by
  obtain ⟨t, ht, _⟩ := tick_at_spec ⟨h1, h2⟩
  exact ⟨t, ht⟩

theorem tick_at_sqrt_price_out_of_range {p : Nat} (h : p < MIN_SQRT_PRICE ∨ MAX_SQRT_PRICE < p) : get_tick_at_sqrt_price p = none :=
  tick_at_out_of_range (by omega)

theorem tick_at_sqrt_price_bounds {p : Nat} {t : Int} (h : get_tick_at_sqrt_price p = some t) :
    MIN_TICK ≤ t ∧ t ≤ MAX_TICK ∧ (∃ v, get_sqrt_price_at_tick t = some v ∧ v ≤ p) ∧
    (t < MAX_TICK → ∃ w, get_sqrt_price_at_tick (t + 1) = some w ∧ p < w) ∧ (t = MAX_TICK → p = MAX_SQRT_PRICE) := by
  by_cases hr : MIN_SQRT_PRICE ≤ p ∧ p ≤ MAX_SQRT_PRICE
  · obtain ⟨t', ht', a, b, c, d⟩ := tick_at_spec hr
    rw [ht'] at h
    have : t' = t := by simpa using h
    subst this
    refine ⟨a, b, ⟨sp t', get_range ⟨a, b⟩, c⟩, ?_, ?_⟩
    · intro hlt
      rcases d with hd | hd
      · omega
      · exact ⟨sp (t' + 1), get_range ⟨by omega, by omega⟩, hd⟩
    · intro he
      have h1 := sp_in_band ⟨a, b⟩
      have h2 : sp t' = MAX_SQRT_PRICE := by rw [he]; exact sp_max
      omega
  · rw [tick_at_out_of_range hr] at h; simp at h

theorem tick_at_sqrt_price_largest {p : Nat} {t : Int} (h : get_tick_at_sqrt_price p = some t) {t' : Int} {v' : Nat}
    (hv : get_sqrt_price_at_tick t' = some v') (hle : v' ≤ p) : t' ≤ t := by
  obtain ⟨a, b, ⟨v, hv0, hvp⟩, hnext, hmax⟩ := tick_at_sqrt_price_bounds h
  obtain ⟨a', b', c'⟩ := get_eq_some hv
  subst c'
  by_cases hlt : t < t'
  · have hlt2 : t < MAX_TICK := by omega
    obtain ⟨w, hw, hpw⟩ := hnext hlt2
    obtain ⟨_, _, cw⟩ := get_eq_some hw
    have : sp (t + 1) ≤ sp t' := by
      rcases Int.lt_or_eq_of_le (show t + 1 ≤ t' by omega) with hl | he
      · exact Nat.le_of_lt (sp_strict (by omega) b' hl)
      · rw [he]; exact Nat.le_refl _
    omega
  · omega

theorem tick_at_sqrt_price_round_trip {t : Int} {v : Nat} (hv : get_sqrt_price_at_tick t = some v) :
    get_tick_at_sqrt_price v = some t := by
  obtain ⟨a, b, c⟩ := get_eq_some hv
  have hr := sp_in_band ⟨a, b⟩
  subst c
  obtain ⟨t', ht', a', b', c', d'⟩ := tick_at_spec (p := sp t) hr
  have h1 : t ≤ t' := tick_at_sqrt_price_largest ht' (get_range ⟨a, b⟩) (Nat.le_refl _)
  have h2 : t' ≤ t := by
    by_cases hl : t < t'
    · have := sp_strict a b' hl
      omega
    · omega
  have : t' = t := by omega
  rw [this] at ht'; exact ht'

theorem sqrt_price_below_exact {t : Int} {v : Nat} (h0 : 0 ≤ t) (hv : get_sqrt_price_at_tick t = some v) :
    v ^ 2 * 10000 ^ t.toNat ≤ 10001 ^ t.toNat * 2 ^ 128 := by
  obtain ⟨a, b, c⟩ := get_eq_some hv
  have e2 : MAX_TICK = 443636 := rfl
  have hv' : v = px t.natAbs := by
    rw [get_nonneg h0 b] at hv; simpa using hv.symm
  have hn : t.natAbs < 2 ^ 20 := by omega
  have := px_below_exact hn
  rw [hv']
  have e : t.toNat = t.natAbs := by omega
  rw [e]; exact this

theorem sqrt_price_loop_error {t : Int} {v : Nat} (h0 : 0 ≤ t) (hv : get_sqrt_price_at_tick t = some v) :
    v * 2 ^ (64 * set_bit_count t.natAbs) ≤ ratio_product t.natAbs ∧
    ratio_product t.natAbs * (2 ^ 64 - set_bit_count t.natAbs) ≤ v * 2 ^ (64 * set_bit_count t.natAbs) * 2 ^ 64 := by
  obtain ⟨a, b, c⟩ := get_eq_some hv
  have hv' : v = px t.natAbs := by
    rw [get_nonneg h0 b] at hv; simpa using hv.symm
  have := tl_err t.natAbs 20 0 Q64 Q64 0 (by omega) (Nat.le_refl _) (by simp [Q64]) (by simp [Q64]) (by simp [Q64])
  rw [Nat.shiftRight_zero] at this
  unfold ratio_product set_bit_count
  rw [hv']
  exact this

end RomeDexClmm.Proof
