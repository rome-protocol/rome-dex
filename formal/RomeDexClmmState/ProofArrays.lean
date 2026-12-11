-- The proofs about the state machine, part thirteen: the two clauses of the invariant about the tick arrays that the first proofs did not need. Every array that exists starts at a multiple of
-- the span and overlaps the band, and a tick outside every array that exists is the default tick. Both are kept by every call: an array is created only at such a start, and a tick is
-- written only through an array that exists.
import RomeDexClmmState.ProofWin

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

def Inv1 (s : State) : Prop :=
  (∀ a ∈ s.arrays, tickArrayStartIndex a s.pool.spacing = a ∧ a ≤ MAX_TICK ∧ MIN_TICK < a + spanOf s.pool.spacing) ∧
  (∀ t : Int, tickArrayStartIndex t s.pool.spacing ∉ s.arrays → s.ticks t = ({} : Tick))

theorem Inv1.congr {s s' : State} (hp : s'.pool.spacing = s.pool.spacing) (ht : s'.ticks = s.ticks) (ha : s'.arrays = s.arrays) (h : Inv1 s) :
    Inv1 s' := by
  unfold Inv1 at *
  rw [hp, ht, ha]
  exact h

theorem inv1_init {w : World} {p : Nat} {s : State} (h : initPool w p = Except.ok s) : Inv1 s := by
  unfold initPool at h
  obtain ⟨_, _, h⟩ := bind_ok h
  obtain ⟨cur, _, h⟩ := bind_ok h
  have e := pure_ok h
  subst e
  unfold Inv1
  exact ⟨fun a ha => absurd ha (by simp), fun t _ => rfl⟩

theorem inv1_initTickArray {s s' : State} (h : Inv1 s) {start : Int} (hd : doInitTickArray s start = Except.ok s') : Inv1 s' := by
  obtain ⟨e, hn, hal, hmax, hmin⟩ := doInitTickArray_ok hd
  subst e
  unfold Inv1 at *
  obtain ⟨a1, a2⟩ := h
  refine ⟨?_, ?_⟩
  · intro a ha
    rcases List.mem_append.mp ha with ha | ha
    · exact a1 a ha
    · have : a = start := List.mem_singleton.mp ha
      subst this
      exact ⟨hal, hmax, hmin⟩
  · intro t ht
    apply a2 t
    intro hm
    exact ht (List.mem_append_left _ hm)

