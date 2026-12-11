-- The proofs about the state machine, part thirty: every position can exit. One position's exit (a decrease of all its liquidity when it has any, then collect, then close) is not refused in a reachable state whose
-- position liquidity is below 2^127; it leaves a reachable state, with the position gone, the other positions there, and no key that was not there before. The exits of any list of distinct positions follow, in any order.
import RomeDexClmmState.ProofExit2

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-! The keys of the positions. -/

/-- Every position of `qs` has the key of a position of `ps`. -/
def ExSub (ps qs : List Position) : Prop := ∀ q ∈ qs, ∃ r ∈ ps, r.owner = q.owner ∧ r.lo = q.lo ∧ r.hi = q.hi

theorem exSub_refl (ps : List Position) : ExSub ps ps := fun q hq => ⟨q, hq, rfl, rfl, rfl⟩

theorem exSub_trans {a b c : List Position} (h1 : ExSub a b) (h2 : ExSub b c) : ExSub a c := by
  intro q hq
  obtain ⟨r, hr, e1, e2, e3⟩ := h2 q hq
  obtain ⟨t, ht, f1, f2, f3⟩ := h1 r hr
  exact ⟨t, ht, f1.trans e1, f2.trans e2, f3.trans e3⟩

theorem exSub_filter (ps : List Position) (P : Position → Bool) : ExSub ps (ps.filter P) :=
  fun q hq => ⟨q, (List.mem_filter.mp hq).1, rfl, rfl, rfl⟩

theorem exSub_replace {ps : List Position} {p q : Position} (hk : q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi) : ExSub ps (replacePos ps p q) := by
  intro x hx
  unfold replacePos at hx
  rw [List.mem_map] at hx
  obtain ⟨a, ha, hax⟩ := hx
  by_cases hc : a.owner = p.owner ∧ a.lo = p.lo ∧ a.hi = p.hi
  · have e : (if a.owner = p.owner ∧ a.lo = p.lo ∧ a.hi = p.hi then q else a) = x := hax
    rw [if_pos hc] at e
    subst e
    exact ⟨a, ha, hc.1.trans hk.1.symm, hc.2.1.trans hk.2.1.symm, hc.2.2.trans hk.2.2.symm⟩
  · have e : (if a.owner = p.owner ∧ a.lo = p.lo ∧ a.hi = p.hi then q else a) = x := hax
    rw [if_neg hc] at e
    subst e
    exact ⟨a, ha, rfl, rfl, rfl⟩

