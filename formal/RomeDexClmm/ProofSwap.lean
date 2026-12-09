-- The proofs about swap_math.rs: C5 (the swap step is bounded, spends no more than it is given, never passes the target and rounds in the pool's favour).
import RomeDexClmm.ProofAmount

set_option exponentiation.threshold 1000

namespace RomeDexClmm.Proof
open RomeDexClmm

/-! What a returned value says about the arguments of each helper. -/

theorem u512_div_ceil_some {n d q : Nat} (h : u512_div_ceil n d = some q) :
    d ≠ 0 ∧ q = (n + (d - 1)) / d ∧ q ≤ U128_MAX := by
  unfold u512_div_ceil at h
  by_cases hd : d = 0
  · rw [if_pos hd] at h; exact nomatch h
  · rw [if_neg hd] at h
    cases h1 : u512_sub d 1 with
    | none => simp only [h1] at h; exact nomatch h
    | some d1 =>
      simp only [h1] at h
      cases h2 : u512_add n d1 with
      | none => simp only [h2] at h; exact nomatch h
      | some s =>
        simp only [h2] at h
        obtain ⟨_, e1⟩ := u512_sub_eq h1
        obtain ⟨e2, _⟩ := u512_add_eq h2
        by_cases hq : s / d > U128_MAX
        · simp [hq] at h
        · simp only [hq, ite_false, Option.some.injEq] at h
          subst h
          rw [e2, e1] at hq ⊢
          exact ⟨hd, rfl, Nat.le_of_not_gt hq⟩

theorem mdf_some {a b d q : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (h : mul_div_floor a b d = some q) :
    d ≠ 0 ∧ q = a * b / d ∧ q ≤ U128_MAX := by
  rw [mul_div_floor_eq ha hb] at h
  by_cases hd : d = 0
  · rw [if_pos hd] at h; exact nomatch h
  · rw [if_neg hd] at h
    by_cases hq : a * b / d ≤ U128_MAX
    · rw [if_pos hq] at h
      have := Option.some.inj h
      subst this
      exact ⟨hd, rfl, hq⟩
    · rw [if_neg hq] at h; exact nomatch h

theorem mdc_some {a b d q : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hd128 : d ≤ U128_MAX) (h : mul_div_ceil a b d = some q) :
    d ≠ 0 ∧ q = (a * b + (d - 1)) / d ∧ q ≤ U128_MAX := by
  rw [mul_div_ceil_eq ha hb hd128] at h
  by_cases hd : d = 0
  · rw [if_pos hd] at h; exact nomatch h
  · rw [if_neg hd] at h
    by_cases hq : (a * b + (d - 1)) / d ≤ U128_MAX
    · rw [if_pos hq] at h
      have := Option.some.inj h
      subst this
      exact ⟨hd, rfl, hq⟩
    · rw [if_neg hq] at h; exact nomatch h

theorem next0_some {p l a n : Nat} (h : next_sqrt_price_from_amount_0_in p l a = some n) (hl : l ≤ U128_MAX) :
    (a = 0 ∧ n = p) ∨ (a ≠ 0 ∧ l ≠ 0 ∧ n = (l * 2 ^ 64 * p + (l * 2 ^ 64 + a * p - 1)) / (l * 2 ^ 64 + a * p) ∧ n ≤ U128_MAX) := by
  unfold next_sqrt_price_from_amount_0_in at h
  by_cases ha0 : a = 0
  · rw [if_pos ha0] at h
    exact Or.inl ⟨ha0, (Option.some.inj h).symm⟩
  · by_cases hl0 : l = 0
    · rw [if_neg ha0, if_pos hl0] at h; exact nomatch h
    · rw [if_neg ha0, if_neg hl0] at h
      have hl' : l < 2 ^ 128 := u128_lt hl
      have h192 : l * 2 ^ 64 < 2 ^ 192 := by
        have := Nat.mul_lt_mul_of_pos_right hl' (show 0 < 2 ^ 64 by decide)
        rwa [← Nat.pow_add] at this
      have hsh : u512_shl l 64 = l * 2 ^ 64 := by
        unfold u512_shl; exact Nat.mod_eq_of_lt (Nat.lt_trans h192 (by decide))
      simp only [Bind.bind, Option.bind_eq_some_iff, hsh] at h
      obtain ⟨ap, hap, denom, hden, num, hnum, hdiv⟩ := h
      obtain ⟨e1, _⟩ := u512_mul_eq hap
      obtain ⟨e2, _⟩ := u512_add_eq hden
      obtain ⟨e3, _⟩ := u512_mul_eq hnum
      obtain ⟨_, hq, hle⟩ := u512_div_ceil_some hdiv
      rw [e3, e2, e1] at hq
      exact Or.inr ⟨ha0, hl0, hq, hle⟩

theorem next1_some {p l a n : Nat} (ha : a ≤ U128_MAX) (h : next_sqrt_price_from_amount_1_in p l a = some n) :
    (a = 0 ∧ n = p) ∨ (a ≠ 0 ∧ l ≠ 0 ∧ a * 2 ^ 64 / l ≤ U128_MAX ∧ n = p + a * 2 ^ 64 / l ∧ n ≤ U128_MAX) := by
  unfold next_sqrt_price_from_amount_1_in at h
  by_cases ha0 : a = 0
  · rw [if_pos ha0] at h
    exact Or.inl ⟨ha0, (Option.some.inj h).symm⟩
  · by_cases hl0 : l = 0
    · rw [if_neg ha0, if_pos hl0] at h; exact nomatch h
    · rw [if_neg ha0, if_neg hl0] at h
      simp only [Bind.bind, Option.bind_eq_some_iff] at h
      obtain ⟨q, hq, hn⟩ := h
      obtain ⟨_, e, hle⟩ := mdf_some ha (by decide : 2 ^ 64 ≤ U128_MAX) hq
      obtain ⟨e2, e3⟩ := ca_eq hn
      rw [← e] at *
      exact Or.inr ⟨ha0, hl0, hle, e2, by omega⟩

/-! The swap step, taken apart. -/

theorem fee_denom_eq : FEE_DENOM = 1000000 := rfl

/-- What a returned step says, token0 in (`t <= c`): the fee-free budget `lf`, the input to reach the target, and which of the two branches ran. -/
theorem step_z {c t l r f : Nat} {s : SwapStep} (hct : t ≤ c) (h : compute_swap_step c t l r f = some s) :
    ∃ lf at_, f < FEE_DENOM ∧ mul_div_floor r (FEE_DENOM - f) FEE_DENOM = some lf ∧ get_amount_0_delta t c l true = some at_ ∧
      ((at_ ≤ lf ∧ s.sqrt_price_next = t ∧ s.amount_in = at_ ∧ get_amount_1_delta t c l false = some s.amount_out ∧
          mul_div_ceil at_ f (FEE_DENOM - f) = some s.fee_amount) ∨
       (lf < at_ ∧ next_sqrt_price_from_amount_0_in c l lf = some s.sqrt_price_next ∧
          get_amount_0_delta s.sqrt_price_next c l true = some s.amount_in ∧
          get_amount_1_delta s.sqrt_price_next c l false = some s.amount_out ∧ checked_sub r s.amount_in = some s.fee_amount)) := by
  unfold compute_swap_step at h
  by_cases hf : f ≥ FEE_DENOM
  · rw [if_pos hf] at h; exact nomatch h
  · rw [if_neg hf] at h
    simp only [Bind.bind, Option.bind_eq_some_iff, ge_iff_le, hct, ite_true] at h
    obtain ⟨lf, hlf, at_, hat, sn, hsn, am, ham, fee, hfee, hs⟩ := h
    obtain ⟨ain, hain, aout, haout, hpair⟩ := ham
    have hpair' := Option.some.inj hpair
    have hs' := Option.some.inj hs
    subst hpair'
    subst hs'
    refine ⟨lf, at_, Nat.lt_of_not_le hf, hlf, hat, ?_⟩
    by_cases hr : at_ ≤ lf
    · rw [if_pos hr] at hsn hain
      have e1 := Option.some.inj hsn
      have e2 := Option.some.inj hain
      subst e1; subst e2
      have hn : (!decide (at_ ≤ lf)) = false := by simp [hr]
      rw [hn] at hfee
      simp only [Bool.false_eq_true, ite_false] at hfee
      exact Or.inl ⟨hr, rfl, rfl, haout, hfee⟩
    · rw [if_neg hr] at hsn hain
      have hn : (!decide (at_ ≤ lf)) = true := by simp [hr]
      rw [hn] at hfee
      simp only [ite_true] at hfee
      exact Or.inr ⟨Nat.lt_of_not_le hr, hsn, hain, haout, hfee⟩

/-- The same, token1 in (`c < t`). -/
theorem step_o {c t l r f : Nat} {s : SwapStep} (hct : ¬ t ≤ c) (h : compute_swap_step c t l r f = some s) :
    ∃ lf at_, f < FEE_DENOM ∧ mul_div_floor r (FEE_DENOM - f) FEE_DENOM = some lf ∧ get_amount_1_delta c t l true = some at_ ∧
      ((at_ ≤ lf ∧ s.sqrt_price_next = t ∧ s.amount_in = at_ ∧ get_amount_0_delta c t l false = some s.amount_out ∧
          mul_div_ceil at_ f (FEE_DENOM - f) = some s.fee_amount) ∨
       (lf < at_ ∧ next_sqrt_price_from_amount_1_in c l lf = some s.sqrt_price_next ∧
          get_amount_1_delta c s.sqrt_price_next l true = some s.amount_in ∧
          get_amount_0_delta c s.sqrt_price_next l false = some s.amount_out ∧ checked_sub r s.amount_in = some s.fee_amount)) := by
  unfold compute_swap_step at h
  by_cases hf : f ≥ FEE_DENOM
  · rw [if_pos hf] at h; exact nomatch h
  · rw [if_neg hf] at h
    simp only [Bind.bind, Option.bind_eq_some_iff, ge_iff_le, hct, ite_false] at h
    obtain ⟨lf, hlf, at_, hat, sn, hsn, am, ham, fee, hfee, hs⟩ := h
    obtain ⟨ain, hain, aout, haout, hpair⟩ := ham
    have hpair' := Option.some.inj hpair
    have hs' := Option.some.inj hs
    subst hpair'
    subst hs'
    refine ⟨lf, at_, Nat.lt_of_not_le hf, hlf, hat, ?_⟩
    by_cases hr : at_ ≤ lf
    · rw [if_pos hr] at hsn hain
      have e1 := Option.some.inj hsn
      have e2 := Option.some.inj hain
      subst e1; subst e2
      have hn : (!decide (at_ ≤ lf)) = false := by simp [hr]
      rw [hn] at hfee
      simp only [Bool.false_eq_true, ite_false] at hfee
      exact Or.inl ⟨hr, rfl, rfl, haout, hfee⟩
    · rw [if_neg hr] at hsn hain
      have hn : (!decide (at_ ≤ lf)) = true := by simp [hr]
      rw [hn] at hfee
      simp only [ite_true] at hfee
      exact Or.inr ⟨Nat.lt_of_not_le hr, hsn, hain, haout, hfee⟩

/-! The arithmetic of the steps, on plain naturals. -/

/-- One fee: the input `a` below the fee-free budget `lf`, and the fee on it rounded up, still fit the amount `r`. -/
theorem reach_arith {r g f lf a fee : Nat} (hD : lf * (g + f) ≤ r * g) (hat : a ≤ lf) (hf1 : a * f ≤ fee * g) (hf2 : fee * g < a * f + g) :
    a + fee ≤ r := by
  by_cases h : a + fee ≤ r
  · exact h
  · exfalso
    have h1 : (r + 1) * g ≤ (a + fee) * g := Nat.mul_le_mul_right g (by omega)
    have e1 : (r + 1) * g = r * g + g := by rw [Nat.add_mul, Nat.one_mul]
    have e2 : (a + fee) * g = a * g + fee * g := Nat.add_mul _ _ _
    have e3 : a * (g + f) = a * g + a * f := Nat.mul_add _ _ _
    have h2 : a * (g + f) ≤ lf * (g + f) := Nat.mul_le_mul_right _ hat
    omega

/-- Token0 in, short of the target: the new price is above the target (`Lp = l * 2^64`). -/
theorem zb_gt {Lp lf t c n : Nat} (htc : t ≤ c) (hn : Lp * c ≤ n * (Lp + lf * c)) (hlt : lf * (t * c) < Lp * (c - t)) : t < n := by
  obtain ⟨k, hk⟩ : ∃ k, c = t + k := ⟨c - t, by omega⟩
  subst hk
  have hkk : t + k - t = k := by omega
  rw [hkk] at hlt
  by_cases h : t < n
  · exact h
  · exfalso
    have hnt : n ≤ t := by omega
    have h1 : n * (Lp + lf * (t + k)) ≤ t * (Lp + lf * (t + k)) := Nat.mul_le_mul_right _ hnt
    have e1 : Lp * (t + k) = Lp * t + Lp * k := Nat.mul_add _ _ _
    have e2 : t * (Lp + lf * (t + k)) = t * Lp + lf * (t * (t + k)) := by
      rw [Nat.mul_add]; congr 1; ac_rfl
    have e3 : Lp * t = t * Lp := Nat.mul_comm _ _
    omega

/-- Token0 in, short of the target: the input recomputed from the new price is at most the budget. -/
theorem zb_in_le {Lp lf n c ain : Nat} (hnc : n ≤ c) (hn : Lp * c ≤ n * (Lp + lf * c)) (hain : ain * (n * c) < Lp * (c - n) + n * c) :
    ain ≤ lf := by
  obtain ⟨k, hk⟩ : ∃ k, c = n + k := ⟨c - n, by omega⟩
  subst hk
  have hkk : n + k - n = k := by omega
  rw [hkk] at hain
  have e1 : Lp * (n + k) = Lp * n + Lp * k := Nat.mul_add _ _ _
  have e2 : n * (Lp + lf * (n + k)) = n * Lp + lf * (n * (n + k)) := by
    rw [Nat.mul_add]; congr 1; ac_rfl
  have e3 : Lp * n = n * Lp := Nat.mul_comm _ _
  have h1 : Lp * k ≤ lf * (n * (n + k)) := by omega
  have h2 : ain * (n * (n + k)) < (lf + 1) * (n * (n + k)) := by
    rw [Nat.add_mul, Nat.one_mul]; omega
  exact Nat.lt_succ_iff.mp (Nat.lt_of_mul_lt_mul_right h2)

theorem fee_arith_bounds {at_ f g fee : Nat} (hg : 0 < g) (h : fee = (at_ * f + (g - 1)) / g) : at_ * f ≤ fee * g ∧ fee * g < at_ * f + g := by
  subst h
  exact ceil_bounds hg

theorem stepz_facts {c t l r f : Nat} {s : SwapStep} (hc : c ≤ U128_MAX) (ht : t ≤ U128_MAX) (hl : l ≤ U128_MAX) (hr : r ≤ U128_MAX)
    (hct : t ≤ c) (h : compute_swap_step c t l r f = some s) :
    s.amount_in + s.fee_amount ≤ r ∧ t ≤ s.sqrt_price_next ∧ s.sqrt_price_next ≤ c ∧
    s.amount_in ≤ r * (FEE_DENOM - f) / FEE_DENOM ∧
    l * 2 ^ 64 * (c - s.sqrt_price_next) ≤ s.amount_in * (s.sqrt_price_next * c) ∧
    s.amount_out * 2 ^ 64 ≤ l * (c - s.sqrt_price_next) ∧
    (s.sqrt_price_next ≠ t → s.amount_in + s.fee_amount = r) := by
  obtain ⟨lf, at_, hf, hlf, hat, hcase⟩ := step_z hct h
  have hgU : FEE_DENOM - f ≤ U128_MAX := Nat.le_trans (Nat.sub_le _ _) (by decide)
  have hgpos : 0 < FEE_DENOM - f := by omega
  have hfU : f ≤ U128_MAX := Nat.le_trans (Nat.le_of_lt hf) (by decide)
  obtain ⟨_, hlfv, hlfU⟩ := mdf_some hr hgU hlf
  have hlfb : lf * FEE_DENOM ≤ r * (FEE_DENOM - f) := by
    have := (floor_bounds (a := r * (FEE_DENOM - f)) (b := FEE_DENOM) (by decide)).1
    rw [← hlfv] at this; exact this
  have hmin : min t c = t := Nat.min_eq_left hct
  have hmax : max t c = c := Nat.max_eq_right hct
  obtain ⟨hup1, hup2⟩ := amount_0_delta_round_up ht hc hl hat
  rw [hmin, hmax] at hup1 hup2
  obtain ⟨_, hz0, hpos0⟩ := amount_0_delta_cases ht hc hl hat
  rcases hcase with ⟨hr_, hsn, hin, haout, hfee⟩ | ⟨hlt, hnext, hain, haout, hsub⟩
  · -- the step reaches the target
    have hatU : at_ ≤ U128_MAX := Nat.le_trans hr_ hlfU
    obtain ⟨_, hfv, _⟩ := mdc_some hatU hfU hgU hfee
    obtain ⟨hf1, hf2⟩ := fee_arith_bounds hgpos hfv
    have hD : lf * ((FEE_DENOM - f) + f) ≤ r * (FEE_DENOM - f) := by
      have : (FEE_DENOM - f) + f = FEE_DENOM := by omega
      rw [this]; exact hlfb
    have hsum := reach_arith hD hr_ hf1 hf2
    have hn1 := (amount_1_delta_round_down ht hc hl haout)
    rw [hmin, hmax] at hn1
    refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
    · rw [hin]; exact hsum
    · rw [hsn]; exact Nat.le_refl _
    · rw [hsn]; exact hct
    · rw [hin, hlfv.symm]; exact hr_
    · rw [hsn, hin]; exact hup1
    · rw [hsn]; exact hn1.1
    · intro hne; exact absurd hsn hne
  · -- the step stops short of the target
    have hat0 : at_ ≠ 0 := by omega
    obtain ⟨hl0, hne⟩ := hpos0 hat0
    have htc : t < c := by omega
    have hlfl : lf * (t * c) < l * 2 ^ 64 * (c - t) := by
      have h1 : (lf + 1) * (t * c) ≤ at_ * (t * c) := Nat.mul_le_mul_right _ hlt
      rw [Nat.add_mul, Nat.one_mul] at h1
      omega
    obtain ⟨hsub1, hsub2⟩ := cs_eq hsub
    generalize hnn : s.sqrt_price_next = n at *
    rcases next0_some hnext hl with ⟨hlf0, hn⟩ | ⟨hlfne, hl', hnv, hnU⟩
    · subst hn
      have hain0 : s.amount_in = 0 := (amount_0_delta_cases hc hc hl hain).2.1 (Or.inr rfl)
      have haout0 : s.amount_out = 0 := (amount_1_delta_cases hc hc hl haout).1 (Or.inr rfl)
      refine ⟨?_, ?_, Nat.le_refl _, ?_, ?_, ?_, ?_⟩
      · omega
      · exact hct
      · rw [hain0]; exact Nat.zero_le _
      · rw [Nat.sub_self, Nat.mul_zero]; exact Nat.zero_le _
      · rw [haout0]; exact Nat.zero_le _
      · intro _; omega
    · have hLp : 0 < l * 2 ^ 64 := Nat.mul_pos (by omega) (by decide)
      have hDp : 0 < l * 2 ^ 64 + lf * c := Nat.lt_of_lt_of_le hLp (Nat.le_add_right _ _)
      obtain ⟨hb1, hb2⟩ := ceil_bounds (a := l * 2 ^ 64 * c) hDp
      rw [← hnv] at hb1 hb2
      have hnc : n ≤ c := by
        have hc' : l * 2 ^ 64 * c ≤ c * (l * 2 ^ 64 + lf * c) := by
          rw [Nat.mul_add, Nat.mul_comm c (l * 2 ^ 64)]; exact Nat.le_add_right _ _
        exact ceil_least hb2 hc'
      have htn : t < n := zb_gt hct hb1 hlfl
      have hnU' : n ≤ U128_MAX := Nat.le_trans hnc hc
      have hnmin : min n c = n := Nat.min_eq_left hnc
      have hnmax : max n c = c := Nat.max_eq_right hnc
      obtain ⟨hu1, hu2⟩ := amount_0_delta_round_up hnU' hc hl hain
      rw [hnmin, hnmax] at hu1 hu2
      have hainle : s.amount_in ≤ lf := zb_in_le hnc hb1 hu2
      have ho := (amount_1_delta_round_down hnU' hc hl haout)
      rw [hnmin, hnmax] at ho
      refine ⟨?_, Nat.le_of_lt htn, hnc, ?_, hu1, ho.1, ?_⟩
      · omega
      · rw [hlfv.symm]; exact hainle
      · intro _; omega

theorem stepo_facts {c t l r f : Nat} {s : SwapStep} (hc : c ≤ U128_MAX) (ht : t ≤ U128_MAX) (hl : l ≤ U128_MAX) (hr : r ≤ U128_MAX)
    (hct : ¬ t ≤ c) (h : compute_swap_step c t l r f = some s) :
    s.amount_in + s.fee_amount ≤ r ∧ c ≤ s.sqrt_price_next ∧ s.sqrt_price_next ≤ t ∧
    s.amount_in ≤ r * (FEE_DENOM - f) / FEE_DENOM ∧
    l * (s.sqrt_price_next - c) ≤ s.amount_in * 2 ^ 64 ∧
    s.amount_out * (c * s.sqrt_price_next) ≤ l * 2 ^ 64 * (s.sqrt_price_next - c) ∧
    (s.sqrt_price_next ≠ t → s.amount_in + s.fee_amount = r) := by
  obtain ⟨lf, at_, hf, hlf, hat, hcase⟩ := step_o hct h
  have hct' : c ≤ t := by omega
  have hgU : FEE_DENOM - f ≤ U128_MAX := Nat.le_trans (Nat.sub_le _ _) (by decide)
  have hgpos : 0 < FEE_DENOM - f := by omega
  have hfU : f ≤ U128_MAX := Nat.le_trans (Nat.le_of_lt hf) (by decide)
  obtain ⟨_, hlfv, hlfU⟩ := mdf_some hr hgU hlf
  have hlfb : lf * FEE_DENOM ≤ r * (FEE_DENOM - f) := by
    have := (floor_bounds (a := r * (FEE_DENOM - f)) (b := FEE_DENOM) (by decide)).1
    rw [← hlfv] at this; exact this
  have hmin : min c t = c := Nat.min_eq_left hct'
  have hmax : max c t = t := Nat.max_eq_right hct'
  obtain ⟨hup1, hup2⟩ := amount_1_delta_round_up hc ht hl hat
  rw [hmin, hmax] at hup1 hup2
  obtain ⟨hz1, hpos1⟩ := amount_1_delta_cases hc ht hl hat
  rcases hcase with ⟨hr_, hsn, hin, haout, hfee⟩ | ⟨hlt, hnext, hain, haout, hsub⟩
  · have hatU : at_ ≤ U128_MAX := Nat.le_trans hr_ hlfU
    obtain ⟨_, hfv, _⟩ := mdc_some hatU hfU hgU hfee
    obtain ⟨hf1, hf2⟩ := fee_arith_bounds hgpos hfv
    have hD : lf * ((FEE_DENOM - f) + f) ≤ r * (FEE_DENOM - f) := by
      have : (FEE_DENOM - f) + f = FEE_DENOM := by omega
      rw [this]; exact hlfb
    have hsum := reach_arith hD hr_ hf1 hf2
    have hn0 := (amount_0_delta_round_down hc ht hl haout)
    rw [hmin, hmax] at hn0
    refine ⟨?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
    · rw [hin]; exact hsum
    · rw [hsn]; exact hct'
    · rw [hsn]; exact Nat.le_refl _
    · rw [hin, hlfv.symm]; exact hr_
    · rw [hsn, hin]; exact hup1
    · rw [hsn]; exact hn0.1
    · intro hne; exact absurd hsn hne
  · have hat0 : at_ ≠ 0 := by omega
    obtain ⟨hl0, hne⟩ := hpos1 hat0
    have hlfl : lf * 2 ^ 64 < l * (t - c) := by
      have h1 : (lf + 1) * 2 ^ 64 ≤ at_ * 2 ^ 64 := Nat.mul_le_mul_right _ hlt
      rw [Nat.add_mul, Nat.one_mul] at h1
      generalize 2 ^ 64 = Q at *
      omega
    obtain ⟨hsub1, hsub2⟩ := cs_eq hsub
    generalize hnn : s.sqrt_price_next = n at *
    rcases next1_some hlfU hnext with ⟨hlf0, hn⟩ | ⟨hlfne, hl', hq, hnv, hnU⟩
    · subst hn
      have hain0 : s.amount_in = 0 := (amount_1_delta_cases hc hc hl hain).1 (Or.inr rfl)
      have haout0 : s.amount_out = 0 := (amount_0_delta_cases hc hc hl haout).2.1 (Or.inr rfl)
      refine ⟨?_, Nat.le_refl _, hct', ?_, ?_, ?_, ?_⟩
      · omega
      · rw [hain0]; exact Nat.zero_le _
      · rw [Nat.sub_self, Nat.mul_zero]; exact Nat.zero_le _
      · rw [haout0, Nat.zero_mul]; exact Nat.zero_le _
      · intro _; omega
    · have hqb := (floor_bounds (a := lf * 2 ^ 64) (b := l) (Nat.pos_of_ne_zero hl')).1
      generalize hq' : lf * 2 ^ 64 / l = q at *
      have hqt : q < t - c := by
        have h2 : q * l < (t - c) * l := by
          rw [Nat.mul_comm (t - c) l]; omega
        exact Nat.lt_of_mul_lt_mul_right h2
      have hcn : c ≤ n := by omega
      have hnt : n ≤ t := by omega
      have hnc : n - c = q := by omega
      have hnU' : n ≤ U128_MAX := Nat.le_trans hnt ht
      have hmin2 : min c n = c := Nat.min_eq_left hcn
      have hmax2 : max c n = n := Nat.max_eq_right hcn
      obtain ⟨hu1, hu2⟩ := amount_1_delta_round_up hc hnU' hl hain
      rw [hmin2, hmax2, hnc] at hu1 hu2
      have hlq : l * q ≤ lf * 2 ^ 64 := by rw [Nat.mul_comm]; exact hqb
      have hainle : s.amount_in ≤ lf := by
        have h2 : s.amount_in * 2 ^ 64 < (lf + 1) * 2 ^ 64 := by
          rw [Nat.add_mul, Nat.one_mul]
          generalize 2 ^ 64 = Q at *
          omega
        exact Nat.lt_succ_iff.mp (Nat.lt_of_mul_lt_mul_right h2)
      have ho := amount_0_delta_round_down hc hnU' hl haout
      rw [hmin2, hmax2] at ho
      refine ⟨?_, hcn, hnt, ?_, ?_, ho.1, ?_⟩
      · omega
      · rw [hlfv.symm]; exact hainle
      · rw [hnc]; exact hu1
      · intro _; omega

/-! The statements, as pinned in Challenge.lean. -/

theorem swap_step_funds_input {c t l r f : Nat} {s : SwapStep} (hc : c ≤ U128_MAX) (ht : t ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hr : r ≤ U128_MAX) (h : compute_swap_step c t l r f = some s) : s.amount_in + s.fee_amount ≤ r := by
  by_cases hct : t ≤ c
  · exact (stepz_facts hc ht hl hr hct h).1
  · exact (stepo_facts hc ht hl hr hct h).1

theorem swap_step_price_between {c t l r f : Nat} {s : SwapStep} (hc : c ≤ U128_MAX) (ht : t ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hr : r ≤ U128_MAX) (h : compute_swap_step c t l r f = some s) :
    min c t ≤ s.sqrt_price_next ∧ s.sqrt_price_next ≤ max c t := by
  by_cases hct : t ≤ c
  · have := stepz_facts hc ht hl hr hct h
    rw [Nat.min_eq_right hct, Nat.max_eq_left hct]
    exact ⟨this.2.1, this.2.2.1⟩
  · have := stepo_facts hc ht hl hr hct h
    have hct' : c ≤ t := by omega
    rw [Nat.min_eq_left hct', Nat.max_eq_right hct']
    exact ⟨this.2.1, this.2.2.1⟩

theorem swap_step_input_within_budget {c t l r f : Nat} {s : SwapStep} (hc : c ≤ U128_MAX) (ht : t ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hr : r ≤ U128_MAX) (h : compute_swap_step c t l r f = some s) : s.amount_in ≤ r * (FEE_DENOM - f) / FEE_DENOM := by
  by_cases hct : t ≤ c
  · exact (stepz_facts hc ht hl hr hct h).2.2.2.1
  · exact (stepo_facts hc ht hl hr hct h).2.2.2.1

theorem swap_step_rounds_for_pool_token0_in {c t l r f : Nat} {s : SwapStep} (hc : c ≤ U128_MAX) (ht : t ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hr : r ≤ U128_MAX) (hct : t ≤ c) (h : compute_swap_step c t l r f = some s) :
    l * 2 ^ 64 * (c - s.sqrt_price_next) ≤ s.amount_in * (s.sqrt_price_next * c) ∧
    s.amount_out * 2 ^ 64 ≤ l * (c - s.sqrt_price_next) := by
  have := stepz_facts hc ht hl hr hct h
  exact ⟨this.2.2.2.2.1, this.2.2.2.2.2.1⟩

theorem swap_step_rounds_for_pool_token1_in {c t l r f : Nat} {s : SwapStep} (hc : c ≤ U128_MAX) (ht : t ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hr : r ≤ U128_MAX) (hct : ¬ t ≤ c) (h : compute_swap_step c t l r f = some s) :
    l * (s.sqrt_price_next - c) ≤ s.amount_in * 2 ^ 64 ∧
    s.amount_out * (c * s.sqrt_price_next) ≤ l * 2 ^ 64 * (s.sqrt_price_next - c) := by
  have := stepo_facts hc ht hl hr hct h
  exact ⟨this.2.2.2.2.1, this.2.2.2.2.2.1⟩

theorem swap_step_spends_all_unless_target {c t l r f : Nat} {s : SwapStep} (hc : c ≤ U128_MAX) (ht : t ≤ U128_MAX) (hl : l ≤ U128_MAX)
    (hr : r ≤ U128_MAX) (h : compute_swap_step c t l r f = some s) (hne : s.sqrt_price_next ≠ t) :
    s.amount_in + s.fee_amount = r := by
  by_cases hct : t ≤ c
  · exact (stepz_facts hc ht hl hr hct h).2.2.2.2.2.2 hne
  · exact (stepo_facts hc ht hl hr hct h).2.2.2.2.2.2 hne

theorem next_sqrt_price_0_in_not_above {p l a n : Nat} (hl : l ≤ U128_MAX) (h : next_sqrt_price_from_amount_0_in p l a = some n) : n ≤ p := by
  rcases next0_some h hl with ⟨_, hn⟩ | ⟨ha0, hl0, hnv, _⟩
  · omega
  · have hLp : 0 < l * 2 ^ 64 := Nat.mul_pos (by omega) (by decide)
    have hDp : 0 < l * 2 ^ 64 + a * p := Nat.lt_of_lt_of_le hLp (Nat.le_add_right _ _)
    obtain ⟨_, hb2⟩ := ceil_bounds (a := l * 2 ^ 64 * p) hDp
    rw [← hnv] at hb2
    have hc' : l * 2 ^ 64 * p ≤ p * (l * 2 ^ 64 + a * p) := by
      rw [Nat.mul_add, Nat.mul_comm p (l * 2 ^ 64)]; exact Nat.le_add_right _ _
    exact ceil_least hb2 hc'

theorem next_sqrt_price_1_in_not_below {p l a n : Nat} (ha : a ≤ U128_MAX) (h : next_sqrt_price_from_amount_1_in p l a = some n) : p ≤ n := by
  rcases next1_some ha h with ⟨_, hn⟩ | ⟨_, _, _, hnv, _⟩
  · omega
  · rw [hnv]; exact Nat.le_add_right _ _

end RomeDexClmm.Proof
