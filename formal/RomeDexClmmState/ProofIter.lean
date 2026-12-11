-- The proofs about the state machine, part fourteen: one iteration of the swap loop as a function of the walk's answer. The loop's body is written again with the step and the tail apart
-- (`stComp`, `SRpre`), and proven the same code, so that two runs of the loop that differ only in the arrays they were given can be compared one iteration at a time.
import RomeDexClmmState.ProofArrays

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem bind_congr_ok {α β : Type} {m : M α} {f g : α → M β} (h : ∀ a, m = Except.ok a → f a = g a) : (m >>= f) = (m >>= g) := by
  cases hm : m with
  | error e => rfl
  | ok a =>
    show f a = g a
    exact h a hm

/-- The step of one loop iteration up to the state it leaves before the target is dealt with, for the price `clamped` the step goes toward (the same code as in `swapLoop`). -/
def stComp (pool : Pool) (st : SwapSt) (clamped : Nat) : M SwapSt :=
  if st.liq = 0 then pure { st with sqrtP := clamped }
  else do
    let stp ← orErr Err.MathOverflow (compute_swap_step st.sqrtP clamped st.liq st.remaining pool.fee_pips)
    let used ← orErr Err.MathOverflow (checked_add stp.amount_in stp.fee_amount)
    let rem ← orErr Err.MathOverflow (checked_sub st.remaining used)
    let tin ← orErr Err.MathOverflow (checked_add st.totalIn stp.amount_in)
    let tout ← orErr Err.MathOverflow (checked_add st.totalOut stp.amount_out)
    let tfee ← orErr Err.MathOverflow (checked_add st.totalFee stp.fee_amount)
    if stp.fee_amount > 0 then do
      let dg ← orErr Err.MathOverflow (fee_growth_delta stp.fee_amount st.liq)
      pure { st with remaining := rem, totalIn := tin, totalOut := tout, totalFee := tfee,
                     fgIn := (st.fgIn + dg) % U128, sqrtP := stp.sqrt_price_next,
                     steps := st.steps ++ [({ tick := st.tick, liq := st.liq, dg := dg, fee := stp.fee_amount } : Step)] }
    else
      pure { st with remaining := rem, totalIn := tin, totalOut := tout, totalFee := tfee, sqrtP := stp.sqrt_price_next }