theorem ex_mem_replacePos {ps : List Position} {p q' q : Position} (hq : q ∈ ps) (hn : ¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi)) :
    q ∈ replacePos ps p q' := by
  unfold replacePos
  rw [List.mem_map]
  have e : (if q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi then q' else q) = q := if_neg hn
  exact ⟨q, hq, e⟩

theorem ex_find_replacePos {ps : List Position} {p q : Position} (hq : q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi)
    (hf : ps.find? (fun r => decide (r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi)) = some p) :
    (replacePos ps p q).find? (fun r => decide (r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi)) = some q := by
  induction ps with
  | nil => simp at hf
  | cons a rest ih =>
    rw [replacePos_cons]
    by_cases ha : a.owner = p.owner ∧ a.lo = p.lo ∧ a.hi = p.hi
    · rw [if_pos ha]
      have hdt : decide (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi) = true := decide_eq_true hq
      simp only [List.find?_cons, hdt]
    · rw [if_neg ha]
      have hdf : decide (a.owner = p.owner ∧ a.lo = p.lo ∧ a.hi = p.hi) = false := decide_eq_false ha
      simp only [List.find?_cons, hdf] at hf ⊢
      exact ih hf

theorem ex_find_none_of {s s' : State} {k : Nat × Int × Int} (h1 : s.find k = none) (hsub : ExSub s.positions s'.positions) : s'.find k = none := by
  cases hh : s'.find k with
  | none => rfl
  | some q =>
    exfalso
    obtain ⟨hq, e1, e2, e3⟩ := ex_find_spec hh
    obtain ⟨r, hr, f1, f2, f3⟩ := hsub q hq
    have h3 := ex_find_isSome (s := s) hr (f1.trans e1) (f2.trans e2) (f3.trans e3)
    rw [h1] at h3
    simp at h3

theorem ex_pres_of_mem {s s' : State} {a : Nat} {b c : Int} (hmem : ∀ q ∈ s.positions, ¬ (q.owner = a ∧ q.lo = b ∧ q.hi = c) → q ∈ s'.positions)
    {k' : Nat × Int × Int} (hk : k' ≠ (a, b, c)) (hs : (s.find k').isSome = true) : (s'.find k').isSome = true := by
  cases hh : s.find k' with
  | none =>
    rw [hh] at hs
    simp at hs
  | some q =>
    obtain ⟨hq, f1, f2, f3⟩ := ex_find_spec hh
    have hn : ¬ (q.owner = a ∧ q.lo = b ∧ q.hi = c) := fun hh2 =>
      hk (Prod.ext (f1.symm.trans hh2.1) (Prod.ext (f2.symm.trans hh2.2.1) (f3.symm.trans hh2.2.2)))
    exact ex_find_isSome (hmem q hq hn) f1 f2 f3

/-! What the three calls leave. -/

theorem ex_collect_facts {s s' : State} {o : Nat} {lo hi : Int} {out : Out} (h : step s (Op.collect o lo hi) = Except.ok (s', out)) :
    ∃ p, s.find (o, lo, hi) = some p ∧ s'.pool = s.pool ∧ s'.positions = replacePos s.positions p { p with owed0 := 0, owed1 := 0 } := by
  unfold step at h
  obtain ⟨u, hd, h⟩ := bind_ok h
  simp only [stepOp] at h
  obtain ⟨p, hf, hpool, _, _, hpos⟩ := doCollect_ok h
  exact ⟨p, hf, hpool, hpos⟩

theorem ex_dec_sub {s s' : State} (hI : Inv s) {o : Nat} {lo hi : Int} {d b0 b1 : Nat} {la ua : Int} {out : Out}
    (h : step s (Op.decrease o lo hi d b0 b1 la ua) = Except.ok (s', out)) : ExSub s.positions s'.positions := by
  unfold step at h
  obtain ⟨u, hd, h⟩ := bind_ok h
  simp only [stepOp] at h
  obtain ⟨p, r, win, hf, hw, hm, hpool, hticks, harr, hpos⟩ := doModify_ok h
  obtain ⟨hp, _, _, _⟩ := ex_find_spec hf
  have hlt := (hI.posOk p hp).1
  obtain ⟨⟨k1, k2, k3, _⟩, _⟩ := modifyPosition_ok hlt hm
  rw [hpos]
  exact exSub_replace ⟨k1, k2, k3⟩

/-- The collect and the close that follow the withdrawal. -/
theorem ex_exit_tail {s1 : State} (h : Reachable s1) {p1 : Position} {o : Nat} {lo hi : Int} (hpk : p1.owner = o ∧ p1.lo = lo ∧ p1.hi = hi)
    (hf : s1.find (o, lo, hi) = some p1) (hl : p1.liq = 0) :
    ∃ (s2 s3 : State) (o2 o3 : Out), step s1 (Op.collect o lo hi) = Except.ok (s2, o2) ∧ step s2 (Op.close o lo hi) = Except.ok (s3, o3) ∧
      Reachable s3 ∧ s3.pool = s1.pool ∧ s3.find (o, lo, hi) = none ∧ ExSub s1.positions s3.positions ∧
      (∀ k', k' ≠ (o, lo, hi) → (s1.find k').isSome = true → (s3.find k').isSome = true) := by
  obtain ⟨rfl, rfl, rfl⟩ := hpk
  obtain ⟨hp1, _, _, _⟩ := ex_find_spec hf
  obtain ⟨s2, hc⟩ := ex_collect_ok h hp1 hf
  have hr2 := reachable_step h hc
  obtain ⟨p, hfp, hpool2, hpos2⟩ := ex_collect_facts hc
  have hpp : p = p1 := by
    rw [hf] at hfp
    exact (Option.some.inj hfp).symm
  have hpos2' : s2.positions = replacePos s1.positions p1 { p1 with owed0 := 0, owed1 := 0 } := by
    rw [hpos2, hpp]
  have hf2 : s2.find (p1.owner, p1.lo, p1.hi) = some { p1 with owed0 := 0, owed1 := 0 } := by
    unfold State.find
    rw [hpos2']
    unfold State.find at hf
    exact ex_find_replacePos ⟨rfl, rfl, rfl⟩ hf
  have hI2 := reachable_inv hr2
  have hcl := ex_close_ok hf2 (by exact hl) rfl rfl hI2
  have hr3 := reachable_step hr2 hcl
  refine ⟨s2, _, Out.collect p1.owed0 p1.owed1, Out.nothing, hc, hcl, hr3, ?_, ?_, ?_, ?_⟩
  · exact hpool2
  · unfold State.find
    rw [List.find?_eq_none]
    intro x hx hx2
    have hx' := (List.mem_filter.mp hx).2
    simp only [decide_eq_true_eq] at hx' hx2
    exact hx' hx2
  · have e1 : ExSub s1.positions s2.positions := by
      rw [hpos2']
      exact exSub_replace ⟨rfl, rfl, rfl⟩
    exact exSub_trans e1 (fun x hx => ⟨x, (List.mem_filter.mp hx).1, rfl, rfl, rfl⟩)
  · intro k' hk hs
    refine ex_pres_of_mem ?_ hk hs
    intro q hq hn
    have hq2 : q ∈ s2.positions := by
      rw [hpos2']
      exact ex_mem_replacePos hq hn
    exact List.mem_filter.mpr ⟨hq2, decide_eq_true hn⟩

/-- The exit of one position. -/
theorem ex_exitOne_ok {s : State} (h : Reachable s) (hcap : s.pool.posLiq < 2 ^ 127) {k : Nat × Int × Int} (hk : (s.find k).isSome = true) :
    ∃ s', exitOne s k = Except.ok s' ∧ Reachable s' ∧ s'.pool.posLiq ≤ s.pool.posLiq ∧ s'.find k = none ∧
      ExSub s.positions s'.positions ∧ (∀ k', k' ≠ k → (s.find k').isSome = true → (s'.find k').isSome = true) := by
  cases hfk : s.find k with
  | none =>
    rw [hfk] at hk
    simp at hk
  | some p =>
    obtain ⟨hp, e1, e2, e3⟩ := ex_find_spec hfk
    have hkp : k = (p.owner, p.lo, p.hi) := Prod.ext e1.symm (Prod.ext e2.symm e3.symm)
    subst hkp
    have hI := reachable_inv h
    by_cases hl : p.liq = 0
    · obtain ⟨s2, s3, o2, o3, hc, hcl, hr3, hpool3, hnone, hsub3, hpres3⟩ := ex_exit_tail h (p1 := p) ⟨rfl, rfl, rfl⟩ hfk hl
      refine ⟨s3, ?_, hr3, by simp [hpool3], hnone, hsub3, hpres3⟩
      have hl' : ¬ (p.liq ≠ 0) := fun hh => hh hl
      unfold exitOne
      refine bind_ok_of (a := p) (by rw [hfk]; try rfl) ?_
      try dsimp only
      rw [if_neg hl']
      refine bind_ok_of (a := s) rfl ?_
      try dsimp only
      refine bind_ok_of (a := (s2, o2)) hc ?_
      try dsimp only
      refine bind_ok_of (a := (s3, o3)) hcl ?_
      try dsimp only
      rfl
    · have hl0 : 0 < p.liq := Nat.pos_of_ne_zero hl
      have hl' : p.liq ≠ 0 := hl
      obtain ⟨s', a0, a1, hs'⟩ := ex_decrease_ok h hcap hp hfk hl0
      have hr' := reachable_step h hs'
      obtain ⟨p', hfp', hlp', hpl', _, _, _, _, _, _, _, _, _, _, _, _, hoth⟩ :=
        modify_conserves s s' h
          (Op.decrease p.owner p.lo p.hi p.liq 0 0 (tickArrayStartIndex p.lo s.pool.spacing) (tickArrayStartIndex p.hi s.pool.spacing)) a0 a1
          p.owner p.lo p.hi p.liq 0 0 (tickArrayStartIndex p.lo s.pool.spacing) (tickArrayStartIndex p.hi s.pool.spacing) false rfl hs' p hfk
      have hld : liqDelta false p.liq = -(p.liq : Int) := by simp [liqDelta]
      rw [hld] at hlp' hpl'
      have hp'0 : p'.liq = 0 := by omega
      have hposle : s'.pool.posLiq ≤ s.pool.posLiq := by omega
      obtain ⟨hp'm, g1, g2, g3⟩ := ex_find_spec hfp'
      obtain ⟨s2, s3, o2, o3, hc, hcl, hr3, hpool3, hnone, hsub3, hpres3⟩ :=
        ex_exit_tail hr' (p1 := p') (o := p.owner) (lo := p.lo) (hi := p.hi) ⟨g1, g2, g3⟩ hfp' hp'0
      have hsubD : ExSub s.positions s'.positions := ex_dec_sub hI hs'
      have hpresD : ∀ k', k' ≠ (p.owner, p.lo, p.hi) → (s.find k').isSome = true → (s'.find k').isSome = true := by
        intro k' hk' hs'
        refine ex_pres_of_mem ?_ hk' hs'
        intro q hq hn
        exact (hoth q hq (fun hkey => hn (by simpa [Position.key] using hkey))).1
      refine ⟨s3, ?_, hr3, ?_, hnone, exSub_trans hsubD hsub3, fun k' hk' hs'' => hpres3 k' hk' (hpresD k' hk' hs'')⟩
      · unfold exitOne
        refine bind_ok_of (a := p) (by rw [hfk]; try rfl) ?_
        try dsimp only
        rw [if_pos hl']
        refine bind_ok_of (a := (s', Out.modify a0 a1)) hs' ?_
        try dsimp only
        refine bind_ok_of (a := s') rfl ?_
        try dsimp only
        refine bind_ok_of (a := (s2, o2)) hc ?_
        try dsimp only
        refine bind_ok_of (a := (s3, o3)) hcl ?_
        try dsimp only
        rfl
      · rw [hpool3]
        exact hposle

/-- The exits of a list of distinct positions, one after another. -/
theorem ex_exitAll {order : List (Nat × Int × Int)} : ∀ (s : State), Reachable s → s.pool.posLiq < 2 ^ 127 → order.Nodup →
    (∀ k ∈ order, (s.find k).isSome = true) →
    ∃ s', exitAll s order = Except.ok s' ∧ (∀ k ∈ order, s'.find k = none) ∧ ExSub s.positions s'.positions := by
  induction order with
  | nil =>
    intro s h hc hn hin
    exact ⟨s, rfl, fun k hk => absurd hk (by simp), exSub_refl _⟩
  | cons k ks ih =>
    intro s h hc hn hin
    obtain ⟨s1, he, hr1, hc1, hfk, hsub1, hpres⟩ := ex_exitOne_ok h hc (hin k List.mem_cons_self)
    have hn' := List.nodup_cons.mp hn
    have hin' : ∀ k' ∈ ks, (s1.find k').isSome = true := fun k' hk' =>
      hpres k' (fun e => hn'.1 (by rw [← e]; exact hk')) (hin k' (List.mem_cons_of_mem _ hk'))
    obtain ⟨s', hex, hnone, hsub2⟩ := ih s1 hr1 (Nat.lt_of_le_of_lt hc1 hc) hn'.2 hin'
    refine ⟨s', ?_, ?_, exSub_trans hsub1 hsub2⟩
    · have e : exitAll s (k :: ks) = (exitOne s k >>= fun s'' => exitAll s'' ks) := rfl
      rw [e]
      exact bind_ok_of he hex
    · intro k0 hk0
      rcases List.mem_cons.mp hk0 with e0 | hm
      · rw [e0]
        exact ex_find_none_of hfk hsub2
      · exact hnone k0 hm

theorem everyone_can_exit (s : State) (h : Reachable s) (hcap : s.pool.posLiq < 2 ^ 127)
    (order : List (Nat × Int × Int)) (hnd : order.Nodup) (hin : ∀ k ∈ order, (s.find k).isSome) :
    ∃ s', exitAll s order = Except.ok s' ∧ ∀ k ∈ order, s'.find k = none := by
  obtain ⟨s', h1, h2, _⟩ := ex_exitAll s h hcap hnd hin
  exact ⟨s', h1, h2⟩

end RomeDexClmmState.Proof
