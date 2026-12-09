-- The proofs of the theorems pinned in Challenge.lean (formal/comparator.json): the same names, the same statements. The helper lemmas are free.
import RomeDexFees.Spec
import RomeDexFees.Instances

namespace RomeDexFees.Proof
open RomeDexFees

/-! Facts about the checked operations: a call that returned a value did exactly the exact arithmetic. -/

theorem ca_eq {a b c : Nat} (h : checked_add a b = some c) : c = a + b := by
  unfold checked_add at h; split at h <;> simp_all

theorem cs_eq {a b c : Nat} (h : checked_sub a b = some c) : b ≤ a ∧ c = a - b := by
  unfold checked_sub at h; split at h <;> simp_all

theorem cm_eq {a b c : Nat} (h : checked_mul a b = some c) : c = a * b := by
  unfold checked_mul at h; split at h <;> simp_all

theorem cd_eq {a b c : Nat} (h : checked_div a b = some c) : b ≠ 0 ∧ c = a / b := by
  unfold checked_div at h; split at h <;> simp_all

theorem cr_eq {a b c : Nat} (h : checked_rem a b = some c) : b ≠ 0 ∧ c = a % b := by
  unfold checked_rem at h; split at h <;> simp_all

theorem mz_eq {x y : Nat} (h : map_zero_to_none x = some y) : x ≠ 0 ∧ y = x := by
  unfold map_zero_to_none at h; split at h <;> simp_all

/-! Rounding up. -/

/-- `q = ceil(a / b)`, as two bounds: `a ≤ q * b < a + b`. -/
theorem ceil_bounds {a b q : Nat} (hb : 0 < b) (h : q = (a + b - 1) / b) : a ≤ q * b ∧ q * b < a + b := by
  subst h
  have h1 := Nat.div_add_mod (a + b - 1) b
  have h2 := Nat.mod_lt (a + b - 1) hb
  rw [Nat.mul_comm] at h1
  omega

/-- Rounding up is the least `q` with `a ≤ q * b`. -/
theorem ceil_least {a b q c : Nat} (h : q * b < a + b) (hc : a ≤ c * b) : q ≤ c := by
  rcases Nat.lt_or_ge c q with hlt | hge
  · have : (c + 1) * b ≤ q * b := Nat.mul_le_mul_right b hlt
    rw [Nat.add_mul] at this
    omega
  · exact hge

theorem ceil_div_spec {a b g : Nat} (h : ceil_div a b = some g) : 0 < b ∧ a ≤ g * b ∧ g * b < a + b := by
  unfold ceil_div at h
  split at h; · simp at h
  rename_i s hs
  split at h; · simp at h
  rename_i t ht
  have hs' := ca_eq hs
  have ht' := cs_eq ht
  have hd := cd_eq h
  have hb : 0 < b := Nat.pos_of_ne_zero hd.1
  have := ceil_bounds (a := a) (b := b) (q := g) hb (by rw [hd.2, ht'.2, hs'])
  exact ⟨hb, this⟩

theorem checked_ceil_div_spec {a b q r : Nat} (h : checked_ceil_div a b = some (q, r)) :
    0 < b ∧ a ≤ q * b ∧ q * b < a + b := by
  unfold checked_ceil_div at h
  split at h; · simp at h
  rename_i q0 hq0
  have hd := cd_eq hq0
  have hb : 0 < b := Nat.pos_of_ne_zero hd.1
  have e1 := Nat.div_add_mod a b
  have e2 := Nat.mod_lt a hb
  rw [Nat.mul_comm, ← hd.2] at e1
  split at h; · simp at h
  split at h; · simp at h
  rename_i rem hrem
  have hr := cr_eq hrem
  rw [← hr.2] at e1
  split at h
  · split at h; · simp at h
    rename_i q1 hq1
    have h1 : q1 = q0 + 1 := ca_eq hq1
    have h1b : q1 * b = q0 * b + b := by rw [h1, Nat.add_mul, Nat.one_mul]
    split at h; · simp at h
    split at h; · simp at h
    split at h
    · split at h; · simp at h
      simp at h
      obtain ⟨rfl, _⟩ := h
      refine ⟨hb, ?_, ?_⟩ <;> omega
    · simp at h
      obtain ⟨rfl, _⟩ := h
      refine ⟨hb, ?_, ?_⟩ <;> omega
  · simp at h
    obtain ⟨rfl, _⟩ := h
    refine ⟨hb, ?_, ?_⟩ <;> omega

/-! The arithmetic of the two gross-up shapes, on plain naturals. -/

/-- One fee: when the input `g` is at least `ceil(p * d / (d - n))` (with `m = d - n`), it is above `p`. -/
theorem single_gt (n m p g : Nat) (hn : 0 < n) (hp : 0 < p) (hg : p * (n + m) ≤ g * m) : p < g := by
  have h1 : p * m < g * m := by
    have : 0 < p * n := Nat.mul_pos hp hn
    rw [Nat.mul_add] at hg
    omega
  exact Nat.lt_of_mul_lt_mul_right h1

/-- One fee: after the fee `max 1 (g * n / d)` the input `g` still holds `p`. -/
theorem single_arith (n m p g a : Nat) (hn : 0 < n) (hm : 0 < m) (hp : 0 < p)
    (hg : p * (n + m) ≤ g * m) (ha : a * (n + m) ≤ g * n) : p < g ∧ p + max 1 a ≤ g := by
  have hpg : p < g := single_gt n m p g hn hp hg
  obtain ⟨e, rfl⟩ : ∃ e, g = p + e := ⟨g - p, by omega⟩
  refine ⟨hpg, ?_⟩
  have he : a ≤ e := by
    rcases Nat.lt_or_ge e a with hlt | hge
    · have h1 : (e + 1) * (n + m) ≤ a * (n + m) := Nat.mul_le_mul_right (n + m) hlt
      simp only [Nat.add_mul, Nat.mul_add, Nat.one_mul] at h1 hg ha
      omega
    · exact hge
  have : 0 < e := by omega
  omega

/-- Two fees (`N = tn * od + on * td`, `D = td * od`, `D = N + m`). Each fee is `max 1 floor(g * n / d)`; the sum still fits in `g - p`. -/
theorem combined_arith (tn td on od N D m p g a b : Nat) (htn : 0 < tn) (hon : 0 < on) (htd : 0 < td) (hod : 0 < od)
    (hN : N = tn * od + on * td) (hD : D = td * od) (hDm : D = N + m)
    (hp : 0 < p) (hg2 : p + 2 ≤ g) (hg : p * D ≤ g * m)
    (ha : a * td ≤ g * tn) (hb : b * od ≤ g * on) : p + max 1 a + max 1 b ≤ g := by
  obtain ⟨e, rfl⟩ : ∃ e, g = p + e := ⟨g - p, by omega⟩
  -- e * m ≥ p * N
  have key : p * N ≤ e * m := by
    have : p * (N + m) ≤ (p + e) * m := by rw [← hDm]; exact hg
    simp only [Nat.add_mul, Nat.mul_add] at this
    omega
  -- (a + b) * D ≤ g * N, and g * N ≤ e * D
  have hgN : (p + e) * N ≤ e * D := by
    have : (p + e) * N = p * N + e * N := by rw [Nat.add_mul]
    have h2 : e * D = e * N + e * m := by rw [hDm, Nat.mul_add]
    omega
  have haD : a * D ≤ (p + e) * tn * od := by
    rw [hD, ← Nat.mul_assoc, Nat.mul_assoc a td od, Nat.mul_comm td od, ← Nat.mul_assoc]
    calc a * od * td = a * td * od := by rw [Nat.mul_right_comm]
      _ ≤ (p + e) * tn * od := Nat.mul_le_mul_right od ha
  have hbD : b * D ≤ (p + e) * on * td := by
    rw [hD]
    calc b * (td * od) = b * od * td := by rw [Nat.mul_comm td od, ← Nat.mul_assoc]
      _ ≤ (p + e) * on * td := Nat.mul_le_mul_right td hb
  have hgN' : (p + e) * N = (p + e) * tn * od + (p + e) * on * td := by
    rw [hN, Nat.mul_add, Nat.mul_assoc, Nat.mul_assoc]
  have hD0 : 0 < D := by rw [hD]; exact Nat.mul_pos htd hod
  have hge0 : 0 < (p + e) * tn * od := Nat.mul_pos (Nat.mul_pos (by omega) htn) hod
  have hge1 : 0 < (p + e) * on * td := Nat.mul_pos (Nat.mul_pos (by omega) hon) htd
  -- (a + b) ≤ e
  have hab : a + b ≤ e := by
    have : (a + b) * D ≤ e * D := by rw [Nat.add_mul]; omega
    exact Nat.le_of_mul_le_mul_right this hD0
  rcases Nat.eq_zero_or_pos a with ha0 | ha0
  · rcases Nat.eq_zero_or_pos b with hb0 | hb0
    · subst ha0; subst hb0; omega
    · -- a = 0: the first fee is bumped to 1; b < e because g * tn * od > 0
      subst ha0
      have : b * D < e * D := by omega
      have hbe : b < e := Nat.lt_of_mul_lt_mul_right this
      omega
  · rcases Nat.eq_zero_or_pos b with hb0 | hb0
    · subst hb0
      have : a * D < e * D := by omega
      have hae : a < e := Nat.lt_of_mul_lt_mul_right this
      omega
    · omega

/-! The fee functions, as what a returned value says. -/

theorem cf_spec {a n d x : Nat} (h : calculate_fee a n d = some x) :
    ((n = 0 ∨ a = 0) ∧ x = 0) ∨ (n ≠ 0 ∧ a ≠ 0 ∧ d ≠ 0 ∧ x = max 1 (a * n / d)) := by
  unfold calculate_fee at h
  split at h
  · rename_i hc
    simp at h
    exact Or.inl ⟨hc, h.symm⟩
  · rename_i hc
    split at h; · simp at h
    rename_i p hp
    split at h; · simp at h
    rename_i fee hfee
    have e1 := cm_eq hp
    have e2 := cd_eq hfee
    right
    have hn : n ≠ 0 := fun h0 => hc (Or.inl h0)
    have ha : a ≠ 0 := fun h0 => hc (Or.inr h0)
    refine ⟨hn, ha, e2.1, ?_⟩
    have : fee = a * n / d := by rw [e2.2, e1]
    split at h
    · simp at h; omega
    · simp at h; omega

theorem pf_spec {p n d g : Nat} (h : pre_fee_amount p n d = some g) :
    ((n = 0 ∨ d = 0) ∧ g = p) ∨
    ((n ≠ 0 ∧ d ≠ 0) ∧ (n = d ∨ p = 0) ∧ g = 0) ∨
    (n ≠ 0 ∧ d ≠ 0 ∧ p ≠ 0 ∧ ∃ m, d = n + m ∧ 0 < m ∧ p * d ≤ g * m) := by
  unfold pre_fee_amount at h
  split at h
  · rename_i hc
    simp at h
    exact Or.inl ⟨hc, h.symm⟩
  · rename_i hc
    have hc := not_or.mp hc
    split at h
    · rename_i hc2
      simp at h
      exact Or.inr (Or.inl ⟨⟨hc.1, hc.2⟩, hc2, h.symm⟩)
    · rename_i hc2
      have hc2 := not_or.mp hc2
      split at h; · simp at h
      rename_i numer hnum
      split at h; · simp at h
      rename_i den hden
      have e1 := cm_eq hnum
      have e2 := cs_eq hden
      have e3 := ceil_div_spec h
      right; right
      refine ⟨hc.1, hc.2, hc2.2, den, ?_, e3.1, ?_⟩
      · omega
      · have := e3.2.1
        rw [e1] at this
        exact this

