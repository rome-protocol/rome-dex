-- The proofs about the state machine, part seventeen: the arrays a swap must be given. `needed` (Spec.lean) names, in plain terms, the arrays the walk reads: every array with its bit set from the one of the
-- first candidate on, whose nearest slot is at or before the limit, up to the array of the 16th initialized tick within the limit. Here: what puts an array in it, and why the arrays the walk looks at
-- while it has crossed fewer than 16 ticks, and does not find past the limit, are in it.
import RomeDexClmmState.ProofCL

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

def tsOf (s : State) (z : Bool) : List Int :=
  let fc := firstCandidate s z
  if z then ((allInitTicks s).filter (fun t => decide (t ≤ fc))).reverse else (allInitTicks s).filter (fun t => decide (fc ≤ t))

def withinOf (s : State) (z : Bool) (lim : Nat) : List Int :=
  ((tsOf s z).filter (fun t => withinLimit z lim t)).take MAX_CROSSINGS_PER_SWAP

def wsOf (s : State) (z : Bool) (lim : Nat) : List Int :=
  (walkArrays s z).filter (fun a => withinLimit z lim (nearTick s z a))

def cutOf (s : State) (z : Bool) (lim : Nat) : Int :=
  tickArrayStartIndex (((withinOf s z lim).getLast?).getD (firstCandidate s z)) s.pool.spacing

theorem needed_eq (s : State) (z : Bool) (lim : Nat) :
    needed s z lim =
      if (withinOf s z lim).length < MAX_CROSSINGS_PER_SWAP then wsOf s z lim
      else (wsOf s z lim).filter (fun a => if z then decide (cutOf s z lim ≤ a) else decide (a ≤ cutOf s z lim)) := rfl

theorem mem_needed_of {s : State} {z : Bool} {lim : Nat} {y : Int} (h1 : y ∈ wsOf s z lim)
    (h2 : MAX_CROSSINGS_PER_SWAP ≤ (withinOf s z lim).length → (if z = true then cutOf s z lim ≤ y else y ≤ cutOf s z lim)) :
    y ∈ needed s z lim := by
  rw [needed_eq]
  by_cases hl : (withinOf s z lim).length < MAX_CROSSINGS_PER_SWAP
  · rw [if_pos hl]
    exact h1
  · rw [if_neg hl]
    refine List.mem_filter.mpr ⟨h1, ?_⟩
    have := h2 (by omega)
    cases z
    · simpa using this
    · simpa using this

theorem mem_wsOf {s : State} {z : Bool} {lim : Nat} {y : Int} (h1 : y ∈ walkArrays s z) (h2 : withinLimit z lim (nearTick s z y) = true) :
    y ∈ wsOf s z lim := List.mem_filter.mpr ⟨h1, h2⟩

/-- An array with its bit set, on the walking side of the array of the first candidate (or that array), is one the walk may read. -/
theorem mem_walk {s : State} {z : Bool} {y : Int} (hy : arrayInitialized s.pool y = true)
    (h : if z = true then y ≤ tickArrayStartIndex (firstCandidate s z) s.pool.spacing else tickArrayStartIndex (firstCandidate s z) s.pool.spacing ≤ y) :
    y ∈ walkArrays s z := by
  unfold walkArrays
  dsimp only
  by_cases hy0 : y = tickArrayStartIndex (firstCandidate s z) s.pool.spacing
  · subst hy0
    refine List.mem_append_left _ ?_
    rw [if_pos hy]
    simp
  · refine List.mem_append_right _ ?_
    obtain ⟨j, hj, hjb⟩ := arrayInit_bit hy
    obtain ⟨e1, e2, _⟩ := arrayBit_some hj
    have hset : y ∈ ((List.range (bitmapBits s.pool)).filter (fun i => s.pool.bitmap.testBit i)).map
        (fun (i : Nat) => firstArrayStart s.pool + (i : Int) * spanOf s.pool.spacing) := by
      refine List.mem_map.mpr ⟨j, ?_, e1.symm⟩
      exact List.mem_filter.mpr ⟨List.mem_range.mpr e2, by simpa using hjb⟩
    cases z
    · have h' : tickArrayStartIndex (firstCandidate s false) s.pool.spacing ≤ y := by simpa using h
      have hlt : tickArrayStartIndex (firstCandidate s false) s.pool.spacing < y := by omega
      rw [if_neg (by decide)]
      refine List.mem_filter.mpr ⟨hset, ?_⟩
      simp only [decide_eq_true_eq]
      exact hlt
    · have h' : y ≤ tickArrayStartIndex (firstCandidate s true) s.pool.spacing := by simpa using h
      have hlt : y < tickArrayStartIndex (firstCandidate s true) s.pool.spacing := by omega
      rw [if_pos rfl]
      refine List.mem_reverse.mpr (List.mem_filter.mpr ⟨hset, ?_⟩)
      simp only [decide_eq_true_eq]
      exact hlt

