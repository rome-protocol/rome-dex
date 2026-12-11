-- The proofs about the state machine, part twelve: the swap loop taken one iteration at a time. The iteration is the loop's body with the recursive call replaced by a continuation `k`, so
-- that what an iteration does can be said apart from what the rest of the loop does, and the first fact proven that way: a returned swap writes only ticks of the arrays it was given.
import RomeDexClmmState.ProofSteps

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- One iteration of `swapLoop` (the same code), the rest of the loop being `k`. -/
def swapIter (pool : Pool) (z : Bool) (lim : Nat) (win : List Int) (k : SwapSt → M SwapSt) (st : SwapSt) : M SwapSt :=
  if ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim) then pure st
  else do
    let stepStart := st.sqrtP
    let (nextTick, initialized) ← nextTarget pool st.ticks win st.tick z lim
    let targetSqrt ← sqrtAtTickE (max MIN_TICK (min MAX_TICK nextTick))
    let clamped : Nat := if z then max targetSqrt lim else min targetSqrt lim
    let st1 : SwapSt ←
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
    if st1.sqrtP = targetSqrt then do
      let st2 : SwapSt ←
        if initialized then do
          let start ← arrayFor win nextTick pool.spacing
          let t ← readTick pool.spacing st1.ticks start nextTick
          let (g0, g1) : Nat × Nat := if z then (st1.fgIn, pool.fg1) else (pool.fg0, st1.fgIn)
          let (t', net) := t.cross g0 g1
          let ticks' ← writeTick pool.spacing st1.ticks start nextTick t'
          let signed : Int ← if z then (if net = I128_MIN then throw Err.MathOverflow else pure (-net)) else pure net
          let liq' ← addLiqE st1.liq signed
          pure { st1 with ticks := ticks', liq := liq', crossings := st1.crossings + 1, crossed := st1.crossed ++ [nextTick] }
        else pure st1
      let st3 : SwapSt := { st2 with tick := if z then nextTick - 1 else nextTick }
      if st3.crossings ≥ MAX_CROSSINGS_PER_SWAP then pure st3 else k st3
    else if st1.sqrtP ≠ stepStart then do
      let t ← tickAtSqrtE st1.sqrtP
      k { st1 with tick := t }
    else k st1

theorem swapLoop_succ (pool : Pool) (z : Bool) (lim : Nat) (win : List Int) (f : Nat) (st : SwapSt) :
    swapLoop pool z lim win (f + 1) st = swapIter pool z lim win (swapLoop pool z lim win f) st := by
  unfold swapLoop
  rfl

/-- The tail of an iteration that returned: a state that has the ticks of the state before the tail except in the arrays given, and either is the result or the rest of the loop returns the result from it. -/
theorem swapRestK_frame {pool : Pool} {z : Bool} {win : List Int} {k : SwapSt → M SwapSt} {nt : Int} {ini : Bool} {tg ss : Nat} {st1 st' : SwapSt}
    (h : swapRestK pool z win k nt ini tg ss st1 = Except.ok st') :
    ∃ st3 : SwapSt, (∀ x, st3.ticks x = st1.ticks x ∨ tickArrayStartIndex x pool.spacing ∈ win) ∧ (st' = st3 ∨ k st3 = Except.ok st') := by
  unfold swapRestK at h
  by_cases hT : st1.sqrtP = tg
  · rw [if_pos hT] at h
    cases ini
    · simp only [ite_false_eq] at h
      obtain ⟨st2, hs2, h⟩ := bind_ok h
      have e2 := pure_ok hs2
      subst e2
      try dsimp only at h
      split at h
      · have e := pure_ok h
        subst e
        refine ⟨_, ?_, Or.inl rfl⟩
        exact fun x => Or.inl rfl
      · refine ⟨_, ?_, Or.inr h⟩
        exact fun x => Or.inl rfl
    · simp only [ite_true_eq] at h
      obtain ⟨start, hs1, h⟩ := bind_ok h
      obtain ⟨t, hs2, h⟩ := bind_ok h
      try dsimp only at h
      try simp only [Tick.cross] at h
      obtain ⟨ticks', hs3, h⟩ := bind_ok h
      have htk := writeTick_ok hs3
      have hq : ∀ x, ticks' x = st1.ticks x ∨ tickArrayStartIndex x pool.spacing ∈ win := by
        intro x
        by_cases hx : x = nt
        · right
          subst hx
          obtain ⟨hsa, hsw⟩ := arrayFor_ok hs1
          rw [← hsa]
          exact hsw
        · left
          rw [htk]
          simp [hx]
      split at h
      all_goals
        obtain ⟨signed, hs4, h⟩ := bind_ok h
        obtain ⟨liq', hs5, h⟩ := bind_ok h
        obtain ⟨st2, hs6, h⟩ := bind_ok h
        have e6 := pure_ok hs6
        subst e6
        try dsimp only at h
        split at h
        · have e := pure_ok h
          subst e
          refine ⟨_, ?_, Or.inl rfl⟩
          exact hq
        · refine ⟨_, ?_, Or.inr h⟩
          exact hq
  · rw [if_neg hT] at h
    by_cases hmv : st1.sqrtP ≠ ss
    · rw [if_pos hmv] at h
      obtain ⟨tk, hs1, h⟩ := bind_ok h
      refine ⟨_, ?_, Or.inr h⟩
      exact fun x => Or.inl rfl
    · rw [if_neg hmv] at h
      refine ⟨_, ?_, Or.inr h⟩
      exact fun x => Or.inl rfl

/-- What one iteration that returned leaves, as `swapRestK_frame` says of its tail. -/
theorem swapIter_frame {pool : Pool} {z : Bool} {lim : Nat} {win : List Int} {k : SwapSt → M SwapSt} {st st' : SwapSt}
    (h : swapIter pool z lim win k st = Except.ok st') :
    ∃ st3 : SwapSt, (∀ x, st3.ticks x = st.ticks x ∨ tickArrayStartIndex x pool.spacing ∈ win) ∧ (st' = st3 ∨ k st3 = Except.ok st') := by
  unfold swapIter at h
  by_cases hc : ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim)
  · rw [if_pos hc] at h
    have e := pure_ok h
    subst e
    exact ⟨_, fun x => Or.inl rfl, Or.inl rfl⟩
  · rw [if_neg hc] at h
    obtain ⟨⟨nt, ini⟩, h1, h⟩ := bind_ok h
    obtain ⟨tg, h2, h⟩ := bind_ok h
    try dsimp only at h
    by_cases hl0 : st.liq = 0
    · rw [if_pos hl0] at h
      obtain ⟨st1, h3, h⟩ := bind_ok h
      have e3 := pure_ok h3
      subst e3
      obtain ⟨st3, hq, hc'⟩ := swapRestK_frame (z := z) (win := win) (k := k) (nt := nt) (ini := ini) (tg := tg) (ss := st.sqrtP) (st1 := { st with sqrtP := if z = true then max tg lim else min tg lim }) h
      exact ⟨st3, hq, hc'⟩
    · rw [if_neg hl0] at h
      obtain ⟨stp, h3, h⟩ := bind_ok h
      obtain ⟨used, h4, h⟩ := bind_ok h
      obtain ⟨rem, h5, h⟩ := bind_ok h
      obtain ⟨tin, h6, h⟩ := bind_ok h
      obtain ⟨tout, h7, h⟩ := bind_ok h
      obtain ⟨tfee, h8, h⟩ := bind_ok h
      by_cases hf : stp.fee_amount > 0
      · rw [if_pos hf] at h
        obtain ⟨dg, h9, h⟩ := bind_ok h
        obtain ⟨st3, hq, hc'⟩ := swapRestK_frame (z := z) (win := win) (k := k) (nt := nt) (ini := ini) (tg := tg) (ss := st.sqrtP) (st1 := { st with remaining := rem, totalIn := tin, totalOut := tout, totalFee := tfee, fgIn := (st.fgIn + dg) % U128, sqrtP := stp.sqrt_price_next, steps := st.steps ++ [({ tick := st.tick, liq := st.liq, dg := dg, fee := stp.fee_amount } : Step)] }) h
        exact ⟨st3, hq, hc'⟩
      · rw [if_neg hf] at h
        obtain ⟨st3, hq, hc'⟩ := swapRestK_frame (z := z) (win := win) (k := k) (nt := nt) (ini := ini) (tg := tg) (ss := st.sqrtP) (st1 := { st with remaining := rem, totalIn := tin, totalOut := tout, totalFee := tfee, sqrtP := stp.sqrt_price_next }) h
        exact ⟨st3, hq, hc'⟩

theorem swapLoop_frame {pool : Pool} {z : Bool} {lim : Nat} {win : List Int} :
    ∀ (fuel : Nat) (st st' : SwapSt), swapLoop pool z lim win fuel st = Except.ok st' →
      ∀ x, st'.ticks x = st.ticks x ∨ tickArrayStartIndex x pool.spacing ∈ win := by
  intro fuel
  induction fuel with
  | zero =>
    intro st st' h
    unfold swapLoop at h
    exact (throw_ne_ok h).elim
  | succ fuel ih =>
    intro st st' h
    rw [swapLoop_succ] at h
    obtain ⟨st3, hq, hc⟩ := swapIter_frame h
    rcases hc with rfl | hk
    · exact hq
    · intro x
      rcases ih st3 st' hk x with h1 | h1
      · rcases hq x with h2 | h2
        · left; rw [h1, h2]
        · right; exact h2
      · right; exact h1

theorem swapEngine_frame {pool : Pool} {ticks : Int → Tick} {win : List Int} {z : Bool} {amt lim : Nat} {r : SwapRes}
    (h : swapEngine pool ticks win z amt lim = Except.ok r) :
    ∀ x, r.ticks x = ticks x ∨ tickArrayStartIndex x pool.spacing ∈ win := by
  unfold swapEngine at h
  by_cases h0 : amt = 0
  · rw [if_pos h0] at h; exact (throw_bind h).elim
  rw [if_neg h0] at h
  dsimp only at h
  by_cases hv : (!(if z = true then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < pool.sqrtP) else decide (pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE))) = true
  · rw [if_pos hv] at h; exact (throw_bind h).elim
  rw [if_neg hv] at h
  obtain ⟨st, h1, h⟩ := bind_ok h
  by_cases hc : st.totalIn > U64_MAX ∨ st.totalFee > U64_MAX ∨ st.totalOut > U64_MAX
  · rw [if_pos hc] at h; exact (throw_bind h).elim
  rw [if_neg hc] at h
  have e := pure_ok h
  subst e
  exact swapLoop_frame 40 _ _ h1

end RomeDexClmmState.Proof
