-- The proofs about the state machine, part twenty-seven: the arrays the walk reads, one after the other. The walk for the next tick (`nextTargetLoop`) looks at the arrays whose bit is set in the order
-- of the walk. Take an array `b` whose bit is set and that is within the limit, and two lists of arrays that agree on every array before `b` and of which the first does not hold `b`: from a start
-- at or before `b` the walk over the first list either answers as the walk over the second does, or is refused with `InvalidTickArraySequence`, and when it answers it has found a tick in an array
-- strictly before `b`. This is the walk's step; the loop and the engine are in the next part.
import RomeDexClmmState.ProofNoISEQ

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- `a` lies strictly before `b` in the direction of the walk (array starts compared as numbers: downwards for a swap of token 0, upwards otherwise). -/
def SBef (z : Bool) (a b : Int) : Prop := if z = true then b < a else a < b

theorem sbef_true (a b : Int) : SBef true a b ↔ b < a := by simp [SBef]
theorem sbef_false (a b : Int) : SBef false a b ↔ a < b := by simp [SBef]

/-- The candidate tick the walk starts from, for the loop's current tick (the code of `nextTarget`). -/
def candAt (z : Bool) (sp : Nat) (tick : Int) : Int :=
  if z = true then Int.ediv tick (sp : Int) * (sp : Int) else Int.ediv tick (sp : Int) * (sp : Int) + (sp : Int)

/-- The walk from the loop's current tick starts in an array at or before `b`, and if it starts in `b` the candidate is not already past the limit. -/
def PosBar (z : Bool) (lim : Nat) (sp : Nat) (b : Int) (tick : Int) : Prop :=
  (if z = true then b ≤ tickArrayStartIndex (candAt z sp tick) sp else tickArrayStartIndex (candAt z sp tick) sp ≤ b) ∧
  (tickArrayStartIndex (candAt z sp tick) sp = b → ¬ BeyC z lim (candAt z sp tick))

/-- The advance of the walk to the next array whose bit is set, with `f` the fuel of the walk it goes on with. -/
def ADVf (pool : Pool) (ticks : Int → Tick) (W : List Int) (z : Bool) (lim f : Nat) (start : Int) : M (Int × Bool) :=
  match nextInitializedArray pool start z with
  | some next => nextTargetLoop pool ticks W z lim f (facing z next pool.spacing) next
  | none => pure (edgeOf z, false)

theorem ntl_stage' (pool : Pool) (ticks : Int → Tick) (win : List Int) (z : Bool) (lim f : Nat) (cand start : Int) :
    nextTargetLoop pool ticks win z lim (f + 1) cand start = NTStage pool ticks win z lim cand start (ADVf pool ticks win z lim f start) := rfl

theorem bind_cong_ne {α β : Type} {m : M α} {f g : α → M β} {e : Err}
    (h : ∀ a, m = Except.ok a → (f a ≠ Except.error e) → f a = g a) (hne : (m >>= f) ≠ Except.error e) : (m >>= f) = (m >>= g) := by
  cases hm : m with
  | error e' => rfl
  | ok a =>
    rw [hm] at hne
    show f a = g a
    exact h a hm hne

theorem nia_exists {pool : Pool} (hs : IsTier pool.spacing) {z : Bool} {start b : Int} (hst : start % spanOf pool.spacing = 0)
    (hb : arrayInitialized pool b = true) (hlt : if z = true then b < start else start < b) :
    ∃ n, nextInitializedArray pool start z = some n ∧ (if z = true then b ≤ n else n ≤ b) := by
  have hrel := rel_first hs hst
  cases z
  · obtain ⟨niaA, _⟩ := nia_up (r := nextInitializedArray pool start false) hs hrel rfl
    obtain ⟨n, hn, hle⟩ := niaA b hb (by simpa using hlt)
    exact ⟨n, hn, by simpa using hle⟩
  · obtain ⟨niaA, _⟩ := nia_z (r := nextInitializedArray pool start true) hs hrel rfl
    obtain ⟨n, hn, hle⟩ := niaA b hb (by simpa using hlt)
    exact ⟨n, hn, by simpa using hle⟩