theorem vf_spec {n d : Nat} (h : validate_fraction n d = true) : (n = 0 ∧ d = 0) ∨ n < d := by
  unfold validate_fraction at h
  split at h
  · rename_i hc; exact Or.inl ⟨hc.2, hc.1⟩
  · split at h
    · simp at h
    · rename_i hc; right; omega

theorem validate_spec {f : Fees} (h : f.validate = true) :
    ((f.trade_fee_numerator = 0 ∧ f.trade_fee_denominator = 0) ∨ f.trade_fee_numerator < f.trade_fee_denominator) ∧
    ((f.owner_trade_fee_numerator = 0 ∧ f.owner_trade_fee_denominator = 0) ∨ f.owner_trade_fee_numerator < f.owner_trade_fee_denominator) := by
  unfold Fees.validate at h
  simp only [Bool.and_eq_true] at h
  exact ⟨vf_spec h.1.1.1, vf_spec h.1.1.2⟩

/-! One fee on the grossed-up input. -/

theorem single_branch {n d p g x : Nat} (hv : (n = 0 ∧ d = 0) ∨ n < d)
    (hpf : pre_fee_amount p n d = some g) (hx : calculate_fee g n d = some x) :
    p + x ≤ g ∧ (n ≠ 0 → 0 < p → p < g) ∧ (0 < p → 0 < g) := by
  have hx' := cf_spec hx
  rcases pf_spec hpf with ⟨hc, rfl⟩ | ⟨⟨hn, hd⟩, hc, rfl⟩ | ⟨hn, hd, hp, m, hdm, hm, hg⟩
  · have hn0 : n = 0 := by omega
    rcases hx' with ⟨_, rfl⟩ | ⟨hn', _⟩
    · refine ⟨by omega, fun h => absurd hn0 h, fun h => h⟩
    · exact absurd hn0 hn'
  · have hp0 : p = 0 := by omega
    subst hp0
    rcases hx' with ⟨_, rfl⟩ | ⟨_, ha, _⟩
    · exact ⟨by omega, by omega, by omega⟩
    · exact absurd rfl ha
  · subst hdm
    have hnpos : 0 < n := Nat.pos_of_ne_zero hn
    have hppos : 0 < p := Nat.pos_of_ne_zero hp
    have ha : (g * n / (n + m)) * (n + m) ≤ g * n := Nat.div_mul_le_self _ _
    have h := single_arith n m p g (g * n / (n + m)) hnpos hm hppos hg ha
    rcases hx' with ⟨hc, _⟩ | ⟨_, _, _, rfl⟩
    · rcases hc with hc | hc
      · exact absurd hc hn
      · omega
    · exact ⟨h.2, fun _ _ => h.1, fun _ => by omega⟩

/-- The gross-up, as what a returned value says. -/
theorem ptfa_spec {f : Fees} {p g : Nat} (h : f.pre_trading_fee_amount p = some g) :
    ((f.trade_fee_numerator = 0 ∨ f.trade_fee_denominator = 0) ∧
      pre_fee_amount p f.owner_trade_fee_numerator f.owner_trade_fee_denominator = some g) ∨
    (¬ (f.trade_fee_numerator = 0 ∨ f.trade_fee_denominator = 0) ∧
      (f.owner_trade_fee_numerator = 0 ∨ f.owner_trade_fee_denominator = 0) ∧
      pre_fee_amount p f.trade_fee_numerator f.trade_fee_denominator = some g) ∨
    (¬ (f.trade_fee_numerator = 0 ∨ f.trade_fee_denominator = 0) ∧
      ¬ (f.owner_trade_fee_numerator = 0 ∨ f.owner_trade_fee_denominator = 0) ∧
      ∃ g0, pre_fee_amount p (f.trade_fee_numerator * f.owner_trade_fee_denominator +
          f.owner_trade_fee_numerator * f.trade_fee_denominator)
          (f.trade_fee_denominator * f.owner_trade_fee_denominator) = some g0 ∧
        (g0 = 0 → g = 0) ∧ (g0 ≠ 0 → g = max g0 (p + 2))) := by
  unfold Fees.pre_trading_fee_amount at h
  split at h
  · rename_i hc; exact Or.inl ⟨hc, h⟩
  · rename_i hc1
    split at h
    · rename_i hc2; exact Or.inr (Or.inl ⟨hc1, hc2, h⟩)
    · rename_i hc2
      right; right
      refine ⟨hc1, hc2, ?_⟩
      split at h; · simp at h
      rename_i a ha
      split at h; · simp at h
      rename_i b hb
      split at h; · simp at h
      rename_i cn hcn
      split at h; · simp at h
      rename_i cd hcd
      split at h; · simp at h
      rename_i g0 hg0
      have ea := cm_eq ha
      have eb := cm_eq hb
      have ecn := ca_eq hcn
      have ecd := cm_eq hcd
      subst ea eb ecn ecd
      split at h
      · rename_i hz
        simp at h
        exact ⟨g0, hg0, fun _ => h.symm, fun hne => absurd hz hne⟩
      · rename_i hz
        split at h; · simp at h
        rename_i p2 hp2
        have e2 := ca_eq hp2
        simp at h
        exact ⟨g0, hg0, fun h0 => absurd h0 hz, fun _ => by rw [← h, e2]⟩

theorem pf_pos {p n d g : Nat} (hpf : pre_fee_amount p n d = some g) (hn : 0 < n) (hnd : n < d) (hp : 0 < p) :
    ∃ m, d = n + m ∧ 0 < m ∧ p * d ≤ g * m ∧ g ≠ 0 := by
  rcases pf_spec hpf with ⟨hc, _⟩ | ⟨_, hc, _⟩ | ⟨_, _, _, m, hdm, hm, hg⟩
  · omega
  · omega
  · refine ⟨m, hdm, hm, hg, ?_⟩
    rintro rfl
    have : 0 < p * d := Nat.mul_pos hp (by omega)
    omega

theorem cf_zero {a n d x : Nat} (h : calculate_fee a n d = some x) (hz : n = 0 ∨ a = 0) : x = 0 := by
  rcases cf_spec h with ⟨_, rfl⟩ | ⟨hn, ha, _⟩
  · rfl
  · rcases hz with hz | hz
    · exact absurd hz hn
    · exact absurd hz ha

/-- The gross-up pays both fees: A3a, and A3b under the precondition. -/
theorem gross_up_fees {f : Fees} (hv : f.validate = true) {post gross tf ow : Nat}
    (hg : f.pre_trading_fee_amount post = some gross)
    (ht : f.trading_fee gross = some tf) (ho : f.owner_trading_fee gross = some ow) :
    tf + ow ≤ gross ∧ (f.combined_below_one → post + tf + ow ≤ gross) := by
  obtain ⟨hvt, hvo⟩ := validate_spec hv
  unfold Fees.trading_fee at ht
  unfold Fees.owner_trading_fee at ho
  rcases ptfa_spec hg with ⟨hc, hpf⟩ | ⟨hc1, hc2, hpf⟩ | ⟨hc1, hc2, g0, hpf, hz, hnz⟩
  · have htn : f.trade_fee_numerator = 0 := by omega
    have htf : tf = 0 := cf_zero ht (Or.inl htn)
    have := single_branch hvo hpf ho
    exact ⟨by omega, fun _ => by omega⟩
  · have hon : f.owner_trade_fee_numerator = 0 := by omega
    have how : ow = 0 := cf_zero ho (Or.inl hon)
    have := single_branch hvt hpf ht
    exact ⟨by omega, fun _ => by omega⟩
  · have hc1 := not_or.mp hc1
    have hc2 := not_or.mp hc2
    have htn : 0 < f.trade_fee_numerator := Nat.pos_of_ne_zero hc1.1
    have htd : 0 < f.trade_fee_denominator := Nat.pos_of_ne_zero hc1.2
    have hon : 0 < f.owner_trade_fee_numerator := Nat.pos_of_ne_zero hc2.1
    have hod : 0 < f.owner_trade_fee_denominator := Nat.pos_of_ne_zero hc2.2
    have hlt1 : f.trade_fee_numerator < f.trade_fee_denominator := by omega
    have hlt2 : f.owner_trade_fee_numerator < f.owner_trade_fee_denominator := by omega
    by_cases h0 : g0 = 0
    · have hg0 := hz h0
      subst hg0
      have h1 : tf = 0 := cf_zero ht (Or.inr rfl)
      have h2 : ow = 0 := cf_zero ho (Or.inr rfl)
      refine ⟨by omega, fun hcb => ?_⟩
      -- the combined rate is below 1, so the gross-up of a positive amount is positive
      unfold Fees.combined_below_one at hcb
      rw [Nat.max_eq_left (show 1 ≤ f.owner_trade_fee_denominator by omega), Nat.max_eq_left (show 1 ≤ f.trade_fee_denominator by omega)] at hcb
      subst h0
      rcases pf_spec hpf with ⟨hc, _⟩ | ⟨_, hc, _⟩ | ⟨_, _, hp, m, hdm, hm, hg⟩
      · have : 0 < f.trade_fee_numerator * f.owner_trade_fee_denominator := Nat.mul_pos htn hod
        have : 0 < f.trade_fee_denominator * f.owner_trade_fee_denominator := Nat.mul_pos htd hod
        omega
      · omega
      · rw [Nat.zero_mul] at hg
        have : 0 < post * (f.trade_fee_denominator * f.owner_trade_fee_denominator) :=
          Nat.mul_pos (Nat.pos_of_ne_zero hp) (Nat.mul_pos htd hod)
        omega
    · have hge := hnz h0
      rcases pf_spec hpf with ⟨hc, _⟩ | ⟨_, hc, hg0⟩ | ⟨_, _, hp, m, hdm, hm, hgm⟩
      · have : 0 < f.trade_fee_numerator * f.owner_trade_fee_denominator := Nat.mul_pos htn hod
        have : 0 < f.trade_fee_denominator * f.owner_trade_fee_denominator := Nat.mul_pos htd hod
        omega
      · omega
      · have hpos : 0 < post := Nat.pos_of_ne_zero hp
        have hge2 : post + 2 ≤ gross := by omega
        have hgm' : post * (f.trade_fee_denominator * f.owner_trade_fee_denominator) ≤ gross * m :=
          Nat.le_trans hgm (Nat.mul_le_mul_right m (by omega))
        have hgpos : gross ≠ 0 := by omega
        have haa : (gross * f.trade_fee_numerator / f.trade_fee_denominator) * f.trade_fee_denominator ≤ gross * f.trade_fee_numerator :=
          Nat.div_mul_le_self _ _
        have hbb : (gross * f.owner_trade_fee_numerator / f.owner_trade_fee_denominator) * f.owner_trade_fee_denominator ≤ gross * f.owner_trade_fee_numerator :=
          Nat.div_mul_le_self _ _
        have ht' : tf = max 1 (gross * f.trade_fee_numerator / f.trade_fee_denominator) := by
          rcases cf_spec ht with ⟨hz, _⟩ | ⟨_, _, _, e⟩
          · omega
          · exact e
        have ho' : ow = max 1 (gross * f.owner_trade_fee_numerator / f.owner_trade_fee_denominator) := by
          rcases cf_spec ho with ⟨hz, _⟩ | ⟨_, _, _, e⟩
          · omega
          · exact e
        have key := combined_arith f.trade_fee_numerator f.trade_fee_denominator f.owner_trade_fee_numerator
          f.owner_trade_fee_denominator _ _ m post gross _ _ htn hon htd hod rfl rfl hdm hpos hge2 hgm' haa hbb
        exact ⟨by omega, fun _ => by omega⟩

