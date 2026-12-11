-- The proofs about the state machine, part one: what a returned call says about the small functions of the model (the Except monad, the checked arithmetic, the curve
-- lookups, the tick slots, the bitmap), sums over the positions, and the facts about the three tiers.
import RomeDexClmm.Proofs
import RomeDexClmmState.Spec

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-! The Except monad. -/

theorem bind_ok {α β : Type} {x : M α} {f : α → M β} {b : β} (h : (x >>= f) = Except.ok b) :
    ∃ a, x = Except.ok a ∧ f a = Except.ok b := by
  cases x with
  | error e => exact absurd h (by simp [Bind.bind, Except.bind])
  | ok a => exact ⟨a, rfl, h⟩

theorem throw_ne_ok {α : Type} {e : Err} {b : α} (h : (throw e : M α) = Except.ok b) : False := by
  cases h

theorem pure_ok {α : Type} {a b : α} (h : (pure a : M α) = Except.ok b) : a = b := by
  have h' : (Except.ok a : M α) = Except.ok b := h
  exact Except.ok.inj h'

theorem orErr_ok {α : Type} {e : Err} {o : Option α} {a : α} (h : orErr e o = Except.ok a) : o = some a := by
  cases o with
  | none => exact (throw_ne_ok h).elim
  | some b => have := pure_ok h; rw [this]

theorem ediv_eq (a b : Int) : Int.ediv a b = a / b := rfl

/-! Checked arithmetic on liquidity. -/

theorem addLiqE_ok {l : Nat} {d : Int} {n : Nat} (h : addLiqE l d = Except.ok n) :
    (n : Int) = l + d ∧ (l ≤ U128_MAX → n ≤ U128_MAX) := by
  have h1 := orErr_ok h
  unfold add_liquidity_delta at h1
  split at h1
  · unfold checked_add at h1
    split at h1
    · have := Option.some.inj h1
      subst this
      rename_i h2 h3
      refine ⟨by omega, fun _ => by omega⟩
    · exact nomatch h1
  · unfold checked_sub at h1
    split at h1
    · have := Option.some.inj h1
      subst this
      rename_i h2 h3
      refine ⟨by omega, fun hl => by omega⟩
    · exact nomatch h1

/-! The curve lookups. -/

theorem sqrtAt_of_band {t : Int} (h : MIN_TICK ≤ t ∧ t ≤ MAX_TICK) : sqrtAt t = RomeDexClmm.Proof.sp t := by
  unfold sqrtAt; rw [RomeDexClmm.Proof.get_range h]; rfl

theorem sqrtAt_of_out {t : Int} (h : ¬ (MIN_TICK ≤ t ∧ t ≤ MAX_TICK)) : sqrtAt t = 0 := by
  unfold sqrtAt
  have : get_sqrt_price_at_tick t = none := by
    unfold get_sqrt_price_at_tick; simp [h]
  rw [this]; rfl

theorem sqrtAt_strict {t1 t2 : Int} (h1 : MIN_TICK ≤ t1) (h2 : t2 ≤ MAX_TICK) (h : t1 < t2) : sqrtAt t1 < sqrtAt t2 := by
  rw [sqrtAt_of_band ⟨h1, by omega⟩, sqrtAt_of_band ⟨by omega, h2⟩]
  exact RomeDexClmm.Proof.sp_strict h1 h2 h

theorem sqrtAt_mono {t1 t2 : Int} (h1 : MIN_TICK ≤ t1) (h2 : t2 ≤ MAX_TICK) (h : t1 ≤ t2) : sqrtAt t1 ≤ sqrtAt t2 := by
  rcases Int.lt_or_eq_of_le h with hl | he
  · exact Nat.le_of_lt (sqrtAt_strict h1 h2 hl)
  · rw [he]; exact Nat.le_refl _

