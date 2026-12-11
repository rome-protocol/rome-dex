-- The proofs about the state machine, part twenty-one: the statements about the fees, from the parts before. The statements are the ones pinned in Challenge.lean.
import RomeDexClmmState.ProofFeeStep

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem swap_fee_growth_inside (s s' : State) (h : Reachable s)
    (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int) (ain fee aout : Nat) (ks : List Step) (crossed : List Int)
    (hs : step s (.swap o z amt mo lim arrs) = Except.ok (s', .swap z ain fee aout ks crossed))
    (p : Position) (hp : p ∈ s.positions) (hl : 0 < p.liq) :
    wrapping_sub (inside s' p (tokIn z)) (inside s p (tokIn z)) = sumSteps (ks.filter (fun k => decide (p.lo ≤ k.tick ∧ k.tick < p.hi))) % U128 ∧
    inside s' p (tokOut z) = inside s p (tokOut z) :=
  swap_inside_core (reachable_inv h) (reachable_invF h) hs hp hl

theorem fee_growth_inside_fixed_off_swap (s s' : State) (h : Reachable s) (op : Op) (o : Out)
    (hop : ∀ (ow : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int), op ≠ Op.swap ow z amt mo lim arrs)
    (hs : step s op = Except.ok (s', o))
    (p : Position) (hp : p ∈ s.positions) (hp' : p ∈ s'.positions) (hl : 0 < p.liq) (x : Tok) :
    inside s' p x = inside s p x := by
  have hI := reachable_inv h
  have hF := reachable_invF h
  rcases step_kinds hop hs with ⟨hp1, ht1⟩ | hz | ⟨ow, lo, hi, delta, b0, b1, la, ua, hm⟩
  · exact inside_congr hp1 ht1 p x
  · exfalso
    have h1 : p.liq ≤ s.pool.posLiq := by
      rw [hI.posLiq.1]
      exact sumN_le_of_mem (f := fun r : Position => r.liq) hp
    omega
  · have hI' := step_inv hI hs
    obtain ⟨_, p0, p', a0, a1, hf, hf', hout, _, _, _, _, _, _, _, _, _, _, _, _, _, hE, hoth, hins, hpos, hk1, hk2, hk3⟩ := modify_core hI hI' hF hm
    exact hins p hp hp' hl x

theorem modify_conserves (s s' : State) (h : Reachable s) (op : Op) (a0 a1 : Nat)
    (w : Nat) (lo hi : Int) (d b0 b1 : Nat) (la ua : Int) (up : Bool)
    (hop : op = if up then Op.increase w lo hi d b0 b1 la ua else Op.decrease w lo hi d b0 b1 la ua)
    (hs : step s op = Except.ok (s', Out.modify a0 a1))
    (p : Position) (hp : s.find (w, lo, hi) = some p) :
    ∃ p', s'.find (w, lo, hi) = some p' ∧ (p'.liq : Int) = p.liq + liqDelta up d ∧ (s'.pool.posLiq : Int) = s.pool.posLiq + liqDelta up d ∧
      (s'.pool.liq : Int) = s.pool.liq + (if p.lo ≤ s.pool.cur ∧ s.pool.cur < p.hi then liqDelta up d else 0) ∧
      s'.pool.cur = s.pool.cur ∧ s'.pool.sqrtP = s.pool.sqrtP ∧ s'.pool.fg0 = s.pool.fg0 ∧ s'.pool.fg1 = s.pool.fg1 ∧
      amountsForLiquidity s.pool.sqrtP s.pool.cur lo hi d (decide (0 ≤ liqDelta up d)) = Except.ok (a0, a1) ∧
      (0 ≤ liqDelta up d → s'.vault0 = s.vault0 + a0 ∧ s'.vault1 = s.vault1 + a1) ∧
      (liqDelta up d < 0 → s'.vault0 + a0 = s.vault0 ∧ s'.vault1 + a1 = s.vault1) ∧
      p'.owed0 = p.owed0 + pending s p Tok.t0 ∧ p'.owed1 = p.owed1 + pending s p Tok.t1 ∧
      pending s' p' Tok.t0 = 0 ∧ pending s' p' Tok.t1 = 0 ∧
      (∀ q ∈ s.positions, q.key ≠ p.key → q ∈ s'.positions ∧ pending s' q Tok.t0 = pending s q Tok.t0 ∧ pending s' q Tok.t1 = pending s q Tok.t1) := by
  have hI := reachable_inv h
  have hF := reachable_invF h
  have hI' := step_inv hI hs
  have hd : doModify s w lo hi (liqDelta up d) b0 b1 la ua = Except.ok (s', Out.modify a0 a1) := by
    cases up
    · have hop2 : op = Op.decrease w lo hi d b0 b1 la ua := hop
      subst hop2
      unfold step at hs
      obtain ⟨u, hd, hs⟩ := bind_ok hs
      simp only [stepOp] at hs
      exact hs
    · have hop2 : op = Op.increase w lo hi d b0 b1 la ua := hop
      subst hop2
      unfold step at hs
      obtain ⟨u, hd, hs⟩ := bind_ok hs
      simp only [stepOp] at hs
      exact hs
  obtain ⟨hinvF, p0, p', a0', a1', hf, hf', hout, c1, c2, c3, c4, c5, c6, c7, c8, c9, c10, c11, c12, c13, c14, c15, c16, c17, c18, c19, c20⟩ :=
    modify_core hI hI' hF hd
  have hpp : p = p0 := Option.some.inj (hp.symm.trans hf)
  subst hpp
  simp only [Out.modify.injEq] at hout
  obtain ⟨e0, e1⟩ := hout
  subst e0
  subst e1
  have hn : (liqDelta up d).natAbs = d := by cases up <;> simp [liqDelta]
  rw [hn] at c8
  refine ⟨p', hf', c1, c2, c3, c4, c5, c6, c7, c8, c9, fun hlt => c10 (by omega), c11, c12, ?_, ?_, ?_⟩
  · unfold pending
    rw [c13 Tok.t0, Nat.zero_div]
  · unfold pending
    rw [c13 Tok.t1, Nat.zero_div]
  · intro q hq hne
    have hne' : ¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi) := fun hh => hne (by simp [Position.key, hh.1, hh.2.1, hh.2.2])
    have hmem := c15 q hq hne'
    refine ⟨hmem, ?_, ?_⟩
    · by_cases hl : q.liq = 0
      · unfold pending
        rw [hl, Nat.zero_mul, Nat.zero_mul]
      · unfold pending
        rw [c16 q hq hmem (Nat.pos_of_ne_zero hl) Tok.t0]
    · by_cases hl : q.liq = 0
      · unfold pending
        rw [hl, Nat.zero_mul, Nat.zero_mul]
      · unfold pending
        rw [c16 q hq hmem (Nat.pos_of_ne_zero hl) Tok.t1]

theorem open_then_close_credits_nothing (s s₁ s₂ : State) (h : Reachable s)
    (w : Nat) (lo hi : Int) (d m0 m1 : Nat) (la ua : Int) (a0 a1 b0 b1 : Nat)
    (p : Position) (hp : s.find (w, lo, hi) = some p) (hp0 : p.liq = 0)
    (h₁ : step s (Op.increase w lo hi d m0 m1 la ua) = Except.ok (s₁, Out.modify a0 a1))
    (h₂ : step s₁ (Op.decrease w lo hi d 0 0 la ua) = Except.ok (s₂, Out.modify b0 b1)) :
    b0 ≤ a0 ∧ b1 ≤ a1 ∧ ∃ p₂, s₂.find (w, lo, hi) = some p₂ ∧ p₂.owed0 = p.owed0 ∧ p₂.owed1 = p.owed1 := by
  have h1 := modify_conserves s s₁ h (Op.increase w lo hi d m0 m1 la ua) a0 a1 w lo hi d m0 m1 la ua true rfl h₁ p hp
  obtain ⟨p₁, hf1, l1, pl1, ll1, cu1, sq1, fa1, fb1, am1, vu1, vd1, ow1a, ow1b, pe1a, pe1b, ot1⟩ := h1
  have hr1 := reachable_step h h₁
  have h2 := modify_conserves s₁ s₂ hr1 (Op.decrease w lo hi d 0 0 la ua) b0 b1 w lo hi d 0 0 la ua false rfl h₂ p₁ hf1
  obtain ⟨p₂, hf2, l2, pl2, ll2, cu2, sq2, fa2, fb2, am2, vu2, vd2, ow2a, ow2b, pe2a, pe2b, ot2⟩ := h2
  have hpe0a : pending s p Tok.t0 = 0 := by
    unfold pending
    rw [hp0, Nat.zero_mul, Nat.zero_div]
  have hpe0b : pending s p Tok.t1 = 0 := by
    unfold pending
    rw [hp0, Nat.zero_mul, Nat.zero_div]
  have hI₁ := reachable_inv hr1
  obtain ⟨_, _, _, _, _, hl6, _⟩ := hI₁.posOk p₁ (find_some_of hf1).1
  obtain ⟨_, _, _, hsq, _, _⟩ := (reachable_inv h).price
  have hd1 : (p₁.liq : Int) = d := by
    rw [l1, hp0]
    simp [liqDelta]
  have hdU : d ≤ U128_MAX := by omega
  rw [sq1, cu1] at am2
  refine ⟨?_, ?_, p₂, hf2, by omega, by omega⟩
  all_goals
    by_cases hd0 : d = 0
    · have e : decide (0 ≤ liqDelta false d) = decide (0 ≤ liqDelta true d) := by
        subst hd0
        simp [liqDelta]
      rw [e, am1] at am2
      have := Except.ok.inj am2
      simp only [Prod.mk.injEq] at this
      omega
    · have hdec : decide (0 ≤ liqDelta false d) = false := by
        show decide (0 ≤ -(d : Int)) = false
        apply decide_eq_false
        omega
      have hdec1 : decide (0 ≤ liqDelta true d) = true := by
        show decide (0 ≤ (d : Int)) = true
        apply decide_eq_true
        omega
      rw [hdec] at am2
      rw [hdec1] at am1
      have := amounts_mono hsq hdU am1 am2
      omega

theorem swap_credit_le_fee (s s' : State) (h : Reachable s)
    (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int) (ain fee aout : Nat) (ks : List Step) (crossed : List Int)
    (hs : step s (.swap o z amt mo lim arrs) = Except.ok (s', .swap z ain fee aout ks crossed)) :
    sumN s.positions (fun p => p.liq * wrapping_sub (inside s' p (tokIn z)) (inside s p (tokIn z))) ≤ fee * 2 ^ 64 :=
  swap_credit_core (reachable_inv h) (reachable_invF h) hs

theorem fees_owed_le_paid (w : World) (p : Nat) (s₀ s : State) (ops : List Op) (outs : List Out)
    (h₀ : initPool w p = Except.ok s₀) (hr : Run s₀ ops s outs) (x : Tok) :
    sumN s.positions (fun q => q.owed x + pending s q x) + collected outs x ≤ feesIn outs x := by
  obtain ⟨i1, i2, i3⟩ := run_hist hr (inv_init h₀) (invF_init h₀) (hist_init h₀)
  have hH := i3 x
  unfold Hist at hH
  have h1 : 2 ^ 64 * sumN s.positions (fun q => q.owed x + pending s q x) = sumN s.positions (fun q => 2 ^ 64 * (q.owed x + pending s q x)) :=
    (sumN_mul_const _ _ _).symm
  have h2 : sumN s.positions (fun q => 2 ^ 64 * (q.owed x + pending s q x)) ≤ sumN s.positions (Ef s x) := by
    apply sumN_mono
    intro q hq
    show 2 ^ 64 * (q.owed x + pending s q x) ≤ Ef s x q
    unfold Ef pending
    rw [Nat.mul_add, Nat.mul_comm (2 ^ 64) (q.owed x)]
    exact Nat.add_le_add_left (Nat.mul_div_le _ (2 ^ 64)) _
  omega

end RomeDexClmmState.Proof
