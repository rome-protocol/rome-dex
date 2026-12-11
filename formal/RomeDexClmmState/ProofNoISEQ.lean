-- The proofs about the state machine, part nineteen: a swap given every array whose bit is set is never refused for a missing array. The only refusal for a missing array is the walk's
-- `InvalidTickArraySequence` (the answer for an array that is not in the list, and the lookup of the array of a tick the walk found); a list that holds every array with its bit set has neither.
import RomeDexClmmState.ProofCong

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- A computation that is never refused with `InvalidTickArraySequence`. -/
def NI {α : Type} (m : M α) : Prop := ∀ e, m = Except.error e → e ≠ Err.InvalidTickArraySequence

theorem NI_ok {α : Type} (a : α) : NI (Except.ok a : M α) := by
  intro e h
  cases h

theorem NI_pure {α : Type} (a : α) : NI (pure a : M α) := NI_ok a

theorem NI_throw {α : Type} {e : Err} (he : e ≠ Err.InvalidTickArraySequence) : NI (throw e : M α) := by
  intro e' h
  have h' : Except.error e = Except.error e' := h
  have : e = e' := by injection h'
  rw [← this]
  exact he

theorem NI_bind {α β : Type} {m : M α} {f : α → M β} (hm : NI m) (hf : ∀ a, m = Except.ok a → NI (f a)) : NI (m >>= f) := by
  intro e h
  cases hmm : m with
  | error e' =>
    rw [hmm] at h
    have h' : Except.error e' = Except.error e := h
    have : e' = e := by injection h'
    rw [← this]
    exact hm e' hmm
  | ok a =>
    rw [hmm] at h
    exact hf a hmm e h

theorem NI_throw_bind {α β : Type} {e : Err} (he : e ≠ Err.InvalidTickArraySequence) (f : α → M β) : NI ((throw e : M α) >>= f) :=
  NI_bind (NI_throw he) (fun a ha => by cases ha)

theorem NI_ite {α : Type} {c : Prop} [Decidable c] {a b : M α} (ha : NI a) (hb : NI b) : NI (if c then a else b) := by
  by_cases hc : c
  · rw [if_pos hc]; exact ha
  · rw [if_neg hc]; exact hb

theorem NI_orErr {α : Type} {e0 : Err} (he : e0 ≠ Err.InvalidTickArraySequence) (o : Option α) : NI (orErr e0 o) := by
  cases o with
  | none => exact NI_throw he
  | some a => exact NI_pure a

theorem NI_tickSlot (start : Int) (sp : Nat) (tick : Int) : NI (tickSlot start sp tick) := by
  unfold tickSlot
  dsimp only
  split
  · exact NI_throw (by decide)
  · split
    · exact NI_throw (by decide)
    · exact NI_pure _

theorem NI_readTick (sp : Nat) (ticks : Int → Tick) (start tick : Int) : NI (readTick sp ticks start tick) := by
  unfold readTick
  exact NI_bind (NI_tickSlot start sp tick) (fun _ _ => NI_pure _)

theorem NI_writeTick (sp : Nat) (ticks : Int → Tick) (start tick : Int) (v : Tick) : NI (writeTick sp ticks start tick v) := by
  unfold writeTick
  exact NI_bind (NI_tickSlot start sp tick) (fun _ _ => NI_pure _)

theorem NI_addLiqE (l : Nat) (d : Int) : NI (addLiqE l d) := NI_orErr (by decide) _

theorem NI_tickAtSqrtE (p : Nat) : NI (tickAtSqrtE p) := by
  unfold tickAtSqrtE
  split
  · exact NI_throw (by decide)
  · exact NI_orErr (by decide) _

theorem NI_sqrtAtTickE (t : Int) : NI (sqrtAtTickE t) := by
  unfold sqrtAtTickE
  split
  · exact NI_throw (by decide)
  · exact NI_orErr (by decide) _

theorem NI_stComp (pool : Pool) (st : SwapSt) (c : Nat) : NI (stComp pool st c) := by
  unfold stComp
  by_cases hl : st.liq = 0
  · rw [if_pos hl]; exact NI_pure _
  · rw [if_neg hl]
    refine NI_bind (NI_orErr (by decide) _) (fun stp _ => ?_)
    refine NI_bind (NI_orErr (by decide) _) (fun used _ => ?_)
    refine NI_bind (NI_orErr (by decide) _) (fun rem _ => ?_)
    refine NI_bind (NI_orErr (by decide) _) (fun tin _ => ?_)
    refine NI_bind (NI_orErr (by decide) _) (fun tout _ => ?_)
    refine NI_bind (NI_orErr (by decide) _) (fun tfee _ => ?_)
    by_cases hf : stp.fee_amount > 0
    · rw [if_pos hf]
      exact NI_bind (NI_orErr (by decide) _) (fun dg _ => NI_pure _)
    · rw [if_neg hf]; exact NI_pure _