/-- A3c: a positive amount with a fee that applies needs a larger input. -/
theorem gross_gt {f : Fees} (hv : f.validate = true) (hc : f.combined_below_one)
    (hactive : (f.trade_fee_numerator ≠ 0 ∧ f.trade_fee_denominator ≠ 0) ∨
      (f.owner_trade_fee_numerator ≠ 0 ∧ f.owner_trade_fee_denominator ≠ 0))
    {post gross : Nat} (hpos : 0 < post) (hg : f.pre_trading_fee_amount post = some gross) : post < gross := by
  obtain ⟨hvt, hvo⟩ := validate_spec hv
  -- one fee on its own: the input is above the amount
  have single : ∀ n d : Nat, ((n = 0 ∧ d = 0) ∨ n < d) → n ≠ 0 → d ≠ 0 →
      pre_fee_amount post n d = some gross → post < gross := by
    intro n d hvn hn hd hpf
    rcases pf_spec hpf with ⟨hc0, _⟩ | ⟨_, hc0, _⟩ | ⟨_, _, hp, m, hdm, hm, hgm⟩
    · omega
    · omega
    · subst hdm
      exact single_gt n m post gross (Nat.pos_of_ne_zero hn) hpos hgm
  rcases ptfa_spec hg with ⟨hc1, hpf⟩ | ⟨hc1, hc2, hpf⟩ | ⟨hc1, hc2, g0, hpf, hz, hnz⟩
  · have : f.owner_trade_fee_numerator ≠ 0 ∧ f.owner_trade_fee_denominator ≠ 0 := by omega
    exact single _ _ hvo this.1 this.2 hpf
  · have : f.trade_fee_numerator ≠ 0 ∧ f.trade_fee_denominator ≠ 0 := by omega
    exact single _ _ hvt this.1 this.2 hpf
  · have hc1 := not_or.mp hc1
    have hc2 := not_or.mp hc2
    have htn : 0 < f.trade_fee_numerator := Nat.pos_of_ne_zero hc1.1
    have htd : 0 < f.trade_fee_denominator := Nat.pos_of_ne_zero hc1.2
    have hon : 0 < f.owner_trade_fee_numerator := Nat.pos_of_ne_zero hc2.1
    have hod : 0 < f.owner_trade_fee_denominator := Nat.pos_of_ne_zero hc2.2
    unfold Fees.combined_below_one at hc
    rw [Nat.max_eq_left (show 1 ≤ f.owner_trade_fee_denominator by omega), Nat.max_eq_left (show 1 ≤ f.trade_fee_denominator by omega)] at hc
    have h1 : 0 < f.trade_fee_numerator * f.owner_trade_fee_denominator := Nat.mul_pos htn hod
    have h2 : 0 < f.trade_fee_denominator * f.owner_trade_fee_denominator := Nat.mul_pos htd hod
    rcases pf_spec hpf with ⟨hc0, _⟩ | ⟨_, hc0, hg0⟩ | ⟨_, _, hp, m, hdm, hm, hgm⟩
    · omega
    · omega
    · have hne : g0 ≠ 0 := by
        rintro rfl
        rw [Nat.zero_mul] at hgm
        have : 0 < post * (f.trade_fee_denominator * f.owner_trade_fee_denominator) := Nat.mul_pos hpos h2
        omega
      have := hnz hne
      omega

/-- The other side of the precondition: both fees apply and the combined fee is 1 or more, so the gross-up of a positive amount is 0. -/
theorem gross_free {f : Fees} (hboth : f.trade_fee_numerator ≠ 0 ∧ f.trade_fee_denominator ≠ 0 ∧
      f.owner_trade_fee_numerator ≠ 0 ∧ f.owner_trade_fee_denominator ≠ 0)
    (hn : ¬ f.combined_below_one) {post gross : Nat} (hpos : 0 < post)
    (hg : f.pre_trading_fee_amount post = some gross) : gross = 0 := by
  have htn : 0 < f.trade_fee_numerator := Nat.pos_of_ne_zero hboth.1
  have htd : 0 < f.trade_fee_denominator := Nat.pos_of_ne_zero hboth.2.1
  have hon : 0 < f.owner_trade_fee_numerator := Nat.pos_of_ne_zero hboth.2.2.1
  have hod : 0 < f.owner_trade_fee_denominator := Nat.pos_of_ne_zero hboth.2.2.2
  unfold Fees.combined_below_one at hn
  rw [Nat.max_eq_left (show 1 ≤ f.owner_trade_fee_denominator by omega), Nat.max_eq_left (show 1 ≤ f.trade_fee_denominator by omega)] at hn
  rcases ptfa_spec hg with ⟨hc1, _⟩ | ⟨hc1, hc2, _⟩ | ⟨_, _, g0, hpf, hz, hnz⟩
  · omega
  · omega
  · by_cases h0 : g0 = 0
    · exact hz h0
    · exfalso
      rcases pf_spec hpf with ⟨hc0, _⟩ | ⟨_, hc0, hg0⟩ | ⟨_, _, hp, m, hdm, hm, hgm⟩
      · have : 0 < f.trade_fee_numerator * f.owner_trade_fee_denominator := Nat.mul_pos htn hod
        have : 0 < f.trade_fee_denominator * f.owner_trade_fee_denominator := Nat.mul_pos htd hod
        omega
      · omega
      · omega

/-! The swaps, as what a returned value says. -/

theorem ste_spec {d s t : Nat} {c : SwapWithoutFeesResult} (h : constant_product.swap_to_exact_out d s t = some c) :
    d < t ∧ c.destination_amount_swapped = d ∧ s * t ≤ (s + c.source_amount_swapped) * (t - d) := by
  unfold constant_product.swap_to_exact_out at h
  split at h; · simp at h
  rename_i hge
  split at h; · simp at h
  rename_i inv hinv
  split at h; · simp at h
  rename_i nd hnd
  split at h; · simp at h
  rename_i q r hq
  split at h; · simp at h
  rename_i dd hdd
  split at h; · simp at h
  rename_i pin hpin
  simp at h
  subst h
  have e1 := cm_eq hinv
  have e2 := cs_eq hnd
  have e3 := checked_ceil_div_spec hq
  have e4 := cs_eq hdd
  have e5 := mz_eq hpin
  refine ⟨by omega, rfl, ?_⟩
  have : s + pin = q := by omega
  show s * t ≤ (s + pin) * (t - d)
  rw [this, ← e2.2, ← e1]
  exact e3.2.1