theorem clearTick_frame {pool : Pool} {win : List Int} {tk tk' : Int → Tick} {tick : Int} {fl : Bool} {t : Tick}
    (h : clearTick pool win tk tick fl t = Except.ok tk') : ∀ x, x ≠ tick → tk' x = tk x := by
  unfold clearTick at h
  split at h
  · obtain ⟨_, _, h⟩ := bind_ok h
    have e := writeTick_ok h
    subst e
    intro x hx
    simp [hx]
  · have e := pure_ok h
    subst e
    intro x _
    rfl

/-- A returned `modify_position` changes only the two ticks of the position. -/
theorem modifyPosition_frame {pool : Pool} {ticks : Int → Tick} {p : Position} {win : List Int} {delta : Int} {r : ModRes}
    (h : modifyPosition pool ticks p win delta = Except.ok r) : ∀ x, x ≠ p.lo → x ≠ p.hi → r.ticks x = ticks x := by
  unfold modifyPosition at h
  obtain ⟨nl, h1, h⟩ := bind_ok h
  obtain ⟨⟨ticks1, lower, fl1⟩, h2, h⟩ := bind_ok h
  try dsimp only at h
  obtain ⟨⟨ticks2, upper, fl2⟩, h3, h⟩ := bind_ok h
  try dsimp only at h
  generalize feeGrowthInsideFromTicks lower upper p.lo p.hi pool.cur pool.fg0 pool.fg1 = F at h
  rcases F with ⟨in0, in1⟩
  try dsimp only at h
  obtain ⟨p1, h4, h⟩ := bind_ok h
  try dsimp only at h
  obtain ⟨pl, h5, h⟩ := bind_ok h
  split at h
  all_goals
    obtain ⟨lq, h6, h⟩ := bind_ok h
    obtain ⟨ticks3, h7, h⟩ := bind_ok h
    obtain ⟨ticks4, h8, h⟩ := bind_ok h
    obtain ⟨pool2, h9, h⟩ := bind_ok h
    obtain ⟨pool3, h10, h⟩ := bind_ok h
    obtain ⟨⟨a0, a1⟩, h11, h⟩ := bind_ok h
    have e := pure_ok h
    subst e
    obtain ⟨_, _, e1⟩ := updTick_ok h2
    obtain ⟨_, _, e2⟩ := updTick_ok h3
    intro x hxl hxu
    have c3 := clearTick_frame h7 x hxl
    have c4 := clearTick_frame h8 x hxu
    show ticks4 x = ticks x
    rw [c4, c3, e2, e1]
    simp [hxl, hxu]

theorem step_inv1 {s s' : State} (hI : Inv s) (h1 : Inv1 s) {op : Op} {o : Out} (h : step s op = Except.ok (s', o)) : Inv1 s' := by
  unfold step at h
  obtain ⟨u, hd, h⟩ := bind_ok h
  cases op with
  | initPool p =>
    simp only [stepOp] at h
    obtain ⟨_, _, h⟩ := bind_ok h
    exact (throw_ne_ok h).elim
  | initTickArray st =>
    simp only [stepOp] at h
    obtain ⟨s1, h1', h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    exact inv1_initTickArray h1 h1'
  | openPos ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨s1, h1', h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    obtain ⟨e2, _⟩ := doOpen_ok h1'
    subst e2
    exact Inv1.congr (s := s) rfl rfl rfl h1
  | increase ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    obtain ⟨p, r, win, hf, hwin, hm, hpool, hticks, harr, hpos⟩ := doModify_ok h
    have hpm : p ∈ s.positions := List.mem_of_find?_eq_some hf
    obtain ⟨p1, _⟩ := hI.posOk p hpm
    obtain ⟨⟨_, _, _, _, _⟩, ⟨q1, _, _, _, _, _⟩, _, _, _, _, hwl, hwu, _⟩ := modifyPosition_ok p1 hm
    have hfr := modifyPosition_frame hm
    unfold Inv1 at *
    obtain ⟨a1, a2⟩ := h1
    rw [hpool, hticks, harr]
    rw [q1]
    refine ⟨a1, fun t ht => ?_⟩
    have hlo : tickArrayStartIndex t s.pool.spacing ≠ tickArrayStartIndex p.lo s.pool.spacing := fun e => ht (by rw [e]; exact hwin _ hwl)
    have hhi : tickArrayStartIndex t s.pool.spacing ≠ tickArrayStartIndex p.hi s.pool.spacing := fun e => ht (by rw [e]; exact hwin _ hwu)
    have htl : t ≠ p.lo := fun e => hlo (by rw [e])
    have hth : t ≠ p.hi := fun e => hhi (by rw [e])
    rw [hfr t htl hth]
    exact a2 t ht
  | decrease ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    obtain ⟨p, r, win, hf, hwin, hm, hpool, hticks, harr, hpos⟩ := doModify_ok h
    have hpm : p ∈ s.positions := List.mem_of_find?_eq_some hf
    obtain ⟨p1, _⟩ := hI.posOk p hpm
    obtain ⟨⟨_, _, _, _, _⟩, ⟨q1, _, _, _, _, _⟩, _, _, _, _, hwl, hwu, _⟩ := modifyPosition_ok p1 hm
    have hfr := modifyPosition_frame hm
    unfold Inv1 at *
    obtain ⟨a1, a2⟩ := h1
    rw [hpool, hticks, harr]
    rw [q1]
    refine ⟨a1, fun t ht => ?_⟩
    have hlo : tickArrayStartIndex t s.pool.spacing ≠ tickArrayStartIndex p.lo s.pool.spacing := fun e => ht (by rw [e]; exact hwin _ hwl)
    have hhi : tickArrayStartIndex t s.pool.spacing ≠ tickArrayStartIndex p.hi s.pool.spacing := fun e => ht (by rw [e]; exact hwin _ hwu)
    have htl : t ≠ p.lo := fun e => hlo (by rw [e])
    have hth : t ≠ p.hi := fun e => hhi (by rw [e])
    rw [hfr t htl hth]
    exact a2 t ht
  | collect ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨p, hf, hpool, hticks, harr, hpos⟩ := doCollect_ok h
    exact Inv1.congr (s := s) (by rw [hpool]) hticks harr h1
  | close ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨p, hf, hp0, e⟩ := doClose_ok h
    subst e
    exact Inv1.congr (s := s) rfl rfl rfl h1
  | setPrice p =>
    simp only [stepOp] at h
    obtain ⟨pool', h1', h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    obtain ⟨_, _, _, t, _, e2⟩ := setPriceE_ok h1'
    exact Inv1.congr (s := s) (by simp [e2]) rfl rfl h1
  | donate ow x a =>
    simp only [stepOp] at h
    obtain ⟨s1, h1', h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    exact Inv1.congr (s := s) (by rw [(toVault_frame h1').1]) (toVault_frame h1').2.1 (toVault_frame h1').2.2.2 h1
  | swap ow z a m l arrs =>
    simp only [stepOp] at h
    obtain ⟨r, hr, _, _, hex, _, hpool, hticks, hpos, harr, _, _, _⟩ := doSwap_ok h
    have hfr := swapEngine_frame hr
    unfold Inv1 at *
    obtain ⟨a1, a2⟩ := h1
    rw [hpool, hticks, harr]
    refine ⟨a1, fun t ht => ?_⟩
    rcases hfr t with e | e
    · rw [e]; exact a2 t ht
    · exact absurd (hex _ e) ht

theorem run_inv1 {s s' : State} {ops : List Op} {outs : List Out} (hr : Run s ops s' outs) (hI : Inv s) (h1 : Inv1 s) : Inv1 s' := by
  induction hr with
  | nil => exact h1
  | ok hr' hs ih =>
    first
      | exact step_inv1 (run_inv hr' hI) ih hs
      | exact step_inv1 (run_inv hr' hI) (ih hI h1) hs
  | err _ _ ih => exact ih

theorem reachable_inv1 {s : State} (h : Reachable s) : Inv1 s := by
  obtain ⟨w, p, s0, ops, outs, _, hinit, hrun⟩ := h
  exact run_inv1 hrun (inv_init hinit) (inv1_init hinit)

end RomeDexClmmState.Proof
