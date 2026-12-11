-- The proofs about the state machine, part six: the nearest initialized tick (`next_target`), and what the bitmap search returns.
import RomeDexClmmState.ProofPreserve

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-! The two scans of an array's slots. -/

theorem find_down {P : Nat → Bool} {n k : Nat} (h : ((List.range (n + 1)).reverse).find? P = some k) :
    k ≤ n ∧ P k = true ∧ ∀ j, k < j → j ≤ n → P j = false := by
  induction n generalizing k with
  | zero =>
    have e : (List.range 1).reverse = [0] := rfl
    rw [e] at h
    cases hp : P 0
    · rw [List.find?_cons_of_neg (by simp [hp])] at h
      simp at h
    · rw [List.find?_cons_of_pos hp] at h
      have := (Option.some.inj h).symm
      subst this
      exact ⟨Nat.le_refl _, hp, fun j hj hj2 => by omega⟩
  | succ n ih =>
    have e : (List.range (n + 1 + 1)).reverse = (n + 1) :: (List.range (n + 1)).reverse := by
      rw [List.range_succ]; simp
    rw [e] at h
    cases hp : P (n + 1)
    · rw [List.find?_cons_of_neg (by simp [hp])] at h
      obtain ⟨a, b, c⟩ := ih h
      refine ⟨by omega, b, fun j hj hj2 => ?_⟩
      by_cases hjn : j = n + 1
      · subst hjn; exact hp
      · exact c j hj (by omega)
    · rw [List.find?_cons_of_pos hp] at h
      have := (Option.some.inj h).symm
      subst this
      exact ⟨Nat.le_refl _, hp, fun j hj hj2 => by omega⟩

theorem find_down_none {P : Nat → Bool} {n : Nat} (h : ((List.range (n + 1)).reverse).find? P = none) :
    ∀ j, j ≤ n → P j = false := by
  intro j hj
  have := List.find?_eq_none.mp h j (by simp [List.mem_reverse, List.mem_range]; omega)
  simpa using this

theorem find_up {P Q : Nat → Bool} {m k : Nat} (h : ((List.range m).filter Q).find? P = some k) :
    k < m ∧ Q k = true ∧ P k = true ∧ ∀ j, j < k → Q j = true → P j = false := by
  induction m generalizing k with
  | zero => simp at h
  | succ m ih =>
    rw [List.range_succ, List.filter_append, List.find?_append] at h
    cases h1 : ((List.range m).filter Q).find? P with
    | some k1 =>
      rw [h1] at h
      have h' : k1 = k := by simpa using h
      subst h'
      obtain ⟨a, b, c, d⟩ := ih h1
      exact ⟨by omega, b, c, d⟩
    | none =>
      rw [h1] at h
      have hnone := List.find?_eq_none.mp h1
      cases hq : Q m
      · have e : List.filter Q [m] = [] := by simp [List.filter, hq]
        rw [e] at h
        simp at h
      · have e : List.filter Q [m] = [m] := by simp [List.filter, hq]
        rw [e] at h
        cases hp : P m
        · rw [Option.none_or, List.find?_cons_of_neg (by simp [hp])] at h
          simp at h
        · rw [Option.none_or, List.find?_cons_of_pos hp] at h
          have := Option.some.inj h
          subst this
          refine ⟨by omega, hq, hp, fun j hj hQj => ?_⟩
          have hmem : j ∈ (List.range m).filter Q := by
            rw [List.mem_filter, List.mem_range]
            exact ⟨hj, hQj⟩
          have := hnone j hmem
          simpa using this

theorem find_up_none {P Q : Nat → Bool} {m : Nat} (h : ((List.range m).filter Q).find? P = none) :
    ∀ j, j < m → Q j = true → P j = false := by
  intro j hj hQ
  have hmem : j ∈ (List.range m).filter Q := by
    rw [List.mem_filter, List.mem_range]
    exact ⟨hj, hQ⟩
  have := List.find?_eq_none.mp h j hmem
  simpa using this

/-! The extremes of a sorted list. -/

theorem getLast_max {l : List Nat} (hs : l.Pairwise (· < ·)) {a : Nat} (h : l.getLast? = some a) : a ∈ l ∧ ∀ j ∈ l, j ≤ a := by
  obtain ⟨ys, hys⟩ := List.getLast?_eq_some_iff.mp h
  subst hys
  rw [List.pairwise_append] at hs
  refine ⟨by simp, fun j hj => ?_⟩
  rcases List.mem_append.mp hj with hj | hj
  · exact Nat.le_of_lt (hs.2.2 j hj a (by simp))
  · simp at hj; omega

theorem head_min {l : List Nat} (hs : l.Pairwise (· < ·)) {a : Nat} (h : l.head? = some a) : a ∈ l ∧ ∀ j ∈ l, a ≤ j := by
  obtain ⟨ys, hys⟩ := List.head?_eq_some_iff.mp h
  subst hys
  rw [List.pairwise_cons] at hs
  refine ⟨by simp, fun j hj => ?_⟩
  rcases List.mem_cons.mp hj with hj | hj
  · omega
  · exact Nat.le_of_lt (hs.1 j hj)

/-! The bitmap search. -/

theorem bitmapBits_pos {p : Pool} (hs : IsTier p.spacing) : 0 < bitmapBits p := by
  rcases hs with h | h | h <;> (unfold bitmapBits; rw [h]; decide)

theorem span_pos' {p : Pool} (hs : IsTier p.spacing) : 0 < spanOf p.spacing := span_pos hs

theorem arrayBit_of_index {p : Pool} {i : Nat} (hs : IsTier p.spacing) (hi : i < bitmapBits p) :
    arrayBit p (firstArrayStart p + (i : Int) * spanOf p.spacing) = some i := by
  have hspan := span_pos' hs
  have hb : bitmapBits p ≠ 0 := by omega
  unfold arrayBit
  rw [if_neg hb]
  have hrel : firstArrayStart p + (i : Int) * spanOf p.spacing - firstArrayStart p = (i : Int) * spanOf p.spacing := by omega
  dsimp only
  rw [hrel]
  have h0 : 0 ≤ (i : Int) * spanOf p.spacing := Int.mul_nonneg (Int.natCast_nonneg i) (Int.le_of_lt hspan)
  have h1 : (i : Int) * spanOf p.spacing % spanOf p.spacing = 0 := Int.mul_emod_left _ _
  have h2 : (i : Int) * spanOf p.spacing / spanOf p.spacing = i := Int.mul_ediv_cancel _ (Int.ne_of_gt hspan)
  rw [if_neg (by omega)]
  rw [ediv_eq, h2]
  simp [hi]

theorem arrayInit_bit {p : Pool} {a : Int} (h : arrayInitialized p a = true) : ∃ j, arrayBit p a = some j ∧ p.bitmap.testBit j = true := by
  unfold arrayInitialized at h
  cases hb : arrayBit p a with
  | none => rw [hb] at h; simp at h
  | some j => rw [hb] at h; exact ⟨j, rfl, h⟩