theorem sfeo_spec {f : Fees} {d s t : Nat} {r : SwapResult} (h : SwapCurve.swap_for_exact_out f d s t = some r) :
    ∃ c : SwapWithoutFeesResult, constant_product.swap_to_exact_out d s t = some c ∧
      f.pre_trading_fee_amount c.source_amount_swapped = some r.source_amount_swapped ∧
      f.trading_fee r.source_amount_swapped = some r.trade_fee ∧
      f.owner_trading_fee r.source_amount_swapped = some r.owner_fee ∧
      r.new_swap_source_amount = s + r.source_amount_swapped ∧
      r.new_swap_destination_amount = t - d ∧ r.destination_amount_swapped = d := by
  unfold SwapCurve.swap_for_exact_out at h
  split at h; · simp at h
  rename_i c hc
  have hc' := ste_spec hc
  split at h; · simp at h
  rename_i g hg
  split at h; · simp at h
  rename_i tf htf
  split at h; · simp at h
  rename_i ow how
  split at h; · simp at h
  rename_i ns hns
  split at h; · simp at h
  rename_i nd hnd
  simp at h
  subst h
  have e1 := ca_eq hns
  have e2 := cs_eq hnd
  refine ⟨c, hc, hg, htf, how, e1, ?_, hc'.2.1⟩
  show nd = t - d
  rw [e2.2, hc'.2.1]

theorem swap_spec {f : Fees} {a s t : Nat} {back : SwapResult} (h : SwapCurve.swap f a s t = some back) :
    ∃ tf ow, f.trading_fee a = some tf ∧ f.owner_trading_fee a = some ow ∧ tf + ow ≤ a ∧
      back.trade_fee = tf ∧ back.owner_fee = ow ∧
      ∃ w : SwapWithoutFeesResult, constant_product.swap (a - (tf + ow)) s t = some w ∧
        back.destination_amount_swapped = w.destination_amount_swapped := by
  unfold SwapCurve.swap at h
  split at h; · simp at h
  rename_i tf htf
  split at h; · simp at h
  rename_i ow how
  split at h; · simp at h
  rename_i total htotal
  split at h; · simp at h
  rename_i less hless
  split at h; · simp at h
  rename_i w hw
  split at h; · simp at h
  split at h; · simp at h
  split at h; · simp at h
  simp at h
  subst h
  have e1 := ca_eq htotal
  have e2 := cs_eq hless
  subst e1
  refine ⟨tf, ow, htf, how, e2.1, rfl, rfl, w, ?_, rfl⟩
  rw [← e2.2]; exact hw

theorem cp_swap_spec {l s t : Nat} {w : SwapWithoutFeesResult} (h : constant_product.swap l s t = some w) :
    ∃ q rhs, checked_ceil_div (s * t) (s + l) = some (q, rhs) ∧ w.destination_amount_swapped = t - q := by
  unfold constant_product.swap at h
  split at h; · simp at h
  rename_i inv hinv
  split at h; · simp at h
  rename_i ns hns
  split at h; · simp at h
  rename_i q rhs hq
  split at h; · simp at h
  split at h; · simp at h
  rename_i dd hdd
  split at h; · simp at h
  rename_i dest hdest
  simp at h
  subst h
  have e1 := cm_eq hinv
  have e2 := ca_eq hns
  have e3 := cs_eq hdd
  have e4 := mz_eq hdest
  refine ⟨q, rhs, ?_, ?_⟩
  · rw [← e1, ← e2]; exact hq
  · show dest = t - q
    omega

/-! The converse of the specs: when the inputs are in range the checked operations return a value. -/

theorem ca_some {a b : Nat} (h : a + b ≤ U128_MAX) : checked_add a b = some (a + b) := by
  unfold checked_add; simp [h]

theorem cs_some {a b : Nat} (h : b ≤ a) : checked_sub a b = some (a - b) := by
  unfold checked_sub; simp [h]

theorem cm_some {a b : Nat} (h : a * b ≤ U128_MAX) : checked_mul a b = some (a * b) := by
  unfold checked_mul; simp [h]

theorem cd_some {a b : Nat} (h : b ≠ 0) : checked_div a b = some (a / b) := by
  unfold checked_div; simp [h]

theorem cr_some {a b : Nat} (h : b ≠ 0) : checked_rem a b = some (a % b) := by
  unfold checked_rem; simp [h]

theorem mz_some {x : Nat} (h : x ≠ 0) : map_zero_to_none x = some x := by
  unfold map_zero_to_none; simp [h]

theorem ca_le {a b c : Nat} (h : checked_add a b = some c) : c ≤ U128_MAX := by
  by_cases hh : a + b ≤ U128_MAX
  · rw [ca_some hh] at h; cases h; exact hh
  · unfold checked_add at h; simp [hh] at h

theorem cm_le {a b c : Nat} (h : checked_mul a b = some c) : c ≤ U128_MAX := by
  by_cases hh : a * b ≤ U128_MAX
  · rw [cm_some hh] at h; cases h; exact hh
  · unfold checked_mul at h; simp [hh] at h

/-- `checked_ceil_div a b` returns a value whenever `0 < b ≤ a ≤ u128::MAX`: the quotient `q` rounded up, and the divisor `r` that gives it with the
    least loss (`r` rounded up from `a / q`). -/
theorem cc_full {a b : Nat} (hb : 0 < b) (hba : b ≤ a) (ha : a ≤ U128_MAX) :
    ∃ q r, checked_ceil_div a b = some (q, r) ∧ a ≤ q * b ∧ q * b < a + b ∧ a ≤ r * q ∧ r * q < a + q := by
  have e1 := Nat.div_add_mod' a b
  have e2 := Nat.mod_lt a hb
  have hq0 : 1 ≤ a / b := (Nat.le_div_iff_mul_le hb).2 (by omega)
  have hbne : b ≠ 0 := by omega
  have hd0 : a / b ≠ 0 := by omega
  have hb1 : 1 * b ≤ a / b * b := Nat.mul_le_mul_right b hq0
  by_cases hrem : 0 < a % b
  · have hqa : a / b + 1 ≤ U128_MAX := by
      have : a / b ≤ a / b * b := by
        calc a / b = a / b * 1 := (Nat.mul_one _).symm
          _ ≤ a / b * b := Nat.mul_le_mul_left _ hb
      omega
    have e1' := Nat.div_add_mod' a (a / b + 1)
    have e2' := Nat.mod_lt a (show 0 < a / b + 1 by omega)
    have hq2 : 2 ≤ a / b + 1 := by omega
    have hmul2 : a / (a / b + 1) * 2 ≤ a / (a / b + 1) * (a / b + 1) := Nat.mul_le_mul_left _ hq2
    have hqne : a / b + 1 ≠ 0 := by omega
    have hbq : (a / b + 1) * b = a / b * b + b := by rw [Nat.add_mul, Nat.one_mul]
    by_cases hrem1 : 0 < a % (a / b + 1)
    · have hr1 : a / (a / b + 1) + 1 ≤ U128_MAX := by omega
      refine ⟨a / b + 1, a / (a / b + 1) + 1, ?_, ?_, ?_, ?_, ?_⟩
      · unfold checked_ceil_div
        simp only [cd_some hbne, cr_some hbne, hd0, hrem, ca_some hqa, cd_some hqne, cr_some hqne, hrem1, ca_some hr1]
        simp
      · omega
      · omega
      · rw [Nat.add_mul]; omega
      · rw [Nat.add_mul]; omega
    · have hz : a % (a / b + 1) = 0 := by omega
      refine ⟨a / b + 1, a / (a / b + 1), ?_, ?_, ?_, ?_, ?_⟩
      · unfold checked_ceil_div
        simp only [cd_some hbne, cr_some hbne, hd0, hrem, ca_some hqa, cd_some hqne, cr_some hqne, hz]
        simp
      · omega
      · omega
      · omega
      · omega
  · have hz : a % b = 0 := by omega
    refine ⟨a / b, b, ?_, ?_, ?_, ?_, ?_⟩
    · unfold checked_ceil_div
      simp only [cd_some hbne, cr_some hbne, hd0, hz]
      simp
    · omega
    · omega
    · rw [Nat.mul_comm]; omega
    · rw [Nat.mul_comm]; omega

/-- A swap of `l` into a pool `(s, t)` returns a value when the new source holds the curve input for an output `t - u` below `t`, and fits. -/
theorem cp_swap_some {l s t u : Nat} (hk : s * t ≤ U128_MAX) (hsl : s + l ≤ U128_MAX) (hpos : 0 < s + l) (hle : s + l ≤ s * t)
    (hut : u < t) (hbig : s * t ≤ (s + l) * u) :
    ∃ w : SwapWithoutFeesResult, constant_product.swap l s t = some w ∧
      t - u ≤ w.destination_amount_swapped ∧ w.destination_amount_swapped ≤ t ∧ w.source_amount_swapped ≤ l := by
  obtain ⟨q, r, hq, h1, h2, h3, h4⟩ := cc_full hpos hle hk
  have hqu : q ≤ u := ceil_least h2 (by rw [Nat.mul_comm u (s + l)]; exact hbig)
  have hqpos : 0 < q := by
    refine Nat.pos_of_ne_zero fun h0 => ?_
    have hz : q = 0 := by omega
    subst hz
    rw [Nat.zero_mul] at h1
    omega
  have hrs : s ≤ r := by
    have : s * q ≤ r * q := Nat.le_trans (Nat.mul_le_mul_left s (by omega)) h3
    exact Nat.le_of_mul_le_mul_right this hqpos
  have hrb : r ≤ s + l := ceil_least h4 (by rw [Nat.mul_comm (s + l) q]; exact h1)
  have hqt : q ≤ t := by omega
  have hne : t - q ≠ 0 := by omega
  refine ⟨⟨r - s, t - q⟩, ?_, ?_, ?_, ?_⟩
  · unfold constant_product.swap
    simp only [cm_some hk, ca_some hsl, hq, cs_some hrs, cs_some hqt, mz_some hne]
  · show t - u ≤ t - q
    omega
  · show t - q ≤ t
    omega
  · show r - s ≤ l
    omega

/-- `SwapCurve::swap` returns a value when its fees are paid, the curve step returns one, and the sums fit. -/
theorem swap_some {f : Fees} {a tf ow s t u : Nat} (htf : f.trading_fee a = some tf) (how : f.owner_trading_fee a = some ow)
    (hfa : tf + ow ≤ a) (hk : s * t ≤ U128_MAX) (hsa : s + a ≤ U128_MAX)
    (hpos : 0 < s + (a - (tf + ow))) (hle : s + (a - (tf + ow)) ≤ s * t)
    (hut : u < t) (hbig : s * t ≤ (s + (a - (tf + ow))) * u) :
    ∃ back : SwapResult, SwapCurve.swap f a s t = some back := by
  obtain ⟨w, hw, h1, h2, h3⟩ := cp_swap_some (l := a - (tf + ow)) hk (by omega) hpos hle hut hbig
  have hfee : tf + ow ≤ U128_MAX := by omega
  have hws : w.source_amount_swapped + (tf + ow) ≤ U128_MAX := by omega
  have hsws : s + (w.source_amount_swapped + (tf + ow)) ≤ U128_MAX := by omega
  unfold SwapCurve.swap
  simp only [htf, how, ca_some hfee, cs_some hfa, hw, ca_some hws, ca_some hsws, cs_some h2]
  exact ⟨_, rfl⟩

theorem ste_bounds {d s t : Nat} {c : SwapWithoutFeesResult} (h : constant_product.swap_to_exact_out d s t = some c) :
    s * t ≤ U128_MAX ∧ 0 < d ∧ 0 < c.source_amount_swapped := by
  unfold constant_product.swap_to_exact_out at h
  split at h; · simp at h
  split at h; · simp at h
  rename_i inv hinv
  split at h; · simp at h
  rename_i nd hnd
  split at h; · simp at h
  rename_i q r hq
  split at h; · simp at h
  rename_i dd hdd
  split at h; · simp at h
  rename_i pin hpin
  simp at h
  subst h
  have e0 := cm_le hinv
  have e1 := cm_eq hinv
  have e2 := cs_eq hnd
  have e3 := checked_ceil_div_spec hq
  have e4 := cs_eq hdd
  have e5 := mz_eq hpin
  refine ⟨by omega, ?_, by show 0 < pin; omega⟩
  refine Nat.pos_of_ne_zero fun hd => ?_
  subst hd
  have h3 := e3.2.2
  have hnd0 : nd = t := by omega
  rw [hnd0, e1] at h3
  have h4 : q * t < (s + 1) * t := by rw [Nat.add_mul, Nat.one_mul]; exact h3
  have h5 := Nat.lt_of_mul_lt_mul_right h4
  omega

theorem sfeo_bound {f : Fees} {d s t : Nat} {r : SwapResult} (h : SwapCurve.swap_for_exact_out f d s t = some r) :
    s + r.source_amount_swapped ≤ U128_MAX := by
  unfold SwapCurve.swap_for_exact_out at h
  split at h; · simp at h
  split at h; · simp at h
  rename_i g hg
  split at h; · simp at h
  split at h; · simp at h
  split at h; · simp at h
  rename_i ns hns
  split at h; · simp at h
  simp at h
  subst h
  have e0 := ca_le hns
  have e := ca_eq hns
  show s + g ≤ U128_MAX
  omega


/-! Exact-in: what a returned `constant_product.swap` and `SwapCurve.swap` say. -/

/-- A returned `checked_ceil_div` has a divisor of at most the dividend (its quotient is at least 1). -/
theorem cc_ba {a b q r : Nat} (h : checked_ceil_div a b = some (q, r)) : b ≤ a := by
  unfold checked_ceil_div at h
  split at h; · simp at h
  rename_i q0 hq0
  have hd := cd_eq hq0
  by_cases h0 : q0 = 0
  · simp [h0] at h
  · have hne : a / b ≠ 0 := by rw [← hd.2]; exact h0
    have := (Nat.le_div_iff_mul_le (Nat.pos_of_ne_zero hd.1)).1 (show 1 ≤ a / b by omega)
    omega

/-- What a returned `checked_ceil_div` says: the quotient is the dividend over the divisor rounded up, and the adjusted divisor `r` is at most the
    divisor and still gives `a ≤ r * q`. -/
theorem cc_props {a b q r : Nat} (h : checked_ceil_div a b = some (q, r)) (ha : a ≤ U128_MAX) :
    0 < b ∧ 0 < q ∧ a ≤ q * b ∧ q * b < a + b ∧ a ≤ r * q ∧ r ≤ b := by
  have hb := (checked_ceil_div_spec h).1
  have hba := cc_ba h
  obtain ⟨q', r', hq', h1, h2, h3, h4⟩ := cc_full hb hba ha
  rw [h] at hq'
  injection hq' with hq'
  injection hq' with e1 e2
  subst e1; subst e2
  have hqpos : 0 < q := by
    refine Nat.pos_of_ne_zero fun h0 => ?_
    subst h0
    rw [Nat.zero_mul] at h1
    omega
  refine ⟨hb, hqpos, h1, h2, h3, ?_⟩
  exact ceil_least h4 (by rw [Nat.mul_comm b q]; exact h1)

/-- A returned `constant_product.swap` of `l` into `(s, t)`: the new reserves are `(r, q)` with `s * t ≤ q * r`, `q` the quotient of `s * t` by the new
    source rounded up, `r` the adjusted divisor. -/
theorem cp_swap_unfold {l s t : Nat} {w : SwapWithoutFeesResult} (h : constant_product.swap l s t = some w) :
    ∃ q r, checked_ceil_div (s * t) (s + l) = some (q, r) ∧ s * t ≤ U128_MAX ∧ s ≤ r ∧ q ≤ t ∧
      w.source_amount_swapped = r - s ∧ w.destination_amount_swapped = t - q ∧ w.destination_amount_swapped ≠ 0 := by
  unfold constant_product.swap at h
  split at h; · simp at h
  rename_i inv hinv
  split at h; · simp at h
  rename_i ns hns
  split at h; · simp at h
  rename_i q rhs hq
  split at h; · simp at h
  rename_i ss hss
  split at h; · simp at h
  rename_i dd hdd
  split at h; · simp at h
  rename_i dest hdest
  simp at h
  subst h
  have e0 := cm_le hinv
  have e1 := cm_eq hinv
  have e2 := ca_eq hns
  have e3 := cs_eq hss
  have e4 := cs_eq hdd
  have e5 := mz_eq hdest
  refine ⟨q, rhs, ?_, by rw [← e1]; exact e0, e3.1, e4.1, e3.2, ?_, ?_⟩
  · rw [← e1, ← e2]; exact hq
  · show dest = t - q
    omega
  · show dest ≠ 0
    omega

/-- A returned `SwapCurve.swap`, field by field. -/
theorem swap_unfold {f : Fees} {a s t : Nat} {r : SwapResult} (h : SwapCurve.swap f a s t = some r) :
    ∃ tf ow, f.trading_fee a = some tf ∧ f.owner_trading_fee a = some ow ∧ tf + ow ≤ a ∧
      r.trade_fee = tf ∧ r.owner_fee = ow ∧
      ∃ w : SwapWithoutFeesResult, constant_product.swap (a - (tf + ow)) s t = some w ∧
        r.source_amount_swapped = w.source_amount_swapped + (tf + ow) ∧
        r.destination_amount_swapped = w.destination_amount_swapped ∧
        r.new_swap_source_amount = s + r.source_amount_swapped ∧
        r.new_swap_destination_amount = t - r.destination_amount_swapped ∧
        r.destination_amount_swapped ≤ t := by
  unfold SwapCurve.swap at h
  split at h; · simp at h
  rename_i tf htf
  split at h; · simp at h
  rename_i ow how
  split at h; · simp at h
  rename_i total htotal
  split at h; · simp at h
  rename_i less hless
  split at h; · simp at h
  rename_i w hw
  split at h; · simp at h
  rename_i sw hsw
  split at h; · simp at h
  rename_i ns hns
  split at h; · simp at h
  rename_i nd hnd
  simp at h
  subst h
  have e1 := ca_eq htotal
  have e2 := cs_eq hless
  have e3 := ca_eq hsw
  have e4 := ca_eq hns
  have e5 := cs_eq hnd
  subst e1
  refine ⟨tf, ow, htf, how, e2.1, rfl, rfl, w, ?_, e3, rfl, e4, e5.2, e5.1⟩
  rw [← e2.2]; exact hw

/-- Everything a returned exact-in swap says about the curve step: new reserves `(r', q)` with `s * t ≤ q * r'`, and the trader's input. -/
theorem swap_curve_facts {f : Fees} {a s t : Nat} {r : SwapResult} (h : SwapCurve.swap f a s t = some r) :
    ∃ q r', 0 < q ∧ q ≤ t ∧ s ≤ r' ∧ s * t ≤ q * r' ∧ r' ≤ s + (a - (r.trade_fee + r.owner_fee)) ∧
      s + (a - (r.trade_fee + r.owner_fee)) ≤ s * t ∧
      r.trade_fee + r.owner_fee ≤ a ∧
      r.source_amount_swapped = (r' - s) + (r.trade_fee + r.owner_fee) ∧
      r.destination_amount_swapped = t - q ∧ r.new_swap_destination_amount = q ∧
      r.new_swap_source_amount = s + r.source_amount_swapped ∧ 0 < r.destination_amount_swapped ∧ 0 < s := by
  obtain ⟨tf, ow, _, _, hfa, htf, how, w, hw, hsrc, hdst, hns, hnd, hle⟩ := swap_unfold h
  obtain ⟨q, r', hq, hk, hsr, hqt, hws, hwd, hw0⟩ := cp_swap_unfold hw
  obtain ⟨hb, hqp, h1, h2, h3, h4⟩ := cc_props hq hk
  have hba := cc_ba hq
  subst htf; subst how
  refine ⟨q, r', hqp, hqt, hsr, ?_, h4, hba, hfa, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · rw [Nat.mul_comm q r']; exact h3
  · omega
  · omega
  · omega
  · omega
  · omega
  · refine Nat.pos_of_ne_zero fun h0 => ?_
    subst h0
    rw [Nat.zero_mul] at hba
    omega

/-- The LP-owned reserve and the protocol-fee counter add up to the vault. -/
theorem lp_owned_eq {v p x : Nat} (h : Processor.lp_owned v p = some x) : p ≤ v ∧ x = v - p := by
  unfold Processor.lp_owned at h
  exact cs_eq h

/-! LP mint and burn. -/

/-- `pool_tokens_to_trading_tokens` with rounding down. -/
theorem ptt_floor {pt S a b : Nat} {res : TradingTokenResult}
    (h : constant_product.pool_tokens_to_trading_tokens pt S a b RoundDirection.Floor = some res) :
    S ≠ 0 ∧ res.token_a_amount = pt * a / S ∧ res.token_b_amount = pt * b / S := by
  unfold constant_product.pool_tokens_to_trading_tokens at h
  split at h; · simp at h
  rename_i pa hpa
  split at h; · simp at h
  rename_i qa hqa
  split at h; · simp at h
  rename_i pb hpb
  split at h; · simp at h
  rename_i qb hqb
  dsimp only at h
  simp at h
  subst h
  have e1 := cm_eq hpa
  have e2 := cd_eq hqa
  have e3 := cm_eq hpb
  have e4 := cd_eq hqb
  refine ⟨e2.1, ?_, ?_⟩
  · show qa = pt * a / S
    rw [e2.2, e1]
  · show qb = pt * b / S
    rw [e4.2, e3]

/-- `pool_tokens_to_trading_tokens` with rounding up: a share of at least one token goes up by 1 when it has a remainder; a share below one stays 0. -/
theorem ptt_ceil {pt S a b : Nat} {res : TradingTokenResult}
    (h : constant_product.pool_tokens_to_trading_tokens pt S a b RoundDirection.Ceiling = some res) :
    S ≠ 0 ∧ res.token_a_amount = (if pt * a % S > 0 ∧ pt * a / S > 0 then pt * a / S + 1 else pt * a / S) ∧
      res.token_b_amount = (if pt * b % S > 0 ∧ pt * b / S > 0 then pt * b / S + 1 else pt * b / S) := by
  unfold constant_product.pool_tokens_to_trading_tokens at h
  split at h; · simp at h
  rename_i pa hpa
  split at h; · simp at h
  rename_i qa hqa
  split at h; · simp at h
  rename_i pb hpb
  split at h; · simp at h
  rename_i qb hqb
  dsimp only at h
  split at h; · simp at h
  rename_i ra hra
  split at h; · simp at h
  rename_i rb hrb
  simp at h
  subst h
  have e1 := cm_eq hpa
  have e2 := cd_eq hqa
  have e3 := cm_eq hpb
  have e4 := cd_eq hqb
  have e5 := cr_eq hra
  have e6 := cr_eq hrb
  refine ⟨e2.1, ?_, ?_⟩
  · show (if ra > 0 ∧ qa > 0 then qa + 1 else qa) = _
    rw [e5.2, e2.2, e1]
  · show (if rb > 0 ∧ qb > 0 then qb + 1 else qb) = _
    rw [e6.2, e4.2, e3]

/-- A share `x / S` rounded as the ceiling branch does, and positive, is the least multiple of `S` at or above `x`. -/
theorem ceil_round {x S ra : Nat} (hS : S ≠ 0)
    (h : ra = (if x % S > 0 ∧ x / S > 0 then x / S + 1 else x / S)) (hpos : 0 < ra) :
    S ≤ x ∧ x ≤ ra * S ∧ ra * S < x + S := by
  have e1 := Nat.div_add_mod' x S
  have e2 := Nat.mod_lt x (Nat.pos_of_ne_zero hS)
  split at h
  · rename_i hc
    subst h
    rw [Nat.add_mul, Nat.one_mul]
    have : S ≤ x / S * S := by
      calc S = 1 * S := (Nat.one_mul S).symm
        _ ≤ x / S * S := Nat.mul_le_mul_right S hc.2
    omega
  · rename_i hc
    have hq : x / S > 0 := by omega
    have hr : x % S = 0 := by omega
    subst h
    have : S ≤ x / S * S := by
      calc S = 1 * S := (Nat.one_mul S).symm
        _ ≤ x / S * S := Nat.mul_le_mul_right S hq
    omega

/-- A returned deposit: the LP-owned reserves, the amounts rounded up and positive, and what each is worth. -/
theorem deposit_spec {pt minted va vb pa pb : Nat} {d : TradingTokenResult}
    (h : Processor.deposit_all pt minted va vb pa pb = some d) :
    ∃ la lb, Processor.lp_owned va pa = some la ∧ Processor.lp_owned vb pb = some lb ∧
      0 < d.token_a_amount ∧ 0 < d.token_b_amount ∧
      Processor.effective_lp_supply minted ≤ pt * la ∧ Processor.effective_lp_supply minted ≤ pt * lb ∧
      pt * la ≤ d.token_a_amount * Processor.effective_lp_supply minted ∧
      d.token_a_amount * Processor.effective_lp_supply minted < pt * la + Processor.effective_lp_supply minted ∧
      pt * lb ≤ d.token_b_amount * Processor.effective_lp_supply minted ∧
      d.token_b_amount * Processor.effective_lp_supply minted < pt * lb + Processor.effective_lp_supply minted := by
  unfold Processor.deposit_all at h
  split at h; · simp at h
  rename_i la hla
  split at h; · simp at h
  rename_i lb hlb
  split at h; · simp at h
  rename_i res hres
  split at h; · simp at h
  rename_i ta hta
  split at h; · simp at h
  rename_i hta0
  split at h; · simp at h
  rename_i tb htb
  split at h; · simp at h
  rename_i htb0
  simp at h
  subst h
  have hu1 : ta = res.token_a_amount := by unfold Processor.to_u64 at hta; split at hta <;> simp_all
  have hu2 : tb = res.token_b_amount := by unfold Processor.to_u64 at htb; split at htb <;> simp_all
  obtain ⟨hS, ha, hb⟩ := ptt_ceil hres
  have hpa : 0 < ta := Nat.pos_of_ne_zero hta0
  have hpb : 0 < tb := Nat.pos_of_ne_zero htb0
  obtain ⟨c1, c2, c3⟩ := ceil_round hS (hu1 ▸ ha) hpa
  obtain ⟨d1, d2, d3⟩ := ceil_round hS (hu2 ▸ hb) hpb
  exact ⟨la, lb, hla, hlb, hpa, hpb, c1, d1, c2, c3, d2, d3⟩

/-- A returned withdrawal: the LP-owned reserves, the amounts rounded down, and a non-empty side never paid 0. -/
theorem withdraw_spec {pt minted va vb pa pb : Nat} {w : TradingTokenResult}
    (h : Processor.withdraw_all pt minted va vb pa pb = some w) :
    ∃ la lb, Processor.lp_owned va pa = some la ∧ Processor.lp_owned vb pb = some lb ∧
      w.token_a_amount * Processor.effective_lp_supply minted ≤ pt * la ∧
      pt * la < w.token_a_amount * Processor.effective_lp_supply minted + Processor.effective_lp_supply minted ∧
      w.token_b_amount * Processor.effective_lp_supply minted ≤ pt * lb ∧
      pt * lb < w.token_b_amount * Processor.effective_lp_supply minted + Processor.effective_lp_supply minted ∧
      (w.token_a_amount = 0 → la = 0) ∧ (w.token_b_amount = 0 → lb = 0) := by
  unfold Processor.withdraw_all at h
  split at h; · simp at h
  rename_i la hla
  split at h; · simp at h
  rename_i lb hlb
  split at h; · simp at h
  rename_i res hres
  split at h; · simp at h
  rename_i ta hta
  split at h; · simp at h
  rename_i hta0
  split at h; · simp at h
  rename_i tb htb
  split at h; · simp at h
  rename_i htb0
  simp at h
  subst h
  have hu1 : ta = res.token_a_amount := by unfold Processor.to_u64 at hta; split at hta <;> simp_all
  have hu2 : tb = res.token_b_amount := by unfold Processor.to_u64 at htb; split at htb <;> simp_all
  obtain ⟨hS, ha, hb⟩ := ptt_floor hres
  have hSe : Processor.effective_lp_supply minted ≠ 0 := by unfold Processor.effective_lp_supply MINIMUM_LP_SUPPLY; omega
  have e1 := Nat.div_add_mod' (pt * la) (Processor.effective_lp_supply minted)
  have e2 := Nat.mod_lt (pt * la) (Nat.pos_of_ne_zero hSe)
  have e3 := Nat.div_add_mod' (pt * lb) (Processor.effective_lp_supply minted)
  have e4 := Nat.mod_lt (pt * lb) (Nat.pos_of_ne_zero hSe)
  have f1 : ta = pt * la / Processor.effective_lp_supply minted := by rw [hu1, ha]
  have f2 : tb = pt * lb / Processor.effective_lp_supply minted := by rw [hu2, hb]
  refine ⟨la, lb, hla, hlb, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · show ta * _ ≤ _; rw [f1]; omega
  · show _ < ta * _ + _; rw [f1]; omega
  · show tb * _ ≤ _; rw [f2]; omega
  · show _ < tb * _ + _; rw [f2]; omega
  · intro h0
    by_cases hne : la = 0
    · exact hne
    · exact absurd ⟨h0, hne⟩ hta0
  · intro h0
    by_cases hne : lb = 0
    · exact hne
    · exact absurd ⟨h0, hne⟩ htb0

/-- One side of a deposit: paying `x` for `p` pool tokens when `p * l ≤ x * S` keeps `l` per `S` from falling: `l * (S + p) ≤ (l + x) * S`. -/
theorem deposit_arith {l x p S : Nat} (h : p * l ≤ x * S) : l * (S + p) ≤ (l + x) * S := by
  rw [Nat.mul_add, Nat.add_mul, Nat.mul_comm l p]
  omega

/-- One side of a withdrawal: receiving `w` for `p` pool tokens when `w * S ≤ p * l` keeps `l` per `S` from falling: `l * (S - p) ≤ (l - w) * S`. -/
theorem withdraw_arith {l w p S : Nat} (h : w * S ≤ p * l) (hwl : w ≤ l) (hp : p ≤ S) : l * (S - p) ≤ (l - w) * S := by
  obtain ⟨S', rfl⟩ : ∃ S', S = S' + p := ⟨S - p, by omega⟩
  obtain ⟨u, rfl⟩ : ∃ u, l = w + u := ⟨l - w, by omega⟩
  have e1 : S' + p - p = S' := by omega
  have e2 : w + u - w = u := by omega
  rw [e1, e2]
  rw [Nat.mul_add, Nat.mul_add] at h
  rw [Nat.add_mul, Nat.mul_add]
  have : w * p = p * w := Nat.mul_comm _ _
  have : u * p = p * u := Nat.mul_comm _ _
  omega

/-- Deposit, then withdraw the same pool tokens. What the withdrawal pays, `w`, is at most what the deposit paid, `x`. -/
theorem round_trip_arith {S p l x w : Nat} (hS : 0 < S) (hd : p * l ≤ x * S) (hw : w * (S + p) ≤ p * (l + x)) : w ≤ x := by
  have h1 : w * (S + p) ≤ x * (S + p) := by
    calc w * (S + p) ≤ p * (l + x) := hw
      _ = p * l + p * x := Nat.mul_add _ _ _
      _ ≤ x * S + p * x := Nat.add_le_add_right hd _
      _ = x * (S + p) := by rw [Nat.mul_add, Nat.mul_comm p x]
  have hpos : 0 < S + p := by omega
  exact Nat.le_of_mul_le_mul_right h1 hpos

/-- Two per-share bounds multiply: `la * S' ≤ la' * S` and `lb * S' ≤ lb' * S` give the product form. -/
theorem pps_product {la lb la' lb' S S' : Nat} (h1 : la * S' ≤ la' * S) (h2 : lb * S' ≤ lb' * S) :
    la * lb * (S' * S') ≤ la' * lb' * (S * S) := by
  have h3 := Nat.mul_le_mul h1 h2
  calc la * lb * (S' * S') = la * S' * (lb * S') := Nat.mul_mul_mul_comm la lb S' S'
    _ ≤ la' * S * (lb' * S) := h3
    _ = la' * lb' * (S * S) := (Nat.mul_mul_mul_comm la' lb' S S).symm

