-- The proofs about the state machine, part twenty-seven: the walk for the next tick has one refusal only, a missing array. Its loop over arrays never runs out of fuel (each round moves to an array
-- with a bit further along in the walking direction, and the fuel is the number of bits plus two), and the price of a clamped tick is always returned.
import RomeDexClmmState.ProofNoISEQ

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- A computation whose only possible refusal is `InvalidTickArraySequence` (a missing array). -/
def NE {α : Type} (m : M α) : Prop := ∀ e, m = Except.error e → e = Err.InvalidTickArraySequence

theorem NE_ok {α : Type} (a : α) : NE (Except.ok a : M α) := by
  intro e h
  cases h

theorem NE_pure {α : Type} (a : α) : NE (pure a : M α) := NE_ok a

theorem NE_of_ok {α : Type} {m : M α} {a : α} (h : m = Except.ok a) : NE m := by
  intro e h2
  rw [h] at h2
  cases h2

theorem NE_throw_seq {α : Type} : NE (throw Err.InvalidTickArraySequence : M α) := by
  intro e h
  have h' : Except.error Err.InvalidTickArraySequence = Except.error e := h
  have h'' := Except.error.inj h'
  exact h''.symm

theorem NE_bind {α β : Type} {m : M α} {f : α → M β} (hm : NE m) (hf : ∀ a, m = Except.ok a → NE (f a)) : NE (m >>= f) := by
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

theorem NE_ite {α : Type} {c : Prop} [Decidable c] {a b : M α} (ha : NE a) (hb : NE b) : NE (if c then a else b) := by
  by_cases hc : c
  · rw [if_pos hc]; exact ha
  · rw [if_neg hc]; exact hb

theorem sw_sqrtAtTickE_clamp (t : Int) : ∃ v, sqrtAtTickE (max MIN_TICK (min MAX_TICK t)) = Except.ok v := by
  have hm : MIN_TICK ≤ MAX_TICK := by decide
  have h1 : MIN_TICK ≤ max MIN_TICK (min MAX_TICK t) := by omega
  have h2 : max MIN_TICK (min MAX_TICK t) ≤ MAX_TICK := by omega
  obtain ⟨v, hv⟩ := RomeDexClmm.Proof.sqrt_price_total h1 h2
  refine ⟨v, ?_⟩
  unfold sqrtAtTickE
  rw [if_neg (Decidable.not_not.mpr ⟨h1, h2⟩), hv]
  rfl

theorem NE_nearTest (z : Bool) (lim : Nat) (cand : Int) : NE (nearTest z lim cand) := by
  unfold nearTest
  obtain ⟨v, hv⟩ := sw_sqrtAtTickE_clamp cand
  exact NE_bind (NE_of_ok hv) (fun near _ => NE_ite (NE_pure _) NE_throw_seq)

theorem sw_bits_eq {p : Pool} (hs : IsTier p.spacing) :
    (p.spacing = 8 ∧ bitmapBits p = 1262) ∨ (p.spacing = 64 ∧ bitmapBits p = 158) ∨ (p.spacing = 128 ∧ bitmapBits p = 80) := by
  rcases hs with h | h | h
  · left
    refine ⟨h, ?_⟩
    unfold bitmapBits tickArrayCount
    rw [h]
    decide
  · right; left
    refine ⟨h, ?_⟩
    unfold bitmapBits tickArrayCount
    rw [h]
    decide
  · right; right
    refine ⟨h, ?_⟩
    unfold bitmapBits tickArrayCount
    rw [h]
    decide