theorem nia_z_aux {p : Pool} {start : Int} (hs : IsTier p.spacing) {X : Int} (hat : X * spanOf p.spacing = start - firstArrayStart p) {r : Option Int}
    (h : Option.map (fun (i : Nat) => firstArrayStart p + (i : Int) * spanOf p.spacing)
      ((List.range (bitmapBits p)).filter (fun (i : Nat) => decide ((i : Int) ≤ min (X - 1) ((bitmapBits p : Int) - 1)) && p.bitmap.testBit i)).getLast? = r) :
    (∀ a, arrayInitialized p a = true → a < start → ∃ n, r = some n ∧ a ≤ n) ∧
    (∀ n, r = some n → arrayInitialized p n = true ∧ n < start) := by
  have hspan := span_pos' hs
  have hsort : ((List.range (bitmapBits p)).filter (fun (i : Nat) => decide ((i : Int) ≤ min (X - 1) ((bitmapBits p : Int) - 1)) && p.bitmap.testBit i)).Pairwise (· < ·) :=
    List.Pairwise.filter _ List.pairwise_lt_range
  refine ⟨?_, ?_⟩
  · intro a ha hlt
    obtain ⟨j, hj, hbit⟩ := arrayInit_bit ha
    obtain ⟨e1, e2, e3⟩ := arrayBit_some hj
    have h1 : (j : Int) * spanOf p.spacing < X * spanOf p.spacing := by omega
    have h2 : (j : Int) < X := Int.lt_of_mul_lt_mul_right h1 (Int.le_of_lt hspan)
    have hjmem : j ∈ (List.range (bitmapBits p)).filter (fun (i : Nat) => decide ((i : Int) ≤ min (X - 1) ((bitmapBits p : Int) - 1)) && p.bitmap.testBit i) := by
      rw [List.mem_filter, List.mem_range]
      refine ⟨e2, ?_⟩
      simp only [Bool.and_eq_true, decide_eq_true_eq]
      exact ⟨by omega, hbit⟩
    cases hl : ((List.range (bitmapBits p)).filter (fun (i : Nat) => decide ((i : Int) ≤ min (X - 1) ((bitmapBits p : Int) - 1)) && p.bitmap.testBit i)).getLast? with
    | none =>
      rw [List.getLast?_eq_none_iff] at hl
      rw [hl] at hjmem
      exact absurd hjmem (by simp)
    | some i =>
      obtain ⟨_, hmax⟩ := getLast_max hsort hl
      have hji : j ≤ i := hmax j hjmem
      refine ⟨firstArrayStart p + (i : Int) * spanOf p.spacing, ?_, ?_⟩
      · rw [hl] at h; simp at h; rw [h]
      · have : (j : Int) * spanOf p.spacing ≤ (i : Int) * spanOf p.spacing :=
          Int.mul_le_mul_of_nonneg_right (Int.ofNat_le.mpr hji) (Int.le_of_lt hspan)
        omega
  · intro n hn
    rw [← h] at hn
    cases hl : ((List.range (bitmapBits p)).filter (fun (i : Nat) => decide ((i : Int) ≤ min (X - 1) ((bitmapBits p : Int) - 1)) && p.bitmap.testBit i)).getLast? with
    | none => rw [hl] at hn; simp at hn
    | some i =>
      rw [hl] at hn
      simp at hn
      obtain ⟨hmem, _⟩ := getLast_max hsort hl
      rw [List.mem_filter, List.mem_range] at hmem
      obtain ⟨hi1, hi2⟩ := hmem
      simp only [Bool.and_eq_true, decide_eq_true_eq] at hi2
      have hbit := arrayBit_of_index hs hi1
      refine ⟨?_, ?_⟩
      · rw [← hn, arrayInitialized_of_some hbit]; exact hi2.2
      · have h1 : (i : Int) < X := by omega
        have h2 : (i : Int) * spanOf p.spacing < X * spanOf p.spacing := Int.mul_lt_mul_of_pos_right h1 hspan
        omega


theorem nia_up_aux {p : Pool} {start : Int} (hs : IsTier p.spacing) {X : Int} (hat : X * spanOf p.spacing = start - firstArrayStart p) {r : Option Int}
    (h : Option.map (fun (i : Nat) => firstArrayStart p + (i : Int) * spanOf p.spacing)
      ((List.range (bitmapBits p)).filter (fun (i : Nat) => decide (max (X + 1) 0 ≤ (i : Int)) && p.bitmap.testBit i)).head? = r) :
    (∀ a, arrayInitialized p a = true → start < a → ∃ n, r = some n ∧ n ≤ a) ∧
    (∀ n, r = some n → arrayInitialized p n = true ∧ start < n) := by
  have hspan := span_pos' hs
  have hsort : ((List.range (bitmapBits p)).filter (fun (i : Nat) => decide (max (X + 1) 0 ≤ (i : Int)) && p.bitmap.testBit i)).Pairwise (· < ·) :=
    List.Pairwise.filter _ List.pairwise_lt_range
  refine ⟨?_, ?_⟩
  · intro a ha hlt
    obtain ⟨j, hj, hbit⟩ := arrayInit_bit ha
    obtain ⟨e1, e2, e3⟩ := arrayBit_some hj
    have h1 : X * spanOf p.spacing < (j : Int) * spanOf p.spacing := by omega
    have h2 : X < (j : Int) := Int.lt_of_mul_lt_mul_right h1 (Int.le_of_lt hspan)
    have hjmem : j ∈ (List.range (bitmapBits p)).filter (fun (i : Nat) => decide (max (X + 1) 0 ≤ (i : Int)) && p.bitmap.testBit i) := by
      rw [List.mem_filter, List.mem_range]
      refine ⟨e2, ?_⟩
      simp only [Bool.and_eq_true, decide_eq_true_eq]
      exact ⟨by omega, hbit⟩
    cases hl : ((List.range (bitmapBits p)).filter (fun (i : Nat) => decide (max (X + 1) 0 ≤ (i : Int)) && p.bitmap.testBit i)).head? with
    | none =>
      rw [List.head?_eq_none_iff] at hl
      rw [hl] at hjmem
      exact absurd hjmem (by simp)
    | some i =>
      obtain ⟨_, hmin⟩ := head_min hsort hl
      have hij : i ≤ j := hmin j hjmem
      refine ⟨firstArrayStart p + (i : Int) * spanOf p.spacing, ?_, ?_⟩
      · rw [hl] at h; simp at h; rw [h]
      · have : (i : Int) * spanOf p.spacing ≤ (j : Int) * spanOf p.spacing :=
          Int.mul_le_mul_of_nonneg_right (Int.ofNat_le.mpr hij) (Int.le_of_lt hspan)
        omega
  · intro n hn
    rw [← h] at hn
    cases hl : ((List.range (bitmapBits p)).filter (fun (i : Nat) => decide (max (X + 1) 0 ≤ (i : Int)) && p.bitmap.testBit i)).head? with
    | none => rw [hl] at hn; simp at hn
    | some i =>
      rw [hl] at hn
      simp at hn
      obtain ⟨hmem, _⟩ := head_min hsort hl
      rw [List.mem_filter, List.mem_range] at hmem
      obtain ⟨hi1, hi2⟩ := hmem
      simp only [Bool.and_eq_true, decide_eq_true_eq] at hi2
      have hbit := arrayBit_of_index hs hi1
      refine ⟨?_, ?_⟩
      · rw [← hn, arrayInitialized_of_some hbit]; exact hi2.2
      · have h1 : X < (i : Int) := by omega
        have h2 : X * spanOf p.spacing < (i : Int) * spanOf p.spacing := Int.mul_lt_mul_of_pos_right h1 hspan
        omega


