-- The proofs about the state machine, part sixteen: what the walk reads. The walk for the next tick (`nextTargetLoop`) looks at the array of the candidate tick and, if that holds no tick in the
-- walking direction, at the next array whose bit is set. Here it is written as a first stage (this array) followed by the advance to the next one, the tick it finds in an array is shown to be a fact
-- of the ticks alone, and two runs of the walk over arrays given in two lists are compared: they agree, or both end beyond the price limit, as long as the arrays one list has and the other has not are
-- ones the walk does not need.
import RomeDexClmmState.ProofExp

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- The slot of the array the walk stops at, if there is one in the walking direction from the candidate (the search of `nextTargetLoop`). -/
def foundIn (pool : Pool) (ticks : Int → Tick) (z : Bool) (cand start : Int) : Option Nat :=
  let slot : Nat := (Int.ediv (cand - start) (pool.spacing : Int)).toNat
  if z then ((List.range (slot + 1)).reverse).find? (fun k => slotInit pool.spacing ticks start k)
  else ((List.range TICK_ARRAY_SIZE).filter (fun k => slot ≤ k)).find? (fun k => slotInit pool.spacing ticks start k)

/-- The candidate the walk starts from in the array after `next`. -/
def facing (z : Bool) (next : Int) (sp : Nat) : Int := if z then next + spanOf sp - (sp : Int) else next

/-- The answer of the walk for an array that is not in the list: the band edge if the candidate is already past the limit, else a refusal. -/
def nearTest (z : Bool) (lim : Nat) (cand : Int) : M (Int × Bool) := do
  let near ← sqrtAtTickE (max MIN_TICK (min MAX_TICK cand))
  if (z && decide (near < lim)) || (!z && decide (lim < near)) then pure (edgeOf z, false)
  else throw Err.InvalidTickArraySequence

/-- The first stage of the walk, `adv` being what it does when this array does not settle it. -/
def NTStage (pool : Pool) (ticks : Int → Tick) (win : List Int) (z : Bool) (lim : Nat) (cand start : Int) (adv : M (Int × Bool)) : M (Int × Bool) :=
  if arrayInitialized pool start then
    if win.contains start then
      match foundIn pool ticks z cand start with
      | some k => pure (start + (k : Int) * (pool.spacing : Int), true)
      | none => adv
    else nearTest z lim cand
  else adv

theorem ntl_stage (pool : Pool) (ticks : Int → Tick) (win : List Int) (z : Bool) (lim f : Nat) (cand start : Int) :
    nextTargetLoop pool ticks win z lim (f + 1) cand start =
      NTStage pool ticks win z lim cand start
        (match nextInitializedArray pool start z with
         | some next => nextTargetLoop pool ticks win z lim f (facing z next pool.spacing) next
         | none => pure (edgeOf z, false)) := rfl

/-! What the search finds. -/

theorem found_some {pool : Pool} {ticks : Int → Tick} {z : Bool} {cand start : Int} {k : Nat} (H : NTH pool ticks)
    (hst : start % spanOf pool.spacing = 0) (hc1 : start ≤ cand) (hc2 : cand < start + spanOf pool.spacing) (hcm : cand % (pool.spacing : Int) = 0)
    (hk : foundIn pool ticks z cand start = some k) :
    k < 88 ∧ 0 < (ticks (start + (k : Int) * (pool.spacing : Int))).gross ∧ Walk z cand (start + (k : Int) * (pool.spacing : Int)) := by
  have hs := H.tier
  have hsp := tier_pos hs
  have hT : TICK_ARRAY_SIZE = 88 := rfl
  obtain ⟨k0, hk0, hcand, hslot⟩ := slot_index hs hst hc1 hc2 hcm
  unfold foundIn at hk
  dsimp only at hk
  cases z
  · simp only [ite_false_eq] at hk
    rw [hslot] at hk
    obtain ⟨hk1, hk2, hk3, hk4⟩ := find_up hk
    have hq : k0 ≤ k := by simpa using hk2
    have hkle : (k0 : Int) * (pool.spacing : Int) ≤ (k : Int) * (pool.spacing : Int) := (slot_le hsp).mpr hq
    refine ⟨by omega, slotInit_pos.mp hk3, ?_⟩
    rw [walk_false]
    omega
  · simp only [ite_true_eq] at hk
    rw [hslot] at hk
    obtain ⟨hk1, hk2, hk3⟩ := find_down hk
    have hkle : (k : Int) * (pool.spacing : Int) ≤ (k0 : Int) * (pool.spacing : Int) := (slot_le hsp).mpr hk1
    refine ⟨by omega, slotInit_pos.mp hk2, ?_⟩
    rw [walk_true]
    omega