/-- The tick the walk finds in an array is in that array. -/
theorem found_array {pool : Pool} {ticks : Int → Tick} {z : Bool} {cand start : Int} {k : Nat} (H : NTH pool ticks)
    (hst : start % spanOf pool.spacing = 0) (hc1 : start ≤ cand) (hc2 : cand < start + spanOf pool.spacing) (hcm : cand % (pool.spacing : Int) = 0)
    (hk : foundIn pool ticks z cand start = some k) :
    tickArrayStartIndex (start + (k : Int) * (pool.spacing : Int)) pool.spacing = start := by
  obtain ⟨hk88, hg, _⟩ := found_some H hst hc1 hc2 hcm hk
  obtain ⟨a1, a2, a3, _⟩ := gross_pos_facts_of_NTH H hg
  have hsp := tier_pos H.tier
  have h0 : (0 : Int) ≤ (k : Int) * (pool.spacing : Int) := Int.mul_nonneg (by omega) (by omega)
  have h1 : (k : Int) * (pool.spacing : Int) < 88 * (pool.spacing : Int) :=
    Int.mul_lt_mul_of_pos_right (show (k : Int) < 88 by omega) (show (0 : Int) < (pool.spacing : Int) by omega)
  exact arr_unique H.tier (Int.le_of_lt a2) (Int.le_of_lt a3) hst (by omega) (by rw [span_eq]; omega)