theorem nia_z {p : Pool} {start : Int} (hs : IsTier p.spacing) (hal : (start - firstArrayStart p) % spanOf p.spacing = 0) {r : Option Int}
    (h : nextInitializedArray p start true = r) :
    (∀ a, arrayInitialized p a = true → a < start → ∃ n, r = some n ∧ a ≤ n) ∧
    (∀ n, r = some n → arrayInitialized p n = true ∧ n < start) := by
  have hb : bitmapBits p ≠ 0 := by have := bitmapBits_pos hs; omega
  unfold nextInitializedArray at h
  rw [if_neg hb] at h
  dsimp only at h
  rw [if_pos rfl] at h
  have hat : Int.ediv (start - firstArrayStart p) (spanOf p.spacing) * spanOf p.spacing = start - firstArrayStart p :=
    Int.ediv_mul_cancel_of_emod_eq_zero hal
  exact nia_z_aux hs hat h

theorem nia_up {p : Pool} {start : Int} (hs : IsTier p.spacing) (hal : (start - firstArrayStart p) % spanOf p.spacing = 0) {r : Option Int}
    (h : nextInitializedArray p start false = r) :
    (∀ a, arrayInitialized p a = true → start < a → ∃ n, r = some n ∧ n ≤ a) ∧
    (∀ n, r = some n → arrayInitialized p n = true ∧ start < n) := by
  have hb : bitmapBits p ≠ 0 := by have := bitmapBits_pos hs; omega
  unfold nextInitializedArray at h
  rw [if_neg hb] at h
  dsimp only at h
  rw [if_neg (by decide)] at h
  have hat : Int.ediv (start - firstArrayStart p) (spanOf p.spacing) * spanOf p.spacing = start - firstArrayStart p :=
    Int.ediv_mul_cancel_of_emod_eq_zero hal
  exact nia_up_aux hs hat h


/-! More arithmetic of the tiers: where a tick sits in its array. -/

theorem span_mod_sp {sp : Nat} (hs : IsTier sp) : spanOf sp % (sp : Int) = 0 := by
  rcases hs with rfl | rfl | rfl <;> decide

theorem arr_mod {sp : Nat} (hs : IsTier sp) {t : Int} (h1 : MIN_TICK ≤ t) (h2 : t ≤ MAX_TICK) :
    tickArrayStartIndex t sp % spanOf sp = 0 := by
  rcases hs with rfl | rfl | rfl <;>
    simp only [tickArrayStartIndex, spanOf_8, spanOf_64, spanOf_128, ediv_eq, MIN_TICK, MAX_TICK] at * <;> omega

theorem arr_bounds {sp : Nat} (hs : IsTier sp) {t : Int} (h1 : MIN_TICK ≤ t) (h2 : t ≤ MAX_TICK) :
    tickArrayStartIndex t sp ≤ t ∧ t < tickArrayStartIndex t sp + spanOf sp := by
  rcases hs with rfl | rfl | rfl <;>
    simp only [tickArrayStartIndex, spanOf_8, spanOf_64, spanOf_128, ediv_eq, MIN_TICK, MAX_TICK] at * <;> omega

/-- The array of a tick is the array that holds it. -/
theorem arr_unique {sp : Nat} (hs : IsTier sp) {t a : Int} (h1 : MIN_TICK ≤ t) (h2 : t ≤ MAX_TICK) (ha : a % spanOf sp = 0)
    (h3 : a ≤ t) (h4 : t < a + spanOf sp) : tickArrayStartIndex t sp = a := by
  rcases hs with rfl | rfl | rfl <;>
    simp only [tickArrayStartIndex, spanOf_8, spanOf_64, spanOf_128, ediv_eq, MIN_TICK, MAX_TICK] at * <;> omega

theorem rel_first {pool : Pool} (hs : IsTier pool.spacing) {a : Int} (ha : a % spanOf pool.spacing = 0) :
    (a - firstArrayStart pool) % spanOf pool.spacing = 0 := by
  unfold firstArrayStart
  rcases hs with h | h | h <;>
    simp only [h, spanOf_8, spanOf_64, spanOf_128, ediv_eq, MIN_TICK] at * <;> omega

theorem slot_of {sp : Nat} (hs : IsTier sp) {a t : Int} (ha : a % spanOf sp = 0) (ht : t % (sp : Int) = 0) (h1 : a ≤ t)
    (h2 : t < a + spanOf sp) : ∃ k : Nat, k < 88 ∧ t = a + (k : Int) * (sp : Int) := by
  refine ⟨((t - a) / (sp : Int)).toNat, ?_, ?_⟩
  all_goals
    rcases hs with rfl | rfl | rfl <;>
      simp only [spanOf_8, spanOf_64, spanOf_128] at * <;> omega

theorem tick_up_to_array {sp : Nat} (hs : IsTier sp) {t a : Int} (ha : a % spanOf sp = 0) (ht : t % (sp : Int) = 0)
    (h2 : t < a + spanOf sp) : t ≤ a + spanOf sp - sp := by
  rcases hs with rfl | rfl | rfl <;>
    simp only [spanOf_8, spanOf_64, spanOf_128] at * <;> omega

theorem cand_mod {sp : Nat} (hs : IsTier sp) {a : Int} (ha : a % spanOf sp = 0) : (a + spanOf sp - sp) % (sp : Int) = 0 ∧ a % (sp : Int) = 0 := by
  rcases hs with rfl | rfl | rfl <;>
    simp only [spanOf_8, spanOf_64, spanOf_128] at * <;> omega

theorem slot_le {sp : Nat} (hsp : 0 < sp) {k1 k2 : Nat} : (k1 : Int) * (sp : Int) ≤ (k2 : Int) * (sp : Int) ↔ k1 ≤ k2 := by
  constructor
  · intro h
    by_cases hk : k1 ≤ k2
    · exact hk
    · have : (k2 : Int) * (sp : Int) < (k1 : Int) * (sp : Int) :=
        Int.mul_lt_mul_of_pos_right (Int.ofNat_lt.mpr (by omega)) (by omega)
      omega
  · intro h
    exact Int.mul_le_mul_of_nonneg_right (Int.ofNat_le.mpr h) (by omega)