theorem sqrtAt_band {t : Int} (h : MIN_TICK ≤ t ∧ t ≤ MAX_TICK) : MIN_SQRT_PRICE ≤ sqrtAt t ∧ sqrtAt t ≤ MAX_SQRT_PRICE := by
  rw [sqrtAt_of_band h]; exact RomeDexClmm.Proof.sp_in_band h

theorem sqrtAt_min : sqrtAt MIN_TICK = MIN_SQRT_PRICE := by
  rw [sqrtAt_of_band ⟨Int.le_refl _, by decide⟩]; exact RomeDexClmm.Proof.sp_min

theorem sqrtAt_max : sqrtAt MAX_TICK = MAX_SQRT_PRICE := by
  rw [sqrtAt_of_band ⟨by decide, Int.le_refl _⟩]; exact RomeDexClmm.Proof.sp_max

theorem sqrtAtTickE_ok {t : Int} {v : Nat} (h : sqrtAtTickE t = Except.ok v) :
    MIN_TICK ≤ t ∧ t ≤ MAX_TICK ∧ sqrtAt t = v := by
  unfold sqrtAtTickE at h
  split at h
  · exact (throw_ne_ok h).elim
  · rename_i hn
    have hb : MIN_TICK ≤ t ∧ t ≤ MAX_TICK := Decidable.not_not.mp hn
    have h2 := orErr_ok h
    refine ⟨hb.1, hb.2, ?_⟩
    unfold sqrtAt; rw [h2]; rfl

theorem sqrtAtTickE_of_band {t : Int} (h : MIN_TICK ≤ t ∧ t ≤ MAX_TICK) : sqrtAtTickE t = Except.ok (sqrtAt t) := by
  unfold sqrtAtTickE
  have hs := RomeDexClmm.Proof.get_range h
  rw [if_neg (by simpa using h)]
  unfold orErr
  rw [hs]
  unfold sqrtAt; rw [hs]; rfl