/-- What the loop does once the step is taken, without the rest of the loop: the state it leaves, and whether the loop ends there (the 16th crossing). The array of the tick it crosses is `arr`. -/
def SRpre (pool : Pool) (z : Bool) (arr : M Int) (nextTick : Int) (initialized : Bool) (targetSqrt stepStart : Nat) (st1 : SwapSt) : M (SwapSt × Bool) :=
  if st1.sqrtP = targetSqrt then do
    let st2 : SwapSt ←
      if initialized then do
        let start ← arr
        let t ← readTick pool.spacing st1.ticks start nextTick
        let (g0, g1) : Nat × Nat := if z then (st1.fgIn, pool.fg1) else (pool.fg0, st1.fgIn)
        let (t', net) := t.cross g0 g1
        let ticks' ← writeTick pool.spacing st1.ticks start nextTick t'
        let signed : Int ← if z then (if net = I128_MIN then throw Err.MathOverflow else pure (-net)) else pure net
        let liq' ← addLiqE st1.liq signed
        pure { st1 with ticks := ticks', liq := liq', crossings := st1.crossings + 1, crossed := st1.crossed ++ [nextTick] }
      else pure st1
    let st3 : SwapSt := { st2 with tick := if z then nextTick - 1 else nextTick }
    pure (st3, decide (st3.crossings ≥ MAX_CROSSINGS_PER_SWAP))
  else if st1.sqrtP ≠ stepStart then do
    let t ← tickAtSqrtE st1.sqrtP
    pure ({ st1 with tick := t }, false)
  else pure (st1, false)

/-- Run the rest of the loop `k` on the state an iteration leaves, unless the iteration ended the loop. -/
def bindK (m : M (SwapSt × Bool)) (k : SwapSt → M SwapSt) : M SwapSt :=
  m >>= fun p => if p.2 = true then pure p.1 else k p.1

theorem bindK_bind {α : Type} (m : M α) (g : α → M (SwapSt × Bool)) (k : SwapSt → M SwapSt) :
    bindK (m >>= g) k = m >>= fun a => bindK (g a) k := by
  cases m <;> rfl

theorem bindK_pure (p : SwapSt × Bool) (k : SwapSt → M SwapSt) : bindK (pure p) k = (if p.2 = true then pure p.1 else k p.1) := rfl

/-- The tail of an iteration is `SRpre` followed by the rest of the loop. -/
theorem swapRestK_eq (pool : Pool) (z : Bool) (win : List Int) (k : SwapSt → M SwapSt) (nt : Int) (ini : Bool) (tg ss : Nat) (st1 : SwapSt) :
    swapRestK pool z win k nt ini tg ss st1 = bindK (SRpre pool z (arrayFor win nt pool.spacing) nt ini tg ss st1) k := by
  unfold swapRestK SRpre
  by_cases hT : st1.sqrtP = tg
  · rw [if_pos hT, if_pos hT]
    cases ini
    · simp only [ite_false_eq, pure_bind, bindK_pure, decide_eq_true_eq]
    · cases z
      · simp only [ite_true_eq, ite_false_eq, if_true, if_false, ↓reduceIte, Tick.cross, bindK_bind, pure_bind, bindK_pure, decide_eq_true_eq]
      · simp only [ite_true_eq, ite_false_eq, if_true, if_false, ↓reduceIte, Tick.cross, bindK_bind, pure_bind, bindK_pure, decide_eq_true_eq]
  · rw [if_neg hT, if_neg hT]
    by_cases hmv : st1.sqrtP ≠ ss
    · rw [if_pos hmv, if_pos hmv, bindK_bind]
      cases tickAtSqrtE st1.sqrtP <;> rfl
    · rw [if_neg hmv, if_neg hmv]
      rfl

/-- One iteration of the loop with the step and the tail apart: the walk's answer, the target's price, the step, then the tail with the rest of the loop `k`. -/
def swapIterS (pool : Pool) (z : Bool) (lim : Nat) (win : List Int) (k : SwapSt → M SwapSt) (st : SwapSt) : M SwapSt :=
  if ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim) then pure st
  else do
    let (nextTick, initialized) ← nextTarget pool st.ticks win st.tick z lim
    let targetSqrt ← sqrtAtTickE (max MIN_TICK (min MAX_TICK nextTick))
    let st1 ← stComp pool st (if z then max targetSqrt lim else min targetSqrt lim)
    swapRestK pool z win k nextTick initialized targetSqrt st.sqrtP st1

theorem swapIter_eq (pool : Pool) (z : Bool) (lim : Nat) (win : List Int) (k : SwapSt → M SwapSt) (st : SwapSt) :
    swapIter pool z lim win k st = swapIterS pool z lim win k st := by
  unfold swapIter swapIterS
  by_cases hc : ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim)
  · rw [if_pos hc, if_pos hc]
  · rw [if_neg hc, if_neg hc]
    try dsimp only
    apply bind_congr_ok
    rintro ⟨nt, ini⟩ _
    try dsimp only
    apply bind_congr_ok
    intro tg _
    try dsimp only
    unfold stComp
    by_cases hl0 : st.liq = 0
    · rw [if_pos hl0, if_pos hl0]
      rfl
    · rw [if_neg hl0, if_neg hl0]
      simp only [bind_assoc]
      apply bind_congr_ok
      intro stp _
      apply bind_congr_ok
      intro used _
      apply bind_congr_ok
      intro rem _
      apply bind_congr_ok
      intro tin _
      apply bind_congr_ok
      intro tout _
      apply bind_congr_ok
      intro tfee _
      by_cases hf : stp.fee_amount > 0
      · rw [if_pos hf, if_pos hf]
        simp only [bind_assoc, pure_bind]
        rfl
      · rw [if_neg hf, if_neg hf]
        simp only [pure_bind]
        rfl

theorem swapLoop_succ_S (pool : Pool) (z : Bool) (lim : Nat) (win : List Int) (f : Nat) (st : SwapSt) :
    swapLoop pool z lim win (f + 1) st = swapIterS pool z lim win (swapLoop pool z lim win f) st := by
  rw [swapLoop_succ, swapIter_eq]

end RomeDexClmmState.Proof
