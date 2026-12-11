-- All the proofs of the theorems pinned in Challenge.lean (formal/comparator-clmm-state.json): the same names, the same statements.
import RomeDexClmmState.ProofSteps
import RomeDexClmmState.ProofArrays
import RomeDexClmmState.ProofIter
import RomeDexClmmState.ProofExp
import RomeDexClmmState.ProofCL
import RomeDexClmmState.ProofNeeded
import RomeDexClmmState.ProofCong
import RomeDexClmmState.ProofNoISEQ
import RomeDexClmmState.ProofIgnore
import RomeDexClmmState.ProofWitness
import RomeDexClmmState.ProofFeeFinal
import RomeDexClmmState.ProofFeeWitness
import RomeDexClmmState.ProofSolFr
import RomeDexClmmState.ProofSolPrinc
import RomeDexClmmState.ProofSolLoop
import RomeDexClmmState.ProofSolStep
import RomeDexClmmState.ProofSolFinal
import RomeDexClmmState.ProofSolTot
import RomeDexClmmState.ProofSolPay
import RomeDexClmmState.ProofSolWitness
import RomeDexClmmState.ProofExit3
import RomeDexClmmState.ProofExitWitness
import RomeDexClmmState.ProofSwFinal
import RomeDexClmmState.ProofSwWitness
import RomeDexClmmState.ProofSwTot1
import RomeDexClmmState.ProofSwTot2
import RomeDexClmmState.ProofSwTot2e
import RomeDexClmmState.ProofSwTot2f
import RomeDexClmmState.ProofSwTot2b
import RomeDexClmmState.ProofSwTot2c
import RomeDexClmmState.ProofSwTot2d
import RomeDexClmmState.ProofSwTot3
import RomeDexClmmState.ProofSwStepZ
import RomeDexClmmState.ProofSwTotal
import RomeDexClmmState.ProofSwNext
import RomeDexClmmState.ProofBar1
import RomeDexClmmState.ProofBar2
import RomeDexClmmState.ProofBar3
import RomeDexClmmState.ProofBar4
import RomeDexClmmState.ProofFuel
import RomeDexClmmState.ProofBound
import RomeDexClmmState.ProofFuelWitness
import RomeDexClmmState.ProofUser
import RomeDexClmmState.ProofUserWitness

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem sumLiq_filter_eq (ps : List Position) (P : Position → Prop) [DecidablePred P] :
    sumLiq (ps.filter (fun p => decide (P p))) = sumN ps (fun r => if P r then r.liq else 0) := by
  rw [sumLiq_eq, sumN_filter]
  apply sumN_congr
  intro r _
  simp

theorem reachable_ticks_and_bitmap (s : State) (h : Reachable s) :
    (∀ t : Int,
      (s.ticks t).gross = sumLiq (s.positions.filter (fun p => p.lo = t ∨ p.hi = t)) ∧
      (s.ticks t).net = (sumLiq (s.positions.filter (fun p => p.lo = t)) : Int) - (sumLiq (s.positions.filter (fun p => p.hi = t)) : Int)) ∧
    (∀ t : Int, 0 < (s.ticks t).gross →
      t % (s.pool.spacing : Int) = 0 ∧ MIN_TICK < t ∧ t < MAX_TICK ∧ tickArrayStartIndex t s.pool.spacing ∈ s.arrays) ∧
    (∀ a ∈ s.arrays, arrayInitialized s.pool a = true ↔ ∃ t, tickArrayStartIndex t s.pool.spacing = a ∧ 0 < (s.ticks t).gross) ∧
    (∀ a, arrayInitialized s.pool a = true → a ∈ s.arrays) := by
  have hI := reachable_inv h
  refine ⟨fun t => ⟨?_, ?_⟩, fun t ht => gross_pos_facts hI ht, fun a _ => hI.bitmap a, fun a ha => ?_⟩
  · rw [sumLiq_filter_eq (s.positions) (fun p => p.lo = t ∨ p.hi = t)]
    exact hI.gross t
  · rw [sumLiq_filter_eq (s.positions) (fun p => p.lo = t), sumLiq_filter_eq (s.positions) (fun p => p.hi = t)]
    exact hI.net t
  · obtain ⟨t, ht, hg⟩ := (hI.bitmap a).mp ha
    rw [← ht]
    exact (gross_pos_facts hI hg).2.2.2

theorem reachable_arrays (s : State) (h : Reachable s) :
    s.arrays.Nodup ∧
    (∀ a ∈ s.arrays, tickArrayStartIndex a s.pool.spacing = a ∧ a ≤ MAX_TICK ∧ MIN_TICK < a + spanOf s.pool.spacing) ∧
    (∀ t : Int, tickArrayStartIndex t s.pool.spacing ∉ s.arrays → s.ticks t = ({} : Tick)) :=
  ⟨(reachable_inv h).arrs.1, (reachable_inv1 h).1, (reachable_inv1 h).2⟩