def Walk (z : Bool) (cand t : Int) : Prop := if z = true then t ≤ cand else cand ≤ t
def Closer (z : Bool) (nt t : Int) : Prop := if z = true then t ≤ nt else nt ≤ t
def Beyond (z : Bool) (lim : Nat) (t : Int) : Prop := if z = true then sqrtAt t < lim else lim < sqrtAt t
def edgeOf (z : Bool) : Int := if z = true then MIN_TICK else MAX_TICK

structure NTH (pool : Pool) (ticks : Int → Tick) : Prop where
  tier : IsTier pool.spacing
  al : ∀ t, 0 < (ticks t).gross → t % (pool.spacing : Int) = 0 ∧ MIN_TICK < t ∧ t < MAX_TICK
  bm : ∀ a, arrayInitialized pool a = true ↔ ∃ t, tickArrayStartIndex t pool.spacing = a ∧ 0 < (ticks t).gross

def NTSpec (pool : Pool) (ticks : Int → Tick) (win : List Int) (z : Bool) (lim : Nat) (cand nt : Int) (fl : Bool) : Prop :=
  (fl = true → 0 < (ticks nt).gross ∧ Walk z cand nt ∧ tickArrayStartIndex nt pool.spacing ∈ win ∧
    ∀ t, 0 < (ticks t).gross → Walk z cand t → Closer z nt t) ∧
  (fl = false → nt = edgeOf z ∧ ∀ t, 0 < (ticks t).gross → Walk z cand t → Beyond z lim t)

def NTIH (pool : Pool) (ticks : Int → Tick) (win : List Int) (z : Bool) (lim : Nat) (fuel : Nat) : Prop :=
  ∀ cand start : Int, start % spanOf pool.spacing = 0 → start ≤ cand → cand < start + spanOf pool.spacing →
    cand % (pool.spacing : Int) = 0 → ∀ nt fl, nextTargetLoop pool ticks win z lim fuel cand start = Except.ok (nt, fl) →
    NTSpec pool ticks win z lim cand nt fl

theorem ntl_zero (pool : Pool) (ticks : Int → Tick) (win : List Int) (z : Bool) (lim : Nat) : NTIH pool ticks win z lim 0 := by
  intro cand start _ _ _ _ nt fl h
  unfold nextTargetLoop at h
  exact (throw_ne_ok h).elim

theorem walk_true (c t : Int) : Walk true c t ↔ t ≤ c := by simp [Walk]
theorem walk_false (c t : Int) : Walk false c t ↔ c ≤ t := by simp [Walk]
theorem closer_true (c t : Int) : Closer true c t ↔ t ≤ c := by simp [Closer]
theorem closer_false (c t : Int) : Closer false c t ↔ c ≤ t := by simp [Closer]
theorem beyond_true (lim : Nat) (t : Int) : Beyond true lim t ↔ sqrtAt t < lim := by simp [Beyond]
theorem beyond_false (lim : Nat) (t : Int) : Beyond false lim t ↔ lim < sqrtAt t := by simp [Beyond]
theorem edge_true : edgeOf true = MIN_TICK := rfl
theorem edge_false : edgeOf false = MAX_TICK := rfl
theorem ite_true_eq {α : Type} (a b : α) : (if true = true then a else b) = a := rfl
theorem ite_false_eq {α : Type} (a b : α) : (if false = true then a else b) = b := rfl

theorem lt_mod {sp : Nat} (hs : IsTier sp) {a b : Int} (ha : a % spanOf sp = 0) (hb : b % spanOf sp = 0) (h : a < b) :
    a + spanOf sp ≤ b := by
  rcases hs with rfl | rfl | rfl <;>
    simp only [spanOf_8, spanOf_64, spanOf_128] at * <;> omega

theorem arrayBit_mod {p : Pool} (hs : IsTier p.spacing) {a : Int} {b : Nat} (h : arrayBit p a = some b) :
    a % spanOf p.spacing = 0 := by
  obtain ⟨e1, _, _⟩ := arrayBit_some h
  rw [e1, Int.add_mul_emod_self_right]
  unfold firstArrayStart
  rcases hs with h | h | h <;>
    simp only [h, spanOf_8, spanOf_64, spanOf_128, ediv_eq] at * <;> omega

theorem sp_le_span {sp : Nat} (hs : IsTier sp) : (sp : Int) ≤ spanOf sp := by
  rcases hs with rfl | rfl | rfl <;> decide

theorem span_eq {sp : Nat} : spanOf sp = 88 * (sp : Int) := rfl

theorem slotInit_pos {sp : Nat} {ticks : Int → Tick} {start : Int} {k : Nat} :
    slotInit sp ticks start k = true ↔ 0 < (ticks (start + (k : Int) * (sp : Int))).gross := by
  unfold slotInit
  simp only [bne_iff_ne, ne_eq]
  constructor
  · intro h; exact Nat.pos_of_ne_zero h
  · intro h; omega

theorem slotInit_false {sp : Nat} {ticks : Int → Tick} {start : Int} {k : Nat} (h : slotInit sp ticks start k = false) :
    (ticks (start + (k : Int) * (sp : Int))).gross = 0 := by
  unfold slotInit at h
  simpa using h

/-- Where the array under the walk's start tick is, and which tick of it is the candidate. -/
theorem slot_index {sp : Nat} (hs : IsTier sp) {start cand : Int} (hst : start % spanOf sp = 0) (hc1 : start ≤ cand) (hc2 : cand < start + spanOf sp)
    (hcm : cand % (sp : Int) = 0) :
    ∃ k : Nat, k < 88 ∧ cand = start + (k : Int) * (sp : Int) ∧ ((cand - start).ediv (sp : Int)).toNat = k := by
  obtain ⟨k, hk, hc⟩ := slot_of hs hst hcm hc1 hc2
  refine ⟨k, hk, hc, ?_⟩
  have hsp := tier_pos hs
  have e : cand - start = (k : Int) * (sp : Int) := by omega
  rw [e, ediv_eq, Int.mul_ediv_cancel _ (by omega)]
  simp

