-- The proofs about the state machine, part thirty-one: the fuel of the two loops is no restriction. The model gives the walk for the next tick (`nextTargetLoop`) the number of bits of the bitmap plus two rounds, and the swap
-- loop (`swapLoop`) 40 iterations, where the Rust loops have no bound. The walk's result is the same for every larger fuel (its only refusal for the lack of fuel is `MathOverflow`, which it never returns: part twenty-seven),
-- and the swap loop's result is the same for every fuel from 18 on, whatever the amount, the limit and the state (every iteration either crosses a tick, ends the loop or leaves the amount at 0 or the price at the limit, and the
-- 16th crossing ends the loop: at most 17 iterations, and no hypothesis of the liveness statements is used).
import RomeDexClmmState.ProofBar4

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- One more round of fuel changes nothing in a walk that did not run out of it. -/
theorem ntl_fuel_step (pool : Pool) (ticks : Int → Tick) (win : List Int) (z : Bool) (lim : Nat) :
    ∀ (f : Nat) (cand start : Int), nextTargetLoop pool ticks win z lim f cand start ≠ Except.error Err.MathOverflow →
      nextTargetLoop pool ticks win z lim (f + 1) cand start = nextTargetLoop pool ticks win z lim f cand start := by
  intro f
  induction f with
  | zero =>
    intro cand start h
    exfalso
    apply h
    rfl
  | succ g ih =>
    intro cand start h
    have hA : (match nextInitializedArray pool start z with
        | some next => nextTargetLoop pool ticks win z lim g (facing z next pool.spacing) next
        | none => pure (edgeOf z, false)) ≠ Except.error Err.MathOverflow →
      (match nextInitializedArray pool start z with
        | some next => nextTargetLoop pool ticks win z lim (g + 1) (facing z next pool.spacing) next
        | none => pure (edgeOf z, false)) =
      (match nextInitializedArray pool start z with
        | some next => nextTargetLoop pool ticks win z lim g (facing z next pool.spacing) next
        | none => pure (edgeOf z, false)) := by
      cases hn : nextInitializedArray pool start z with
      | none =>
        intro _
        rfl
      | some next =>
        intro hh
        exact ih (facing z next pool.spacing) next hh
    rw [ntl_stage pool ticks win z lim (g + 1) cand start, ntl_stage pool ticks win z lim g cand start]
    rw [ntl_stage pool ticks win z lim g cand start] at h
    unfold NTStage at h ⊢
    by_cases hB : arrayInitialized pool start = true
    · rw [if_pos hB] at h
      rw [if_pos hB, if_pos hB]
      by_cases hw : win.contains start = true
      · rw [if_pos hw] at h
        rw [if_pos hw, if_pos hw]
        cases hfo : foundIn pool ticks z cand start with
        | some k => rfl
        | none =>
          rw [hfo] at h
          exact hA h
      · rw [if_neg hw, if_neg hw]
    · rw [if_neg hB] at h
      rw [if_neg hB, if_neg hB]
      exact hA h

theorem ntl_fuel_all (pool : Pool) (ticks : Int → Tick) (win : List Int) (z : Bool) (lim F : Nat) (cand start : Int)
    (hF : nextTargetLoop pool ticks win z lim F cand start ≠ Except.error Err.MathOverflow) :
    ∀ j : Nat, nextTargetLoop pool ticks win z lim (F + j) cand start = nextTargetLoop pool ticks win z lim F cand start := by
  intro j
  induction j with
  | zero => rfl
  | succ j ih =>
    have h1 : nextTargetLoop pool ticks win z lim (F + j) cand start ≠ Except.error Err.MathOverflow := by
      rw [ih]
      exact hF
    exact (ntl_fuel_step pool ticks win z lim (F + j) cand start h1).trans ih

theorem nextTargetF_eq (fuel : Nat) (pool : Pool) (ticks : Int → Tick) (win : List Int) (tick : Int) (z : Bool) (lim : Nat) :
    nextTargetF fuel pool ticks win tick z lim =
      nextTargetLoop pool ticks win z lim fuel (candAt z pool.spacing tick) (tickArrayStartIndex (candAt z pool.spacing tick) pool.spacing) := rfl

