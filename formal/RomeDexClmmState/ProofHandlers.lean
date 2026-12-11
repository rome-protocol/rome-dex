-- The proofs about the state machine, part four: what a returned handler leaves behind.
import RomeDexClmmState.ProofInv

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- The parts of the state the structure invariant is about. -/
def Frame (s s' : State) : Prop := s'.pool = s.pool ∧ s'.ticks = s.ticks ∧ s'.positions = s.positions ∧ s'.arrays = s.arrays

theorem Frame.refl (s : State) : Frame s s := ⟨rfl, rfl, rfl, rfl⟩

theorem Frame.trans {s1 s2 s3 : State} (h1 : Frame s1 s2) (h2 : Frame s2 s3) : Frame s1 s3 :=
  ⟨by rw [h2.1, h1.1], by rw [h2.2.1, h1.2.1], by rw [(h2.2.2).1, (h1.2.2).1], by rw [(h2.2.2).2, (h1.2.2).2]⟩

theorem withVault_frame (s : State) (x : Tok) (v : Nat) : Frame s (s.withVault x v) := by
  cases x <;> exact ⟨rfl, rfl, rfl, rfl⟩

theorem toVault_frame {s s' : State} {u : Nat} {x : Tok} {amt : Nat} (h : toVault s u x amt = Except.ok s') : Frame s s' := by
  unfold toVault at h
  try dsimp only at h
  repeat' (first | (exact (throw_ne_ok h).elim) | (split at h))
  all_goals
    have e := pure_ok h
    subst e
    exact (withVault_frame s x _)

theorem fromVault_frame {s s' : State} {u : Nat} {x : Tok} {amt : Nat} (h : fromVault s u x amt = Except.ok s') : Frame s s' := by
  unfold fromVault at h
  try dsimp only at h
  repeat' (first | (exact (throw_ne_ok h).elim) | (split at h))
  all_goals
    have e := pure_ok h
    subst e
    exact (withVault_frame s x _)

theorem checkTick_ok {t : Int} {sp : Nat} {u : Unit} (h : checkTick t sp = Except.ok u) :
    MIN_TICK ≤ t ∧ t ≤ MAX_TICK ∧ t % (sp : Int) = 0 := by
  unfold checkTick at h
  split at h
  · exact (throw_ne_ok h).elim
  · rename_i h1
    split at h
    · exact (throw_ne_ok h).elim
    · rename_i h2
      have h1' := Decidable.not_not.mp h1
      exact ⟨h1'.1, h1'.2, Decidable.not_not.mp h2⟩

theorem doOpen_ok {s s' : State} {o : Nat} {lo hi : Int} (h : doOpen s o lo hi = Except.ok s') :
    s' = { s with positions := s.positions ++ [({ owner := o, lo := lo, hi := hi } : Position)] } ∧
    MIN_TICK ≤ lo ∧ lo ≤ MAX_TICK ∧ lo % (s.pool.spacing : Int) = 0 ∧
    MIN_TICK ≤ hi ∧ hi ≤ MAX_TICK ∧ hi % (s.pool.spacing : Int) = 0 ∧ lo < hi ∧ s.find (o, lo, hi) = none := by
  unfold doOpen at h
  obtain ⟨_, h1, h⟩ := bind_ok h
  obtain ⟨_, h2, h⟩ := bind_ok h
  obtain ⟨c1, c2, c3⟩ := checkTick_ok h1
  obtain ⟨d1, d2, d3⟩ := checkTick_ok h2
  repeat' (first | (exact (throw_bind h).elim) | (split at h))
  all_goals
    have e := pure_ok h
    subst e
    refine ⟨rfl, c1, c2, c3, d1, d2, d3, by omega, ?_⟩
    cases hf : s.find (o, lo, hi) with
    | none => rfl
    | some q => exact absurd (by simp [hf]) ‹¬ (s.find (o, lo, hi)).isSome = true›

theorem doClose_ok {s s' : State} {o : Nat} {lo hi : Int} {out : Out} (h : doClose s o lo hi = Except.ok (s', out)) :
    ∃ p, s.find (o, lo, hi) = some p ∧ p.liq = 0 ∧
      s' = { s with positions := s.positions.filter (fun q => decide (¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi))) } := by
  unfold doClose at h
  obtain ⟨p, h1, h⟩ := bind_ok h
  have hf := orErr_ok h1
  repeat' (first | (exact (throw_bind h).elim) | (split at h))
  all_goals
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, e2⟩ := e
    subst e1
    refine ⟨p, hf, by omega, rfl⟩