theorem withinLimit_true_iff {lim : Nat} {t : Int} : withinLimit true lim t = true ↔ lim ≤ sqrtAt (clampT t) := by
  unfold withinLimit sqrtAtClamped clampT
  simp

theorem withinLimit_false_iff {lim : Nat} {t : Int} : withinLimit false lim t = true ↔ sqrtAt (clampT t) ≤ lim := by
  unfold withinLimit sqrtAtClamped clampT
  simp

/-- A candidate that is not past the limit has its array within the limit. -/
theorem within_of_notBey {z : Bool} {lim : Nat} {c : Int} (h : ¬ BeyC z lim c) : withinLimit z lim c = true := by
  cases z
  · rw [BeyC_false] at h
    exact withinLimit_false_iff.mpr (by omega)
  · rw [BeyC_true] at h
    exact withinLimit_true_iff.mpr (by omega)

/-- A tick nearer to the start of the walk than one within the limit is within the limit. -/
theorem within_near {z : Bool} {lim : Nat} {c c' : Int} (h : if z = true then c ≤ c' else c' ≤ c) (hw : withinLimit z lim c = true) :
    withinLimit z lim c' = true := by
  have hmm : MIN_TICK ≤ MAX_TICK := by decide
  cases z
  · have h' : c' ≤ c := by simpa using h
    rw [withinLimit_false_iff] at hw ⊢
    have := sqrtAt_mono (t1 := clampT c') (t2 := clampT c) (by unfold clampT; omega) (by unfold clampT; omega) (by unfold clampT; omega)
    omega
  · have h' : c ≤ c' := by simpa using h
    rw [withinLimit_true_iff] at hw ⊢
    have := sqrtAt_mono (t1 := clampT c) (t2 := clampT c') (by unfold clampT; omega) (by unfold clampT; omega) (by unfold clampT; omega)
    omega

/-! The last of a sorted list. -/

theorem getLast_le_desc {l : List Int} (hs : l.Pairwise (fun a b => b < a)) {a : Int} (h : l.getLast? = some a) : ∀ u ∈ l, a ≤ u := by
  induction l with
  | nil => simp at h
  | cons x rest ih =>
    intro u hu
    cases rest with
    | nil =>
      simp at h hu
      omega
    | cons y ys =>
      have h' : (y :: ys).getLast? = some a := by simpa [List.getLast?_cons_cons] using h
      have hs' := (List.pairwise_cons.mp hs)
      have hax : a ∈ (y :: ys) := List.mem_of_getLast? h'
      rcases List.mem_cons.mp hu with rfl | hu'
      · have := hs'.1 a hax
        omega
      · exact ih hs'.2 h' u hu'

theorem getLast_ge_asc {l : List Int} (hs : l.Pairwise (fun a b => a < b)) {a : Int} (h : l.getLast? = some a) : ∀ u ∈ l, u ≤ a := by
  induction l with
  | nil => simp at h
  | cons x rest ih =>
    intro u hu
    cases rest with
    | nil =>
      simp at h hu
      omega
    | cons y ys =>
      have h' : (y :: ys).getLast? = some a := by simpa [List.getLast?_cons_cons] using h
      have hs' := (List.pairwise_cons.mp hs)
      have hax : a ∈ (y :: ys) := List.mem_of_getLast? h'
      rcases List.mem_cons.mp hu with rfl | hu'
      · have := hs'.1 a hax
        omega
      · exact ih hs'.2 h' u hu'

/-! The 16th initialized tick within the limit: when there is one, the walk has not yet passed it. -/

theorem within_facts {s : State} (hI : Inv s) (z : Bool) (lim : Nat) :
    (∀ u ∈ withinOf s z lim, 0 < (s.ticks u).gross ∧ (if z = true then u ≤ firstCandidate s z else firstCandidate s z ≤ u)) ∧
    (withinOf s z lim).Pairwise (fun a b => if z = true then b < a else a < b) := by
  have hsrt := allInit_sorted hI
  unfold withinOf tsOf
  cases z
  · simp only [ite_false_eq, if_false, ↓reduceIte]
    refine ⟨?_, ?_⟩
    · intro u hu
      have h1 := List.mem_of_mem_take hu
      have h2 := (List.mem_filter.mp h1).1
      have h3 := List.mem_filter.mp h2
      have h4 := (mem_allInit hI u).mp h3.1
      exact ⟨h4, by simpa using h3.2⟩
    · exact List.Pairwise.sublist (List.take_sublist _ _) (List.Pairwise.filter _ (List.Pairwise.filter _ hsrt))
  · simp only [ite_true_eq, if_true, ↓reduceIte]
    refine ⟨?_, ?_⟩
    · intro u hu
      have h1 := List.mem_of_mem_take hu
      have h2 := (List.mem_filter.mp h1).1
      have h3 := List.mem_reverse.mp h2
      have h5 := List.mem_filter.mp h3
      have h4 := (mem_allInit hI u).mp h5.1
      exact ⟨h4, by simpa using h5.2⟩
    · exact List.Pairwise.sublist (List.take_sublist _ _) (List.Pairwise.filter _ (List.pairwise_reverse.mpr (List.Pairwise.filter _ hsrt)))

theorem within_nodup {s : State} (hI : Inv s) (z : Bool) (lim : Nat) : (withinOf s z lim).Nodup := by
  have h := (within_facts hI z lim).2
  cases z
  · exact List.Pairwise.imp (fun {a b} hab => by simp only [Bool.false_eq_true, if_false] at hab; omega) h
  · exact List.Pairwise.imp (fun {a b} hab => by simp only [if_true] at hab; omega) h

theorem nodup_length_le : ∀ (l1 l2 : List Int), l1.Nodup → (∀ x ∈ l1, x ∈ l2) → l1.length ≤ l2.length
  | [], l2, _, _ => by simp
  | a :: t, l2, hn, hs => by
    obtain ⟨h1, h2⟩ := List.nodup_cons.mp hn
    have ha : a ∈ l2 := hs a List.mem_cons_self
    have hts : ∀ x ∈ t, x ∈ l2.erase a := by
      intro x hx
      have hxa : x ≠ a := fun e => h1 (e ▸ hx)
      exact (List.mem_erase_of_ne hxa).mpr (hs x (List.mem_cons_of_mem _ hx))
    have := nodup_length_le t (l2.erase a) h2 hts
    have hl := List.length_erase_of_mem ha
    have hp := List.length_pos_of_mem ha
    simp only [List.length_cons]
    omega

theorem fc_true (s : State) : firstCandidate s true = Int.ediv s.pool.cur (s.pool.spacing : Int) * (s.pool.spacing : Int) := by
  unfold firstCandidate
  simp

theorem fc_false (s : State) : firstCandidate s false = Int.ediv s.pool.cur (s.pool.spacing : Int) * (s.pool.spacing : Int) + (s.pool.spacing : Int) := by
  unfold firstCandidate
  simp

theorem cut_z {s : State} {lim amt : Nat} {st : SwapSt} (hI : Inv s) (hli : LI s true lim amt st)
    (hcr : st.crossings < 16) (h16 : MAX_CROSSINGS_PER_SWAP ≤ (withinOf s true lim).length) :
    ∃ t16, (withinOf s true lim).getLast? = some t16 ∧ 0 < (s.ticks t16).gross ∧ t16 ≤ st.tick := by
  obtain ⟨hmem, hord⟩ := within_facts hI true lim
  have hnd := within_nodup hI true lim
  have hM : MAX_CROSSINGS_PER_SWAP = 16 := rfl
  have hfc := (aligned_facts hI.tier s.pool.cur).1
  cases hl : (withinOf s true lim).getLast? with
  | none =>
    exfalso
    have e : withinOf s true lim = [] := List.getLast?_eq_none_iff.mp hl
    rw [e] at h16
    simp at h16
    omega
  | some t16 =>
    have hle := getLast_le_desc (by simpa using hord) hl
    have ht16 := List.mem_of_getLast? hl
    refine ⟨t16, rfl, (hmem t16 ht16).1, ?_⟩
    refine Classical.byContradiction (fun hgt => ?_)
    have hgt' : st.tick < t16 := by omega
    have hsub : ∀ u ∈ withinOf s true lim, u ∈ st.crossed := by
      intro u hu
      have h1 := hle u hu
      obtain ⟨hg, hfu0⟩ := hmem u hu
      have hfu : u ≤ firstCandidate s true := by simpa using hfu0
      rw [fc_true] at hfu
      rw [hli.cmem u]
      exact ⟨hg, Or.inl ⟨rfl, by omega, by omega⟩⟩
    have := nodup_length_le _ _ hnd hsub
    have hc := hli.cnt.1
    omega

theorem cut_up {s : State} {lim amt : Nat} {st : SwapSt} (hI : Inv s) (hli : LI s false lim amt st)
    (hcr : st.crossings < 16) (h16 : MAX_CROSSINGS_PER_SWAP ≤ (withinOf s false lim).length) :
    ∃ t16, (withinOf s false lim).getLast? = some t16 ∧ 0 < (s.ticks t16).gross ∧ st.tick < t16 := by
  obtain ⟨hmem, hord⟩ := within_facts hI false lim
  have hnd := within_nodup hI false lim
  have hM : MAX_CROSSINGS_PER_SWAP = 16 := rfl
  have hfc := (aligned_facts hI.tier s.pool.cur).2.1
  cases hl : (withinOf s false lim).getLast? with
  | none =>
    exfalso
    have e : withinOf s false lim = [] := List.getLast?_eq_none_iff.mp hl
    rw [e] at h16
    simp at h16
    omega
  | some t16 =>
    have hle := getLast_ge_asc (by simpa using hord) hl
    have ht16 := List.mem_of_getLast? hl
    refine ⟨t16, rfl, (hmem t16 ht16).1, ?_⟩
    refine Classical.byContradiction (fun hgt => ?_)
    have hgt' : t16 ≤ st.tick := by omega
    have hsub : ∀ u ∈ withinOf s false lim, u ∈ st.crossed := by
      intro u hu
      have h1 := hle u hu
      obtain ⟨hg, hfu0⟩ := hmem u hu
      have hfu : firstCandidate s false ≤ u := by simpa using hfu0
      rw [fc_false] at hfu
      rw [hli.cmem u]
      exact ⟨hg, Or.inr ⟨rfl, by omega, by omega⟩⟩
    have := nodup_length_le _ _ hnd hsub
    have hc := hli.cnt.1
    omega

theorem K_z {s : State} {lim amt : Nat} {st : SwapSt} (hI : Inv s) (hli : LI s true lim amt st) (hcr : st.crossings < 16) :
    (arrayInitialized s.pool (tickArrayStartIndex (Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int)) s.pool.spacing) = true →
      ¬ BeyC true lim (Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int)) →
      tickArrayStartIndex (Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int)) s.pool.spacing ∈ needed s true lim) ∧
    (∀ a2, nextInitializedArray s.pool (tickArrayStartIndex (Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int)) s.pool.spacing) true = some a2 →
      (∀ t, 0 < (s.ticks t).gross → Walk true (Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int)) t →
        tickArrayStartIndex t s.pool.spacing ≠ tickArrayStartIndex (Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int)) s.pool.spacing) →
      ¬ BeyC true lim (facing true a2 s.pool.spacing) → a2 ∈ needed s true lim) := by
  have hs := hI.tier
  have hsp := tier_pos hs
  have hsp128 : (s.pool.spacing : Int) ≤ 128 := by rcases hs with h | h | h <;> omega
  have hss := sp_le_span hs
  have hspan := span_pos hs
  obtain ⟨a1, a2, a3⟩ := aligned_facts hs st.tick
  obtain ⟨b1, b2, b3⟩ := aligned_facts hs s.pool.cur
  obtain ⟨c1, c2, c3, c4, c5, c6⟩ := hI.price
  have htk := hli.tickr
  have hdz := (hli.dirz rfl).2.2
  generalize hcd : Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) = cand at a1 a2 a3 ⊢
  have hcf : cand ≤ Int.ediv s.pool.cur (s.pool.spacing : Int) * (s.pool.spacing : Int) := aligned_le hs a3 (by omega)
  have hmin : MIN_TICK - 128 ≤ cand := by omega
  have hmax : cand ≤ MAX_TICK + 128 := by omega
  obtain ⟨d1, d2⟩ := arr_bounds_w hs hmin hmax
  have hm1 := arr_mod_w hs hmin hmax
  have hmin0 : MIN_TICK - 128 ≤ Int.ediv s.pool.cur (s.pool.spacing : Int) * (s.pool.spacing : Int) := by omega
  have hmax0 : Int.ediv s.pool.cur (s.pool.spacing : Int) * (s.pool.spacing : Int) ≤ MAX_TICK + 128 := by omega
  obtain ⟨e1, e2⟩ := arr_bounds_w hs hmin0 hmax0
  have hm0 := arr_mod_w hs hmin0 hmax0
  have hA1a0 : tickArrayStartIndex cand s.pool.spacing ≤ tickArrayStartIndex (Int.ediv s.pool.cur (s.pool.spacing : Int) * (s.pool.spacing : Int)) s.pool.spacing := by
    refine Classical.byContradiction (fun hh => ?_)
    have := lt_mod hs hm0 hm1 (by omega)
    omega
  have hfcA : tickArrayStartIndex (firstCandidate s true) s.pool.spacing = tickArrayStartIndex (Int.ediv s.pool.cur (s.pool.spacing : Int) * (s.pool.spacing : Int)) s.pool.spacing := by
    rw [fc_true]
  refine ⟨fun hB hnb => ?_, fun a2' hn hns hnb2 => ?_⟩
  · have hwalk : tickArrayStartIndex cand s.pool.spacing ∈ walkArrays s true :=
      mem_walk hB (by try simp only [ite_true_eq, if_true, ↓reduceIte]; rw [hfcA]; exact hA1a0)
    have hwithin : withinLimit true lim (nearTick s true (tickArrayStartIndex cand s.pool.spacing)) = true := by
      unfold nearTick
      by_cases hq : tickArrayStartIndex cand s.pool.spacing = tickArrayStartIndex (firstCandidate s true) s.pool.spacing
      · rw [if_pos hq]
        refine within_near (z := true) ?_ (within_of_notBey hnb)
        try simp only [ite_true_eq, if_true, ↓reduceIte]
        rw [fc_true]
        exact hcf
      · rw [if_neg hq]
        try simp only [ite_true_eq, if_true, ↓reduceIte]
        refine within_near (z := true) ?_ (within_of_notBey hnb)
        try simp only [ite_true_eq, if_true, ↓reduceIte]
        exact tick_up_to_array hs hm1 a3 d2
    refine mem_needed_of (mem_wsOf hwalk hwithin) (fun h16 => ?_)
    obtain ⟨t16, hl, hg, htk16⟩ := cut_z hI hli hcr h16
    unfold cutOf
    rw [hl]
    try simp only [Option.getD_some, ite_true_eq, if_true, ↓reduceIte]
    obtain ⟨g1, g2, g3, _⟩ := gross_pos_facts hI hg
    have ht16c : t16 ≤ cand := by rw [← hcd]; exact aligned_le hs g1 htk16
    obtain ⟨u1, u2⟩ := arr_bounds hs (Int.le_of_lt g2) (Int.le_of_lt g3)
    have um := arr_mod hs (Int.le_of_lt g2) (Int.le_of_lt g3)
    refine Classical.byContradiction (fun hh => ?_)
    have := lt_mod hs hm1 um (by omega)
    omega
  · obtain ⟨hB2, hm2, hord⟩ := nia_next hs hm1 hn
    try simp only [ite_true_eq, if_true, ↓reduceIte] at hord
    have hwalk : a2' ∈ walkArrays s true := mem_walk hB2 (by try simp only [ite_true_eq, if_true, ↓reduceIte]; rw [hfcA]; omega)
    have hwithin : withinLimit true lim (nearTick s true a2') = true := by
      unfold nearTick
      have hne : ¬ a2' = tickArrayStartIndex (firstCandidate s true) s.pool.spacing := by rw [hfcA]; omega
      rw [if_neg hne]
      try simp only [ite_true_eq, if_true, ↓reduceIte]
      exact within_of_notBey (c := facing true a2' s.pool.spacing) hnb2
    refine mem_needed_of (mem_wsOf hwalk hwithin) (fun h16 => ?_)
    obtain ⟨t16, hl, hg, htk16⟩ := cut_z hI hli hcr h16
    unfold cutOf
    rw [hl]
    try simp only [Option.getD_some, ite_true_eq, if_true, ↓reduceIte]
    obtain ⟨g1, g2, g3, _⟩ := gross_pos_facts hI hg
    have ht16c : t16 ≤ cand := by rw [← hcd]; exact aligned_le hs g1 htk16
    have hne := hns t16 hg ht16c
    obtain ⟨u1, u2⟩ := arr_bounds hs (Int.le_of_lt g2) (Int.le_of_lt g3)
    have um := arr_mod hs (Int.le_of_lt g2) (Int.le_of_lt g3)
    have hle1 : tickArrayStartIndex t16 s.pool.spacing ≤ tickArrayStartIndex cand s.pool.spacing := by
      refine Classical.byContradiction (fun hh => ?_)
      have := lt_mod hs hm1 um (by omega)
      omega
    have hlt : tickArrayStartIndex t16 s.pool.spacing < tickArrayStartIndex cand s.pool.spacing := by omega
    obtain ⟨niaA, _⟩ := nia_z (r := nextInitializedArray s.pool (tickArrayStartIndex cand s.pool.spacing) true) hs (rel_first hs hm1) rfl
    have hset : arrayInitialized s.pool (tickArrayStartIndex t16 s.pool.spacing) = true := (hI.bitmap _).mpr ⟨t16, rfl, hg⟩
    obtain ⟨n, hn', hle⟩ := niaA _ hset hlt
    rw [hn] at hn'
    have := Option.some.inj hn'
    omega

theorem K_up {s : State} {lim amt : Nat} {st : SwapSt} (hI : Inv s) (hli : LI s false lim amt st) (hcr : st.crossings < 16) :
    (arrayInitialized s.pool (tickArrayStartIndex (Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) + (s.pool.spacing : Int)) s.pool.spacing) = true →
      ¬ BeyC false lim (Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) + (s.pool.spacing : Int)) →
      tickArrayStartIndex (Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) + (s.pool.spacing : Int)) s.pool.spacing ∈ needed s false lim) ∧
    (∀ a2, nextInitializedArray s.pool (tickArrayStartIndex (Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) + (s.pool.spacing : Int)) s.pool.spacing) false = some a2 →
      (∀ t, 0 < (s.ticks t).gross → Walk false (Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) + (s.pool.spacing : Int)) t →
        tickArrayStartIndex t s.pool.spacing ≠ tickArrayStartIndex (Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) + (s.pool.spacing : Int)) s.pool.spacing) →
      ¬ BeyC false lim (facing false a2 s.pool.spacing) → a2 ∈ needed s false lim) := by
  have hs := hI.tier
  have hsp := tier_pos hs
  have hsp128 : (s.pool.spacing : Int) ≤ 128 := by rcases hs with h | h | h <;> omega
  have hss := sp_le_span hs
  have hspan := span_pos hs
  obtain ⟨a1, a2, a3⟩ := aligned_facts hs st.tick
  obtain ⟨b1, b2, b3⟩ := aligned_facts hs s.pool.cur
  obtain ⟨c1, c2, c3, c4, c5, c6⟩ := hI.price
  have htk := hli.tickr
  have hdu := (hli.diru rfl).2.2
  have hcf0 : Int.ediv s.pool.cur (s.pool.spacing : Int) * (s.pool.spacing : Int) ≤ Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) :=
    aligned_le hs b3 (by omega)
  generalize hcd : Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) = al at a1 a2 a3 hcf0
  generalize hcd0 : Int.ediv s.pool.cur (s.pool.spacing : Int) * (s.pool.spacing : Int) = al0 at b1 b2 b3 hcf0
  have hmin : MIN_TICK - 128 ≤ al + (s.pool.spacing : Int) := by omega
  have hmax : al + (s.pool.spacing : Int) ≤ MAX_TICK + 128 := by omega
  obtain ⟨d1, d2⟩ := arr_bounds_w hs hmin hmax
  have hm1 := arr_mod_w hs hmin hmax
  have hmin0 : MIN_TICK - 128 ≤ al0 + (s.pool.spacing : Int) := by omega
  have hmax0 : al0 + (s.pool.spacing : Int) ≤ MAX_TICK + 128 := by omega
  obtain ⟨e1, e2⟩ := arr_bounds_w hs hmin0 hmax0
  have hm0 := arr_mod_w hs hmin0 hmax0
  have hA0a1 : tickArrayStartIndex (al0 + (s.pool.spacing : Int)) s.pool.spacing ≤ tickArrayStartIndex (al + (s.pool.spacing : Int)) s.pool.spacing := by
    refine Classical.byContradiction (fun hh => ?_)
    have := lt_mod hs hm1 hm0 (by omega)
    omega
  have hfcA : tickArrayStartIndex (firstCandidate s false) s.pool.spacing = tickArrayStartIndex (al0 + (s.pool.spacing : Int)) s.pool.spacing := by
    rw [fc_false, hcd0]
  refine ⟨fun hB hnb => ?_, fun a2' hn hns hnb2 => ?_⟩
  · have hwalk : tickArrayStartIndex (al + (s.pool.spacing : Int)) s.pool.spacing ∈ walkArrays s false :=
      mem_walk hB (by try simp only [ite_false_eq, if_false, ↓reduceIte]; rw [hfcA]; exact hA0a1)
    have hwithin : withinLimit false lim (nearTick s false (tickArrayStartIndex (al + (s.pool.spacing : Int)) s.pool.spacing)) = true := by
      unfold nearTick
      by_cases hq : tickArrayStartIndex (al + (s.pool.spacing : Int)) s.pool.spacing = tickArrayStartIndex (firstCandidate s false) s.pool.spacing
      · rw [if_pos hq]
        refine within_near (z := false) ?_ (within_of_notBey hnb)
        try simp only [ite_false_eq, if_false, ↓reduceIte]
        rw [fc_false, hcd0]
        omega
      · rw [if_neg hq]
        try simp only [ite_false_eq, if_false, ↓reduceIte]
        refine within_near (z := false) ?_ (within_of_notBey hnb)
        try simp only [ite_false_eq, if_false, ↓reduceIte]
        exact d1
    refine mem_needed_of (mem_wsOf hwalk hwithin) (fun h16 => ?_)
    obtain ⟨t16, hl, hg, htk16⟩ := cut_up hI hli hcr h16
    unfold cutOf
    rw [hl]
    try simp only [Option.getD_some, ite_false_eq, if_false, ↓reduceIte]
    obtain ⟨g1, g2, g3, _⟩ := gross_pos_facts hI hg
    have ht16c : al + (s.pool.spacing : Int) ≤ t16 := by
      have := aligned_ge hs g1 htk16
      rw [hcd] at this
      exact this
    obtain ⟨u1, u2⟩ := arr_bounds hs (Int.le_of_lt g2) (Int.le_of_lt g3)
    have um := arr_mod hs (Int.le_of_lt g2) (Int.le_of_lt g3)
    refine Classical.byContradiction (fun hh => ?_)
    have := lt_mod hs um hm1 (by omega)
    omega
  · obtain ⟨hB2, hm2, hord⟩ := nia_next hs hm1 hn
    try simp only [ite_false_eq, if_false, ↓reduceIte] at hord
    have hwalk : a2' ∈ walkArrays s false := mem_walk hB2 (by try simp only [ite_false_eq, if_false, ↓reduceIte]; rw [hfcA]; omega)
    have hwithin : withinLimit false lim (nearTick s false a2') = true := by
      unfold nearTick
      have hne : ¬ a2' = tickArrayStartIndex (firstCandidate s false) s.pool.spacing := by rw [hfcA]; omega
      rw [if_neg hne]
      try simp only [ite_false_eq, if_false, ↓reduceIte]
      exact within_of_notBey (c := facing false a2' s.pool.spacing) hnb2
    refine mem_needed_of (mem_wsOf hwalk hwithin) (fun h16 => ?_)
    obtain ⟨t16, hl, hg, htk16⟩ := cut_up hI hli hcr h16
    unfold cutOf
    rw [hl]
    try simp only [Option.getD_some, ite_false_eq, if_false, ↓reduceIte]
    obtain ⟨g1, g2, g3, _⟩ := gross_pos_facts hI hg
    have ht16c : al + (s.pool.spacing : Int) ≤ t16 := by
      have := aligned_ge hs g1 htk16
      rw [hcd] at this
      exact this
    have hne := hns t16 hg ht16c
    obtain ⟨u1, u2⟩ := arr_bounds hs (Int.le_of_lt g2) (Int.le_of_lt g3)
    have um := arr_mod hs (Int.le_of_lt g2) (Int.le_of_lt g3)
    have hge1 : tickArrayStartIndex (al + (s.pool.spacing : Int)) s.pool.spacing ≤ tickArrayStartIndex t16 s.pool.spacing := by
      refine Classical.byContradiction (fun hh => ?_)
      have := lt_mod hs um hm1 (by omega)
      omega
    have hgt : tickArrayStartIndex (al + (s.pool.spacing : Int)) s.pool.spacing < tickArrayStartIndex t16 s.pool.spacing := by omega
    obtain ⟨niaA, _⟩ := nia_up (r := nextInitializedArray s.pool (tickArrayStartIndex (al + (s.pool.spacing : Int)) s.pool.spacing) false) hs (rel_first hs hm1) rfl
    have hset : arrayInitialized s.pool (tickArrayStartIndex t16 s.pool.spacing) = true := (hI.bitmap _).mpr ⟨t16, rfl, hg⟩
    obtain ⟨n, hn', hle⟩ := niaA _ hset hgt
    rw [hn] at hn'
    have := Option.some.inj hn'
    omega

end RomeDexClmmState.Proof