/-! The pinned theorems. -/

theorem fees_within_gross (f : Fees) (hv : f.validate = true) (post gross trade_fee owner_fee : Nat)
    (hg : f.pre_trading_fee_amount post = some gross)
    (ht : f.trading_fee gross = some trade_fee) (ho : f.owner_trading_fee gross = some owner_fee) :
    trade_fee + owner_fee ≤ gross :=
  (gross_up_fees hv hg ht ho).1

theorem gross_up_funds_fees (f : Fees) (hv : f.validate = true) (hc : f.combined_below_one)
    (post gross trade_fee owner_fee : Nat)
    (hg : f.pre_trading_fee_amount post = some gross)
    (ht : f.trading_fee gross = some trade_fee) (ho : f.owner_trading_fee gross = some owner_fee) :
    post + trade_fee + owner_fee ≤ gross :=
  (gross_up_fees hv hg ht ho).2 hc

theorem gross_up_exceeds_post (f : Fees) (hv : f.validate = true) (hc : f.combined_below_one)
    (hactive : (f.trade_fee_numerator ≠ 0 ∧ f.trade_fee_denominator ≠ 0) ∨
      (f.owner_trade_fee_numerator ≠ 0 ∧ f.owner_trade_fee_denominator ≠ 0))
    (post gross : Nat) (hpos : 0 < post) (hg : f.pre_trading_fee_amount post = some gross) :
    post < gross :=
  gross_gt hv hc hactive hpos hg