theorem doCollect_ok {s s' : State} {o : Nat} {lo hi : Int} {out : Out} (h : doCollect s o lo hi = Except.ok (s', out)) :
    ∃ p, s.find (o, lo, hi) = some p ∧ s'.pool = s.pool ∧ s'.ticks = s.ticks ∧ s'.arrays = s.arrays ∧
      s'.positions = replacePos s.positions p { p with owed0 := 0, owed1 := 0 } := by
  unfold doCollect at h
  obtain ⟨p, h1, h⟩ := bind_ok h
  have hf := orErr_ok h1
  refine ⟨p, hf, ?_⟩
  try dsimp only at h
  split at h
  all_goals
    obtain ⟨s2, h2, h⟩ := bind_ok h
    have f2 : Frame { s with positions := replacePos s.positions p { p with owed0 := 0, owed1 := 0 } } s2 := by
      first
        | exact fromVault_frame h2
        | (have e := pure_ok h2; subst e; exact Frame.refl _)
    split at h
    all_goals
      obtain ⟨s3, h3, h⟩ := bind_ok h
      have f3 : Frame s2 s3 := by
        first
          | exact fromVault_frame h3
          | (have e := pure_ok h3; subst e; exact Frame.refl _)
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      have f := f2.trans f3
      exact ⟨f.1, f.2.1, f.2.2.2, f.2.2.1⟩


theorem doInitTickArray_ok {s s' : State} {start : Int} (h : doInitTickArray s start = Except.ok s') :
    s' = { s with arrays := s.arrays ++ [start] } ∧ ¬ (s.arrays.contains start = true) ∧ tickArrayStartIndex start s.pool.spacing = start ∧
    start ≤ MAX_TICK ∧ MIN_TICK < start + spanOf s.pool.spacing := by
  unfold doInitTickArray at h
  try dsimp only at h
  by_cases c1 : tickArrayStartIndex start s.pool.spacing ≠ start ∨ MAX_TICK < start ∨ start + spanOf s.pool.spacing ≤ MIN_TICK
  · rw [if_pos c1] at h; exact (throw_bind h).elim
  rw [if_neg c1] at h
  by_cases c2 : s.arrays.contains start = true
  · rw [if_pos c2] at h; exact (throw_bind h).elim
  rw [if_neg c2] at h
  refine ⟨(pure_ok h).symm, c2, ?_, ?_, ?_⟩
  · by_cases hh : tickArrayStartIndex start s.pool.spacing = start
    · exact hh
    · exact absurd (Or.inl hh) c1
  · omega
  · omega

theorem setPriceE_ok {pool pool' : Pool} {p : Nat} (h : setPriceE pool p = Except.ok pool') :
    pool.posLiq = 0 ∧ MIN_SQRT_PRICE ≤ p ∧ p ≤ MAX_SQRT_PRICE ∧ ∃ t, get_tick_at_sqrt_price p = some t ∧ pool' = { pool with cur := t, sqrtP := p } := by
  unfold setPriceE at h
  repeat' (first | (exact (throw_ne_ok h).elim) | (split at h))
  all_goals
    obtain ⟨t, h1, h⟩ := bind_ok h
    have e := pure_ok h
    subst e
    exact ⟨by omega, by omega, by omega, t, (tickAtSqrtE_ok h1).2.2, rfl⟩

