-- The proofs about the state machine, part nineteen: what a liquidity change does to the fee bookkeeping. The position's fees are checkpointed from the ticks as the update left them and before a tick that
-- emptied is cleared; the position owes what it owed plus what it accrued, and has nothing pending after; no other funded position's growth inside its range changes.
import RomeDexClmmState.ProofFeeLoop

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-! Ticks. -/

theorem tick_update_out {t t' : Tick} {fl : Bool} {delta : Int} {isUpper : Bool} {idx cur : Int} {g0 g1 : Nat}
    (h : t.update delta isUpper idx cur g0 g1 = Except.ok (t', fl)) :
    ((t.gross = 0 ∧ idx ≤ cur) → t'.out0 = g0 ∧ t'.out1 = g1) ∧ (¬ (t.gross = 0 ∧ idx ≤ cur) → t'.out0 = t.out0 ∧ t'.out1 = t.out1) := by
  unfold Tick.update at h
  obtain ⟨gA, h1, h⟩ := bind_ok h
  dsimp only at h
  by_cases hc : t.gross = 0 ∧ idx ≤ cur
  · rw [if_pos hc] at h
    repeat' (first | (exact (throw_bind h).elim) | (split at h))
    all_goals
      have h2 := pure_ok h
      simp only [Prod.mk.injEq] at h2
      obtain ⟨e1, e2⟩ := h2
      subst e1
      exact ⟨fun _ => ⟨rfl, rfl⟩, fun hn => absurd hc hn⟩
  · rw [if_neg hc] at h
    repeat' (first | (exact (throw_bind h).elim) | (split at h))
    all_goals
      have h2 := pure_ok h
      simp only [Prod.mk.injEq] at h2
      obtain ⟨e1, e2⟩ := h2
      subst e1
      exact ⟨fun hp => absurd hp hc, fun _ => ⟨rfl, rfl⟩⟩

theorem tick_update_lt {t t' : Tick} {fl : Bool} {delta : Int} {isUpper : Bool} {idx cur : Int} {g0 g1 : Nat}
    (h : t.update delta isUpper idx cur g0 g1 = Except.ok (t', fl)) (hg0 : g0 < 2 ^ 128) (hg1 : g1 < 2 ^ 128)
    (ht0 : t.out0 < 2 ^ 128) (ht1 : t.out1 < 2 ^ 128) : t'.out0 < 2 ^ 128 ∧ t'.out1 < 2 ^ 128 := by
  obtain ⟨a, b⟩ := tick_update_out h
  by_cases hc : t.gross = 0 ∧ idx ≤ cur
  · obtain ⟨c0, c1⟩ := a hc
    rw [c0, c1]
    exact ⟨hg0, hg1⟩
  · obtain ⟨c0, c1⟩ := b hc
    rw [c0, c1]
    exact ⟨ht0, ht1⟩

theorem clearTick_full {pool : Pool} {win : List Int} {tk tk' : Int → Tick} {tick : Int} {fl : Bool} {t : Tick}
    (htk : tk tick = t) (h : clearTick pool win tk tick fl t = Except.ok tk') :
    (∀ x, x ≠ tick → tk' x = tk x) ∧ (tk' tick = t ∨ (tk' tick = t.clear ∧ t.gross = 0)) := by
  unfold clearTick at h
  split at h
  · rename_i hc
    obtain ⟨_, _, h⟩ := bind_ok h
    have e := writeTick_ok h
    subst e
    refine ⟨fun x hx => by simp [hx], Or.inr ⟨by simp, ?_⟩⟩
    rw [Bool.and_eq_true] at hc
    have hc2 := hc.2
    unfold Tick.isInitialized at hc2
    simpa using hc2
  · have e := pure_ok h
    subst e
    exact ⟨fun x _ => rfl, Or.inl htk⟩

theorem clear_gross (t : Tick) : t.clear.gross = t.gross := rfl

theorem clear_out (t : Tick) (y : Tok) : outTok t.clear y = 0 := by cases y <;> rfl

/-! Positions. -/

theorem updateFees_fee {p p1 : Position} {in0 in1 : Nat} (hl : p.liq ≤ U128_MAX) (h : p.updateFees in0 in1 = Except.ok p1) :
    p1.owed0 = p.owed0 + p.liq * wrapping_sub in0 p.last0 / 2 ^ 64 ∧ p1.owed1 = p.owed1 + p.liq * wrapping_sub in1 p.last1 / 2 ^ 64 ∧
    p1.last0 = in0 ∧ p1.last1 = in1 := by
  have key : ∀ (now last o : Nat), fees_owed p.liq now last = some o → o = p.liq * wrapping_sub now last / 2 ^ 64 := by
    intro now last o hh
    rw [RomeDexClmm.Proof.fees_owed_eq hl] at hh
    split at hh
    · exact (Option.some.inj hh).symm
    · exact nomatch hh
  unfold Position.updateFees at h
  obtain ⟨o0, h1, h⟩ := bind_ok h
  obtain ⟨o1, h2, h⟩ := bind_ok h
  dsimp only at h
  have k0 := key in0 p.last0 o0 (orErr_ok h1)
  have k1 := key in1 p.last1 o1 (orErr_ok h2)
  repeat' (first | (exact (throw_bind h).elim) | (split at h))
  all_goals
    have e := pure_ok h
    subst e
    refine ⟨?_, ?_, rfl, rfl⟩
    · show p.owed0 + o0 = _
      rw [k0]
    · show p.owed1 + o1 = _
      rw [k1]

/-- The fee side of a returned `modify_position`. -/
theorem modifyPosition_fee {pool : Pool} {ticks : Int → Tick} {p : Position} {win : List Int} {delta : Int} {r : ModRes}
    (hlt : p.lo < p.hi) (hl : p.liq ≤ U128_MAX) (h : modifyPosition pool ticks p win delta = Except.ok r) :
    ∃ (lower upper : Tick) (fl1 fl2 : Bool),
      (ticks p.lo).update delta false p.lo pool.cur pool.fg0 pool.fg1 = Except.ok (lower, fl1) ∧
      (ticks p.hi).update delta true p.hi pool.cur pool.fg0 pool.fg1 = Except.ok (upper, fl2) ∧
      (∀ x, x ≠ p.lo → x ≠ p.hi → r.ticks x = ticks x) ∧
      (r.ticks p.lo = lower ∨ (r.ticks p.lo = lower.clear ∧ lower.gross = 0)) ∧
      (r.ticks p.hi = upper ∨ (r.ticks p.hi = upper.clear ∧ upper.gross = 0)) ∧
      r.pos.owed0 = p.owed0 + p.liq * wrapping_sub (fee_growth_inside p.lo p.hi pool.cur pool.fg0 lower.out0 upper.out0) p.last0 / 2 ^ 64 ∧
      r.pos.owed1 = p.owed1 + p.liq * wrapping_sub (fee_growth_inside p.lo p.hi pool.cur pool.fg1 lower.out1 upper.out1) p.last1 / 2 ^ 64 ∧
      r.pos.last0 = fee_growth_inside p.lo p.hi pool.cur pool.fg0 lower.out0 upper.out0 ∧
      r.pos.last1 = fee_growth_inside p.lo p.hi pool.cur pool.fg1 lower.out1 upper.out1 ∧
      amountsForLiquidity pool.sqrtP pool.cur p.lo p.hi delta.natAbs (decide (0 ≤ delta)) = Except.ok (r.a0, r.a1) := by
  unfold modifyPosition at h
  obtain ⟨nl, h1, h⟩ := bind_ok h
  obtain ⟨⟨ticks1, lower, fl1⟩, h2, h⟩ := bind_ok h
  try dsimp only at h
  obtain ⟨⟨ticks2, upper, fl2⟩, h3, h⟩ := bind_ok h
  try dsimp only at h
  generalize hF : feeGrowthInsideFromTicks lower upper p.lo p.hi pool.cur pool.fg0 pool.fg1 = F at h
  rcases F with ⟨in0, in1⟩
  have hi : fee_growth_inside p.lo p.hi pool.cur pool.fg0 lower.out0 upper.out0 = in0 ∧
      fee_growth_inside p.lo p.hi pool.cur pool.fg1 lower.out1 upper.out1 = in1 := by
    unfold feeGrowthInsideFromTicks at hF
    simp only [Prod.mk.injEq] at hF
    exact hF
  try dsimp only at h
  obtain ⟨p1, h4, h⟩ := bind_ok h
  obtain ⟨hp1a, hp1b, hp1c, hp1d⟩ := updateFees_fee hl h4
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
    obtain ⟨hwl, hul, e1⟩ := updTick_ok h2
    obtain ⟨hwu, huu, e2⟩ := updTick_ok h3
    have hne : p.hi ≠ p.lo := by omega
    have hne' : p.lo ≠ p.hi := by omega
    have t1u : ticks1 p.hi = ticks p.hi := by rw [e1]; simp [hne]
    rw [t1u] at huu
    have t2l : ticks2 p.lo = lower := by rw [e2]; simp [hne', e1]
    have t2u : ticks2 p.hi = upper := by rw [e2]; simp
    obtain ⟨c3a, k3⟩ := clearTick_full t2l h7
    have t3u : ticks3 p.hi = upper := by rw [c3a p.hi hne, t2u]
    obtain ⟨c4a, k4⟩ := clearTick_full t3u h8
    have t4l : ticks4 p.lo = ticks3 p.lo := c4a p.lo hne'
    refine ⟨lower, upper, fl1, fl2, hul, huu, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
    · intro x hx1 hx2
      show ticks4 x = ticks x
      rw [c4a _ hx2, c3a _ hx1, e2]
      simp [hx2, hx1, e1]
    · show ticks4 p.lo = lower ∨ (ticks4 p.lo = lower.clear ∧ lower.gross = 0)
      rw [t4l]
      exact k3
    · show ticks4 p.hi = upper ∨ (ticks4 p.hi = upper.clear ∧ upper.gross = 0)
      exact k4
    · show p1.owed0 = _
      rw [hi.1]
      exact hp1a
    · show p1.owed1 = _
      rw [hi.2]
      exact hp1b
    · show p1.last0 = _
      rw [hi.1]
      exact hp1c
    · show p1.last1 = _
      rw [hi.2]
      exact hp1d
    · exact h11

/-- Whatever a liquidity change did to the tick `x`, if the tick held liquidity before and after, its outside values are what they were. -/
theorem modify_out_keep {pool : Pool} {ticks : Int → Tick} {p : Position} {win : List Int} {delta : Int} {r : ModRes}
    (hlt : p.lo < p.hi) (hl : p.liq ≤ U128_MAX) (h : modifyPosition pool ticks p win delta = Except.ok r) {x : Int}
    (hg : 0 < (ticks x).gross) (hg' : 0 < (r.ticks x).gross) : (r.ticks x).out0 = (ticks x).out0 ∧ (r.ticks x).out1 = (ticks x).out1 := by
  obtain ⟨lower, upper, fl1, fl2, hul, huu, hrest, hlo, hhi, _⟩ := modifyPosition_fee hlt hl h
  by_cases hx1 : x = p.lo
  · subst hx1
    rcases hlo with e | ⟨e, hz⟩
    · rw [e]
      obtain ⟨_, b⟩ := tick_update_out hul
      exact b (fun hc => absurd hc.1 (by omega))
    · rw [e] at hg'
      exact absurd (by rw [clear_gross, hz] at hg'; exact hg') (by omega)
  · by_cases hx2 : x = p.hi
    · subst hx2
      rcases hhi with e | ⟨e, hz⟩
      · rw [e]
        obtain ⟨_, b⟩ := tick_update_out huu
        exact b (fun hc => absurd hc.1 (by omega))
      · rw [e] at hg'
        exact absurd (by rw [clear_gross, hz] at hg'; exact hg') (by omega)
    · rw [hrest x hx1 hx2]
      exact ⟨rfl, rfl⟩

/-- Every outside value is still a residue after a liquidity change. -/
theorem modify_out_lt {pool : Pool} {ticks : Int → Tick} {p : Position} {win : List Int} {delta : Int} {r : ModRes}
    (hlt : p.lo < p.hi) (hl : p.liq ≤ U128_MAX) (h : modifyPosition pool ticks p win delta = Except.ok r)
    (hf0 : pool.fg0 < 2 ^ 128) (hf1 : pool.fg1 < 2 ^ 128) (ho : ∀ t y, outTok (ticks t) y < 2 ^ 128) :
    ∀ t y, outTok (r.ticks t) y < 2 ^ 128 := by
  obtain ⟨lower, upper, fl1, fl2, hul, huu, hrest, hlo, hhi, _⟩ := modifyPosition_fee hlt hl h
  intro t y
  have hL := tick_update_lt hul hf0 hf1 (ho p.lo Tok.t0) (ho p.lo Tok.t1)
  have hU := tick_update_lt huu hf0 hf1 (ho p.hi Tok.t0) (ho p.hi Tok.t1)
  by_cases hx1 : t = p.lo
  · subst hx1
    rcases hlo with e | ⟨e, _⟩
    · rw [e]; cases y
      · exact hL.1
      · exact hL.2
    · rw [e, clear_out]; decide
  · by_cases hx2 : t = p.hi
    · subst hx2
      rcases hhi with e | ⟨e, _⟩
      · rw [e]; cases y
        · exact hU.1
        · exact hU.2
      · rw [e, clear_out]; decide
    · rw [hrest t hx1 hx2]
      exact ho t y

/-! The handler. -/

theorem leg_vault {s1 s2 : State} {o : Nat} {delta : Int} {x : Tok} {a : Nat}
    (h : (if a = 0 then pure s1 else if 0 ≤ delta then toVault s1 o x a else fromVault s1 o x a : M State) = Except.ok s2) :
    (0 ≤ delta → s2.vault x = s1.vault x + a) ∧ (¬ 0 ≤ delta → s2.vault x + a = s1.vault x) ∧ ∀ y, y ≠ x → s2.vault y = s1.vault y := by
  by_cases ha : a = 0
  · rw [if_pos ha] at h
    have e := pure_ok h
    subst e
    exact ⟨fun _ => by omega, fun _ => by omega, fun y _ => rfl⟩
  · rw [if_neg ha] at h
    by_cases hd : 0 ≤ delta
    · rw [if_pos hd] at h
      obtain ⟨v1, v2⟩ := toVault_vault h
      exact ⟨fun _ => v1, fun hn => absurd hd hn, v2⟩
    · rw [if_neg hd] at h
      obtain ⟨v1, v2⟩ := fromVault_vault h
      exact ⟨fun hh => absurd hh hd, fun _ => v1, v2⟩

theorem legfacts_to {s1 s2 : State} {o : Nat} {delta : Int} {x : Tok} {a : Nat} (h : toVault s1 o x a = Except.ok s2) (hd : 0 ≤ delta) :
    (0 ≤ delta → s2.vault x = s1.vault x + a) ∧ (¬ 0 ≤ delta → s2.vault x + a = s1.vault x) ∧ ∀ y, y ≠ x → s2.vault y = s1.vault y := by
  obtain ⟨v1, v2⟩ := toVault_vault h
  exact ⟨fun _ => v1, fun hn => absurd hd hn, v2⟩

theorem legfacts_from {s1 s2 : State} {o : Nat} {delta : Int} {x : Tok} {a : Nat} (h : fromVault s1 o x a = Except.ok s2) (hd : ¬ 0 ≤ delta) :
    (0 ≤ delta → s2.vault x = s1.vault x + a) ∧ (¬ 0 ≤ delta → s2.vault x + a = s1.vault x) ∧ ∀ y, y ≠ x → s2.vault y = s1.vault y := by
  obtain ⟨v1, v2⟩ := fromVault_vault h
  exact ⟨fun hh => absurd hh hd, fun _ => v1, v2⟩

theorem legfacts_pure {s1 s2 : State} {delta : Int} {x : Tok} {a : Nat} (h : (pure s1 : M State) = Except.ok s2) (ha : a = 0) :
    (0 ≤ delta → s2.vault x = s1.vault x + a) ∧ (¬ 0 ≤ delta → s2.vault x + a = s1.vault x) ∧ ∀ y, y ≠ x → s2.vault y = s1.vault y := by
  have e := pure_ok h
  subst e
  exact ⟨fun _ => by omega, fun _ => by omega, fun y _ => rfl⟩

theorem vault_tail_amounts (s1 s' : State) (o : Nat) (delta : Int) (a0 a1 : Nat) (out : Out)
    (h : @Eq (M (State × Out)) (do
      let s2 ← if a0 = 0 then pure s1 else if 0 ≤ delta then toVault s1 o .t0 a0 else fromVault s1 o .t0 a0
      let s3 ← if a1 = 0 then pure s2 else if 0 ≤ delta then toVault s2 o .t1 a1 else fromVault s2 o .t1 a1
      pure (s3, Out.modify a0 a1)) (Except.ok (s', out))) :
    out = Out.modify a0 a1 ∧
    (0 ≤ delta → s'.vault0 = s1.vault0 + a0 ∧ s'.vault1 = s1.vault1 + a1) ∧
    (¬ 0 ≤ delta → s'.vault0 + a0 = s1.vault0 ∧ s'.vault1 + a1 = s1.vault1) := by
  repeat' split at h
  all_goals
    obtain ⟨s2, h2, h⟩ := bind_ok h
    have f2 : (0 ≤ delta → s2.vault Tok.t0 = s1.vault Tok.t0 + a0) ∧ (¬ 0 ≤ delta → s2.vault Tok.t0 + a0 = s1.vault Tok.t0) ∧
        ∀ y, y ≠ Tok.t0 → s2.vault y = s1.vault y := by
      first
        | exact legfacts_to h2 ‹0 ≤ delta›
        | exact legfacts_from h2 ‹¬ 0 ≤ delta›
        | exact legfacts_pure h2 ‹a0 = 0›
    repeat' split at h
    all_goals
      obtain ⟨s3, h3, h⟩ := bind_ok h
      have f3 : (0 ≤ delta → s3.vault Tok.t1 = s2.vault Tok.t1 + a1) ∧ (¬ 0 ≤ delta → s3.vault Tok.t1 + a1 = s2.vault Tok.t1) ∧
          ∀ y, y ≠ Tok.t1 → s3.vault y = s2.vault y := by
        first
          | exact legfacts_to h3 ‹0 ≤ delta›
          | exact legfacts_from h3 ‹¬ 0 ≤ delta›
          | exact legfacts_pure h3 ‹a1 = 0›
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      obtain ⟨l1a, l1b, l1c⟩ := f2
      obtain ⟨l2a, l2b, l2c⟩ := f3
      have c0 := l2c Tok.t0 (by decide)
      have c1 := l1c Tok.t1 (by decide)
      refine ⟨e2.symm, fun hd => ⟨?_, ?_⟩, fun hd => ⟨?_, ?_⟩⟩
      · show s3.vault Tok.t0 = s1.vault Tok.t0 + a0
        rw [c0, l1a hd]
      · show s3.vault Tok.t1 = s1.vault Tok.t1 + a1
        rw [l2a hd, c1]
      · show s3.vault Tok.t0 + a0 = s1.vault Tok.t0
        rw [c0]
        exact l1b hd
      · show s3.vault Tok.t1 + a1 = s1.vault Tok.t1
        have := l2b hd
        rw [c1] at this
        exact this

theorem doModify_ok2 {s s' : State} {o : Nat} {lo hi : Int} {delta : Int} {b0 b1 : Nat} {la ua : Int} {out : Out}
    (h : doModify s o lo hi delta b0 b1 la ua = Except.ok (s', out)) :
    ∃ (p : Position) (r : ModRes) (win : List Int), s.find (o, lo, hi) = some p ∧ (∀ a ∈ win, a ∈ s.arrays) ∧
      modifyPosition s.pool s.ticks p win delta = Except.ok r ∧
      s'.pool = r.pool ∧ s'.ticks = r.ticks ∧ s'.arrays = s.arrays ∧ s'.positions = replacePos s.positions p r.pos ∧
      out = Out.modify r.a0 r.a1 ∧
      (0 ≤ delta → s'.vault0 = s.vault0 + r.a0 ∧ s'.vault1 = s.vault1 + r.a1) ∧
      (¬ 0 ≤ delta → s'.vault0 + r.a0 = s.vault0 ∧ s'.vault1 + r.a1 = s.vault1) := by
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
  have am := vault_tail_amounts _ _ _ _ _ _ _ h
  exact ⟨p, r, _, hf, win_mem c1 c2, h2, fr.1, fr.2.1, fr.2.2.2, fr.2.2.1, am.1, am.2.1, am.2.2⟩

theorem find_some_of {s : State} {k : Nat × Int × Int} {p : Position} (h : s.find k = some p) :
    p ∈ s.positions ∧ p.owner = k.1 ∧ p.lo = k.2.1 ∧ p.hi = k.2.2 := by
  unfold State.find at h
  refine ⟨List.mem_of_find?_eq_some h, ?_⟩
  have := List.find?_some h
  simpa using this

theorem find_replace {ps : List Position} {p q : Position} (hnd : ps.Pairwise (fun a b => ¬ SameKey a b)) (hp : p ∈ ps)
    (hk : q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi) :
    (replacePos ps p q).find? (fun r => decide (r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi)) = some q := by
  induction ps with
  | nil => exact absurd hp (by simp)
  | cons a rest ih =>
    rw [List.pairwise_cons] at hnd
    rw [replacePos_cons]
    by_cases hc : a.owner = p.owner ∧ a.lo = p.lo ∧ a.hi = p.hi
    · rw [if_pos hc]
      simp [List.find?_cons, hk.1, hk.2.1, hk.2.2]
    · rw [if_neg hc]
      have hp' : p ∈ rest := by
        rcases List.mem_cons.mp hp with h | h
        · subst h
          exact absurd ⟨rfl, rfl, rfl⟩ hc
        · exact h
      simp only [List.find?_cons, hc, decide_false]
      exact ih hnd.2 hp'

theorem mem_replace_cases {ps : List Position} {p q x : Position} (h : x ∈ replacePos ps p q) : x = q ∨ x ∈ ps := by
  unfold replacePos at h
  obtain ⟨a, ha, haq⟩ := List.mem_map.mp h
  by_cases hc : a.owner = p.owner ∧ a.lo = p.lo ∧ a.hi = p.hi
  · rw [if_pos hc] at haq
    exact Or.inl haq.symm
  · rw [if_neg hc] at haq
    subst haq
    exact Or.inr ha

theorem mem_replace_other {ps : List Position} {p q a : Position} (ha : a ∈ ps) (hne : ¬ (a.owner = p.owner ∧ a.lo = p.lo ∧ a.hi = p.hi)) :
    a ∈ replacePos ps p q := by
  unfold replacePos
  exact List.mem_map.mpr ⟨a, ha, by rw [if_neg hne]⟩

theorem owed_mul_le (O X : Nat) : (O + X / 2 ^ 64) * 2 ^ 64 + 0 ≤ O * 2 ^ 64 + X := by
  rw [Nat.add_mul, Nat.add_zero]
  exact Nat.add_le_add_left (Nat.div_mul_le_self X (2 ^ 64)) _

/-! The bundle: everything a returned liquidity change says. -/

theorem modify_core {s s' : State} (hI : Inv s) (hI' : Inv s') (hF : InvF s) {o : Nat} {lo hi : Int} {delta : Int} {b0 b1 : Nat} {la ua : Int} {out : Out}
    (hd : doModify s o lo hi delta b0 b1 la ua = Except.ok (s', out)) :
    InvF s' ∧ ∃ (p p' : Position) (a0 a1 : Nat), s.find (o, lo, hi) = some p ∧ s'.find (o, lo, hi) = some p' ∧ out = Out.modify a0 a1 ∧
      (p'.liq : Int) = p.liq + delta ∧ (s'.pool.posLiq : Int) = s.pool.posLiq + delta ∧
      (s'.pool.liq : Int) = s.pool.liq + (if p.lo ≤ s.pool.cur ∧ s.pool.cur < p.hi then delta else 0) ∧
      s'.pool.cur = s.pool.cur ∧ s'.pool.sqrtP = s.pool.sqrtP ∧ s'.pool.fg0 = s.pool.fg0 ∧ s'.pool.fg1 = s.pool.fg1 ∧
      amountsForLiquidity s.pool.sqrtP s.pool.cur lo hi delta.natAbs (decide (0 ≤ delta)) = Except.ok (a0, a1) ∧
      (0 ≤ delta → s'.vault0 = s.vault0 + a0 ∧ s'.vault1 = s.vault1 + a1) ∧
      (¬ 0 ≤ delta → s'.vault0 + a0 = s.vault0 ∧ s'.vault1 + a1 = s.vault1) ∧
      p'.owed0 = p.owed0 + pending s p Tok.t0 ∧ p'.owed1 = p.owed1 + pending s p Tok.t1 ∧
      (∀ x, p'.liq * wrapping_sub (inside s' p' x) (p'.last x) = 0) ∧
      (∀ x, p'.owed x * 2 ^ 64 + p'.liq * wrapping_sub (inside s' p' x) (p'.last x) ≤ p.owed x * 2 ^ 64 + p.liq * wrapping_sub (inside s p x) (p.last x)) ∧
      (∀ q ∈ s.positions, ¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi) → q ∈ s'.positions) ∧
      (∀ q ∈ s.positions, q ∈ s'.positions → 0 < q.liq → ∀ x, inside s' q x = inside s q x) ∧
      s'.positions = replacePos s.positions p p' ∧ p'.owner = p.owner ∧ p'.lo = p.lo ∧ p'.hi = p.hi := by
  obtain ⟨p, r, win, hf, hwin, hm, hpool, hticks, harr, hpos, hout, hvu, hvd⟩ := doModify_ok2 hd
  have hpm : p ∈ s.positions := List.mem_of_find?_eq_some hf
  obtain ⟨hk1, hk2, hk3⟩ := (find_some_of hf).2
  obtain ⟨p1, p2, p3, p4, p5, p6, p7⟩ := hI.posOk p hpm
  obtain ⟨⟨rp1, rp2, rp3, rp4, rp5⟩, ⟨q1, q2, q3, q4, q5, q6⟩, ⟨pl1, pl2⟩, ⟨lq1, lq2⟩, hg, hn, hwl, hwu, flL, flU, f1, f2, f3, f4, fb⟩ :=
    modifyPosition_ok p1 hm
  obtain ⟨lower, upper, fl1, fl2, hul, huu, hrest, hlo, hhi, ho0, ho1, hl0, hl1, hamt⟩ := modifyPosition_fee p1 p6 hm
  have hkey : r.pos.owner = p.owner ∧ r.pos.lo = p.lo ∧ r.pos.hi = p.hi := ⟨rp1, rp2, rp3⟩
  have hk1' : p.owner = o := hk1
  have hk2' : p.lo = lo := hk2
  have hk3' : p.hi = hi := hk3
  have hfind : s'.find (o, lo, hi) = some r.pos := by
    have := find_replace hI.nodup hpm hkey
    unfold State.find
    rw [hpos]
    show List.find? (fun q : Position => decide (q.owner = o ∧ q.lo = lo ∧ q.hi = hi)) (replacePos s.positions p r.pos) = some r.pos
    rw [← hk1', ← hk2', ← hk3']
    exact this
  have hpd : ∀ q : Position, q ∈ s'.positions → q = r.pos ∨ q ∈ s.positions := by
    intro q hq
    rw [hpos] at hq
    exact mem_replace_cases hq
  -- the fee growth inside p as the update leaves it
  have hin0 : p.liq * wrapping_sub (fee_growth_inside p.lo p.hi s.pool.cur s.pool.fg0 lower.out0 upper.out0) p.last0 =
      p.liq * wrapping_sub (inside s p Tok.t0) p.last0 := by
    by_cases hl : p.liq = 0
    · rw [hl, Nat.zero_mul, Nat.zero_mul]
    · have hgp := funded_gross hI hpm (Nat.pos_of_ne_zero hl)
      obtain ⟨_, b1⟩ := tick_update_out hul
      obtain ⟨_, b2⟩ := tick_update_out huu
      have c1 := b1 (fun hc => absurd hc.1 (by omega))
      have c2 := b2 (fun hc => absurd hc.1 (by omega))
      show _ = p.liq * wrapping_sub (fee_growth_inside p.lo p.hi s.pool.cur s.pool.fg0 (s.ticks p.lo).out0 (s.ticks p.hi).out0) p.last0
      rw [c1.1, c2.1]
  have hin1 : p.liq * wrapping_sub (fee_growth_inside p.lo p.hi s.pool.cur s.pool.fg1 lower.out1 upper.out1) p.last1 =
      p.liq * wrapping_sub (inside s p Tok.t1) p.last1 := by
    by_cases hl : p.liq = 0
    · rw [hl, Nat.zero_mul, Nat.zero_mul]
    · have hgp := funded_gross hI hpm (Nat.pos_of_ne_zero hl)
      obtain ⟨_, b1⟩ := tick_update_out hul
      obtain ⟨_, b2⟩ := tick_update_out huu
      have c1 := b1 (fun hc => absurd hc.1 (by omega))
      have c2 := b2 (fun hc => absurd hc.1 (by omega))
      show _ = p.liq * wrapping_sub (fee_growth_inside p.lo p.hi s.pool.cur s.pool.fg1 (s.ticks p.lo).out1 (s.ticks p.hi).out1) p.last1
      rw [c1.2, c2.2]
  have howed0 : r.pos.owed0 = p.owed0 + pending s p Tok.t0 := by
    rw [ho0, hin0]
    try rfl
  have howed1 : r.pos.owed1 = p.owed1 + pending s p Tok.t1 := by
    rw [ho1, hin1]
    try rfl
  -- p' holds nothing pending
  have hz : ∀ x, r.pos.liq * wrapping_sub (inside s' r.pos x) (r.pos.last x) = 0 := by
    intro x
    by_cases hl : r.pos.liq = 0
    · rw [hl, Nat.zero_mul]
    · have hmem : r.pos ∈ s'.positions := List.mem_of_find?_eq_some hfind
      have hgp := funded_gross hI' hmem (Nat.pos_of_ne_zero hl)
      rw [rp2] at hgp
      rw [rp3] at hgp
      rw [hticks] at hgp
      have eL : (r.ticks p.lo) = lower := by
        rcases hlo with e | ⟨e, hz0⟩
        · exact e
        · exfalso
          have := hgp.1
          rw [e, clear_gross, hz0] at this
          omega
      have eU : (r.ticks p.hi) = upper := by
        rcases hhi with e | ⟨e, hz0⟩
        · exact e
        · exfalso
          have := hgp.2
          rw [e, clear_gross, hz0] at this
          omega
      rw [inside_eq, hticks, hpool, rp2, rp3, eL, eU, q3]
      cases x
      · show r.pos.liq * wrapping_sub (fee_growth_inside p.lo p.hi s.pool.cur r.pool.fg0 lower.out0 upper.out0) r.pos.last0 = 0
        rw [q5, hl0, wsub_self _ (fgi_lt _ _ _ _ _ _), Nat.mul_zero]
      · show r.pos.liq * wrapping_sub (fee_growth_inside p.lo p.hi s.pool.cur r.pool.fg1 lower.out1 upper.out1) r.pos.last1 = 0
        rw [q6, hl1, wsub_self _ (fgi_lt _ _ _ _ _ _), Nat.mul_zero]
  have hfg0 : s'.pool.fg0 = s.pool.fg0 := by rw [hpool]; exact q5
  have hfg1 : s'.pool.fg1 = s.pool.fg1 := by rw [hpool]; exact q6
  have hcur : s'.pool.cur = s.pool.cur := by rw [hpool]; exact q3
  have hinvF : InvF s' := by
    refine ⟨?_, ?_, ?_⟩
    · intro x
      cases x
      · show s'.pool.fg0 < 2 ^ 128
        rw [hfg0]; exact hF.fg Tok.t0
      · show s'.pool.fg1 < 2 ^ 128
        rw [hfg1]; exact hF.fg Tok.t1
    · rw [hticks]
      exact modify_out_lt p1 p6 hm (hF.fg Tok.t0) (hF.fg Tok.t1) hF.out
    · intro q hq x
      rcases hpd q hq with e | e
      · subst e
        cases x
        · show r.pos.last0 < 2 ^ 128
          rw [hl0]; exact fgi_lt _ _ _ _ _ _
        · show r.pos.last1 < 2 ^ 128
          rw [hl1]; exact fgi_lt _ _ _ _ _ _
      · exact hF.last q e x
  have hE : ∀ x, r.pos.owed x * 2 ^ 64 + r.pos.liq * wrapping_sub (inside s' r.pos x) (r.pos.last x) ≤
      p.owed x * 2 ^ 64 + p.liq * wrapping_sub (inside s p x) (p.last x) := by
    intro x
    rw [hz x]
    have key : r.pos.owed x = p.owed x + p.liq * wrapping_sub (inside s p x) (p.last x) / 2 ^ 64 := by
      cases x
      · exact howed0
      · exact howed1
    rw [key]
    exact owed_mul_le _ _
  refine ⟨hinvF, p, r.pos, r.a0, r.a1, hf, hfind, hout, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, hvu, hvd, howed0, howed1, hz, hE, ?_, ?_, hpos, rp1, rp2, rp3⟩
  · exact rp4
  · rw [hpool]; exact pl1
  · rw [hpool]; exact lq1
  · exact hcur
  · rw [hpool]; exact q4
  · exact hfg0
  · exact hfg1
  · rw [← hk2', ← hk3']
    exact hamt
  · intro q hq hne
    rw [hpos]
    exact mem_replace_other hq hne
  · intro q hq hq' hl x
    have hgq := funded_gross hI hq hl
    have hgq' := funded_gross hI' hq' hl
    rw [hticks] at hgq'
    obtain ⟨hqlo, hqhi, _⟩ := hI.posOk q hq
    have k1 := modify_out_keep p1 p6 hm hgq.1 hgq'.1
    have k2 := modify_out_keep p1 p6 hm hgq.2 hgq'.2
    rw [inside_eq, inside_eq, hticks, hcur]
    have hfx : fgTok s'.pool x = fgTok s.pool x := by
      cases x
      · exact hfg0
      · exact hfg1
    rw [hfx]
    cases x
    · show fee_growth_inside q.lo q.hi s.pool.cur s.pool.fg0 (r.ticks q.lo).out0 (r.ticks q.hi).out0 =
        fee_growth_inside q.lo q.hi s.pool.cur s.pool.fg0 (s.ticks q.lo).out0 (s.ticks q.hi).out0
      rw [k1.1, k2.1]
    · show fee_growth_inside q.lo q.hi s.pool.cur s.pool.fg1 (r.ticks q.lo).out1 (r.ticks q.hi).out1 =
        fee_growth_inside q.lo q.hi s.pool.cur s.pool.fg1 (s.ticks q.lo).out1 (s.ticks q.hi).out1
      rw [k1.2, k2.2]

/-! The amounts a liquidity change pays in are at least those it pays out, for the same liquidity at the same price. -/

theorem amount0E_ok {a b l : Nat} {up : Bool} {x : Nat} (h : amount0E a b l up = Except.ok x) : get_amount_0_delta a b l up = some x := by
  unfold amount0E at h
  split at h
  · exact (throw_ne_ok h).elim
  · exact orErr_ok h

theorem amount1E_ok {a b l : Nat} {up : Bool} {x : Nat} (h : amount1E a b l up = Except.ok x) : get_amount_1_delta a b l up = some x := by
  unfold amount1E at h
  exact orErr_ok h

theorem sqrtAtTickE_le {t : Int} {v : Nat} (h : sqrtAtTickE t = Except.ok v) : v ≤ U128_MAX := by
  obtain ⟨a, b, c⟩ := sqrtAtTickE_ok h
  have := (sqrtAt_band ⟨a, b⟩).2
  rw [c] at this
  have := sqrt_u128
  omega

theorem amounts_mono {sqrtP : Nat} {cur tl tu : Int} {l a0 a1 b0 b1 : Nat} (hs : sqrtP ≤ MAX_SQRT_PRICE) (hl : l ≤ U128_MAX)
    (hu : amountsForLiquidity sqrtP cur tl tu l true = Except.ok (a0, a1))
    (hd : amountsForLiquidity sqrtP cur tl tu l false = Except.ok (b0, b1)) : b0 ≤ a0 ∧ b1 ≤ a1 := by
  unfold amountsForLiquidity at hu hd
  obtain ⟨sl, hsl, hu⟩ := bind_ok hu
  obtain ⟨sl', hsl', hd⟩ := bind_ok hd
  obtain ⟨su, hsu, hu⟩ := bind_ok hu
  obtain ⟨su', hsu', hd⟩ := bind_ok hd
  have e1 : sl' = sl := by
    rw [hsl] at hsl'
    exact (Except.ok.inj hsl').symm
  have e2 : su' = su := by
    rw [hsu] at hsu'
    exact (Except.ok.inj hsu').symm
  subst e1
  subst e2
  have hsl_le := sqrtAtTickE_le hsl
  have hsu_le := sqrtAtTickE_le hsu
  have hsp : sqrtP ≤ U128_MAX := by
    have := sqrt_u128
    omega
  by_cases hc1 : cur < tl
  · rw [if_pos hc1] at hu hd
    obtain ⟨x, hx, hu⟩ := bind_ok hu
    obtain ⟨y, hy, hd⟩ := bind_ok hd
    have eu := pure_ok hu
    have ed := pure_ok hd
    simp only [Prod.mk.injEq] at eu ed
    have g := RomeDexClmm.Proof.amount_0_delta_gap hsl_le hsu_le hl (amount0E_ok hx) (amount0E_ok hy)
    constructor <;> omega
  · rw [if_neg hc1] at hu hd
    by_cases hc2 : cur < tu
    · rw [if_pos hc2] at hu hd
      obtain ⟨x, hx, hu⟩ := bind_ok hu
      obtain ⟨x1, hx1, hu⟩ := bind_ok hu
      obtain ⟨y, hy, hd⟩ := bind_ok hd
      obtain ⟨y1, hy1, hd⟩ := bind_ok hd
      have eu := pure_ok hu
      have ed := pure_ok hd
      simp only [Prod.mk.injEq] at eu ed
      have g0 := RomeDexClmm.Proof.amount_0_delta_gap hsp hsu_le hl (amount0E_ok hx) (amount0E_ok hy)
      have g1 := RomeDexClmm.Proof.amount_1_delta_gap hsl_le hsp hl (amount1E_ok hx1) (amount1E_ok hy1)
      constructor <;> omega
    · rw [if_neg hc2] at hu hd
      obtain ⟨x, hx, hu⟩ := bind_ok hu
      obtain ⟨y, hy, hd⟩ := bind_ok hd
      have eu := pure_ok hu
      have ed := pure_ok hd
      simp only [Prod.mk.injEq] at eu ed
      have g := RomeDexClmm.Proof.amount_1_delta_gap hsl_le hsu_le hl (amount1E_ok hx) (amount1E_ok hy)
      constructor <;> omega

end RomeDexClmmState.Proof