theorem gross_up_free_at_full_rate (f : Fees) (_hv : f.validate = true)
    (hboth : f.trade_fee_numerator ≠ 0 ∧ f.trade_fee_denominator ≠ 0 ∧
      f.owner_trade_fee_numerator ≠ 0 ∧ f.owner_trade_fee_denominator ≠ 0)
    (hn : ¬ f.combined_below_one) (post gross : Nat) (hpos : 0 < post)
    (hg : f.pre_trading_fee_amount post = some gross) :
    gross = 0 :=
  gross_free hboth hn hpos hg

theorem exact_out_result (f : Fees) (destination_amount swap_source_amount swap_destination_amount : Nat) (r : SwapResult)
    (hr : SwapCurve.swap_for_exact_out f destination_amount swap_source_amount swap_destination_amount = some r) :
    r.destination_amount_swapped = destination_amount ∧
    r.new_swap_destination_amount = swap_destination_amount - destination_amount ∧
    r.new_swap_source_amount = swap_source_amount + r.source_amount_swapped ∧
    destination_amount < swap_destination_amount := by
  obtain ⟨c, hc, _, _, _, h1, h2, h3⟩ := sfeo_spec hr
  exact ⟨h3, h2, h1, (ste_spec hc).1⟩

theorem exact_out_funds_curve_input (f : Fees) (hv : f.validate = true) (hc : f.combined_below_one)
    (destination_amount swap_source_amount swap_destination_amount : Nat) (c : SwapWithoutFeesResult) (r : SwapResult)
    (hcurve : constant_product.swap_to_exact_out destination_amount swap_source_amount swap_destination_amount = some c)
    (hr : SwapCurve.swap_for_exact_out f destination_amount swap_source_amount swap_destination_amount = some r) :
    c.source_amount_swapped + r.trade_fee + r.owner_fee ≤ r.source_amount_swapped := by
  obtain ⟨c', hc', hg, ht, ho, _⟩ := sfeo_spec hr
  rw [hcurve] at hc'
  cases hc'
  exact (gross_up_fees hv hg ht ho).2 hc

theorem exact_out_keeps_k (f : Fees) (hv : f.validate = true) (hc : f.combined_below_one)
    (destination_amount swap_source_amount swap_destination_amount : Nat) (r : SwapResult)
    (hr : SwapCurve.swap_for_exact_out f destination_amount swap_source_amount swap_destination_amount = some r) :
    swap_source_amount * swap_destination_amount ≤
      (r.new_swap_source_amount - r.owner_fee) * r.new_swap_destination_amount := by
  obtain ⟨c, hcurve, hg, ht, ho, h1, h2, _⟩ := sfeo_spec hr
  have hk := (ste_spec hcurve).2.2
  have hfund := (gross_up_fees hv hg ht ho).2 hc
  rw [h1, h2]
  have : swap_source_amount + c.source_amount_swapped ≤ swap_source_amount + r.source_amount_swapped - r.owner_fee := by omega
  exact Nat.le_trans hk (Nat.mul_le_mul_right _ this)

theorem exact_out_matches_exact_in (f : Fees) (hv : f.validate = true) (hc : f.combined_below_one)
    (destination_amount swap_source_amount swap_destination_amount : Nat) (r : SwapResult)
    (hr : SwapCurve.swap_for_exact_out f destination_amount swap_source_amount swap_destination_amount = some r) :
    (∀ back : SwapResult, SwapCurve.swap f r.source_amount_swapped swap_source_amount swap_destination_amount = some back →
      destination_amount ≤ back.destination_amount_swapped ∧
      back.trade_fee = r.trade_fee ∧ back.owner_fee = r.owner_fee) ∧
    (SwapCurve.swap f r.source_amount_swapped swap_source_amount swap_destination_amount = none →
      swap_source_amount * swap_destination_amount <
        swap_source_amount + (r.source_amount_swapped - (r.trade_fee + r.owner_fee))) := by
  obtain ⟨c, hcurve, hg, ht, ho, _⟩ := sfeo_spec hr
  have ⟨hdt, _, hk⟩ := ste_spec hcurve
  obtain ⟨hkmax, _, hcpos⟩ := ste_bounds hcurve
  have hsa := sfeo_bound hr
  have hfund := (gross_up_fees hv hg ht ho).2 hc
  have hfa := (gross_up_fees hv hg ht ho).1
  have hless : swap_source_amount + c.source_amount_swapped ≤
      swap_source_amount + (r.source_amount_swapped - (r.trade_fee + r.owner_fee)) := by omega
  have hbig : swap_source_amount * swap_destination_amount ≤
      (swap_source_amount + (r.source_amount_swapped - (r.trade_fee + r.owner_fee))) * (swap_destination_amount - destination_amount) :=
    Nat.le_trans hk (Nat.mul_le_mul_right _ hless)
  constructor
  · intro back hb
    obtain ⟨tf, ow, ht', ho', _, hbt, hbo, w, hw, hbd⟩ := swap_spec hb
    rw [ht] at ht'
    rw [ho] at ho'
    cases ht'
    cases ho'
    obtain ⟨q, rhs, hq, hwd⟩ := cp_swap_spec hw
    have hs := checked_ceil_div_spec hq
    refine ⟨?_, hbt, hbo⟩
    -- the least rounded-up quotient is at most `t - d`: the new source holds the curve input
    have hbig' : swap_source_amount * swap_destination_amount ≤
        (swap_destination_amount - destination_amount) *
          (swap_source_amount + (r.source_amount_swapped - (r.trade_fee + r.owner_fee))) := by
      rw [Nat.mul_comm (swap_destination_amount - destination_amount)]; exact hbig
    have hq' : q ≤ swap_destination_amount - destination_amount := ceil_least hs.2.2 hbig'
    rw [hbd, hwd]
    have hqt : q ≤ swap_destination_amount := by omega
    omega
  · intro hnone
    refine Nat.lt_of_not_ge fun hlt => ?_
    have hle : swap_source_amount + (r.source_amount_swapped - (r.trade_fee + r.owner_fee)) ≤
        swap_source_amount * swap_destination_amount := by omega
    obtain ⟨back, hback⟩ := swap_some (u := swap_destination_amount - destination_amount) ht ho hfa hkmax hsa
      (by omega) hle (by omega) hbig
    rw [hnone] at hback
    cases hback