theorem vault_tail_frame (s1 s' : State) (o : Nat) (delta : Int) (a0 a1 : Nat) (out : Out)
    (h : @Eq (M (State × Out)) (do
      let s2 ← if a0 = 0 then pure s1 else if 0 ≤ delta then toVault s1 o .t0 a0 else fromVault s1 o .t0 a0
      let s3 ← if a1 = 0 then pure s2 else if 0 ≤ delta then toVault s2 o .t1 a1 else fromVault s2 o .t1 a1
      pure (s3, Out.modify a0 a1)) (Except.ok (s', out))) : Frame s1 s' := by
  repeat' split at h
  all_goals
    obtain ⟨s2, h2, h⟩ := bind_ok h
    have f2 : Frame s1 s2 := by
      first
        | exact toVault_frame h2
        | exact fromVault_frame h2
        | (have e := pure_ok h2; subst e; exact Frame.refl _)
    repeat' split at h
    all_goals
      obtain ⟨s3, h3, h⟩ := bind_ok h
      have f3 : Frame s2 s3 := by
        first
          | exact toVault_frame h3
          | exact fromVault_frame h3
          | (have e := pure_ok h3; subst e; exact Frame.refl _)
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, _⟩ := e
      subst e1
      exact f2.trans f3

theorem win_mem {arrays : List Int} {la ua : Int} (c1 : ¬ (!arrays.contains la) = true)
    (c2 : ¬ (!(la == ua) && !arrays.contains ua) = true) :
    ∀ a ∈ (if (la == ua) = true then [la] else [la, ua]), a ∈ arrays := by
  intro a ha
  have h1 : arrays.contains la = true := by simpa using c1
  by_cases hb : (la == ua) = true
  · rw [if_pos hb] at ha
    simp at ha
    subst ha
    exact contains_iff.mp h1
  · rw [if_neg hb] at ha
    have hb' : (la == ua) = false := by simpa using hb
    have h2 : arrays.contains ua = true := by simpa [hb'] using c2
    simp at ha
    rcases ha with rfl | rfl
    · exact contains_iff.mp h1
    · exact contains_iff.mp h2

theorem doModify_ok {s s' : State} {o : Nat} {lo hi : Int} {delta : Int} {b0 b1 : Nat} {la ua : Int} {out : Out}
    (h : doModify s o lo hi delta b0 b1 la ua = Except.ok (s', out)) :
    ∃ (p : Position) (r : ModRes) (win : List Int), s.find (o, lo, hi) = some p ∧ (∀ a ∈ win, a ∈ s.arrays) ∧
      modifyPosition s.pool s.ticks p win delta = Except.ok r ∧
      s'.pool = r.pool ∧ s'.ticks = r.ticks ∧ s'.arrays = s.arrays ∧ s'.positions = replacePos s.positions p r.pos := by
  unfold doModify at h
  obtain ⟨p, h1, h⟩ := bind_ok h
  have hf := orErr_ok h1
  try dsimp only at h
  by_cases c1 : (!s.arrays.contains la) = true
  · rw [if_pos c1] at h; exact (throw_bind h).elim
  rw [if_neg c1] at h
  by_cases c2 : (!(la == ua) && !s.arrays.contains ua) = true
  · rw [if_pos c2] at h; exact (throw_bind h).elim
  rw [if_neg c2] at h
  obtain ⟨r, h2, h⟩ := bind_ok h
  by_cases c3 : r.a0 > U64_MAX ∨ r.a1 > U64_MAX
  · rw [if_pos c3] at h; exact (throw_bind h).elim
  rw [if_neg c3] at h
  by_cases c4 : (!if 0 ≤ delta then decide (r.a0 ≤ b0 ∧ r.a1 ≤ b1) else decide (b0 ≤ r.a0 ∧ b1 ≤ r.a1)) = true
  · rw [if_pos c4] at h; exact (throw_bind h).elim
  rw [if_neg c4] at h
  have fr := vault_tail_frame _ _ _ _ _ _ _ h
  exact ⟨p, r, _, hf, win_mem c1 c2, h2, fr.1, fr.2.1, fr.2.2.2, fr.2.2.1⟩

end RomeDexClmmState.Proof