theorem advance_z {pool : Pool} {ticks : Int → Tick} {win : List Int} {lim fuel : Nat} (H : NTH pool ticks)
    (IH : NTIH pool ticks win true lim fuel) {cand start : Int} (hst : start % spanOf pool.spacing = 0) (hc1 : start ≤ cand)
    (hc2 : cand < start + spanOf pool.spacing) (hcm : cand % (pool.spacing : Int) = 0)
    (hns : ∀ t, 0 < (ticks t).gross → t ≤ cand → tickArrayStartIndex t pool.spacing ≠ start) {nt : Int} {fl : Bool}
    (h : (match nextInitializedArray pool start true with
      | some next => nextTargetLoop pool ticks win true lim fuel (if true = true then next + spanOf pool.spacing - ↑pool.spacing else next) next
      | none => pure (if true = true then MIN_TICK else MAX_TICK, false)) = Except.ok (nt, fl)) :
    NTSpec pool ticks win true lim cand nt fl := by
  have hs := H.tier
  have hsp := tier_pos hs
  have hrel := rel_first hs hst
  obtain ⟨niaA, niaB⟩ := nia_z (r := nextInitializedArray pool start true) hs hrel rfl
  -- every initialized tick at or below the candidate is in an array below the start
  have hbelow : ∀ t, 0 < (ticks t).gross → t ≤ cand → arrayInitialized pool (tickArrayStartIndex t pool.spacing) = true ∧
      tickArrayStartIndex t pool.spacing < start ∧ t < tickArrayStartIndex t pool.spacing + spanOf pool.spacing := by
    intro t ht hw
    obtain ⟨a1, a2, a3⟩ := H.al t ht
    have hB : arrayInitialized pool (tickArrayStartIndex t pool.spacing) = true := (H.bm _).mpr ⟨t, rfl, ht⟩
    have hne := hns t ht hw
    obtain ⟨b1, b2⟩ := arr_bounds hs (Int.le_of_lt a2) (Int.le_of_lt a3)
    have hm := arr_mod hs (Int.le_of_lt a2) (Int.le_of_lt a3)
    have hle : tickArrayStartIndex t pool.spacing ≤ start := by
      by_cases hh : start < tickArrayStartIndex t pool.spacing
      · have := lt_mod hs hst hm hh
        omega
      · omega
    exact ⟨hB, by omega, b2⟩
  cases hn : nextInitializedArray pool start true with
  | none =>
    rw [hn] at h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, e2⟩ := e
    subst e2
    subst e1
    refine ⟨fun hf => absurd hf (by decide), fun _ => ⟨by rw [edge_true]; rfl, ?_⟩⟩
    intro t ht hw
    rw [walk_true] at hw
    exfalso
    obtain ⟨hB, hlt, _⟩ := hbelow t ht hw
    obtain ⟨n, hn', _⟩ := niaA _ hB hlt
    rw [hn] at hn'
    exact nomatch hn'
  | some next =>
    rw [hn] at h
    obtain ⟨hnB, hnlt⟩ := niaB next hn
    obtain ⟨j, hj, _⟩ := arrayInit_bit hnB
    have hnmod : next % spanOf pool.spacing = 0 := arrayBit_mod hs hj
    have hnext_le : next + spanOf pool.spacing ≤ start := lt_mod hs hnmod hst hnlt
    obtain ⟨cm1, cm2⟩ := cand_mod hs hnmod
    have hss := sp_le_span hs
    simp only [ite_true_eq] at h
    have spec := IH (next + spanOf pool.spacing - pool.spacing) next hnmod (by omega) (by omega) cm1 nt fl h
    have lift : ∀ t, 0 < (ticks t).gross → t ≤ cand → t ≤ next + spanOf pool.spacing - pool.spacing := by
      intro t ht hw
      obtain ⟨a1, a2, a3⟩ := H.al t ht
      obtain ⟨hB, hlt, hup⟩ := hbelow t ht hw
      obtain ⟨n, hn', hle⟩ := niaA _ hB hlt
      have hnn : n = next := by rw [hn] at hn'; exact (Option.some.inj hn').symm
      subst hnn
      exact tick_up_to_array hs hnmod a1 (by omega)
    obtain ⟨spA, spB⟩ := spec
    refine ⟨fun hf => ?_, fun hf => ?_⟩
    · obtain ⟨g, wk, hwin, near⟩ := spA hf
      refine ⟨g, ?_, hwin, ?_⟩
      · rw [walk_true] at wk ⊢; omega
      · intro t ht hw
        rw [walk_true] at hw
        exact near t ht ((walk_true _ _).mpr (lift t ht hw))
    · obtain ⟨e, bey⟩ := spB hf
      refine ⟨e, fun t ht hw => ?_⟩
      rw [walk_true] at hw
      exact bey t ht ((walk_true _ _).mpr (lift t ht hw))


theorem advance_up {pool : Pool} {ticks : Int → Tick} {win : List Int} {lim fuel : Nat} (H : NTH pool ticks)
    (IH : NTIH pool ticks win false lim fuel) {cand start : Int} (hst : start % spanOf pool.spacing = 0) (hc1 : start ≤ cand)
    (hc2 : cand < start + spanOf pool.spacing) (hcm : cand % (pool.spacing : Int) = 0)
    (hns : ∀ t, 0 < (ticks t).gross → cand ≤ t → tickArrayStartIndex t pool.spacing ≠ start) {nt : Int} {fl : Bool}
    (h : (match nextInitializedArray pool start false with
      | some next => nextTargetLoop pool ticks win false lim fuel (if false = true then next + spanOf pool.spacing - ↑pool.spacing else next) next
      | none => pure (if false = true then MIN_TICK else MAX_TICK, false)) = Except.ok (nt, fl)) :
    NTSpec pool ticks win false lim cand nt fl := by
  have hs := H.tier
  have hsp := tier_pos hs
  have hrel := rel_first hs hst
  obtain ⟨niaA, niaB⟩ := nia_up (r := nextInitializedArray pool start false) hs hrel rfl
  have habove : ∀ t, 0 < (ticks t).gross → cand ≤ t → arrayInitialized pool (tickArrayStartIndex t pool.spacing) = true ∧
      start < tickArrayStartIndex t pool.spacing ∧ tickArrayStartIndex t pool.spacing ≤ t := by
    intro t ht hw
    obtain ⟨a1, a2, a3⟩ := H.al t ht
    have hB : arrayInitialized pool (tickArrayStartIndex t pool.spacing) = true := (H.bm _).mpr ⟨t, rfl, ht⟩
    have hne := hns t ht hw
    obtain ⟨b1, b2⟩ := arr_bounds hs (Int.le_of_lt a2) (Int.le_of_lt a3)
    have hm := arr_mod hs (Int.le_of_lt a2) (Int.le_of_lt a3)
    have hge : start ≤ tickArrayStartIndex t pool.spacing := by
      by_cases hh : tickArrayStartIndex t pool.spacing < start
      · have := lt_mod hs hm hst hh
        omega
      · omega
    exact ⟨hB, by omega, b1⟩
  cases hn : nextInitializedArray pool start false with
  | none =>
    rw [hn] at h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, e2⟩ := e
    subst e2
    subst e1
    refine ⟨fun hf => absurd hf (by decide), fun _ => ⟨by rw [edge_false]; rfl, ?_⟩⟩
    intro t ht hw
    rw [walk_false] at hw
    exfalso
    obtain ⟨hB, hlt, _⟩ := habove t ht hw
    obtain ⟨n, hn', _⟩ := niaA _ hB hlt
    rw [hn] at hn'
    exact nomatch hn'
  | some next =>
    rw [hn] at h
    obtain ⟨hnB, hnlt⟩ := niaB next hn
    obtain ⟨j, hj, _⟩ := arrayInit_bit hnB
    have hnmod : next % spanOf pool.spacing = 0 := arrayBit_mod hs hj
    have hnext_le : start + spanOf pool.spacing ≤ next := lt_mod hs hst hnmod hnlt
    obtain ⟨cm1, cm2⟩ := cand_mod hs hnmod
    simp only [ite_false_eq] at h
    have spec := IH next next hnmod (Int.le_refl _) (by omega) cm2 nt fl h
    have lift : ∀ t, 0 < (ticks t).gross → cand ≤ t → next ≤ t := by
      intro t ht hw
      obtain ⟨hB, hlt, hup⟩ := habove t ht hw
      obtain ⟨n, hn', hle⟩ := niaA _ hB hlt
      have hnn : n = next := by rw [hn] at hn'; exact (Option.some.inj hn').symm
      subst hnn
      omega
    obtain ⟨spA, spB⟩ := spec
    refine ⟨fun hf => ?_, fun hf => ?_⟩
    · obtain ⟨g, wk, hwin, near⟩ := spA hf
      refine ⟨g, ?_, hwin, ?_⟩
      · rw [walk_false] at wk ⊢; omega
      · intro t ht hw
        rw [walk_false] at hw
        exact near t ht ((walk_false _ _).mpr (lift t ht hw))
    · obtain ⟨e, bey⟩ := spB hf
      refine ⟨e, fun t ht hw => ?_⟩
      rw [walk_false] at hw
      exact bey t ht ((walk_false _ _).mpr (lift t ht hw))