/-- The position of the array of a tick among the arrays of the band, counted from the first. -/
theorem sw_pos_bounds {p : Pool} (hs : IsTier p.spacing) {t : Int} (h1 : MIN_TICK - 128 ≤ t) (h2 : t ≤ MAX_TICK + 128) :
    ∃ X : Int, X * spanOf p.spacing = tickArrayStartIndex t p.spacing - firstArrayStart p ∧ 0 ≤ X ∧ X ≤ (bitmapBits p : Int) := by
  have hal := rel_first hs (arr_mod_w hs h1 h2)
  have hspan := span_pos' hs
  refine ⟨(tickArrayStartIndex t p.spacing - firstArrayStart p) / spanOf p.spacing,
    Int.ediv_mul_cancel_of_emod_eq_zero hal, ?_, ?_⟩
  · rcases sw_bits_eq hs with ⟨h, hb⟩ | ⟨h, hb⟩ | ⟨h, hb⟩ <;>
      simp only [tickArrayStartIndex, firstArrayStart, h, spanOf_8, spanOf_64, spanOf_128, ediv_eq, MIN_TICK, MAX_TICK] at * <;> omega
  · rcases sw_bits_eq hs with ⟨h, hb⟩ | ⟨h, hb⟩ | ⟨h, hb⟩ <;>
      simp only [tickArrayStartIndex, firstArrayStart, h, spanOf_8, spanOf_64, spanOf_128, ediv_eq, MIN_TICK, MAX_TICK, hb] at * <;> omega

/-- The loop over arrays, toward lower ticks. -/
theorem sw_ntl_ne_z {pool : Pool} {ticks : Int → Tick} {win : List Int} {lim : Nat} (hs : IsTier pool.spacing) :
    ∀ (f : Nat) (cand start : Int), (start - firstArrayStart pool) % spanOf pool.spacing = 0 → 1 ≤ f →
      (∃ X : Int, X * spanOf pool.spacing = start - firstArrayStart pool ∧ X + 1 ≤ (f : Int)) →
      NE (nextTargetLoop pool ticks win true lim f cand start) := by
  intro f
  induction f with
  | zero =>
    intro cand start _ h1 _
    omega
  | succ g ih =>
    intro cand start hal _ hX
    obtain ⟨X, hX1, hX2⟩ := hX
    have hspan := span_pos' hs
    rw [ntl_stage]
    unfold NTStage
    have hadv : NE (match nextInitializedArray pool start true with
        | some next => nextTargetLoop pool ticks win true lim g (facing true next pool.spacing) next
        | none => pure (edgeOf true, false)) := by
      cases hn : nextInitializedArray pool start true with
      | none => exact NE_pure _
      | some next =>
        obtain ⟨hini, hlt⟩ := (nia_z hs hal (r := some next) hn).2 next rfl
        obtain ⟨j, hj, _⟩ := arrayInit_bit hini
        obtain ⟨e1, e2, _⟩ := arrayBit_some hj
        have halN : (next - firstArrayStart pool) % spanOf pool.spacing = 0 := by
          rw [e1]
          have : firstArrayStart pool + (j : Int) * spanOf pool.spacing - firstArrayStart pool = (j : Int) * spanOf pool.spacing := by omega
          rw [this]
          exact Int.mul_emod_left _ _
        have hjX : (j : Int) < X := by
          have h1 : (j : Int) * spanOf pool.spacing < X * spanOf pool.spacing := by omega
          exact Int.lt_of_mul_lt_mul_right h1 (Int.le_of_lt hspan)
        exact ih (facing true next pool.spacing) next halN (by omega) ⟨(j : Int), by omega, by omega⟩
    by_cases hB : arrayInitialized pool start = true
    · rw [if_pos hB]
      by_cases hw : win.contains start = true
      · rw [if_pos hw]
        cases hf : foundIn pool ticks true cand start with
        | some k => exact NE_pure _
        | none => exact hadv
      · rw [if_neg hw]
        exact NE_nearTest true lim cand
    · rw [if_neg hB]
      exact hadv