theorem nextTarget_eq_F (pool : Pool) (ticks : Int → Tick) (win : List Int) (tick : Int) (z : Bool) (lim : Nat) :
    nextTarget pool ticks win tick z lim = nextTargetF (bitmapBits pool + 2) pool ticks win tick z lim := rfl

theorem next_target_fuel_irrelevant (s : State) (h : Reachable s) (ticks : Int → Tick) (win : List Int) (z : Bool) (lim : Nat) (tick : Int)
    (htick : MIN_TICK - 1 ≤ tick ∧ tick ≤ MAX_TICK) (n : Nat) (hn : bitmapBits s.pool + 2 ≤ n) :
    nextTargetF n s.pool ticks win tick z lim = nextTarget s.pool ticks win tick z lim := by
  have hI := reachable_inv h
  have hne : nextTarget s.pool ticks win tick z lim ≠ Except.error Err.MathOverflow := by
    intro he
    have h1 := sw_nt_ne (pool := s.pool) (ticks := ticks) (win := win) hI.tier htick.1 htick.2 z lim Err.MathOverflow he
    exact absurd h1 (by decide)
  obtain ⟨j, rfl⟩ : ∃ j, n = bitmapBits s.pool + 2 + j := ⟨n - (bitmapBits s.pool + 2), by omega⟩
  rw [nextTargetF_eq, nextTarget_eq_F, nextTargetF_eq]
  exact ntl_fuel_all s.pool ticks win z lim (bitmapBits s.pool + 2) (candAt z s.pool.spacing tick)
    (tickArrayStartIndex (candAt z s.pool.spacing tick) s.pool.spacing)
    (by rw [← nextTargetF_eq]; rw [← nextTarget_eq_F]; exact hne) j

/-- One more iteration of fuel changes nothing in the swap loop once it has the 18 it can need: an iteration that returned either crosses a tick, or ends the loop, or leaves the amount at 0 or the price at the limit,
    and the loop ends after the 16th crossing. -/
theorem swapLoop_fuel_succ {s : State} {z : Bool} {lim amt : Nat} {win : List Int} (hI : Inv s) (hl : LimOk s z lim) (hamt : amt ≤ U128_MAX) :
    ∀ (f : Nat) (st : SwapSt), LI s z lim amt st → st.crossings < 16 → 18 ≤ st.crossings + f →
      swapLoop s.pool z lim win (f + 1) st = swapLoop s.pool z lim win f st := by
  intro f
  induction f with
  | zero =>
    intro st _ hcr h18
    omega
  | succ f ih =>
    intro st hli hcr h18
    rw [swapLoop_succ_S s.pool z lim win (f + 1) st, swapLoop_succ_S s.pool z lim win f st]
    unfold swapIterS
    by_cases hc : ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim)
    · rw [if_pos hc, if_pos hc]
    · rw [if_neg hc, if_neg hc]
      have hc' : 0 < st.remaining ∧ st.sqrtP ≠ lim := Decidable.not_not.mp hc
      have hcont := contLim hli hc'
      apply bind_congr_ok
      rintro ⟨nt, ini⟩ hr
      dsimp only
      apply bind_congr_ok
      intro tg htg
      apply bind_congr_ok
      intro st1 hst1
      obtain ⟨hns, hshape, hamt1, hrng⟩ := prelude_any z hI hl hamt hli hcont hr htg hst1
      rw [swapRestK_eq, swapRestK_eq]
      unfold bindK
      apply bind_congr_ok
      rintro ⟨st3, chk⟩ hres
      by_cases hchk : chk = true
      · simp only [hchk, if_true]
      · have hchk' : chk = false := by simpa using hchk
        subst hchk'
        obtain ⟨hli3, hcr3⟩ := tail_expose_any z hI hl hli hcr hcont hshape hamt1 hns htg hrng hres
        simp only [Bool.false_eq_true, if_false]
        have htg' : sqrtAt nt = tg := (nt_facts hI hns htg).2.2
        rcases sw_iter_term hl hamt hli hshape hns htg' hrng hst1 hres with hx | hx | hx
        · exact ih st3 hli3 (hcr3 rfl) (by omega)
        · rw [sw_loop_term s.pool z lim win (f := f + 1) (by omega) st3 (fun hh => by omega),
            sw_loop_term s.pool z lim win (f := f) (by omega) st3 (fun hh => by omega)]
        · rw [sw_loop_term s.pool z lim win (f := f + 1) (by omega) st3 (fun hh => hh.2 hx),
            sw_loop_term s.pool z lim win (f := f) (by omega) st3 (fun hh => hh.2 hx)]