theorem NI_SRpre {pool : Pool} {z : Bool} {W : List Int} {nt : Int} {ini : Bool} {tg ss : Nat} {st1 : SwapSt}
    (hini : ini = true → tickArrayStartIndex nt pool.spacing ∈ W) :
    NI (SRpre pool z (arrayFor W nt pool.spacing) nt ini tg ss st1) := by
  unfold SRpre
  by_cases hT : st1.sqrtP = tg
  · rw [if_pos hT]
    cases ini
    · simp only [↓reduceIte, if_false, Bool.false_eq_true]
      exact NI_pure _
    · simp only [↓reduceIte, if_true]
      rw [arrayFor_of_mem (hini rfl)]
      refine NI_bind (NI_ok _) (fun start _ => ?_)
      refine NI_bind (NI_readTick _ _ _ _) (fun t _ => ?_)
      cases z
      · simp only [Bool.false_eq_true, ↓reduceIte, if_false, Tick.cross]
        refine NI_bind (NI_writeTick _ _ _ _ _) (fun ticks' _ => ?_)
        refine NI_bind (NI_pure _) (fun signed _ => ?_)
        refine NI_bind (NI_addLiqE _ _) (fun liq' _ => ?_)
        exact NI_pure _
      · simp only [↓reduceIte, if_true, Tick.cross]
        refine NI_bind (NI_writeTick _ _ _ _ _) (fun ticks' _ => ?_)
        refine NI_bind (NI_ite (NI_throw (by decide)) (NI_pure _)) (fun signed _ => ?_)
        refine NI_bind (NI_addLiqE _ _) (fun liq' _ => ?_)
        exact NI_pure _
  · rw [if_neg hT]
    by_cases hmv : st1.sqrtP ≠ ss
    · rw [if_pos hmv]
      exact NI_bind (NI_tickAtSqrtE _) (fun t _ => NI_pure _)
    · rw [if_neg hmv]
      exact NI_pure _

theorem ntl_noiseq {pool : Pool} {ticks : Int → Tick} {W : List Int} {z : Bool} {lim : Nat} (hall : ∀ a, arrayInitialized pool a = true → a ∈ W) :
    ∀ (fuel : Nat) (cand start : Int), NI (nextTargetLoop pool ticks W z lim fuel cand start) := by
  intro fuel
  induction fuel with
  | zero =>
    intro cand start
    unfold nextTargetLoop
    exact NI_throw (by decide)
  | succ f ih =>
    intro cand start e h
    rw [ntl_stage] at h
    unfold NTStage at h
    by_cases hB : arrayInitialized pool start = true
    · rw [if_pos hB, if_pos (contains_iff.mpr (hall _ hB))] at h
      split at h
      · cases h
      · split at h
        · exact ih _ _ e h
        · cases h
    · rw [if_neg hB] at h
      split at h
      · exact ih _ _ e h
      · cases h

theorem nt_noiseq {pool : Pool} {ticks : Int → Tick} {W : List Int} {lim : Nat} (z : Bool) (tick : Int) (hall : ∀ a, arrayInitialized pool a = true → a ∈ W) :
    NI (nextTarget pool ticks W tick z lim) := by
  unfold nextTarget
  exact ntl_noiseq hall _ _ _

theorem swapLoop_noiseq {s : State} {z : Bool} {lim amt : Nat} {W : List Int} (hI : Inv s) (hl : LimOk s z lim) (hamt : amt ≤ U128_MAX)
    (hall : ∀ a, arrayInitialized s.pool a = true → a ∈ W) :
    ∀ (f : Nat) (st : SwapSt), LI s z lim amt st → st.crossings < 16 → NI (swapLoop s.pool z lim W f st) := by
  intro f
  induction f with
  | zero =>
    intro st _ _
    unfold swapLoop
    exact NI_throw (by decide)
  | succ f ih =>
    intro st hli hcr
    rw [swapLoop_succ_S]
    unfold swapIterS
    by_cases hc : ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim)
    · rw [if_pos hc]
      exact NI_pure _
    · rw [if_neg hc]
      have hc' : 0 < st.remaining ∧ st.sqrtP ≠ lim := Decidable.not_not.mp hc
      have hcont := contLim hli hc'
      refine NI_bind (nt_noiseq z _ hall) (fun p hp => ?_)
      obtain ⟨nt, ini⟩ := p
      dsimp only
      refine NI_bind (NI_sqrtAtTickE _) (fun tg htg => ?_)
      refine NI_bind (NI_stComp _ _ _) (fun st1 hst1 => ?_)
      obtain ⟨hns, hshape, hamt1, hrng⟩ := prelude_any z hI hl hamt hli hcont hp htg hst1
      have hini : ini = true → tickArrayStartIndex nt s.pool.spacing ∈ W := fun hi => (hns.1 hi).2.2.2.1
      rw [swapRestK_eq]
      unfold bindK
      refine NI_bind (NI_SRpre hini) (fun r hr => ?_)
      obtain ⟨st3, chk⟩ := r
      by_cases hchk : chk = true
      · simp only [hchk, if_true]
        exact NI_pure _
      · have hchk' : chk = false := by simpa using hchk
        subst hchk'
        obtain ⟨hli3, hcr3⟩ := tail_expose_any z hI hl hli hcr hcont hshape hamt1 hns htg hrng hr
        simp only [Bool.false_eq_true, if_false]
        exact ih st3 hli3 (hcr3 rfl)

end RomeDexClmmState.Proof