theorem found_none {pool : Pool} {ticks : Int → Tick} {z : Bool} {cand start : Int} (H : NTH pool ticks)
    (hst : start % spanOf pool.spacing = 0) (hc1 : start ≤ cand) (hc2 : cand < start + spanOf pool.spacing) (hcm : cand % (pool.spacing : Int) = 0)
    (hk : foundIn pool ticks z cand start = none) :
    ∀ t, 0 < (ticks t).gross → Walk z cand t → tickArrayStartIndex t pool.spacing ≠ start := by
  have hs := H.tier
  have hsp := tier_pos hs
  have hT : TICK_ARRAY_SIZE = 88 := rfl
  obtain ⟨k0, hk0, hcand, hslot⟩ := slot_index hs hst hc1 hc2 hcm
  unfold foundIn at hk
  dsimp only at hk
  cases z
  · simp only [ite_false_eq] at hk
    rw [hslot] at hk
    intro t ht hwt hat
    rw [walk_false] at hwt
    obtain ⟨a1, a2, a3⟩ := H.al t ht
    obtain ⟨b1, b2⟩ := arr_bounds hs (Int.le_of_lt a2) (Int.le_of_lt a3)
    have hm := arr_mod hs (Int.le_of_lt a2) (Int.le_of_lt a3)
    have hge : start ≤ tickArrayStartIndex t pool.spacing := by omega
    rw [hat] at b1 b2
    obtain ⟨k', hk', htk⟩ := slot_of hs hst a1 b1 b2
    have hk0le : k0 ≤ k' := by
      rw [← slot_le hsp]; omega
    have := slotInit_false (find_up_none hk k' (by omega) (by simpa using hk0le))
    rw [← htk] at this
    omega
  · simp only [ite_true_eq] at hk
    rw [hslot] at hk
    intro t ht hwt hat
    rw [walk_true] at hwt
    obtain ⟨a1, a2, a3⟩ := H.al t ht
    obtain ⟨b1, b2⟩ := arr_bounds hs (Int.le_of_lt a2) (Int.le_of_lt a3)
    rw [hat] at b1 b2
    obtain ⟨k', hk', htk⟩ := slot_of hs hst a1 b1 b2
    have hk'le : k' ≤ k0 := by
      rw [← slot_le hsp]; omega
    have := slotInit_false (find_down_none hk k' hk'le)
    rw [← htk] at this
    omega

/-- In an array whose bit is set, the search from the candidate facing the walk always finds a slot. -/
theorem found_exists {pool : Pool} {ticks : Int → Tick} {z : Bool} {a : Int} (H : NTH pool ticks)
    (hB : arrayInitialized pool a = true) (hm : a % spanOf pool.spacing = 0) :
    ∃ k, foundIn pool ticks z (facing z a pool.spacing) a = some k := by
  have hs := H.tier
  have hsp := tier_pos hs
  have hT : TICK_ARRAY_SIZE = 88 := rfl
  have hss := sp_le_span hs
  have hspan := span_pos hs
  obtain ⟨t, hat, ht⟩ := (H.bm a).mp hB
  obtain ⟨a1, a2, a3⟩ := H.al t ht
  obtain ⟨b1, b2⟩ := arr_bounds hs (Int.le_of_lt a2) (Int.le_of_lt a3)
  rw [hat] at b1 b2
  obtain ⟨k', hk', htk⟩ := slot_of hs hm a1 b1 b2
  have hg : slotInit pool.spacing ticks a k' = true := slotInit_pos.mpr (by rw [← htk]; exact ht)
  cases hz : z
  · -- going up: the candidate is the start, slot 0
    have hfa : facing false a pool.spacing = a := rfl
    rw [hfa]
    obtain ⟨c0, hc0, hcand, hslot⟩ := slot_index hs hm (Int.le_refl a) (by omega : a < a + spanOf pool.spacing) (cand_mod hs hm).2
    cases hfo : foundIn pool ticks false a a with
    | some k => exact ⟨k, rfl⟩
    | none =>
      exfalso
      unfold foundIn at hfo
      dsimp only at hfo
      simp only [ite_false_eq] at hfo
      rw [hslot] at hfo
      have hc0z : c0 = 0 := by
        have : (c0 : Int) * (pool.spacing : Int) = 0 := by omega
        have h2 : (c0 : Int) = 0 := by
          rcases Int.mul_eq_zero.mp this with h | h
          · exact h
          · omega
        omega
      subst hc0z
      have := find_up_none hfo k' (by omega) (by simp)
      rw [hg] at this
      exact absurd this (by decide)
  · have hfa : facing true a pool.spacing = a + spanOf pool.spacing - (pool.spacing : Int) := rfl
    rw [hfa]
    obtain ⟨c0, hc0, hcand, hslot⟩ := slot_index hs hm (by omega : a ≤ a + spanOf pool.spacing - (pool.spacing : Int)) (by omega)
      (cand_mod hs hm).1
    cases hfo : foundIn pool ticks true (a + spanOf pool.spacing - (pool.spacing : Int)) a with
    | some k => exact ⟨k, rfl⟩
    | none =>
      exfalso
      unfold foundIn at hfo
      dsimp only at hfo
      simp only [ite_true_eq] at hfo
      rw [hslot] at hfo
      have h87 : 87 ≤ c0 := by
        have h1 : ((87 : Nat) : Int) * (pool.spacing : Int) ≤ (c0 : Int) * (pool.spacing : Int) := by
          have := span_eq (sp := pool.spacing)
          push_cast
          omega
        exact (slot_le hsp).mp h1
      have hk'le : k' ≤ c0 := by omega
      have := find_down_none hfo k' hk'le
      rw [hg] at this
      exact absurd this (by decide)

theorem gross_pos_facts_of_NTH {pool : Pool} {ticks : Int → Tick} (H : NTH pool ticks) {t : Int} (ht : 0 < (ticks t).gross) :
    t % (pool.spacing : Int) = 0 ∧ MIN_TICK < t ∧ t < MAX_TICK ∧ True := by
  obtain ⟨a1, a2, a3⟩ := H.al t ht
  exact ⟨a1, a2, a3, trivial⟩

/-! The two runs of the walk. -/

def clampT (c : Int) : Int := max MIN_TICK (min MAX_TICK c)

/-- The candidate is already past the limit in the walking direction. -/
def BeyC (z : Bool) (lim : Nat) (c : Int) : Prop := if z = true then sqrtAt (clampT c) < lim else lim < sqrtAt (clampT c)

/-- Two answers of the walk are the same, or both are an answer whose target is past the limit (they then move the swap in the same way: to the limit). -/
def NTrel (z : Bool) (lim : Nat) (r r' : M (Int × Bool)) : Prop :=
  r = r' ∨ ∃ p q : Int × Bool, r = Except.ok p ∧ r' = Except.ok q ∧ BeyC z lim p.1 ∧ BeyC z lim q.1

theorem BeyC_true {lim : Nat} {c : Int} : BeyC true lim c ↔ sqrtAt (clampT c) < lim := by
  unfold BeyC
  simp

theorem BeyC_false {lim : Nat} {c : Int} : BeyC false lim c ↔ lim < sqrtAt (clampT c) := by
  unfold BeyC
  simp

theorem facing_true (a : Int) (sp : Nat) : facing true a sp = a + spanOf sp - (sp : Int) := rfl
theorem facing_false (a : Int) (sp : Nat) : facing false a sp = a := rfl

theorem nearTest_eq (z : Bool) (lim : Nat) (c : Int) :
    (BeyC z lim c → nearTest z lim c = Except.ok (edgeOf z, false)) ∧ (¬ BeyC z lim c → nearTest z lim c = Except.error Err.InvalidTickArraySequence) := by
  have hmm : MIN_TICK ≤ MAX_TICK := by decide
  unfold nearTest
  have hband : MIN_TICK ≤ max MIN_TICK (min MAX_TICK c) ∧ max MIN_TICK (min MAX_TICK c) ≤ MAX_TICK := ⟨by omega, by omega⟩
  rw [sqrtAtTickE_of_band hband]
  have hc : ((z && decide (sqrtAt (max MIN_TICK (min MAX_TICK c)) < lim)) || (!z && decide (lim < sqrtAt (max MIN_TICK (min MAX_TICK c))))) = true ↔ BeyC z lim c := by
    cases z
    · rw [BeyC_false]; unfold clampT; simp
    · rw [BeyC_true]; unfold clampT; simp
  constructor
  · intro hb
    show (if _ = true then _ else _) = _
    rw [if_pos (hc.mpr hb)]
    rfl
  · intro hb
    show (if _ = true then _ else _) = _
    rw [if_neg (fun h => hb (hc.mp h))]
    rfl

theorem bey_far {z : Bool} {lim : Nat} {c c' : Int} (h : if z = true then c' ≤ c else c ≤ c') (hb : BeyC z lim c) : BeyC z lim c' := by
  have hmm : MIN_TICK ≤ MAX_TICK := by decide
  cases z
  · have h' : c ≤ c' := by simpa using h
    rw [BeyC_false] at hb ⊢
    have := sqrtAt_mono (t1 := clampT c) (t2 := clampT c') (by unfold clampT; omega) (by unfold clampT; omega) (by unfold clampT; omega)
    omega
  · have h' : c' ≤ c := by simpa using h
    rw [BeyC_true] at hb ⊢
    have := sqrtAt_mono (t1 := clampT c') (t2 := clampT c) (by unfold clampT; omega) (by unfold clampT; omega) (by unfold clampT; omega)
    omega

theorem bey_walk {z : Bool} {lim : Nat} {c t : Int} (hw : Walk z c t) (h1 : MIN_TICK ≤ t) (h2 : t ≤ MAX_TICK) (hb : BeyC z lim c) : BeyC z lim t := by
  have hmm : MIN_TICK ≤ MAX_TICK := by decide
  cases z
  · rw [walk_false] at hw
    rw [BeyC_false] at hb ⊢
    have := sqrtAt_mono (t1 := clampT c) (t2 := clampT t) (by unfold clampT; omega) (by unfold clampT; omega) (by unfold clampT; omega)
    omega
  · rw [walk_true] at hw
    rw [BeyC_true] at hb ⊢
    have := sqrtAt_mono (t1 := clampT t) (t2 := clampT c) (by unfold clampT; omega) (by unfold clampT; omega) (by unfold clampT; omega)
    omega

theorem bey_edge {z : Bool} {lim : Nat} {c : Int} (hb : BeyC z lim c) : BeyC z lim (edgeOf z) := by
  have hmm : MIN_TICK ≤ MAX_TICK := by decide
  have hb' := sqrtAt_band (t := clampT c) ⟨by unfold clampT; omega, by unfold clampT; omega⟩
  cases z
  · have e : clampT (edgeOf false) = MAX_TICK := by
      show max MIN_TICK (min MAX_TICK MAX_TICK) = MAX_TICK
      omega
    rw [BeyC_false] at hb ⊢
    rw [e, sqrtAt_max]
    omega
  · have e : clampT (edgeOf true) = MIN_TICK := by
      show max MIN_TICK (min MAX_TICK MIN_TICK) = MIN_TICK
      omega
    rw [BeyC_true] at hb ⊢
    rw [e, sqrtAt_min]
    omega

theorem facing_valid {pool : Pool} (hs : IsTier pool.spacing) {z : Bool} {a : Int} (hm : a % spanOf pool.spacing = 0) :
    a ≤ facing z a pool.spacing ∧ facing z a pool.spacing < a + spanOf pool.spacing ∧ facing z a pool.spacing % (pool.spacing : Int) = 0 := by
  have hsp := tier_pos hs
  have hss := sp_le_span hs
  have hspan := span_pos hs
  cases z
  · exact ⟨Int.le_refl _, by unfold facing; omega, (cand_mod hs hm).2⟩
  · exact ⟨by unfold facing; omega, by unfold facing; omega, (cand_mod hs hm).1⟩

theorem nia_next {pool : Pool} {z : Bool} {start a2 : Int} (hs : IsTier pool.spacing) (hst : start % spanOf pool.spacing = 0)
    (h : nextInitializedArray pool start z = some a2) :
    arrayInitialized pool a2 = true ∧ a2 % spanOf pool.spacing = 0 ∧ (if z = true then a2 < start else start < a2) := by
  have hrel := rel_first hs hst
  cases z
  · obtain ⟨_, niaB⟩ := nia_up (r := nextInitializedArray pool start false) hs hrel rfl
    obtain ⟨hnB, hnlt⟩ := niaB a2 h
    obtain ⟨j, hj, _⟩ := arrayInit_bit hnB
    exact ⟨hnB, arrayBit_mod hs hj, hnlt⟩
  · obtain ⟨_, niaB⟩ := nia_z (r := nextInitializedArray pool start true) hs hrel rfl
    obtain ⟨hnB, hnlt⟩ := niaB a2 h
    obtain ⟨j, hj, _⟩ := arrayInit_bit hnB
    exact ⟨hnB, arrayBit_mod hs hj, hnlt⟩

/-- In an array whose bit is set, the walk, started from the candidate facing it, ends in the array if the array is given, and with the answer for a missing array if it is not. -/
theorem ntl_second {pool : Pool} {ticks : Int → Tick} {z : Bool} {lim : Nat} {a : Int} (H : NTH pool ticks)
    (hB : arrayInitialized pool a = true) (hm : a % spanOf pool.spacing = 0) :
    ∃ k : Nat, k < 88 ∧ 0 < (ticks (a + (k : Int) * (pool.spacing : Int))).gross ∧ Walk z (facing z a pool.spacing) (a + (k : Int) * (pool.spacing : Int)) ∧
      ∀ (W : List Int) (g : Nat), nextTargetLoop pool ticks W z lim (g + 1) (facing z a pool.spacing) a =
        if W.contains a = true then pure (a + (k : Int) * (pool.spacing : Int), true) else nearTest z lim (facing z a pool.spacing) := by
  obtain ⟨k, hk⟩ := found_exists (z := z) H hB hm
  obtain ⟨v1, v2, v3⟩ := facing_valid H.tier (z := z) hm
  obtain ⟨f1, f2, f3⟩ := found_some H hm v1 v2 v3 hk
  refine ⟨k, f1, f2, f3, fun W g => ?_⟩
  rw [ntl_stage]
  unfold NTStage
  rw [if_pos hB]
  by_cases hw : W.contains a = true
  · rw [if_pos hw, if_pos hw, hk]
  · rw [if_neg hw, if_neg hw]

/-- The advance of the walk to the next array whose bit is set. -/
def ADV (pool : Pool) (ticks : Int → Tick) (W : List Int) (z : Bool) (lim g : Nat) (start : Int) : M (Int × Bool) :=
  match nextInitializedArray pool start z with
  | some next => nextTargetLoop pool ticks W z lim (g + 1) (facing z next pool.spacing) next
  | none => pure (edgeOf z, false)

theorem adv_rel {pool : Pool} {ticks : Int → Tick} {W W' : List Int} {z : Bool} {lim g : Nat} (H : NTH pool ticks)
    (hsub : ∀ a ∈ W', a ∈ W) {cand start : Int} (hst : start % spanOf pool.spacing = 0)
    (hns : ∀ t, 0 < (ticks t).gross → Walk z cand t → tickArrayStartIndex t pool.spacing ≠ start)
    (hnear2 : ∀ a2, nextInitializedArray pool start z = some a2 → a2 ∈ W → a2 ∉ W' → BeyC z lim (facing z a2 pool.spacing)) :
    NTrel z lim (ADV pool ticks W z lim g start) (ADV pool ticks W' z lim g start) := by
  unfold ADV
  cases hn : nextInitializedArray pool start z with
  | none => exact Or.inl rfl
  | some a2 =>
    obtain ⟨hB2, hm2, _⟩ := nia_next H.tier hst hn
    obtain ⟨k, hk88, hkg, hkw, hres⟩ := ntl_second (z := z) (lim := lim) H hB2 hm2
    show NTrel z lim (nextTargetLoop pool ticks W z lim (g + 1) _ a2) (nextTargetLoop pool ticks W' z lim (g + 1) _ a2)
    rw [hres W g, hres W' g]
    by_cases hw' : W'.contains a2 = true
    · have hw : W.contains a2 = true := contains_iff.mpr (hsub _ (contains_iff.mp hw'))
      rw [if_pos hw, if_pos hw']
      exact Or.inl rfl
    · by_cases hw : W.contains a2 = true
      · rw [if_pos hw, if_neg hw']
        have hb := hnear2 a2 hn (contains_iff.mp hw) (fun h => hw' (contains_iff.mpr h))
        rw [(nearTest_eq z lim _).1 hb]
        obtain ⟨a1, a2', a3, _⟩ := gross_pos_facts_of_NTH H hkg
        exact Or.inr ⟨_, _, rfl, rfl, bey_walk hkw (Int.le_of_lt a2') (Int.le_of_lt a3) hb, bey_edge hb⟩
      · rw [if_neg hw, if_neg hw']
        exact Or.inl rfl

theorem adv_beyond {pool : Pool} {ticks : Int → Tick} {W : List Int} {z : Bool} {lim g : Nat} (H : NTH pool ticks)
    {cand start : Int} (hst : start % spanOf pool.spacing = 0) (hc1 : start ≤ cand) (hc2 : cand < start + spanOf pool.spacing)
    (hb : BeyC z lim cand) :
    NTrel z lim (ADV pool ticks W z lim g start) (pure (edgeOf z, false)) := by
  unfold ADV
  cases hn : nextInitializedArray pool start z with
  | none => exact Or.inl rfl
  | some a2 =>
    obtain ⟨hB2, hm2, hord⟩ := nia_next H.tier hst hn
    obtain ⟨k, hk88, hkg, hkw, hres⟩ := ntl_second (z := z) (lim := lim) H hB2 hm2
    show NTrel z lim (nextTargetLoop pool ticks W z lim (g + 1) _ a2) _
    rw [hres W g]
    have hss := sp_le_span H.tier
    have hspan := span_pos H.tier
    have hfar : BeyC z lim (facing z a2 pool.spacing) := by
      apply bey_far _ hb
      cases z
      · have hl := lt_mod H.tier hst hm2 (by simpa using hord)
        show cand ≤ facing false a2 pool.spacing
        rw [facing_false]
        omega
      · have hl := lt_mod H.tier hm2 hst (by simpa using hord)
        show facing true a2 pool.spacing ≤ cand
        rw [facing_true]
        omega
    by_cases hw : W.contains a2 = true
    · rw [if_pos hw]
      obtain ⟨a1, a2', a3, _⟩ := gross_pos_facts_of_NTH H hkg
      exact Or.inr ⟨_, _, rfl, rfl, bey_walk hkw (Int.le_of_lt a2') (Int.le_of_lt a3) hfar, bey_edge hb⟩
    · rw [if_neg hw, (nearTest_eq z lim _).1 hfar]
      exact Or.inl rfl

theorem CL {pool : Pool} {ticks : Int → Tick} {W W' : List Int} {z : Bool} {lim g : Nat} (H : NTH pool ticks)
    (hsub : ∀ a ∈ W', a ∈ W) {cand start : Int} (hst : start % spanOf pool.spacing = 0) (hc1 : start ≤ cand)
    (hc2 : cand < start + spanOf pool.spacing) (hcm : cand % (pool.spacing : Int) = 0)
    (hnear1 : arrayInitialized pool start = true → start ∈ W → start ∉ W' → BeyC z lim cand)
    (hnear2 : ∀ a2, nextInitializedArray pool start z = some a2 → (∀ t, 0 < (ticks t).gross → Walk z cand t → tickArrayStartIndex t pool.spacing ≠ start) →
        a2 ∈ W → a2 ∉ W' → BeyC z lim (facing z a2 pool.spacing)) :
    NTrel z lim (nextTargetLoop pool ticks W z lim (g + 2) cand start) (nextTargetLoop pool ticks W' z lim (g + 2) cand start) := by
  rw [ntl_stage (f := g + 1), ntl_stage (f := g + 1)]
  show NTrel z lim (NTStage pool ticks W z lim cand start (ADV pool ticks W z lim g start)) (NTStage pool ticks W' z lim cand start (ADV pool ticks W' z lim g start))
  unfold NTStage
  by_cases hB : arrayInitialized pool start = true
  · rw [if_pos hB, if_pos hB]
    by_cases hw' : W'.contains start = true
    · have hw : W.contains start = true := contains_iff.mpr (hsub _ (contains_iff.mp hw'))
      rw [if_pos hw, if_pos hw']
      cases hfo : foundIn pool ticks z cand start with
      | some k => exact Or.inl rfl
      | none =>
        exact adv_rel H hsub hst (found_none H hst hc1 hc2 hcm hfo) (hnear2 · · (found_none H hst hc1 hc2 hcm hfo))
    · by_cases hw : W.contains start = true
      · rw [if_pos hw, if_neg hw']
        have hbey := hnear1 hB (contains_iff.mp hw) (fun h => hw' (contains_iff.mpr h))
        rw [(nearTest_eq z lim _).1 hbey]
        cases hfo : foundIn pool ticks z cand start with
        | some k =>
          obtain ⟨f1, f2, f3⟩ := found_some H hst hc1 hc2 hcm hfo
          obtain ⟨a1, a2', a3, _⟩ := gross_pos_facts_of_NTH H f2
          exact Or.inr ⟨_, _, rfl, rfl, bey_walk f3 (Int.le_of_lt a2') (Int.le_of_lt a3) hbey, bey_edge hbey⟩
        | none => exact adv_beyond H hst hc1 hc2 hbey
      · rw [if_neg hw, if_neg hw']
        exact Or.inl rfl
  · rw [if_neg hB, if_neg hB]
    have hns : ∀ t, 0 < (ticks t).gross → Walk z cand t → tickArrayStartIndex t pool.spacing ≠ start :=
      fun t ht _ hat => hB ((H.bm start).mpr ⟨t, hat, ht⟩)
    exact adv_rel H hsub hst hns (hnear2 · · hns)

end RomeDexClmmState.Proof