theorem ntl_succ_z {pool : Pool} {ticks : Int → Tick} {win : List Int} {lim fuel : Nat} (H : NTH pool ticks)
    (IH : NTIH pool ticks win true lim fuel) : NTIH pool ticks win true lim (fuel + 1) := by
  intro cand start hst hc1 hc2 hcm nt fl h
  unfold nextTargetLoop at h
  dsimp only at h
  simp only [ite_true_eq] at h
  have hs := H.tier
  have hsp := tier_pos hs
  by_cases hB : arrayInitialized pool start = true
  · rw [if_pos hB] at h
    by_cases hw : win.contains start = true
    · rw [if_pos hw] at h
      obtain ⟨k0, hk0, hcand, hslot⟩ := slot_index hs hst hc1 hc2 hcm
      -- an initialized tick at or below the candidate is in this array, or entirely below it
      have hcase : ∀ t, 0 < (ticks t).gross → t ≤ cand →
          (tickArrayStartIndex t pool.spacing = start ∧ ∃ k' : Nat, k' < 88 ∧ t = start + (k' : Int) * (pool.spacing : Int)) ∨
          (t < start) := by
        intro t ht hwt
        obtain ⟨a1, a2, a3⟩ := H.al t ht
        obtain ⟨b1, b2⟩ := arr_bounds hs (Int.le_of_lt a2) (Int.le_of_lt a3)
        have hm := arr_mod hs (Int.le_of_lt a2) (Int.le_of_lt a3)
        have hle : tickArrayStartIndex t pool.spacing ≤ start := by
          by_cases hh : start < tickArrayStartIndex t pool.spacing
          · have := lt_mod hs hst hm hh
            omega
          · omega
        by_cases hat : tickArrayStartIndex t pool.spacing = start
        · left
          refine ⟨hat, ?_⟩
          rw [hat] at b1 b2
          exact slot_of hs hst a1 b1 b2
        · right
          have := lt_mod hs hm hst (by omega : tickArrayStartIndex t pool.spacing < start)
          omega
      split at h
      · rename_i k hk
        rw [hslot] at hk
        obtain ⟨hk1, hk2, hk3⟩ := find_down hk
        have hg : 0 < (ticks (start + (k : Int) * (pool.spacing : Int))).gross := slotInit_pos.mp hk2
        have e := pure_ok h
        simp only [Prod.mk.injEq] at e
        obtain ⟨e1, e2⟩ := e
        subst e2
        subst e1
        have hkle : (k : Int) * (pool.spacing : Int) ≤ (k0 : Int) * (pool.spacing : Int) := (slot_le hsp).mpr hk1
        have hk0nn : 0 ≤ (k : Int) * (pool.spacing : Int) := Int.mul_nonneg (Int.natCast_nonneg k) (by omega)
        have hk88 : (k : Int) * (pool.spacing : Int) < spanOf pool.spacing := by
          rw [span_eq]
          exact Int.mul_lt_mul_of_pos_right (by omega : (k : Int) < 88) (by omega)
        refine ⟨fun _ => ⟨hg, ?_, ?_, ?_⟩, fun hf => absurd hf (by decide)⟩
        · rw [walk_true]; omega
        · obtain ⟨a1, a2, a3⟩ := H.al _ hg
          rw [arr_unique hs (Int.le_of_lt a2) (Int.le_of_lt a3) hst (by omega) (by omega)]
          exact contains_iff.mp hw
        · intro t ht hwt
          rw [walk_true] at hwt
          rw [closer_true]
          rcases hcase t ht hwt with ⟨_, k', hk', htk⟩ | hlt
          · have hk'le : k' ≤ k0 := by
              rw [← slot_le hsp]; omega
            by_cases hkk : k' ≤ k
            · have := (slot_le hsp).mpr hkk
              omega
            · exfalso
              have hp := hk3 k' (by omega) hk'le
              have := slotInit_false hp
              rw [← htk] at this
              omega
          · omega
      · rename_i hk
        rw [hslot] at hk
        refine advance_z H IH hst hc1 hc2 hcm ?_ h
        intro t ht hwt hat
        rcases hcase t ht hwt with ⟨_, k', hk', htk⟩ | hlt
        · have hk'le : k' ≤ k0 := by
            rw [← slot_le hsp]; omega
          have := slotInit_false (find_down_none hk k' hk'le)
          rw [← htk] at this
          omega
        · obtain ⟨a1, a2, a3⟩ := H.al t ht
          obtain ⟨b1, b2⟩ := arr_bounds hs (Int.le_of_lt a2) (Int.le_of_lt a3)
          rw [hat] at b1 b2
          omega
    · rw [if_neg hw] at h
      obtain ⟨near, h1, h⟩ := bind_ok h
      split at h
      · rename_i hc
        have hnl : near < lim := by simpa using hc
        have e := pure_ok h
        simp only [Prod.mk.injEq] at e
        obtain ⟨e1, e2⟩ := e
        subst e2
        subst e1
        refine ⟨fun hf => absurd hf (by decide), fun _ => ⟨rfl, ?_⟩⟩
        intro t ht hwt
        rw [walk_true] at hwt
        rw [beyond_true]
        obtain ⟨a1, a2, a3⟩ := H.al t ht
        obtain ⟨_, _, hnear⟩ := sqrtAtTickE_ok h1
        have := sqrtAt_mono (Int.le_of_lt a2) (by omega : max MIN_TICK (min MAX_TICK cand) ≤ MAX_TICK) (by omega : t ≤ max MIN_TICK (min MAX_TICK cand))
        omega
      · exact (throw_ne_ok h).elim
  · rw [if_neg hB] at h
    refine advance_z H IH hst hc1 hc2 hcm ?_ h
    intro t ht _ hat
    exact hB ((H.bm start).mpr ⟨t, hat, ht⟩)


theorem ntl_succ_up {pool : Pool} {ticks : Int → Tick} {win : List Int} {lim fuel : Nat} (H : NTH pool ticks)
    (IH : NTIH pool ticks win false lim fuel) : NTIH pool ticks win false lim (fuel + 1) := by
  intro cand start hst hc1 hc2 hcm nt fl h
  unfold nextTargetLoop at h
  dsimp only at h
  simp only [ite_false_eq] at h
  have hs := H.tier
  have hsp := tier_pos hs
  have hT : TICK_ARRAY_SIZE = 88 := rfl
  by_cases hB : arrayInitialized pool start = true
  · rw [if_pos hB] at h
    by_cases hw : win.contains start = true
    · rw [if_pos hw] at h
      obtain ⟨k0, hk0, hcand, hslot⟩ := slot_index hs hst hc1 hc2 hcm
      have hcase : ∀ t, 0 < (ticks t).gross → cand ≤ t →
          (tickArrayStartIndex t pool.spacing = start ∧ ∃ k' : Nat, k' < 88 ∧ t = start + (k' : Int) * (pool.spacing : Int)) ∨
          (start + spanOf pool.spacing ≤ t) := by
        intro t ht hwt
        obtain ⟨a1, a2, a3⟩ := H.al t ht
        obtain ⟨b1, b2⟩ := arr_bounds hs (Int.le_of_lt a2) (Int.le_of_lt a3)
        have hm := arr_mod hs (Int.le_of_lt a2) (Int.le_of_lt a3)
        have hge : start ≤ tickArrayStartIndex t pool.spacing := by
          by_cases hh : tickArrayStartIndex t pool.spacing < start
          · have := lt_mod hs hm hst hh
            omega
          · omega
        by_cases hat : tickArrayStartIndex t pool.spacing = start
        · left
          refine ⟨hat, ?_⟩
          rw [hat] at b1 b2
          exact slot_of hs hst a1 b1 b2
        · right
          have := lt_mod hs hst hm (by omega : start < tickArrayStartIndex t pool.spacing)
          omega
      split at h
      · rename_i k hk
        rw [hslot] at hk
        obtain ⟨hk1, hk2, hk3, hk4⟩ := find_up hk
        have hk1' : k < 88 := by omega
        have hg : 0 < (ticks (start + (k : Int) * (pool.spacing : Int))).gross := slotInit_pos.mp hk3
        have hq : k0 ≤ k := by simpa using hk2
        have e := pure_ok h
        simp only [Prod.mk.injEq] at e
        obtain ⟨e1, e2⟩ := e
        subst e2
        subst e1
        have hkle : (k0 : Int) * (pool.spacing : Int) ≤ (k : Int) * (pool.spacing : Int) := (slot_le hsp).mpr hq
        have hk0nn : 0 ≤ (k : Int) * (pool.spacing : Int) := Int.mul_nonneg (Int.natCast_nonneg k) (by omega)
        have hk88 : (k : Int) * (pool.spacing : Int) < spanOf pool.spacing := by
          rw [span_eq]
          exact Int.mul_lt_mul_of_pos_right (by omega : (k : Int) < 88) (by omega)
        refine ⟨fun _ => ⟨hg, ?_, ?_, ?_⟩, fun hf => absurd hf (by decide)⟩
        · rw [walk_false]; omega
        · obtain ⟨a1, a2, a3⟩ := H.al _ hg
          rw [arr_unique hs (Int.le_of_lt a2) (Int.le_of_lt a3) hst (by omega) (by omega)]
          exact contains_iff.mp hw
        · intro t ht hwt
          rw [walk_false] at hwt
          rw [closer_false]
          rcases hcase t ht hwt with ⟨_, k', hk', htk⟩ | hlt
          · have hk0le : k0 ≤ k' := by
              rw [← slot_le hsp]; omega
            by_cases hkk : k ≤ k'
            · have := (slot_le hsp).mpr hkk
              omega
            · exfalso
              have hp := hk4 k' (by omega) (by simpa using hk0le)
              have := slotInit_false hp
              rw [← htk] at this
              omega
          · omega
      · rename_i hk
        rw [hslot] at hk
        refine advance_up H IH hst hc1 hc2 hcm ?_ h
        intro t ht hwt hat
        rcases hcase t ht hwt with ⟨_, k', hk', htk⟩ | hlt
        · have hk0le : k0 ≤ k' := by
            rw [← slot_le hsp]; omega
          have := slotInit_false (find_up_none hk k' (by omega) (by simpa using hk0le))
          rw [← htk] at this
          omega
        · obtain ⟨a1, a2, a3⟩ := H.al t ht
          obtain ⟨b1, b2⟩ := arr_bounds hs (Int.le_of_lt a2) (Int.le_of_lt a3)
          rw [hat] at b1 b2
          omega
    · rw [if_neg hw] at h
      obtain ⟨near, h1, h⟩ := bind_ok h
      split at h
      · rename_i hc
        have hnl : lim < near := by simpa using hc
        have e := pure_ok h
        simp only [Prod.mk.injEq] at e
        obtain ⟨e1, e2⟩ := e
        subst e2
        subst e1
        refine ⟨fun hf => absurd hf (by decide), fun _ => ⟨rfl, ?_⟩⟩
        intro t ht hwt
        rw [walk_false] at hwt
        rw [beyond_false]
        obtain ⟨a1, a2, a3⟩ := H.al t ht
        obtain ⟨_, _, hnear⟩ := sqrtAtTickE_ok h1
        have := sqrtAt_mono (by omega : MIN_TICK ≤ max MIN_TICK (min MAX_TICK cand)) (Int.le_of_lt a3) (by omega : max MIN_TICK (min MAX_TICK cand) ≤ t)
        omega
      · exact (throw_ne_ok h).elim
  · rw [if_neg hB] at h
    refine advance_up H IH hst hc1 hc2 hcm ?_ h
    intro t ht _ hat
    exact hB ((H.bm start).mpr ⟨t, hat, ht⟩)

theorem ntl_spec {pool : Pool} {ticks : Int → Tick} {win : List Int} {lim : Nat} (H : NTH pool ticks) (z : Bool) (fuel : Nat) :
    NTIH pool ticks win z lim fuel := by
  induction fuel with
  | zero => exact ntl_zero pool ticks win z lim
  | succ n ih =>
    cases z
    · exact ntl_succ_up H ih
    · exact ntl_succ_z H ih


/-! The tick the walk starts from. -/

theorem arr_mod_w {sp : Nat} (hs : IsTier sp) {t : Int} (h1 : MIN_TICK - 128 ≤ t) (h2 : t ≤ MAX_TICK + 128) :
    tickArrayStartIndex t sp % spanOf sp = 0 := by
  rcases hs with rfl | rfl | rfl <;>
    simp only [tickArrayStartIndex, spanOf_8, spanOf_64, spanOf_128, ediv_eq, MIN_TICK, MAX_TICK] at * <;> omega

theorem arr_bounds_w {sp : Nat} (hs : IsTier sp) {t : Int} (h1 : MIN_TICK - 128 ≤ t) (h2 : t ≤ MAX_TICK + 128) :
    tickArrayStartIndex t sp ≤ t ∧ t < tickArrayStartIndex t sp + spanOf sp := by
  rcases hs with rfl | rfl | rfl <;>
    simp only [tickArrayStartIndex, spanOf_8, spanOf_64, spanOf_128, ediv_eq, MIN_TICK, MAX_TICK] at * <;> omega

theorem aligned_facts {sp : Nat} (hs : IsTier sp) (t : Int) :
    Int.ediv t (sp : Int) * (sp : Int) ≤ t ∧ t < Int.ediv t (sp : Int) * (sp : Int) + sp ∧ Int.ediv t (sp : Int) * (sp : Int) % (sp : Int) = 0 := by
  rcases hs with rfl | rfl | rfl <;> simp only [ediv_eq] <;> omega

theorem aligned_le {sp : Nat} (hs : IsTier sp) {t u : Int} (ht : t % (sp : Int) = 0) (h : t ≤ u) :
    t ≤ Int.ediv u (sp : Int) * (sp : Int) := by
  rcases hs with rfl | rfl | rfl <;> simp only [ediv_eq] <;> omega

theorem aligned_ge {sp : Nat} (hs : IsTier sp) {t u : Int} (ht : t % (sp : Int) = 0) (h : u < t) :
    Int.ediv u (sp : Int) * (sp : Int) + sp ≤ t := by
  rcases hs with rfl | rfl | rfl <;> simp only [ediv_eq] <;> omega

def NextSpec (pool : Pool) (ticks : Int → Tick) (win : List Int) (z : Bool) (lim : Nat) (tick nt : Int) (fl : Bool) : Prop :=
  (fl = true → 0 < (ticks nt).gross ∧ (z = true → nt ≤ tick) ∧ (z = false → tick < nt) ∧ tickArrayStartIndex nt pool.spacing ∈ win ∧
    ∀ t, 0 < (ticks t).gross → (z = true → t ≤ tick → t ≤ nt) ∧ (z = false → tick < t → nt ≤ t)) ∧
  (fl = false → nt = edgeOf z ∧
    ∀ t, 0 < (ticks t).gross → (z = true → t ≤ tick → sqrtAt t < lim) ∧ (z = false → tick < t → lim < sqrtAt t))

theorem nextTarget_spec {pool : Pool} {ticks : Int → Tick} {win : List Int} {lim : Nat} (H : NTH pool ticks) (z : Bool) {tick : Int}
    (h1 : MIN_TICK - 1 ≤ tick) (h2 : tick ≤ MAX_TICK) {nt : Int} {fl : Bool}
    (h : nextTarget pool ticks win tick z lim = Except.ok (nt, fl)) : NextSpec pool ticks win z lim tick nt fl := by
  have hs := H.tier
  have hsp := tier_pos hs
  unfold nextTarget at h
  dsimp only at h
  obtain ⟨a1, a2, a3⟩ := aligned_facts hs tick
  cases z
  · simp only [ite_false_eq] at h
    have hcm : (Int.ediv tick (pool.spacing : Int) * (pool.spacing : Int) + pool.spacing) % (pool.spacing : Int) = 0 := by
      rcases hs with h | h | h <;> simp only [h, ediv_eq] <;> omega
    have hmin : MIN_TICK - 128 ≤ Int.ediv tick (pool.spacing : Int) * (pool.spacing : Int) + pool.spacing := by
      have : (pool.spacing : Int) ≤ 128 := by rcases hs with h | h | h <;> omega
      omega
    have hmax : Int.ediv tick (pool.spacing : Int) * (pool.spacing : Int) + pool.spacing ≤ MAX_TICK + 128 := by
      have : (pool.spacing : Int) ≤ 128 := by rcases hs with h | h | h <;> omega
      omega
    obtain ⟨b1, b2⟩ := arr_bounds_w hs hmin hmax
    have hm := arr_mod_w hs hmin hmax
    obtain ⟨spA, spB⟩ := ntl_spec H false (bitmapBits pool + 2) _ _ hm b1 b2 hcm nt fl h
    refine ⟨fun hf => ?_, fun hf => ?_⟩
    · obtain ⟨g, wk, hwin, near⟩ := spA hf
      rw [walk_false] at wk
      refine ⟨g, fun hz => absurd hz (by decide), fun _ => by omega, hwin, fun t ht => ⟨fun hz => absurd hz (by decide), fun _ hlt => ?_⟩⟩
      obtain ⟨c1, c2, c3⟩ := H.al t ht
      have := aligned_ge hs c1 hlt
      have := near t ht ((walk_false _ _).mpr this)
      rw [closer_false] at this
      exact this
    · obtain ⟨e, bey⟩ := spB hf
      refine ⟨e, fun t ht => ⟨fun hz => absurd hz (by decide), fun _ hlt => ?_⟩⟩
      obtain ⟨c1, c2, c3⟩ := H.al t ht
      have := aligned_ge hs c1 hlt
      have := bey t ht ((walk_false _ _).mpr this)
      rw [beyond_false] at this
      exact this
  · simp only [ite_true_eq] at h
    have hmin : MIN_TICK - 128 ≤ Int.ediv tick (pool.spacing : Int) * (pool.spacing : Int) := by
      have : (pool.spacing : Int) ≤ 128 := by rcases hs with h | h | h <;> omega
      omega
    have hmax : Int.ediv tick (pool.spacing : Int) * (pool.spacing : Int) ≤ MAX_TICK + 128 := by omega
    obtain ⟨b1, b2⟩ := arr_bounds_w hs hmin hmax
    have hm := arr_mod_w hs hmin hmax
    obtain ⟨spA, spB⟩ := ntl_spec H true (bitmapBits pool + 2) _ _ hm b1 b2 a3 nt fl h
    refine ⟨fun hf => ?_, fun hf => ?_⟩
    · obtain ⟨g, wk, hwin, near⟩ := spA hf
      rw [walk_true] at wk
      refine ⟨g, fun _ => by omega, fun hz => absurd hz (by decide), hwin, fun t ht => ⟨fun _ hle => ?_, fun hz => absurd hz (by decide)⟩⟩
      obtain ⟨c1, c2, c3⟩ := H.al t ht
      have := aligned_le hs c1 hle
      have := near t ht ((walk_true _ _).mpr this)
      rw [closer_true] at this
      exact this
    · obtain ⟨e, bey⟩ := spB hf
      refine ⟨e, fun t ht => ⟨fun _ hle => ?_, fun hz => absurd hz (by decide)⟩⟩
      obtain ⟨c1, c2, c3⟩ := H.al t ht
      have := aligned_le hs c1 hle
      have := bey t ht ((walk_true _ _).mpr this)
      rw [beyond_true] at this
      exact this

end RomeDexClmmState.Proof