theorem swapLoop_fuel_init {s : State} {z : Bool} {lim amt : Nat} {win : List Int} (hI : Inv s) (hl : LimOk s z lim) (hamt : amt ≤ U128_MAX) (j : Nat) :
    swapLoop s.pool z lim win (18 + j) (swapInit s.pool s.ticks z amt) = swapLoop s.pool z lim win 18 (swapInit s.pool s.ticks z amt) := by
  induction j with
  | zero => rfl
  | succ j ih =>
    have e := swapLoop_fuel_succ (win := win) hI hl hamt (18 + j) (swapInit s.pool s.ticks z amt) (LI_init hI hl)
      (by show 0 < 16; decide) (by show 18 ≤ 0 + (18 + j); omega)
    exact e.trans ih

theorem swapEngineF_zero_amt (fuel : Nat) (pool : Pool) (ticks : Int → Tick) (W : List Int) (z : Bool) (lim : Nat) :
    swapEngineF fuel pool ticks W z 0 lim = throw Err.ZeroLiquidity := by
  unfold swapEngineF
  rw [if_pos rfl]
  rfl

theorem swapEngineF_bad_lim {pool : Pool} {ticks : Int → Tick} {W : List Int} {z : Bool} {amt lim : Nat} (fuel : Nat) (h0 : ¬ amt = 0)
    (hv : (!(if z = true then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < pool.sqrtP) else decide (pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE))) = true) :
    swapEngineF fuel pool ticks W z amt lim = throw Err.SqrtPriceOutOfBounds := by
  unfold swapEngineF
  rw [if_neg h0]
  try dsimp only
  rw [if_pos hv]
  rfl

theorem swapEngineF_loop {pool : Pool} {ticks : Int → Tick} {W : List Int} {z : Bool} {amt lim : Nat} (fuel : Nat) (h0 : ¬ amt = 0)
    (hv : ¬ (!(if z = true then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < pool.sqrtP) else decide (pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE))) = true) :
    swapEngineF fuel pool ticks W z amt lim = swapLoop pool z lim W fuel (swapInit pool ticks z amt) >>= engTail pool := by
  unfold swapEngineF
  rw [if_neg h0]
  try dsimp only
  rw [if_neg hv]
  rfl

theorem swap_fuel_irrelevant (s : State) (h : Reachable s) (win : List Int) (z : Bool) (amt lim : Nat) (hamt : amt ≤ U64_MAX) (n : Nat) (hn : 18 ≤ n) :
    swapEngineF n s.pool s.ticks win z amt lim = swapEngine s.pool s.ticks win z amt lim := by
  have hI := reachable_inv h
  have hamt' : amt ≤ U128_MAX := by
    have h2 : U64_MAX ≤ U128_MAX := by decide
    omega
  by_cases h0 : amt = 0
  · subst h0
    rw [swapEngine_zero_amt, swapEngineF_zero_amt]
  · by_cases hv : (!(if z = true then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < s.pool.sqrtP) else decide (s.pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE))) = true
    · rw [swapEngine_bad_lim h0 hv, swapEngineF_bad_lim n h0 hv]
    · have hl := limOk_of hv
      rw [swapEngineF_loop n h0 hv, swapEngine_loop h0 hv]
      obtain ⟨j, hj⟩ : ∃ j, n = 18 + j := ⟨n - 18, by omega⟩
      have e1 := swapLoop_fuel_init (win := win) hI hl hamt' j
      have e2 : swapLoop s.pool z lim win 40 (swapInit s.pool s.ticks z amt) = swapLoop s.pool z lim win 18 (swapInit s.pool s.ticks z amt) :=
        swapLoop_fuel_init (win := win) hI hl hamt' 22
      rw [hj, e1, e2]

end RomeDexClmmState.Proof