theorem exact_in_keeps_k (f : Fees) (a s t : Nat) (r : SwapResult)
    (hr : SwapCurve.swap f a s t = some r) :
    r.owner_fee ≤ r.new_swap_source_amount ∧
    s * t ≤ (r.new_swap_source_amount - r.owner_fee) * r.new_swap_destination_amount := by
  obtain ⟨q, r', hq, hqt, hsr, hk, hrb, hdust, hfa, hsrc, hdst, hnd, hns, _, _⟩ := swap_curve_facts hr
  have h1 : r.new_swap_source_amount - r.owner_fee = r' + r.trade_fee := by omega
  refine ⟨by omega, ?_⟩
  rw [h1, hnd]
  calc s * t ≤ q * r' := hk
    _ ≤ q * (r' + r.trade_fee) := Nat.mul_le_mul_left q (Nat.le_add_right _ _)
    _ = (r' + r.trade_fee) * q := Nat.mul_comm _ _

theorem exact_in_never_drains (f : Fees) (a s t : Nat) (r : SwapResult)
    (hr : SwapCurve.swap f a s t = some r) :
    0 < r.destination_amount_swapped ∧ r.destination_amount_swapped < t ∧
    r.new_swap_destination_amount = t - r.destination_amount_swapped ∧ 0 < r.new_swap_destination_amount := by
  obtain ⟨q, r', hq, hqt, hsr, hk, hrb, hdust, hfa, hsrc, hdst, hnd, hns, hpos, _⟩ := swap_curve_facts hr
  refine ⟨hpos, by omega, by omega, by omega⟩

theorem exact_in_input_bounds (f : Fees) (a s t : Nat) (r : SwapResult)
    (hr : SwapCurve.swap f a s t = some r) :
    0 < r.source_amount_swapped ∧ r.source_amount_swapped ≤ a ∧ r.trade_fee + r.owner_fee ≤ r.source_amount_swapped := by
  obtain ⟨q, r', hq, hqt, hsr, hk, hrb, hdust, hfa, hsrc, hdst, hnd, hns, hpos, hs⟩ := swap_curve_facts hr
  have hqt' : q < t := by omega
  have hrs : s < r' := by
    refine Nat.lt_of_not_ge fun hle => ?_
    have hr's : r' = s := by omega
    subst hr's
    have h1 : r' * q < r' * t := Nat.mul_lt_mul_of_pos_left hqt' hs
    have h2 : r' * t ≤ q * r' := hk
    rw [Nat.mul_comm q r'] at h2
    omega
  refine ⟨by omega, by omega, by omega⟩

theorem exact_in_zero_input_refused (f : Fees) (s t : Nat) :
    SwapCurve.swap f 0 s t = none := by
  cases h : SwapCurve.swap f 0 s t with
  | none => rfl
  | some r =>
    have hb := swap_curve_facts h
    obtain ⟨q, r', hq, hqt, hsr, hk, hrb, hdust, hfa, hsrc, hdst, hnd, hns, hpos, hs⟩ := hb
    have hqt' : q < t := by omega
    have hrs : s < r' := by
      refine Nat.lt_of_not_ge fun hle => ?_
      have hr's : r' = s := by omega
      subst hr's
      have h1 : r' * q < r' * t := Nat.mul_lt_mul_of_pos_left hqt' hs
      have h2 : r' * t ≤ q * r' := hk
      rw [Nat.mul_comm q r'] at h2
      omega
    omega

theorem exact_in_fees_exceed_input_refused (f : Fees) (a s t trade_fee owner_fee : Nat)
    (ht : f.trading_fee a = some trade_fee) (ho : f.owner_trading_fee a = some owner_fee)
    (h : a < trade_fee + owner_fee) :
    SwapCurve.swap f a s t = none := by
  cases hs : SwapCurve.swap f a s t with
  | none => rfl
  | some r =>
    obtain ⟨tf, ow, ht', ho', hle, _⟩ := swap_unfold hs
    rw [ht] at ht'
    rw [ho] at ho'
    have h1 : trade_fee = tf := Option.some.inj ht'
    have h2 : owner_fee = ow := Option.some.inj ho'
    omega

theorem exact_in_dust_guard (f : Fees) (a s t : Nat) (r : SwapResult)
    (hr : SwapCurve.swap f a s t = some r) :
    s + (a - (r.trade_fee + r.owner_fee)) ≤ s * t := by
  obtain ⟨q, r', hq, hqt, hsr, hk, hrb, hdust, _⟩ := swap_curve_facts hr
  exact hdust

theorem lp_owned_splits_vault (vault fees x : Nat) (h : Processor.lp_owned vault fees = some x) :
    x + fees = vault := by
  have := lp_owned_eq h
  omega

theorem exact_in_keeps_k_lp_owned (f : Fees) (vs vd ps pd a ls ld : Nat)
    (hs : Processor.lp_owned vs ps = some ls) (hd : Processor.lp_owned vd pd = some ld)
    (r : SwapResult) (hr : SwapCurve.swap f a ls ld = some r) :
    ∃ ls' ld', Processor.lp_owned (vs + r.source_amount_swapped) (ps + r.owner_fee) = some ls' ∧
      Processor.lp_owned (vd - r.destination_amount_swapped) pd = some ld' ∧
      ls * ld ≤ ls' * ld' := by
  obtain ⟨q, r', hq, hqt, hsr, hk, hrb, hdust, hfa, hsrc, hdst, hnd, hns, hpos, _⟩ := swap_curve_facts hr
  have hA1 := exact_in_keeps_k f a ls ld r hr
  have hs' := lp_owned_eq hs
  have hd' := lp_owned_eq hd
  have hlt : r.destination_amount_swapped ≤ ld := by omega
  have hc1 : ps + r.owner_fee ≤ vs + r.source_amount_swapped := by omega
  have hc2 : pd ≤ vd - r.destination_amount_swapped := by omega
  refine ⟨ls + r.source_amount_swapped - r.owner_fee, ld - r.destination_amount_swapped, ?_, ?_, ?_⟩
  · unfold Processor.lp_owned
    rw [cs_some hc1]
    congr 1
    omega
  · unfold Processor.lp_owned
    rw [cs_some hc2]
    congr 1
    omega
  · have e1 : r.new_swap_source_amount - r.owner_fee = ls + r.source_amount_swapped - r.owner_fee := by omega
    have e2 : r.new_swap_destination_amount = ld - r.destination_amount_swapped := by omega
    have := hA1.2
    rw [e1, e2] at this
    exact this

theorem effective_lp_supply_floor (minted : Nat) :
    MINIMUM_LP_SUPPLY ≤ Processor.effective_lp_supply minted ∧ 0 < Processor.effective_lp_supply minted := by
  unfold Processor.effective_lp_supply MINIMUM_LP_SUPPLY
  omega

theorem deposit_rounds_up (pt minted va vb pa pb : Nat) (d : TradingTokenResult)
    (hd : Processor.deposit_all pt minted va vb pa pb = some d) :
    ∃ la lb, Processor.lp_owned va pa = some la ∧ Processor.lp_owned vb pb = some lb ∧
      0 < d.token_a_amount ∧ 0 < d.token_b_amount ∧
      Processor.effective_lp_supply minted ≤ pt * la ∧ Processor.effective_lp_supply minted ≤ pt * lb ∧
      pt * la ≤ d.token_a_amount * Processor.effective_lp_supply minted ∧
      d.token_a_amount * Processor.effective_lp_supply minted < pt * la + Processor.effective_lp_supply minted ∧
      pt * lb ≤ d.token_b_amount * Processor.effective_lp_supply minted ∧
      d.token_b_amount * Processor.effective_lp_supply minted < pt * lb + Processor.effective_lp_supply minted := by
  exact deposit_spec hd

theorem deposit_dust_refused (pt minted va vb pa pb la lb : Nat)
    (hla : Processor.lp_owned va pa = some la) (hlb : Processor.lp_owned vb pb = some lb)
    (hdust : pt * la < Processor.effective_lp_supply minted ∨ pt * lb < Processor.effective_lp_supply minted) :
    Processor.deposit_all pt minted va vb pa pb = none := by
  cases h : Processor.deposit_all pt minted va vb pa pb with
  | none => rfl
  | some d =>
    obtain ⟨la', lb', hla', hlb', _, _, h1, h2, _⟩ := deposit_spec h
    rw [hla] at hla'
    rw [hlb] at hlb'
    cases hla'
    cases hlb'
    omega

theorem withdraw_rounds_down (pt minted va vb pa pb : Nat) (w : TradingTokenResult)
    (hw : Processor.withdraw_all pt minted va vb pa pb = some w) :
    ∃ la lb, Processor.lp_owned va pa = some la ∧ Processor.lp_owned vb pb = some lb ∧
      w.token_a_amount * Processor.effective_lp_supply minted ≤ pt * la ∧
      pt * la < w.token_a_amount * Processor.effective_lp_supply minted + Processor.effective_lp_supply minted ∧
      w.token_b_amount * Processor.effective_lp_supply minted ≤ pt * lb ∧
      pt * lb < w.token_b_amount * Processor.effective_lp_supply minted + Processor.effective_lp_supply minted ∧
      (w.token_a_amount = 0 → la = 0) ∧ (w.token_b_amount = 0 → lb = 0) ∧
      (pt ≤ minted → w.token_a_amount ≤ la ∧ w.token_b_amount ≤ lb) := by
  obtain ⟨la, lb, hla, hlb, a1, a2, b1, b2, z1, z2⟩ := withdraw_spec hw
  have hS : 0 < Processor.effective_lp_supply minted := by unfold Processor.effective_lp_supply MINIMUM_LP_SUPPLY; omega
  refine ⟨la, lb, hla, hlb, a1, a2, b1, b2, z1, z2, fun hpt => ?_⟩
  have hpS : pt ≤ Processor.effective_lp_supply minted := by unfold Processor.effective_lp_supply; omega
  constructor
  · refine Nat.le_of_mul_le_mul_right (c := Processor.effective_lp_supply minted) ?_ hS
    calc w.token_a_amount * Processor.effective_lp_supply minted ≤ pt * la := a1
      _ ≤ Processor.effective_lp_supply minted * la := Nat.mul_le_mul_right la hpS
      _ = la * Processor.effective_lp_supply minted := Nat.mul_comm _ _
  · refine Nat.le_of_mul_le_mul_right (c := Processor.effective_lp_supply minted) ?_ hS
    calc w.token_b_amount * Processor.effective_lp_supply minted ≤ pt * lb := b1
      _ ≤ Processor.effective_lp_supply minted * lb := Nat.mul_le_mul_right lb hpS
      _ = lb * Processor.effective_lp_supply minted := Nat.mul_comm _ _

theorem deposit_then_withdraw_returns_no_more (pt minted va vb pa pb : Nat) (d w : TradingTokenResult)
    (hd : Processor.deposit_all pt minted va vb pa pb = some d)
    (hw : Processor.withdraw_all pt (minted + pt) (va + d.token_a_amount) (vb + d.token_b_amount) pa pb = some w) :
    w.token_a_amount ≤ d.token_a_amount ∧ w.token_b_amount ≤ d.token_b_amount := by
  obtain ⟨la, lb, hla, hlb, _, _, _, _, c1, _, c3, _⟩ := deposit_spec hd
  obtain ⟨la2, lb2, hla2, hlb2, a1, _, b1, _, _⟩ := withdraw_spec hw
  have l1 := lp_owned_eq hla
  have l2 := lp_owned_eq hlb
  have l3 := lp_owned_eq hla2
  have l4 := lp_owned_eq hlb2
  have hS : 0 < Processor.effective_lp_supply minted := by unfold Processor.effective_lp_supply MINIMUM_LP_SUPPLY; omega
  have e : Processor.effective_lp_supply (minted + pt) = Processor.effective_lp_supply minted + pt := by
    unfold Processor.effective_lp_supply; omega
  rw [e] at a1 b1
  constructor
  · exact round_trip_arith (l := la) hS c1 (by have : la2 = la + d.token_a_amount := by omega
                                               rw [← this]; exact a1)
  · exact round_trip_arith (l := lb) hS c3 (by have : lb2 = lb + d.token_b_amount := by omega
                                               rw [← this]; exact b1)

theorem deposit_value_per_share (pt minted va vb pa pb : Nat) (d : TradingTokenResult)
    (hd : Processor.deposit_all pt minted va vb pa pb = some d) :
    ∃ la lb la' lb', Processor.lp_owned va pa = some la ∧ Processor.lp_owned vb pb = some lb ∧
      Processor.lp_owned (va + d.token_a_amount) pa = some la' ∧
      Processor.lp_owned (vb + d.token_b_amount) pb = some lb' ∧
      la * Processor.effective_lp_supply (minted + pt) ≤ la' * Processor.effective_lp_supply minted ∧
      lb * Processor.effective_lp_supply (minted + pt) ≤ lb' * Processor.effective_lp_supply minted ∧
      la * lb * (Processor.effective_lp_supply (minted + pt) * Processor.effective_lp_supply (minted + pt)) ≤
        la' * lb' * (Processor.effective_lp_supply minted * Processor.effective_lp_supply minted) := by
  obtain ⟨la, lb, hla, hlb, _, _, _, _, c1, _, c3, _⟩ := deposit_spec hd
  have l1 := lp_owned_eq hla
  have l2 := lp_owned_eq hlb
  have e : Processor.effective_lp_supply (minted + pt) = Processor.effective_lp_supply minted + pt := by
    unfold Processor.effective_lp_supply; omega
  have hc1 : pa ≤ va + d.token_a_amount := by omega
  have hc2 : pb ≤ vb + d.token_b_amount := by omega
  have k1 := deposit_arith c1
  have k2 := deposit_arith c3
  rw [← e] at k1 k2
  refine ⟨la, lb, la + d.token_a_amount, lb + d.token_b_amount, hla, hlb, ?_, ?_, k1, k2, ?_⟩
  · unfold Processor.lp_owned
    rw [cs_some hc1]
    congr 1
    omega
  · unfold Processor.lp_owned
    rw [cs_some hc2]
    congr 1
    omega
  · exact pps_product k1 k2

theorem withdraw_value_per_share (pt minted va vb pa pb : Nat) (hpt : pt ≤ minted) (w : TradingTokenResult)
    (hw : Processor.withdraw_all pt minted va vb pa pb = some w) :
    ∃ la lb la' lb', Processor.lp_owned va pa = some la ∧ Processor.lp_owned vb pb = some lb ∧
      Processor.lp_owned (va - w.token_a_amount) pa = some la' ∧
      Processor.lp_owned (vb - w.token_b_amount) pb = some lb' ∧
      la * Processor.effective_lp_supply (minted - pt) ≤ la' * Processor.effective_lp_supply minted ∧
      lb * Processor.effective_lp_supply (minted - pt) ≤ lb' * Processor.effective_lp_supply minted ∧
      la * lb * (Processor.effective_lp_supply (minted - pt) * Processor.effective_lp_supply (minted - pt)) ≤
        la' * lb' * (Processor.effective_lp_supply minted * Processor.effective_lp_supply minted) := by
  obtain ⟨la, lb, hla, hlb, a1, _, b1, _, _, _, hle⟩ := withdraw_rounds_down pt minted va vb pa pb w hw
  obtain ⟨hwa, hwb⟩ := hle hpt
  have l1 := lp_owned_eq hla
  have l2 := lp_owned_eq hlb
  have e : Processor.effective_lp_supply (minted - pt) = Processor.effective_lp_supply minted - pt := by
    unfold Processor.effective_lp_supply; omega
  have hpS : pt ≤ Processor.effective_lp_supply minted := by unfold Processor.effective_lp_supply; omega
  have hc1 : pa ≤ va - w.token_a_amount := by omega
  have hc2 : pb ≤ vb - w.token_b_amount := by omega
  have k1 := withdraw_arith a1 hwa hpS
  have k2 := withdraw_arith b1 hwb hpS
  rw [← e] at k1 k2
  refine ⟨la, lb, la - w.token_a_amount, lb - w.token_b_amount, hla, hlb, ?_, ?_, k1, k2, ?_⟩
  · unfold Processor.lp_owned
    rw [cs_some hc1]
    congr 1
    omega
  · unfold Processor.lp_owned
    rw [cs_some hc2]
    congr 1
    omega
  · exact pps_product k1 k2

/-! Witnesses: every hypothesis of the theorems each names holds on a concrete instance (statements in Challenge.lean), by kernel evaluation. -/

section Witnesses
open RomeDexFees.Witness

theorem witness_gross_up :
    tier_030.validate = true ∧ tier_030.combined_below_one ∧
    ((tier_030.trade_fee_numerator ≠ 0 ∧ tier_030.trade_fee_denominator ≠ 0) ∨
      (tier_030.owner_trade_fee_numerator ≠ 0 ∧ tier_030.owner_trade_fee_denominator ≠ 0)) ∧
    0 < 1000000000 ∧
    tier_030.pre_trading_fee_amount 1000000000 = some 1003009028 ∧
    tier_030.trading_fee 1003009028 = some 2507522 ∧ tier_030.owner_trading_fee 1003009028 = some 501504 := by
  unfold Fees.combined_below_one
  and_intros <;> decide +kernel

theorem witness_gross_up_free :
    fees_full.validate = true ∧
    (fees_full.trade_fee_numerator ≠ 0 ∧ fees_full.trade_fee_denominator ≠ 0 ∧
      fees_full.owner_trade_fee_numerator ≠ 0 ∧ fees_full.owner_trade_fee_denominator ≠ 0) ∧
    ¬ fees_full.combined_below_one ∧ 0 < 1000000000 ∧
    fees_full.pre_trading_fee_amount 1000000000 = some 0 := by
  unfold Fees.combined_below_one
  and_intros <;> decide +kernel

theorem witness_exact_out :
    tier_030.validate = true ∧ tier_030.combined_below_one ∧
    (constant_product.swap_to_exact_out 1000000000 usdc_reserve sol_reserve).map curve_fields = some (166694450, 1000000000) ∧
    (SwapCurve.swap_for_exact_out tier_030 1000000000 usdc_reserve sol_reserve).map swap_fields =
      some (1000167196039, 5999000000000, 167196039, 1000000000, 417990, 83598) ∧
    (SwapCurve.swap tier_030 167196039 usdc_reserve sol_reserve).map swap_fields =
      some (1000167196039, 5998999999989, 167196039, 1000000011, 417990, 83598) := by
  unfold Fees.combined_below_one
  and_intros <;> decide +kernel

theorem witness_exact_out_then_exact_in_refused :
    tier_030.validate = true ∧ tier_030.combined_below_one ∧
    (SwapCurve.swap_for_exact_out tier_030 999 1 1000).map swap_fields = some (1004, 1, 1003, 999, 2, 1) ∧
    SwapCurve.swap tier_030 1003 1 1000 = none := by
  unfold Fees.combined_below_one
  and_intros <;> decide +kernel

theorem witness_exact_in :
    (SwapCurve.swap tier_030 1000000000 usdc_reserve sol_reserve).map swap_fields =
      some (1001000000000, 5994023958114, 1000000000, 5976041886, 2500000, 500000) := by
  and_intros <;> decide +kernel

theorem witness_exact_in_fees_exceed_input :
    tier_030.trading_fee 1 = some 1 ∧ tier_030.owner_trading_fee 1 = some 1 ∧ 1 < 1 + 1 ∧
    SwapCurve.swap tier_030 1 usdc_reserve sol_reserve = none := by
  and_intros <;> decide +kernel

theorem witness_lp_owned :
    Processor.lp_owned (usdc_reserve + usdc_counter) usdc_counter = some usdc_reserve := by
  and_intros <;> decide +kernel

theorem witness_exact_in_lp_owned :
    Processor.lp_owned (usdc_reserve + usdc_counter) usdc_counter = some usdc_reserve ∧
    Processor.lp_owned sol_reserve 0 = some sol_reserve ∧
    (SwapCurve.swap tier_030 1000000000 usdc_reserve sol_reserve).map swap_fields =
      some (1001000000000, 5994023958114, 1000000000, 5976041886, 2500000, 500000) := by
  and_intros <;> decide +kernel

theorem witness_deposit_then_withdraw :
    (Processor.deposit_all 10000000000 lp_minted (usdc_reserve + usdc_counter) sol_reserve usdc_counter 0).map pair_fields =
      some (4082482903, 24494897418) ∧
    (Processor.withdraw_all 10000000000 (lp_minted + 10000000000) (usdc_reserve + usdc_counter + 4082482903)
      (sol_reserve + 24494897418) usdc_counter 0).map pair_fields = some (4082482902, 24494897417) := by
  and_intros <;> decide +kernel

theorem witness_deposit_dust :
    Processor.lp_owned (usdc_reserve + usdc_counter) usdc_counter = some usdc_reserve ∧
    Processor.lp_owned sol_reserve 0 = some sol_reserve ∧
    (1 * usdc_reserve < Processor.effective_lp_supply lp_minted ∨ 1 * sol_reserve < Processor.effective_lp_supply lp_minted) ∧
    Processor.deposit_all 1 lp_minted (usdc_reserve + usdc_counter) sol_reserve usdc_counter 0 = none := by
  and_intros <;> decide +kernel

theorem witness_withdraw :
    10000000000 ≤ lp_minted ∧
    (Processor.withdraw_all 10000000000 lp_minted (usdc_reserve + usdc_counter) sol_reserve usdc_counter 0).map pair_fields =
      some (4082482902, 24494897417) := by
  and_intros <;> decide +kernel

end Witnesses

end RomeDexFees.Proof