theorem advf_bar {pool : Pool} {ticks : Int → Tick} {z : Bool} {lim : Nat} {W W' : List Int} {b : Int} (H : NTH pool ticks)
    (hb : arrayInitialized pool b = true) (hbw : ¬ BeyC z lim (facing z b pool.spacing)) (f : Nat)
    (IH : ∀ cand start : Int, start % spanOf pool.spacing = 0 → start ≤ cand → cand < start + spanOf pool.spacing →
      cand % (pool.spacing : Int) = 0 → (start = b → ¬ BeyC z lim cand) → (if z = true then b ≤ start else start ≤ b) →
      (nextTargetLoop pool ticks W z lim f cand start = nextTargetLoop pool ticks W' z lim f cand start ∨
        nextTargetLoop pool ticks W z lim f cand start = Except.error Err.InvalidTickArraySequence) ∧
      (∀ nt fl, nextTargetLoop pool ticks W z lim f cand start = Except.ok (nt, fl) →
        fl = true ∧ SBef z (tickArrayStartIndex nt pool.spacing) b))
    {start : Int} (hst : start % spanOf pool.spacing = 0) (hlt : SBef z start b) :
    (ADVf pool ticks W z lim f start = ADVf pool ticks W' z lim f start ∨
      ADVf pool ticks W z lim f start = Except.error Err.InvalidTickArraySequence) ∧
    (∀ nt fl, ADVf pool ticks W z lim f start = Except.ok (nt, fl) → fl = true ∧ SBef z (tickArrayStartIndex nt pool.spacing) b) := by
  have hs := H.tier
  obtain ⟨n, hn, hle⟩ := nia_exists hs hst hb hlt
  obtain ⟨hnB, hnm, hord⟩ := nia_next hs hst hn
  obtain ⟨v1, v2, v3⟩ := facing_valid hs (z := z) hnm
  have key := IH (facing z n pool.spacing) n hnm v1 v2 v3 (fun h => by rw [h]; exact hbw) hle
  unfold ADVf
  rw [hn]
  exact key

theorem ntl_bar {pool : Pool} {ticks : Int → Tick} {z : Bool} {lim : Nat} {W W' : List Int} {b : Int} (H : NTH pool ticks)
    (hb : arrayInitialized pool b = true) (hbm : b % spanOf pool.spacing = 0) (hbW : b ∉ W)
    (hagr : ∀ a, SBef z a b → (a ∈ W ↔ a ∈ W')) (hbw : ¬ BeyC z lim (facing z b pool.spacing)) :
    ∀ (fuel : Nat) (cand start : Int), start % spanOf pool.spacing = 0 → start ≤ cand → cand < start + spanOf pool.spacing →
      cand % (pool.spacing : Int) = 0 → (start = b → ¬ BeyC z lim cand) → (if z = true then b ≤ start else start ≤ b) →
      (nextTargetLoop pool ticks W z lim fuel cand start = nextTargetLoop pool ticks W' z lim fuel cand start ∨
        nextTargetLoop pool ticks W z lim fuel cand start = Except.error Err.InvalidTickArraySequence) ∧
      (∀ nt fl, nextTargetLoop pool ticks W z lim fuel cand start = Except.ok (nt, fl) →
        fl = true ∧ SBef z (tickArrayStartIndex nt pool.spacing) b) := by
  have hs := H.tier
  have hsp := tier_pos hs
  have hss := sp_le_span hs
  have hspan := span_pos hs
  intro fuel
  induction fuel with
  | zero =>
    intro cand start _ _ _ _ _ _
    have e1 : nextTargetLoop pool ticks W z lim 0 cand start = throw Err.MathOverflow := rfl
    have e2 : nextTargetLoop pool ticks W' z lim 0 cand start = throw Err.MathOverflow := rfl
    rw [e1, e2]
    exact ⟨Or.inl rfl, fun nt fl h => (throw_ne_ok h).elim⟩
  | succ f ih =>
    intro cand start hst hc1 hc2 hcm hsb hpos
    rw [ntl_stage', ntl_stage']
    unfold NTStage
    by_cases hsb' : start = b
    · have hcb := hsb hsb'
      have hBi : arrayInitialized pool start = true := by rw [hsb']; exact hb
      have hWn : ¬ W.contains start = true := by
        intro h
        apply hbW
        rw [← hsb']
        exact contains_iff.mp h
      rw [if_pos hBi, if_pos hBi, if_neg hWn, (nearTest_eq z lim cand).2 hcb]
      exact ⟨Or.inr rfl, fun nt fl h => by cases h⟩
    · have hlt : SBef z start b := by
        cases z
        · have h1 : start ≤ b := by simpa using hpos
          rw [sbef_false]
          omega
        · have h1 : b ≤ start := by simpa using hpos
          rw [sbef_true]
          omega
      have hag := hagr start hlt
      by_cases hB : arrayInitialized pool start = true
      · rw [if_pos hB, if_pos hB]
        by_cases hw : W.contains start = true
        · have hw' : W'.contains start = true := contains_iff.mpr (hag.mp (contains_iff.mp hw))
          rw [if_pos hw, if_pos hw']
          cases hfo : foundIn pool ticks z cand start with
          | some k =>
            refine ⟨Or.inl rfl, ?_⟩
            intro nt fl h
            try dsimp only at h
            have e := pure_ok h
            simp only [Prod.mk.injEq] at e
            obtain ⟨e1, e2⟩ := e
            refine ⟨e2.symm, ?_⟩
            rw [← e1, found_array H hst hc1 hc2 hcm hfo]
            exact hlt
          | none => exact advf_bar H hb hbw f ih hst hlt
        · have hcb : ¬ BeyC z lim cand := by
            intro hc
            apply hbw
            refine bey_far ?_ hc
            cases z
            · have hlt' : start < b := (sbef_false _ _).mp hlt
              have hl := lt_mod hs hst hbm hlt'
              show cand ≤ facing false b pool.spacing
              rw [facing_false]
              omega
            · have hlt' : b < start := (sbef_true _ _).mp hlt
              have hl := lt_mod hs hbm hst hlt'
              show facing true b pool.spacing ≤ cand
              rw [facing_true]
              omega
          rw [if_neg hw, (nearTest_eq z lim cand).2 hcb]
          exact ⟨Or.inr rfl, fun nt fl h => by cases h⟩
      · rw [if_neg hB, if_neg hB]
        exact advf_bar H hb hbw f ih hst hlt

theorem cand_facts {sp : Nat} (hs : IsTier sp) (z : Bool) {tick : Int} (h1 : MIN_TICK - 1 ≤ tick) (h2 : tick ≤ MAX_TICK) :
    tickArrayStartIndex (candAt z sp tick) sp % spanOf sp = 0 ∧ tickArrayStartIndex (candAt z sp tick) sp ≤ candAt z sp tick ∧
    candAt z sp tick < tickArrayStartIndex (candAt z sp tick) sp + spanOf sp ∧ candAt z sp tick % (sp : Int) = 0 := by
  have hsp := tier_pos hs
  have hsp128 : (sp : Int) ≤ 128 := by rcases hs with h | h | h <;> omega
  obtain ⟨a1, a2, a3⟩ := aligned_facts hs tick
  cases z
  · have hc : candAt false sp tick = Int.ediv tick (sp : Int) * (sp : Int) + (sp : Int) := rfl
    rw [hc]
    have hmin : MIN_TICK - 128 ≤ Int.ediv tick (sp : Int) * (sp : Int) + (sp : Int) := by omega
    have hmax : Int.ediv tick (sp : Int) * (sp : Int) + (sp : Int) ≤ MAX_TICK + 128 := by omega
    obtain ⟨b1, b2⟩ := arr_bounds_w hs hmin hmax
    have hm := arr_mod_w hs hmin hmax
    have hcmA : ∀ x : Int, x % (sp : Int) = 0 → (x + (sp : Int)) % (sp : Int) = 0 := by
      intro x hx
      rcases hs with h | h | h <;> simp only [h] at * <;> omega
    exact ⟨hm, b1, b2, hcmA _ a3⟩
  · have hc : candAt true sp tick = Int.ediv tick (sp : Int) * (sp : Int) := rfl
    rw [hc]
    have hmin : MIN_TICK - 128 ≤ Int.ediv tick (sp : Int) * (sp : Int) := by omega
    have hmax : Int.ediv tick (sp : Int) * (sp : Int) ≤ MAX_TICK + 128 := by omega
    obtain ⟨b1, b2⟩ := arr_bounds_w hs hmin hmax
    have hm := arr_mod_w hs hmin hmax
    exact ⟨hm, b1, b2, a3⟩

theorem nt_bar {pool : Pool} {ticks : Int → Tick} {z : Bool} {lim : Nat} {W W' : List Int} {b : Int} {tick : Int} (H : NTH pool ticks)
    (h1 : MIN_TICK - 1 ≤ tick) (h2 : tick ≤ MAX_TICK)
    (hb : arrayInitialized pool b = true) (hbm : b % spanOf pool.spacing = 0) (hbW : b ∉ W)
    (hagr : ∀ a, SBef z a b → (a ∈ W ↔ a ∈ W')) (hbw : ¬ BeyC z lim (facing z b pool.spacing))
    (hp : PosBar z lim pool.spacing b tick) :
    (nextTarget pool ticks W tick z lim = nextTarget pool ticks W' tick z lim ∨
      nextTarget pool ticks W tick z lim = Except.error Err.InvalidTickArraySequence) ∧
    (∀ nt fl, nextTarget pool ticks W tick z lim = Except.ok (nt, fl) → fl = true ∧ SBef z (tickArrayStartIndex nt pool.spacing) b) := by
  obtain ⟨hst, hc1, hc2, hcm⟩ := cand_facts H.tier z h1 h2
  have key := ntl_bar H hb hbm hbW hagr hbw (bitmapBits pool + 2) (candAt z pool.spacing tick)
    (tickArrayStartIndex (candAt z pool.spacing tick) pool.spacing) hst hc1 hc2 hcm hp.2 hp.1
  unfold nextTarget
  try dsimp only
  exact key

end RomeDexClmmState.Proof