/-- What a tick found for a price says: in the band, at or below the price, the next tick above it, the largest such tick. -/
theorem tickAt_spec {p : Nat} {t : Int} (h : get_tick_at_sqrt_price p = some t) :
    MIN_TICK ≤ t ∧ t ≤ MAX_TICK ∧ sqrtAt t ≤ p ∧ (t < MAX_TICK → p < sqrtAt (t + 1)) ∧ (t = MAX_TICK → p = MAX_SQRT_PRICE) ∧
    (∀ t', MIN_TICK ≤ t' → t' ≤ MAX_TICK → sqrtAt t' ≤ p → t' ≤ t) := by
  obtain ⟨a, b, ⟨v, hv, hvp⟩, hnext, hmax⟩ := RomeDexClmm.Proof.tick_at_sqrt_price_bounds h
  have hs : sqrtAt t = v := by unfold sqrtAt; rw [hv]; rfl
  refine ⟨a, b, by omega, ?_, hmax, ?_⟩
  · intro hlt
    obtain ⟨w, hw, hpw⟩ := hnext hlt
    have : sqrtAt (t + 1) = w := by unfold sqrtAt; rw [hw]; rfl
    omega
  · intro t' h1 h2 h3
    have hv' := RomeDexClmm.Proof.get_range (show MIN_TICK ≤ t' ∧ t' ≤ MAX_TICK from ⟨h1, h2⟩)
    have : sqrtAt t' = RomeDexClmm.Proof.sp t' := sqrtAt_of_band ⟨h1, h2⟩
    exact RomeDexClmm.Proof.tick_at_sqrt_price_largest h hv' (by omega)

theorem tickAtSqrtE_ok {p : Nat} {t : Int} (h : tickAtSqrtE p = Except.ok t) :
    MIN_SQRT_PRICE ≤ p ∧ p ≤ MAX_SQRT_PRICE ∧ get_tick_at_sqrt_price p = some t := by
  unfold tickAtSqrtE at h
  split at h
  · exact (throw_ne_ok h).elim
  · rename_i hn
    have hb : MIN_SQRT_PRICE ≤ p ∧ p ≤ MAX_SQRT_PRICE := Decidable.not_not.mp hn
    exact ⟨hb.1, hb.2, orErr_ok h⟩

/-! The three tiers. -/

def IsTier (sp : Nat) : Prop := sp = 8 ∨ sp = 64 ∨ sp = 128

theorem tier_of_pools (fee sp : Nat) (h : POOL_TIERS.contains (fee, sp) = true) : IsTier sp := by
  unfold POOL_TIERS at h
  unfold IsTier
  simp at h
  omega

theorem tier_pos {sp : Nat} (h : IsTier sp) : 0 < sp := by unfold IsTier at h; omega

theorem tier_edge {sp : Nat} (h : IsTier sp) : MIN_TICK % (sp : Int) ≠ 0 ∧ MAX_TICK % (sp : Int) ≠ 0 := by
  rcases h with rfl | rfl | rfl <;> decide

theorem tick_inside {t : Int} {sp : Nat} (h : IsTier sp) (h1 : MIN_TICK ≤ t) (h2 : t ≤ MAX_TICK) (h3 : t % (sp : Int) = 0) :
    MIN_TICK < t ∧ t < MAX_TICK := by
  obtain ⟨e1, e2⟩ := tier_edge h
  constructor
  · rcases Int.lt_or_eq_of_le h1 with hl | he
    · exact hl
    · rw [← he] at h3; exact (e1 h3).elim
  · rcases Int.lt_or_eq_of_le h2 with hl | he
    · exact hl
    · rw [he] at h3; exact (e2 h3).elim

theorem spanOf_8 : spanOf 8 = 704 := by decide
theorem spanOf_64 : spanOf 64 = 5632 := by decide
theorem spanOf_128 : spanOf 128 = 11264 := by decide

theorem span_pos {sp : Nat} (h : IsTier sp) : 0 < spanOf sp := by
  rcases h with rfl | rfl | rfl <;> decide

theorem span_le_20000 {sp : Nat} (hs : IsTier sp) : spanOf sp ≤ 20000 := by
  rcases hs with rfl | rfl | rfl <;> decide

/-! Sums over the positions. -/

theorem foldl_add_init (l : List Nat) (a : Nat) : l.foldl (· + ·) a = a + l.foldl (· + ·) 0 := by
  induction l generalizing a with
  | nil => simp
  | cons x xs ih =>
    simp only [List.foldl_cons]
    rw [ih (a + x), ih (0 + x)]
    omega

theorem sumN_nil (f : Position → Nat) : sumN [] f = 0 := rfl

theorem sumN_cons (p : Position) (ps : List Position) (f : Position → Nat) : sumN (p :: ps) f = f p + sumN ps f := by
  unfold sumN
  simp only [List.map_cons, List.foldl_cons]
  rw [foldl_add_init]
  omega

theorem sumN_append (ps qs : List Position) (f : Position → Nat) : sumN (ps ++ qs) f = sumN ps f + sumN qs f := by
  induction ps with
  | nil => simp [sumN_nil]
  | cons p ps ih => rw [List.cons_append, sumN_cons, sumN_cons, ih]; omega

theorem sumN_congr {ps : List Position} {f g : Position → Nat} (h : ∀ r ∈ ps, f r = g r) : sumN ps f = sumN ps g := by
  induction ps with
  | nil => rfl
  | cons p ps ih =>
    rw [sumN_cons, sumN_cons, h p (List.mem_cons_self), ih (fun r hr => h r (List.mem_cons_of_mem _ hr))]

theorem sumN_le_of_mem {ps : List Position} {f : Position → Nat} {p : Position} (h : p ∈ ps) : f p ≤ sumN ps f := by
  induction ps with
  | nil => exact absurd h (by simp)
  | cons q qs ih =>
    rw [sumN_cons]
    rcases List.mem_cons.mp h with he | hm
    · rw [he]; omega
    · have := ih hm; omega

theorem sumLiq_eq (ps : List Position) : sumLiq ps = sumN ps (fun p => p.liq) := rfl

theorem sumN_filter (ps : List Position) (P : Position → Bool) (f : Position → Nat) :
    sumN (ps.filter P) f = sumN ps (fun r => if P r = true then f r else 0) := by
  induction ps with
  | nil => rfl
  | cons p ps ih =>
    rw [sumN_cons]
    by_cases hp : P p = true
    · rw [List.filter_cons_of_pos hp, sumN_cons, ih]; simp [hp]
    · rw [List.filter_cons_of_neg hp, ih]; simp [hp]

/-- Two positions with the same key. -/
def SameKey (a b : Position) : Prop := a.owner = b.owner ∧ a.lo = b.lo ∧ a.hi = b.hi

theorem replacePos_cons (a : Position) (rest : List Position) (p q : Position) :
    replacePos (a :: rest) p q = (if a.owner = p.owner ∧ a.lo = p.lo ∧ a.hi = p.hi then q else a) :: replacePos rest p q := by
  unfold replacePos; rfl

theorem replacePos_nil (p q : Position) : replacePos [] p q = [] := rfl

theorem replacePos_id {ps : List Position} {p q : Position} (h : ∀ r ∈ ps, ¬ SameKey r p) : replacePos ps p q = ps := by
  induction ps with
  | nil => rfl
  | cons a rest ih =>
    rw [replacePos_cons, ih (fun r hr => h r (List.mem_cons_of_mem _ hr))]
    have this : ¬ (a.owner = p.owner ∧ a.lo = p.lo ∧ a.hi = p.hi) := h a List.mem_cons_self
    rw [if_neg this]

theorem sumN_replace {ps : List Position} {p q : Position} (hnd : ps.Pairwise (fun a b => ¬ SameKey a b)) (hp : p ∈ ps)
    (hk : q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi) (f : Position → Nat) :
    (sumN (replacePos ps p q) f : Int) = (sumN ps f : Int) - f p + f q := by
  induction ps with
  | nil => exact absurd hp (by simp)
  | cons a rest ih =>
    rw [List.pairwise_cons] at hnd
    rw [replacePos_cons, sumN_cons, sumN_cons]
    rcases List.mem_cons.mp hp with he | hm
    · have he' : a = p := he.symm
      subst he'
      have hid : replacePos rest a q = rest := replacePos_id (fun r hr => fun hs => hnd.1 r hr (by
        obtain ⟨h1, h2, h3⟩ := hs
        exact ⟨h1.symm, h2.symm, h3.symm⟩))
      rw [if_pos ⟨rfl, rfl, rfl⟩, hid]
      omega
    · have hne : ¬ (a.owner = p.owner ∧ a.lo = p.lo ∧ a.hi = p.hi) := fun hs => hnd.1 p hm hs
      rw [if_neg hne]
      have := ih hnd.2 hm
      omega

theorem pairwise_replace {ps : List Position} {p q : Position} (hnd : ps.Pairwise (fun a b => ¬ SameKey a b))
    (hk : q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi) : (replacePos ps p q).Pairwise (fun a b => ¬ SameKey a b) := by
  have key : ∀ r : Position, ((if r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi then q else r).owner = r.owner ∧
      (if r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi then q else r).lo = r.lo ∧
      (if r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi then q else r).hi = r.hi) := by
    intro r
    by_cases hr : r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi
    · rw [if_pos hr]; obtain ⟨a, b, c⟩ := hk; obtain ⟨d, e, f⟩ := hr; exact ⟨by omega, by omega, by omega⟩
    · rw [if_neg hr]; exact ⟨rfl, rfl, rfl⟩
  unfold replacePos
  apply List.Pairwise.map _ _ hnd
  intro a b hab hs
  apply hab
  obtain ⟨ka1, ka2, ka3⟩ := key a
  obtain ⟨kb1, kb2, kb3⟩ := key b
  obtain ⟨s1, s2, s3⟩ := hs
  exact ⟨by omega, by omega, by omega⟩

theorem sumN_remove {ps : List Position} {p : Position} (hnd : ps.Pairwise (fun a b => ¬ SameKey a b)) (hp : p ∈ ps) (f : Position → Nat) :
    sumN (ps.filter (fun r => decide (¬ (r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi)))) f + f p = sumN ps f := by
  induction ps with
  | nil => exact absurd hp (by simp)
  | cons a rest ih =>
    rw [List.pairwise_cons] at hnd
    rcases List.mem_cons.mp hp with he | hm
    · have he' : a = p := he.symm
      subst he'
      have hall : rest.filter (fun r => decide (¬ (r.owner = a.owner ∧ r.lo = a.lo ∧ r.hi = a.hi))) = rest := by
        apply List.filter_eq_self.mpr
        intro r hr
        have := hnd.1 r hr
        simp only [decide_eq_true_eq]
        intro hs
        exact this ⟨hs.1.symm, hs.2.1.symm, hs.2.2.symm⟩
      rw [List.filter_cons_of_neg (by simp), hall, sumN_cons]
      omega
    · have hne : ¬ (a.owner = p.owner ∧ a.lo = p.lo ∧ a.hi = p.hi) := fun hs => hnd.1 p hm hs
      rw [List.filter_cons_of_pos (by simp only [decide_eq_true_eq]; exact hne), sumN_cons, sumN_cons]
      have := ih hnd.2 hm
      omega

/-! Bits of the bitmap. -/

theorem testBit_add_pow_of_clear (b j x : Nat) (hb : x.testBit b = false) :
    (x + 2 ^ b).testBit j = (decide (j = b) || x.testBit j) := by
  induction b generalizing x j with
  | zero =>
    have hx : x % 2 = 0 := by
      rw [Nat.testBit_zero] at hb; simpa using hb
    cases j with
    | zero => simp [Nat.testBit_zero]; omega
    | succ j =>
      rw [Nat.testBit_succ, Nat.testBit_succ]
      have : (x + 2 ^ 0) / 2 = x / 2 := by omega
      rw [this]; simp
  | succ b ih =>
    have hx : (x / 2).testBit b = false := by rw [← Nat.testBit_succ]; exact hb
    have hpow : 2 ^ (b + 1) = 2 * 2 ^ b := by rw [Nat.pow_succ]; omega
    cases j with
    | zero =>
      rw [Nat.testBit_zero, Nat.testBit_zero]
      have : (x + 2 ^ (b + 1)) % 2 = x % 2 := by omega
      rw [this]; simp
    | succ j =>
      rw [Nat.testBit_succ, Nat.testBit_succ]
      have h2 : (x + 2 ^ (b + 1)) / 2 = x / 2 + 2 ^ b := by omega
      rw [h2, ih j (x / 2) hx]
      simp

theorem testBit_sub_pow_of_set (b j x : Nat) (hb : x.testBit b = true) :
    (x - 2 ^ b).testBit j = (decide (j ≠ b) && x.testBit j) := by
  have hlt : 2 ^ b ≤ x := by
    rcases Nat.lt_or_ge x (2 ^ b) with hl | hge
    · have := Nat.testBit_lt_two_pow hl
      rw [hb] at this
      exact absurd this (by simp)
    · exact hge
  have hclear : (x - 2 ^ b).testBit b = false := by
    have e : x = 2 ^ b + (x - 2 ^ b) := by omega
    have h2 : (2 ^ b + (x - 2 ^ b)).testBit b = !((x - 2 ^ b).testBit b) := Nat.testBit_two_pow_add_eq _ _
    rw [← e, hb] at h2
    cases hh : (x - 2 ^ b).testBit b
    · rfl
    · rw [hh] at h2; simp at h2
  have := testBit_add_pow_of_clear b j (x - 2 ^ b) hclear
  have e : x - 2 ^ b + 2 ^ b = x := by omega
  rw [e] at this
  rw [this]
  by_cases hj : j = b
  · subst hj; simp [hclear]
  · simp [hj]

end RomeDexClmmState.Proof