/-- The loop over arrays, toward higher ticks. -/
theorem sw_ntl_ne_up {pool : Pool} {ticks : Int → Tick} {win : List Int} {lim : Nat} (hs : IsTier pool.spacing) :
    ∀ (f : Nat) (cand start : Int), (start - firstArrayStart pool) % spanOf pool.spacing = 0 → 1 ≤ f →
      (∃ X : Int, X * spanOf pool.spacing = start - firstArrayStart pool ∧ (bitmapBits pool : Int) - X ≤ (f : Int)) →
      NE (nextTargetLoop pool ticks win false lim f cand start) := by
  intro f
  induction f with
  | zero =>
    intro cand start _ h1 _
    omega
  | succ g ih =>
    intro cand start hal _ hX
    obtain ⟨X, hX1, hX2⟩ := hX
    have hspan := span_pos' hs
    rw [ntl_stage]
    unfold NTStage
    have hadv : NE (match nextInitializedArray pool start false with
        | some next => nextTargetLoop pool ticks win false lim g (facing false next pool.spacing) next
        | none => pure (edgeOf false, false)) := by
      cases hn : nextInitializedArray pool start false with
      | none => exact NE_pure _
      | some next =>
        obtain ⟨hini, hlt⟩ := (nia_up hs hal (r := some next) hn).2 next rfl
        obtain ⟨j, hj, _⟩ := arrayInit_bit hini
        obtain ⟨e1, e2, _⟩ := arrayBit_some hj
        have halN : (next - firstArrayStart pool) % spanOf pool.spacing = 0 := by
          rw [e1]
          have : firstArrayStart pool + (j : Int) * spanOf pool.spacing - firstArrayStart pool = (j : Int) * spanOf pool.spacing := by omega
          rw [this]
          exact Int.mul_emod_left _ _
        have hjX : X < (j : Int) := by
          have h1 : X * spanOf pool.spacing < (j : Int) * spanOf pool.spacing := by omega
          exact Int.lt_of_mul_lt_mul_right h1 (Int.le_of_lt hspan)
        exact ih (facing false next pool.spacing) next halN (by omega) ⟨(j : Int), by omega, by omega⟩
    by_cases hB : arrayInitialized pool start = true
    · rw [if_pos hB]
      by_cases hw : win.contains start = true
      · rw [if_pos hw]
        cases hf : foundIn pool ticks false cand start with
        | some k => exact NE_pure _
        | none => exact hadv
      · rw [if_neg hw]
        exact NE_nearTest false lim cand
    · rw [if_neg hB]
      exact hadv

/-- The walk for the next tick is refused only for a missing array. -/
theorem sw_nt_ne {pool : Pool} {ticks : Int → Tick} {win : List Int} (hs : IsTier pool.spacing) {tick : Int}
    (h1 : MIN_TICK - 1 ≤ tick) (h2 : tick ≤ MAX_TICK) (z : Bool) (lim : Nat) :
    NE (nextTarget pool ticks win tick z lim) := by
  unfold nextTarget
  dsimp only
  obtain ⟨a1, a2, a3⟩ := aligned_facts hs tick
  have hsp : (pool.spacing : Int) ≤ 128 := by rcases hs with h | h | h <;> omega
  have hspp := tier_pos hs
  cases z
  · simp only [ite_false_eq]
    have hmin : MIN_TICK - 128 ≤ Int.ediv tick (pool.spacing : Int) * (pool.spacing : Int) + pool.spacing := by omega
    have hmax : Int.ediv tick (pool.spacing : Int) * (pool.spacing : Int) + pool.spacing ≤ MAX_TICK + 128 := by omega
    obtain ⟨X, hX1, hX2, hX3⟩ := sw_pos_bounds hs hmin hmax
    exact sw_ntl_ne_up hs _ _ _ (rel_first hs (arr_mod_w hs hmin hmax)) (by omega) ⟨X, hX1, by omega⟩
  · simp only [ite_true_eq]
    have hmin : MIN_TICK - 128 ≤ Int.ediv tick (pool.spacing : Int) * (pool.spacing : Int) := by omega
    have hmax : Int.ediv tick (pool.spacing : Int) * (pool.spacing : Int) ≤ MAX_TICK + 128 := by omega
    obtain ⟨X, hX1, hX2, hX3⟩ := sw_pos_bounds hs hmin hmax
    exact sw_ntl_ne_z hs _ _ _ (rel_first hs (arr_mod_w hs hmin hmax)) (by omega) ⟨X, hX1, by omega⟩

end RomeDexClmmState.Proof