theorem reachable_liquidity (s : State) (h : Reachable s) :
    s.pool.liq = sumLiq (s.positions.filter (fun p => p.lo ≤ s.pool.cur ∧ s.pool.cur < p.hi)) ∧
    s.pool.posLiq = sumLiq s.positions := by
  have hI := reachable_inv h
  refine ⟨?_, hI.posLiq.1⟩
  rw [sumLiq_filter_eq (s.positions) (fun p => p.lo ≤ s.pool.cur ∧ s.pool.cur < p.hi)]
  exact hI.liq.1

theorem reachable_price_coherent (s : State) (h : Reachable s) :
    MIN_TICK ≤ s.pool.cur ∧ s.pool.cur ≤ MAX_TICK ∧
    MIN_SQRT_PRICE ≤ s.pool.sqrtP ∧ s.pool.sqrtP ≤ MAX_SQRT_PRICE ∧
    sqrtAt s.pool.cur ≤ s.pool.sqrtP ∧
    (s.pool.cur < MAX_TICK → s.pool.sqrtP ≤ sqrtAt (s.pool.cur + 1)) :=
  (reachable_inv h).price

theorem swap_respects_offer_and_limit (s s' : State) (h : Reachable s)
    (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int) (ain fee aout : Nat) (ks : List Step) (crossed : List Int)
    (hs : step s (.swap o z amt mo lim arrs) = Except.ok (s', .swap z ain fee aout ks crossed)) :
    ain + fee ≤ amt ∧ mo ≤ aout ∧
    (if z then default_limit z lim ≤ s'.pool.sqrtP ∧ s'.pool.sqrtP ≤ s.pool.sqrtP
          else s.pool.sqrtP ≤ s'.pool.sqrtP ∧ s'.pool.sqrtP ≤ default_limit z lim) ∧
    s'.vault (tokIn z) = s.vault (tokIn z) + ain + fee ∧
    s'.vault (tokOut z) + aout = s.vault (tokOut z) := by
  have hI := reachable_inv h
  obtain ⟨st, hli, c1, c2, c3, c4, c5, c6, c7, c8⟩ := swap_facts hI hs
  refine ⟨c1, c2, ?_, by omega, c8⟩
  by_cases hz : z = true
  · rw [if_pos hz, c3]
    have := hli.dirz hz
    exact ⟨this.1, this.2.1⟩
  · have hz' : z = false := by simpa using hz
    rw [if_neg hz, c3]
    have := hli.diru hz'
    exact ⟨this.1, this.2.1⟩

theorem swap_crosses_exactly (s s' : State) (h : Reachable s)
    (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int) (ain fee aout : Nat) (ks : List Step) (crossed : List Int)
    (hs : step s (.swap o z amt mo lim arrs) = Except.ok (s', .swap z ain fee aout ks crossed)) :
    crossed = initializedBetween s z s.pool.cur s'.pool.cur ∧ crossed.length ≤ 16 := by
  have hI := reachable_inv h
  obtain ⟨st, hli, c1, c2, c3, c4, c5, c6, c7, c8⟩ := swap_facts hI hs
  obtain ⟨p1, p2, p3, p4, p5, p6⟩ := hI.price
  refine ⟨?_, by rw [c5]; have := hli.cnt; omega⟩
  have hmem : ∀ t ∈ crossed, 0 < (s.ticks t).gross := fun t ht => by
    rw [c5] at ht
    exact ((hli.cmem t).mp ht).1
  apply crossed_eq hI
  · intro hz
    refine ⟨?_, fun t => ?_⟩
    · rw [c5]; exact hli.cord.1 hz
    · rw [c5, hli.cmem t]
      constructor
      · rintro ⟨g, ⟨_, a1, a2⟩ | ⟨hf, _⟩⟩
        · refine ⟨g, ?_, a2⟩
          rw [c4]
          obtain ⟨b1, b2, b3, _⟩ := gross_pos_facts hI g
          have := (hli.tickr).1
          omega
        · rw [hz] at hf; exact absurd hf (by decide)
      · rintro ⟨g, a1, a2⟩
        refine ⟨g, Or.inl ⟨hz, ?_, a2⟩⟩
        rw [c4] at a1
        obtain ⟨b1, b2, b3, _⟩ := gross_pos_facts hI g
        have := (hli.tickr).1
        omega
  · intro hz
    refine ⟨?_, fun t => ?_⟩
    · rw [c5]; exact hli.cord.2 hz
    · rw [c5, hli.cmem t]
      constructor
      · rintro ⟨g, ⟨hf, _⟩ | ⟨_, a1, a2⟩⟩
        · rw [hz] at hf; exact absurd hf (by decide)
        · refine ⟨g, a1, ?_⟩
          rw [c4]
          have := (hli.diru hz).2.2
          have := (hli.tickr).2
          omega
      · rintro ⟨g, a1, a2⟩
        refine ⟨g, Or.inr ⟨hz, a1, ?_⟩⟩
        rw [c4] at a2
        have := (hli.diru hz).2.2
        have := (hli.tickr).2
        omega

theorem swap_ignores_unneeded_arrays (s : State) (h : Reachable s)
    (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int)
    (hnd : arrs.Nodup) (hlen : arrs.length ≤ 3) (hex : ∀ a ∈ arrs, a ∈ s.arrays) :
    step s (.swap o z amt mo lim arrs) =
      step s (.swap o z amt mo lim (arrs.filter (fun a => decide (a ∈ needed s z (default_limit z lim))))) :=
  swap_ignores_core (reachable_inv h) (reachable_inv1 h) hnd hlen hex

theorem swap_has_its_arrays (s : State) (h : Reachable s)
    (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int)
    (hlen : arrs.length ≤ 3) (hnd : arrs.Nodup) (hcover : ∀ a ∈ needed s z (default_limit z lim), a ∈ arrs) :
    step s (.swap o z amt mo lim arrs) ≠ Except.error Err.InvalidTickArraySequence :=
  swap_has_its_core (reachable_inv h) hlen hnd hcover

theorem swap_only_refused_for_arrays (s : State) (h : Reachable s) (hcap : s.pool.posLiq < 2 ^ 127)
    (o : Nat) (z : Bool) (amt lim : Nat) (arrs : List Int)
    (hamt : 0 < amt ∧ amt ≤ U64_MAX) (hlimT : lim < 2 ^ 128) (hlim : validLimit s z (default_limit z lim))
    (hex : ∀ a ∈ arrs, a ∈ s.arrays) (hfund : amt ≤ balTok (balOf s.bal o) (tokIn z)) :
    (∃ s' out, step s (.swap o z amt 0 lim arrs) = Except.ok (s', out)) ∨
      step s (.swap o z amt 0 lim arrs) = Except.error Err.InvalidTickArraySequence := by
  have hne := sw_step_ne h hcap hamt hlimT hlim hex hfund
  cases hs : step s (.swap o z amt 0 lim arrs) with
  | error e =>
    right
    rw [hne e hs]
  | ok r =>
    left
    exact ⟨r.1, r.2, rfl⟩

theorem swap_succeeds_with_its_arrays (s : State) (h : Reachable s) (hcap : s.pool.posLiq < 2 ^ 127)
    (o : Nat) (z : Bool) (amt lim : Nat)
    (hamt : 0 < amt ∧ amt ≤ U64_MAX) (hlimT : lim < 2 ^ 128) (hlim : validLimit s z (default_limit z lim))
    (hfund : amt ≤ balTok (balOf s.bal o) (tokIn z)) :
    arraysForAmount s z amt (default_limit z lim) ≤ (needed s z (default_limit z lim)).length ∧
      arraysForAmount s z amt (default_limit z lim) ≤ arraysBound s z amt (default_limit z lim) ∧
      ∀ arrs : List Int, arrs.Nodup → arrs.length ≤ 3 → (∀ a ∈ arrs, a ∈ s.arrays) →
        ((∃ s' out, step s (.swap o z amt 0 lim arrs) = Except.ok (s', out)) ↔
          ∀ a ∈ (needed s z (default_limit z lim)).take (arraysForAmount s z amt (default_limit z lim)), a ∈ arrs) := by
  obtain ⟨hk, hiff⟩ := swap_prefix_main s h hcap o z amt lim hamt hlimT hlim hfund
  have hamt' : amt ≤ U128_MAX := by
    have h2 : U64_MAX ≤ U128_MAX := by decide
    have h3 := hamt.2
    omega
  exact ⟨hk, arraysForAmount_le_bound (reachable_inv h) hamt' hk, hiff⟩

theorem swap_succeeds_with_needed_arrays (s : State) (h : Reachable s) (hcap : s.pool.posLiq < 2 ^ 127)
    (o : Nat) (z : Bool) (amt lim : Nat) (arrs : List Int)
    (hamt : 0 < amt ∧ amt ≤ U64_MAX) (hlimT : lim < 2 ^ 128) (hlim : validLimit s z (default_limit z lim))
    (hnd : arrs.Nodup) (hlen : arrs.length ≤ 3) (hex : ∀ a ∈ arrs, a ∈ s.arrays) (hfund : amt ≤ balTok (balOf s.bal o) (tokIn z))
    (hcover : ∀ a ∈ needed s z (default_limit z lim), a ∈ arrs) :
    ∃ s' out, step s (.swap o z amt 0 lim arrs) = Except.ok (s', out) := by
  obtain ⟨_, _, hk⟩ := swap_succeeds_with_its_arrays s h hcap o z amt lim hamt hlimT hlim hfund
  exact (hk arrs hnd hlen hex).mpr (fun a ha => hcover a (List.mem_of_mem_take ha))

end RomeDexClmmState.Proof
