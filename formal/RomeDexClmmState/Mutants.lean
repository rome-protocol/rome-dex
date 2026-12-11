-- Pinned in formal/TRUSTED, but not in the comparator: built by `formal/check.sh vectors`, which fails on a `sorry` in the build and on any axiom beyond propext, Classical.choice and Quot.sound in a counterexample. A mutant is a copy of the model with one bug put in (three of them bugs of the Rust's past put back, the missing deposit one the program never had), and a counterexample, checked by Lean's
-- kernel, that a statement pinned in Challenge.lean is false for it. They show the statements have teeth: a statement that no bug of that kind could falsify would be too weak to matter.
-- The mutant steps run only the swap differently (`stepA` is `step` for every other call); the mutant's reachable states are the ones of `Reachable` with `stepA` in place of `step`.
import RomeDexClmmState.Spec
import RomeDexClmmState.Instances

namespace RomeDexClmmState.Mutants
open RomeDexClmm RomeDexClmmState
open RomeDexClmmState.Witness

/-! A step that moves nothing resets the current tick. The loop tests whether the price moved against the price the swap started at instead of the price the step started at (engine.rs, the line
    `if sqrt_price != step_start`), so after a crossing that left the price on a tick's price, a step that moves nothing (the fee takes the whole of what is left) puts the tick back on that tick
    although its liquidity was just removed. -/

def swapLoopA (pool : Pool) (z : Bool) (lim : Nat) (win : List Int) : Nat → SwapSt → M SwapSt
  | 0, _ => throw Err.MathOverflow
  | fuel + 1, st =>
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
        if st3.crossings ≥ MAX_CROSSINGS_PER_SWAP then pure st3 else swapLoopA pool z lim win fuel st3
      else if st1.sqrtP ≠ pool.sqrtP then do
        let t ← tickAtSqrtE st1.sqrtP
        swapLoopA pool z lim win fuel { st1 with tick := t }
      else swapLoopA pool z lim win fuel st1

def swapEngineA (pool : Pool) (ticks : Int → Tick) (win : List Int) (z : Bool) (amountIn : Nat) (lim : Nat) : M SwapRes := do
  if amountIn = 0 then throw Err.ZeroLiquidity
  let validLim : Bool :=
    if z then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < pool.sqrtP) else decide (pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE)
  if !validLim then throw Err.SqrtPriceOutOfBounds
  let st0 : SwapSt :=
    { ticks := ticks, sqrtP := pool.sqrtP, tick := pool.cur, liq := pool.liq, fgIn := (if z then pool.fg0 else pool.fg1),
      remaining := amountIn, totalIn := 0, totalOut := 0, totalFee := 0, crossings := 0, steps := [], crossed := [] }
  let st ← swapLoopA pool z lim win 40 st0
  if st.totalIn > U64_MAX ∨ st.totalFee > U64_MAX ∨ st.totalOut > U64_MAX then throw Err.MathOverflow
  pure { amountIn := st.totalIn, fee := st.totalFee, amountOut := st.totalOut, sqrtP := st.sqrtP,
         cur := max MIN_TICK (min MAX_TICK st.tick), liq := st.liq, fgIn := st.fgIn, ticks := st.ticks,
         steps := st.steps, crossed := st.crossed }

def doSwapA (s : State) (owner : Nat) (z : Bool) (amountIn minOut limitArg : Nat) (arrs : List Int) : M (State × Out) := do
  if arrs.length > MAX_SWAP_ARRAYS then throw Err.InvalidTickArraySequence
  if hasDup arrs then throw Err.InvalidTickArraySequence
  if arrs.any (fun a => !(s.arrays.contains a)) then throw Err.IllegalOwner
  let r ← swapEngineA s.pool s.ticks arrs z amountIn (defaultLimit z limitArg)
  if r.amountOut < minOut then throw Err.SlippageExceeded
  let pool' : Pool :=
    { s.pool with sqrtP := r.sqrtP, cur := r.cur, liq := r.liq,
                  fg0 := if z then r.fgIn else s.pool.fg0, fg1 := if z then s.pool.fg1 else r.fgIn }
  let s1 : State := { s with pool := pool', ticks := r.ticks }
  let payIn := r.amountIn + r.fee
  if payIn > U64_MAX then throw Err.MathOverflow
  let s2 ← if payIn > 0 then toVault s1 owner (tokIn z) payIn else pure s1
  let s3 ← if r.amountOut > 0 then fromVault s2 owner (tokOut z) r.amountOut else pure s2
  pure (s3, .swap z r.amountIn r.fee r.amountOut r.steps r.crossed)

/-- The mutant's call: the swap is `doSwapA`, every other call is the model's. -/
def stepA (s : State) (op : Op) : M (State × Out) := do
  dispatchCheck op
  match op with
  | .swap o z a m l arrs => doSwapA s o z a m l arrs
  | _ => stepOp s op

inductive RunA : State → List Op → State → List Out → Prop where
  | nil (s : State) : RunA s [] s []
  | ok {s : State} {ops : List Op} {s₁ : State} {outs : List Out} {op : Op} {s₂ : State} {o : Out} :
      RunA s ops s₁ outs → stepA s₁ op = Except.ok (s₂, o) → RunA s (ops ++ [op]) s₂ (outs ++ [o])
  | err {s : State} {ops : List Op} {s₁ : State} {outs : List Out} {op : Op} {e : Err} :
      RunA s ops s₁ outs → stepA s₁ op = Except.error e → RunA s (ops ++ [op]) s₁ outs

def ReachableA (s : State) : Prop :=
  ∃ (w : World) (p : Nat) (s₀ : State) (ops : List Op) (outs : List Out), w.Fits ∧ initPool w p = Except.ok s₀ ∧ RunA s₀ ops s outs

/-- One call of the mutant: its result, or the state unchanged when it is refused. -/
def stepDA (s : State) (op : Op) : State :=
  match stepA s op with
  | Except.ok (s', _) => s'
  | Except.error _ => s

/-- The state of the witness after the swap, run by the mutant. -/
def wa_state : State := (w_ops ++ [w_swap]).foldl stepDA w_start

/-- The mutant's tick after the swap of the witness (the model's is -129, the tick below the crossed tick -128). -/
theorem zero_step_tick_is_crossed_tick : wa_state.pool.cur = -128 := by decide +kernel

/-- The pinned statement `reachable_liquidity` is false for the mutant: after the swap, the liquidity the pool holds in range is that of the wide position alone (the crossed
    position's liquidity was removed), but the current tick, put back on -128, is inside both positions' ranges. -/
theorem zero_step_liquidity_off_on_instance :
    wa_state.pool.liq = 1000000000000 ∧
    sumLiq (wa_state.positions.filter (fun p => p.lo ≤ wa_state.pool.cur ∧ wa_state.pool.cur < p.hi)) = 2000000000000 := by
  and_intros <;> decide +kernel


theorem stepDA_of_ok {s s2 : State} {op : Op} {o : Out} (h : stepA s op = Except.ok (s2, o)) : stepDA s op = s2 := by
  unfold stepDA; rw [h]

theorem stepDA_of_err {s : State} {op : Op} {e : Err} (h : stepA s op = Except.error e) : stepDA s op = s := by
  unfold stepDA; rw [h]

theorem runA_foldl_rev (s0 : State) (l : List Op) : ∃ outs, RunA s0 l.reverse (l.reverse.foldl stepDA s0) outs := by
  induction l with
  | nil => exact ⟨[], RunA.nil _⟩
  | cons op ops ih =>
    obtain ⟨outs, hr⟩ := ih
    rw [List.reverse_cons, List.foldl_append]
    simp only [List.foldl_cons, List.foldl_nil]
    cases hs : stepA (ops.reverse.foldl stepDA s0) op with
    | ok r =>
      obtain ⟨s2, o⟩ := r
      rw [stepDA_of_ok hs]
      exact ⟨outs ++ [o], RunA.ok hr hs⟩
    | error e =>
      rw [stepDA_of_err hs]
      exact ⟨outs, RunA.err hr hs⟩

theorem runA_foldl (s0 : State) (ops : List Op) : ∃ outs, RunA s0 ops (ops.foldl stepDA s0) outs := by
  have := runA_foldl_rev s0 ops.reverse
  rw [List.reverse_reverse] at this
  exact this

theorem w_init_k : initPool w_world w_price = Except.ok w_start := by
  have hc' : (checkPoolParams w_world.fee_pips w_world.spacing w_price).toOption = some () := by decide +kernel
  have htk' : (tickAtSqrtE w_price).toOption = some 0 := by decide +kernel
  have hc : checkPoolParams w_world.fee_pips w_world.spacing w_price = Except.ok () := by
    cases hh : checkPoolParams w_world.fee_pips w_world.spacing w_price with
    | error e => rw [hh] at hc'; simp [Except.toOption] at hc'
    | ok u => rw [hh] at hc'; try simp [Except.toOption] at hc'
  have htk : tickAtSqrtE w_price = Except.ok 0 := by
    cases hh : tickAtSqrtE w_price with
    | error e => rw [hh] at htk'; simp [Except.toOption] at htk'
    | ok u => rw [hh] at htk'; simp [Except.toOption] at htk'; rw [htk']
  unfold initPool
  rw [hc]
  show (tickAtSqrtE w_price >>= fun cur => pure _) = _
  rw [htk]
  rfl

/-- The state the mutant reaches is reachable for the mutant: same world, same price, the calls of the witness and then the swap. -/
theorem reachableA_wa : ReachableA wa_state := by
  obtain ⟨outs, hr⟩ := runA_foldl w_start (w_ops ++ [w_swap])
  exact ⟨w_world, w_price, w_start, w_ops ++ [w_swap], outs, by unfold World.Fits; decide +kernel, w_init_k, hr⟩

/-- The pinned statement `reachable_liquidity`, for the mutant: false. -/
theorem zero_step_reachable_liquidity_false :
    ¬ (∀ s : State, ReachableA s →
        s.pool.liq = sumLiq (s.positions.filter (fun p => p.lo ≤ s.pool.cur ∧ s.pool.cur < p.hi)) ∧ s.pool.posLiq = sumLiq s.positions) := by
  intro h
  have h1 := (h wa_state reachableA_wa).1
  have h2 := zero_step_liquidity_off_on_instance
  omega

/-- The state the mutant is in just before the swap of the witness: the calls of the witness, run by the mutant's own fold. -/
def wb_state : State := w_ops.foldl stepDA w_start

/-- That state is reachable for the mutant: same world, same price, the calls of the witness. -/
theorem reachableA_wb : ReachableA wb_state := by
  obtain ⟨outs, hr⟩ := runA_foldl w_start w_ops
  exact ⟨w_world, w_price, w_start, w_ops, outs, by unfold World.Fits; decide +kernel, w_init_k, hr⟩

/-- What a call of the witness swap returns from that state: the first fields of its output (direction and crossed list) and the initialized ticks between the start tick and the end tick. -/
def swapParts : Out → Option (Bool × List Int)
  | Out.swap z _ _ _ _ c => some (z, c)
  | _ => none

theorem swapParts_eq {o : Out} {z : Bool} {c : List Int} (h : swapParts o = some (z, c)) :
    ∃ ain fee aout ks, o = Out.swap z ain fee aout ks c := by
  cases o with
  | nothing => simp [swapParts] at h
  | modify a0 a1 => simp [swapParts] at h
  | collect a0 a1 => simp [swapParts] at h
  | swap z' ain fee aout ks c' =>
    simp only [swapParts, Option.some.injEq, Prod.mk.injEq] at h
    obtain ⟨rfl, rfl⟩ := h
    exact ⟨ain, fee, aout, ks, rfl⟩

/-- The mutant's swap of the witness returns, downward, with the crossed list [-128], and the initialized ticks between its start tick and its end tick are none. -/
theorem zero_step_swap_result :
    (stepA wb_state w_swap).toOption.map (fun r => (swapParts r.2, initializedBetween wb_state true wb_state.pool.cur r.1.pool.cur)) =
      some (some (true, [-128]), []) := by
  decide +kernel

/-- The pinned statement `swap_crosses_exactly`, for the mutant: false. Its hypotheses are met by the swap of the witness (the state is reachable for the mutant, and the call returned), and its conclusion is not:
    the swap reports -128 crossed, while the initialized ticks between its start tick and its end tick are none. -/
theorem zero_step_crosses_exactly_false :
    ¬ (∀ (s s' : State) (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int) (ain fee aout : Nat) (ks : List Step) (crossed : List Int),
        ReachableA s → stepA s (.swap o z amt mo lim arrs) = Except.ok (s', .swap z ain fee aout ks crossed) →
        crossed = initializedBetween s z s.pool.cur s'.pool.cur ∧ crossed.length ≤ 16) := by
  intro h
  have hres := zero_step_swap_result
  cases hh : stepA wb_state w_swap with
  | error e => rw [hh] at hres; simp [Except.toOption] at hres
  | ok r =>
    obtain ⟨s', o⟩ := r
    rw [hh] at hres
    have hp : (swapParts o, initializedBetween wb_state true wb_state.pool.cur s'.pool.cur) = (some (true, [-128]), []) :=
      Option.some.inj hres
    obtain ⟨hsw, hib⟩ := Prod.mk.inj hp
    obtain ⟨ain, fee, aout, ks, rfl⟩ := swapParts_eq hsw
    have hstep : stepA wb_state (.swap 0 true 12879040579 0 0 [-5632, 0]) = Except.ok (s', Out.swap true ain fee aout ks [-128]) := hh
    have key := h wb_state s' 0 true 12879040579 0 0 [-5632, 0] ain fee aout ks [-128] reachableA_wb hstep
    rw [hib] at key
    exact absurd key.1 (by simp)


/-! The walk demands an array wholly past the price limit. `next_target` has no test against the limit: for an array whose bit is set and that is not in the list it always refuses, so a swap that
    stops at its limit before the array is refused for not being given it (engine.rs, the lines of `next_target` without the test that answers the band edge when the array's nearest slot is already past the limit). -/

def nextTargetLoopB (pool : Pool) (ticks : Int → Tick) (win : List Int) (z : Bool) (lim : Nat) : Nat → Int → Int → M (Int × Bool)
  | 0, _, _ => throw Err.MathOverflow
  | fuel + 1, cand, start =>
    let sp : Int := (pool.spacing : Int)
    let span : Int := spanOf pool.spacing
    let edge : Int := if z then MIN_TICK else MAX_TICK
    let advance : M (Int × Bool) :=
      match nextInitializedArray pool start z with
      | some next => nextTargetLoopB pool ticks win z lim fuel (if z then next + span - sp else next) next
      | none => pure (edge, false)
    if arrayInitialized pool start then
      if win.contains start then
        let slot : Nat := (Int.ediv (cand - start) sp).toNat
        let found : Option Nat :=
          if z then ((List.range (slot + 1)).reverse).find? (fun k => slotInit pool.spacing ticks start k)
          else ((List.range TICK_ARRAY_SIZE).filter (fun k => slot ≤ k)).find? (fun k => slotInit pool.spacing ticks start k)
        match found with
        | some k => pure (start + (k : Int) * sp, true)
        | none => advance
      else throw Err.InvalidTickArraySequence
    else advance


def nextTargetB (pool : Pool) (ticks : Int → Tick) (win : List Int) (tick : Int) (z : Bool) (lim : Nat) : M (Int × Bool) :=
  let sp : Int := (pool.spacing : Int)
  let aligned := Int.ediv tick sp * sp
  let cand := if z then aligned else aligned + sp
  nextTargetLoopB pool ticks win z lim (bitmapBits pool + 2) cand (tickArrayStartIndex cand pool.spacing)


def swapLoopB (pool : Pool) (z : Bool) (lim : Nat) (win : List Int) : Nat → SwapSt → M SwapSt
  | 0, _ => throw Err.MathOverflow
  | fuel + 1, st =>
    if ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim) then pure st
    else do
      let stepStart := st.sqrtP
      let (nextTick, initialized) ← nextTargetB pool st.ticks win st.tick z lim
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
        if st3.crossings ≥ MAX_CROSSINGS_PER_SWAP then pure st3 else swapLoopB pool z lim win fuel st3
      else if st1.sqrtP ≠ stepStart then do
        let t ← tickAtSqrtE st1.sqrtP
        swapLoopB pool z lim win fuel { st1 with tick := t }
      else swapLoopB pool z lim win fuel st1


def swapEngineB (pool : Pool) (ticks : Int → Tick) (win : List Int) (z : Bool) (amountIn : Nat) (lim : Nat) : M SwapRes := do
  if amountIn = 0 then throw Err.ZeroLiquidity
  let validLim : Bool :=
    if z then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < pool.sqrtP) else decide (pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE)
  if !validLim then throw Err.SqrtPriceOutOfBounds
  let st0 : SwapSt :=
    { ticks := ticks, sqrtP := pool.sqrtP, tick := pool.cur, liq := pool.liq, fgIn := (if z then pool.fg0 else pool.fg1),
      remaining := amountIn, totalIn := 0, totalOut := 0, totalFee := 0, crossings := 0, steps := [], crossed := [] }
  let st ← swapLoopB pool z lim win 40 st0
  if st.totalIn > U64_MAX ∨ st.totalFee > U64_MAX ∨ st.totalOut > U64_MAX then throw Err.MathOverflow
  pure { amountIn := st.totalIn, fee := st.totalFee, amountOut := st.totalOut, sqrtP := st.sqrtP,
         cur := max MIN_TICK (min MAX_TICK st.tick), liq := st.liq, fgIn := st.fgIn, ticks := st.ticks,
         steps := st.steps, crossed := st.crossed }


def doSwapB (s : State) (owner : Nat) (z : Bool) (amountIn minOut limitArg : Nat) (arrs : List Int) : M (State × Out) := do
  if arrs.length > MAX_SWAP_ARRAYS then throw Err.InvalidTickArraySequence
  if hasDup arrs then throw Err.InvalidTickArraySequence
  if arrs.any (fun a => !(s.arrays.contains a)) then throw Err.IllegalOwner
  let r ← swapEngineB s.pool s.ticks arrs z amountIn (defaultLimit z limitArg)
  if r.amountOut < minOut then throw Err.SlippageExceeded
  let pool' : Pool :=
    { s.pool with sqrtP := r.sqrtP, cur := r.cur, liq := r.liq,
                  fg0 := if z then r.fgIn else s.pool.fg0, fg1 := if z then s.pool.fg1 else r.fgIn }
  let s1 : State := { s with pool := pool', ticks := r.ticks }
  let payIn := r.amountIn + r.fee
  if payIn > U64_MAX then throw Err.MathOverflow
  let s2 ← if payIn > 0 then toVault s1 owner (tokIn z) payIn else pure s1
  let s3 ← if r.amountOut > 0 then fromVault s2 owner (tokOut z) r.amountOut else pure s2
  pure (s3, .swap z r.amountIn r.fee r.amountOut r.steps r.crossed)


/-- The mutant's call: the swap is `doSwapB`, every other call is the model's. -/
def stepB (s : State) (op : Op) : M (State × Out) := do
  dispatchCheck op
  match op with
  | .swap o z a m l arrs => doSwapB s o z a m l arrs
  | _ => stepOp s op

inductive RunB : State → List Op → State → List Out → Prop where
  | nil (s : State) : RunB s [] s []
  | ok {s : State} {ops : List Op} {s₁ : State} {outs : List Out} {op : Op} {s₂ : State} {o : Out} :
      RunB s ops s₁ outs → stepB s₁ op = Except.ok (s₂, o) → RunB s (ops ++ [op]) s₂ (outs ++ [o])
  | err {s : State} {ops : List Op} {s₁ : State} {outs : List Out} {op : Op} {e : Err} :
      RunB s ops s₁ outs → stepB s₁ op = Except.error e → RunB s (ops ++ [op]) s₁ outs

def ReachableB (s : State) : Prop :=
  ∃ (w : World) (p : Nat) (s₀ : State) (ops : List Op) (outs : List Out), w.Fits ∧ initPool w p = Except.ok s₀ ∧ RunB s₀ ops s outs

def stepDB (s : State) (op : Op) : State :=
  match stepB s op with
  | Except.ok (s', _) => s'
  | Except.error _ => s

theorem stepDB_of_ok {s s2 : State} {op : Op} {o : Out} (h : stepB s op = Except.ok (s2, o)) : stepDB s op = s2 := by
  unfold stepDB; rw [h]

theorem stepDB_of_err {s : State} {op : Op} {e : Err} (h : stepB s op = Except.error e) : stepDB s op = s := by
  unfold stepDB; rw [h]

theorem runB_foldl_rev (s0 : State) (l : List Op) : ∃ outs, RunB s0 l.reverse (l.reverse.foldl stepDB s0) outs := by
  induction l with
  | nil => exact ⟨[], RunB.nil _⟩
  | cons op ops ih =>
    obtain ⟨outs, hr⟩ := ih
    rw [List.reverse_cons, List.foldl_append]
    simp only [List.foldl_cons, List.foldl_nil]
    cases hs : stepB (ops.reverse.foldl stepDB s0) op with
    | ok r =>
      obtain ⟨s2, o⟩ := r
      rw [stepDB_of_ok hs]
      exact ⟨outs ++ [o], RunB.ok hr hs⟩
    | error e =>
      rw [stepDB_of_err hs]
      exact ⟨outs, RunB.err hr hs⟩

theorem runB_foldl (s0 : State) (ops : List Op) : ∃ outs, RunB s0 ops (ops.foldl stepDB s0) outs := by
  have := runB_foldl_rev s0 ops.reverse
  rw [List.reverse_reverse] at this
  exact this

/-- The state of the instance of the arrays-a-swap-needs witness, reached by the mutant's own calls (they are the model's: only the swap differs). -/
def wcB_state : State := wc_ops.foldl stepDB w_start

theorem reachableB_wc : ReachableB wcB_state := by
  obtain ⟨outs, hr⟩ := runB_foldl w_start wc_ops
  exact ⟨w_world, w_price, w_start, wc_ops, outs, by unfold World.Fits; decide +kernel, w_init_k, hr⟩

/-- The arrays the swap reads on that state are the two it is given (the third lies wholly past the limit), and the mutant refuses the swap over exactly those two. -/
theorem walk_past_limit_instance :
    needed wcB_state true (default_limit true wc_lim) = [0, -5632] ∧
    (match stepB wcB_state wc_swap with | Except.ok _ => false | Except.error e => decide (e = Err.InvalidTickArraySequence)) = true ∧
    (stepB wcB_state wc_swap_all).toOption.isSome = true := by
  and_intros <;> decide +kernel

/-- The pinned statement `swap_has_its_arrays`, for the mutant: false. Its hypotheses are met by the swap over the two arrays the walk needs, and the mutant refuses it for a missing array (the third one, which lies wholly past the limit). -/
theorem walk_past_limit_has_its_arrays_false :
    ¬ (∀ (s : State) (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int),
        ReachableB s → arrs.length ≤ 3 → arrs.Nodup → (∀ a ∈ needed s z (default_limit z lim), a ∈ arrs) →
        stepB s (.swap o z amt mo lim arrs) ≠ Except.error Err.InvalidTickArraySequence) := by
  intro h
  obtain ⟨_, h2, _⟩ := walk_past_limit_instance
  have key := h wcB_state 0 true 100000000000 0 wc_lim [0, -5632] reachableB_wc (by decide) (by decide)
    (by
      have e : needed wcB_state true (default_limit true wc_lim) = [0, -5632] := walk_past_limit_instance.1
      rw [e]
      intro a ha
      exact ha)
  cases hh : stepB wcB_state wc_swap with
  | ok r => rw [hh] at h2; simp at h2
  | error e =>
    rw [hh] at h2
    have he : e = Err.InvalidTickArraySequence := by simpa using h2
    exact key (by rw [← he]; exact hh)

/-- The pinned statement `swap_ignores_unneeded_arrays`, for the mutant: false. Over the three arrays the mutant's walk reads the third, which lies past the limit, and returns; over the two the walk needs
    (the same list with the arrays it does not need taken out) it refuses the swap for a missing array. -/
theorem walk_past_limit_ignores_false :
    ¬ (∀ (s : State) (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int),
        ReachableB s → arrs.Nodup → arrs.length ≤ 3 → (∀ a ∈ arrs, a ∈ s.arrays) →
        stepB s (.swap o z amt mo lim arrs) =
          stepB s (.swap o z amt mo lim (arrs.filter (fun a => decide (a ∈ needed s z (default_limit z lim)))))) := by
  intro h
  obtain ⟨hn, h2, h3⟩ := walk_past_limit_instance
  have key := h wcB_state 0 true 100000000000 0 wc_lim [0, -5632, -11264] reachableB_wc (by decide) (by decide) (by decide +kernel)
  have hf : [0, -5632, -11264].filter (fun a => decide (a ∈ needed wcB_state true (default_limit true wc_lim))) = [0, -5632] := by
    rw [hn]
    decide
  rw [hf] at key
  have hall : stepB wcB_state wc_swap_all = stepB wcB_state wc_swap := key
  rw [hall] at h3
  cases hh : stepB wcB_state wc_swap with
  | ok r => rw [hh] at h2; simp at h2
  | error e => rw [hh] at h3; simp [Except.toOption] at h3


/-- The three refusals the prefix refutation rests on: on that state the copy refuses the call over the two arrays `needed` names, over the first alone and over none. -/
theorem walk_past_limit_refused :
    (stepB wcB_state (Op.swap 0 true 100000000000 0 wc_lim [0, -5632])).toOption.isSome = false ∧
    (stepB wcB_state (Op.swap 0 true 100000000000 0 wc_lim [0])).toOption.isSome = false ∧
    (stepB wcB_state (Op.swap 0 true 100000000000 0 wc_lim [])).toOption.isSome = false := by
  and_intros <;> decide +kernel

/-- The pinned statement `swap_succeeds_with_its_arrays` (the arrays the walk reads for an amount are the first `k` of `needed`), for the mutant: false. On the copy's own state `needed` is [0, -5632]; whichever `k` of 0, 1 and 2 is given, a list that holds the
    first `k` arrays ([], [0] or [0, -5632], distinct, at most three, all exist) gives a call that the copy refuses for a missing array: over [] and [0] for the array 0 or -5632 that they lack, as the model does, and over [0, -5632] because it asks for the third array, which lies wholly past the limit. -/
theorem walk_past_limit_prefix_false :
    ¬ (∀ (s : State) (o : Nat) (z : Bool) (amt lim : Nat), ReachableB s → s.pool.posLiq < 2 ^ 127 →
        (0 < amt ∧ amt ≤ U64_MAX) → lim < 2 ^ 128 → validLimit s z (default_limit z lim) → amt ≤ balTok (balOf s.bal o) (tokIn z) →
        arraysForAmount s z amt (default_limit z lim) ≤ (needed s z (default_limit z lim)).length ∧
          arraysForAmount s z amt (default_limit z lim) ≤ arraysBound s z amt (default_limit z lim) ∧
          ∀ arrs : List Int, arrs.Nodup → arrs.length ≤ 3 → (∀ a ∈ arrs, a ∈ s.arrays) →
            ((∃ s' out, stepB s (.swap o z amt 0 lim arrs) = Except.ok (s', out)) ↔
              ∀ a ∈ (needed s z (default_limit z lim)).take (arraysForAmount s z amt (default_limit z lim)), a ∈ arrs)) := by
  intro h
  obtain ⟨hn, _, _⟩ := walk_past_limit_instance
  obtain ⟨hr2, hr1, hr0⟩ := walk_past_limit_refused
  have hv : validLimit wcB_state true (default_limit true wc_lim) := by unfold validLimit; decide +kernel
  obtain ⟨hk, _, hiff⟩ := h wcB_state 0 true 100000000000 wc_lim reachableB_wc (by decide +kernel) (by decide +kernel) (by decide +kernel) hv
    (by decide +kernel)
  obtain ⟨k, hkdef⟩ : ∃ k, k = arraysForAmount wcB_state true 100000000000 (default_limit true wc_lim) := ⟨_, rfl⟩
  rw [← hkdef] at hk hiff
  rw [hn] at hk hiff
  have hk' : k ≤ 2 := by simpa using hk
  have hk2 : k = 0 ∨ k = 1 ∨ k = 2 := by omega
  rcases hk2 with rfl | rfl | rfl
  · obtain ⟨s', out, hs⟩ := (hiff [] (by decide) (by decide) (by decide +kernel)).mpr (by intro a ha; simp at ha)
    rw [hs] at hr0
    simp [Except.toOption] at hr0
  · obtain ⟨s', out, hs⟩ := (hiff [0] (by decide) (by decide) (by decide +kernel)).mpr (by decide +kernel)
    rw [hs] at hr1
    simp [Except.toOption] at hr1
  · obtain ⟨s', out, hs⟩ := (hiff [0, -5632] (by decide) (by decide) (by decide +kernel)).mpr (by decide +kernel)
    rw [hs] at hr2
    simp [Except.toOption] at hr2


/-! The fee over-credit of the early engine. A tick that flipped empty had its outside values zeroed inside `Tick::update`, before `modify_position` took the position's fees from the ticks, so a position that was
    funded in a pool that had earned fees, and emptied at once, was credited about its liquidity times the global growth divided by 2^64 out of nothing (and could collect it). The fix zeroes a tick that flipped
    empty after the fees are taken (`clearTick`). Here the tick is zeroed in the update, as it was, and `modifyPosition` has no later clearing. -/

def tickUpdateC (t : Tick) (delta : Int) (isUpper : Bool) (tickIndex cur : Int) (g0 g1 : Nat) : M (Tick × Bool) := do
  let grossAfter ← addLiqE t.gross delta
  let t1 : Tick := if t.gross = 0 ∧ tickIndex ≤ cur then { t with out0 := g0, out1 := g1 } else t
  let net' : Int := if isUpper then t1.net - delta else t1.net + delta
  if net' < I128_MIN ∨ I128_MAX < net' then throw Err.MathOverflow
  let t2 : Tick := if grossAfter = 0 then { t1 with out0 := 0, out1 := 0 } else t1
  pure ({ t2 with gross := grossAfter, net := net' }, (grossAfter == 0) != (t.gross == 0))

def updTickC (pool : Pool) (win : List Int) (delta : Int) (tk : Int → Tick) (tick : Int) (isUpper : Bool) :
    M ((Int → Tick) × Tick × Bool) := do
  let start ← arrayFor win tick pool.spacing
  let t ← readTick pool.spacing tk start tick
  let (t', flipped) ← tickUpdateC t delta isUpper tick pool.cur pool.fg0 pool.fg1
  let tk' ← writeTick pool.spacing tk start tick t'
  pure (tk', t', flipped)

def modifyPositionC (pool : Pool) (ticks : Int → Tick) (p : Position) (win : List Int) (delta : Int) : M ModRes := do
  let tl := p.lo
  let tu := p.hi
  let newPosLiq ← addLiqE p.liq delta
  let (ticks1, lower, lowerFlipped) ← updTickC pool win delta ticks tl false
  let (ticks2, upper, upperFlipped) ← updTickC pool win delta ticks1 tu true
  let (in0, in1) := feeGrowthInsideFromTicks lower upper tl tu pool.cur pool.fg0 pool.fg1
  let p1 ← p.updateFees in0 in1
  let p2 : Position := { p1 with liq := newPosLiq }
  let posLiq ← addLiqE pool.posLiq delta
  let liq ← if tl ≤ pool.cur ∧ pool.cur < tu then addLiqE pool.liq delta else pure pool.liq
  let pool1 : Pool := { pool with posLiq := posLiq, liq := liq }
  let pool2 ← markArray pool win ticks2 pool1 tl lowerFlipped
  let pool3 ← markArray pool win ticks2 pool2 tu upperFlipped
  let (a0, a1) ← amountsForLiquidity pool.sqrtP pool.cur tl tu delta.natAbs (decide (0 ≤ delta))
  pure { pool := pool3, pos := p2, ticks := ticks2, a0 := a0, a1 := a1 }

def doModifyC (s : State) (owner : Nat) (lo hi : Int) (delta : Int) (b0 b1 : Nat) (la ua : Int) : M (State × Out) := do
  let p ← orErr Err.IllegalOwner (s.find (owner, lo, hi))
  if !(s.arrays.contains la) then throw Err.IllegalOwner
  if !(la == ua) && !(s.arrays.contains ua) then throw Err.IllegalOwner
  let win : List Int := if la == ua then [la] else [la, ua]
  let r ← modifyPositionC s.pool s.ticks p win delta
  if r.a0 > U64_MAX ∨ r.a1 > U64_MAX then throw Err.MathOverflow
  let within : Bool :=
    if 0 ≤ delta then decide (r.a0 ≤ b0 ∧ r.a1 ≤ b1) else decide (b0 ≤ r.a0 ∧ b1 ≤ r.a1)
  if !within then throw Err.SlippageExceeded
  let s1 : State := { s with pool := r.pool, ticks := r.ticks, positions := replacePos s.positions p r.pos }
  let s2 ← if r.a0 = 0 then pure s1 else if 0 ≤ delta then toVault s1 owner .t0 r.a0 else fromVault s1 owner .t0 r.a0
  let s3 ← if r.a1 = 0 then pure s2 else if 0 ≤ delta then toVault s2 owner .t1 r.a1 else fromVault s2 owner .t1 r.a1
  pure (s3, .modify r.a0 r.a1)

/-- The mutant's call: a liquidity change is `doModifyC`, every other call is the model's. -/
def stepC (s : State) (op : Op) : M (State × Out) := do
  dispatchCheck op
  match op with
  | .increase o lo hi d m0 m1 la ua => doModifyC s o lo hi (d : Int) m0 m1 la ua
  | .decrease o lo hi d m0 m1 la ua => doModifyC s o lo hi (-(d : Int)) m0 m1 la ua
  | _ => stepOp s op

inductive RunC : State → List Op → State → List Out → Prop where
  | nil (s : State) : RunC s [] s []
  | ok {s : State} {ops : List Op} {s₁ : State} {outs : List Out} {op : Op} {s₂ : State} {o : Out} :
      RunC s ops s₁ outs → stepC s₁ op = Except.ok (s₂, o) → RunC s (ops ++ [op]) s₂ (outs ++ [o])
  | err {s : State} {ops : List Op} {s₁ : State} {outs : List Out} {op : Op} {e : Err} :
      RunC s ops s₁ outs → stepC s₁ op = Except.error e → RunC s (ops ++ [op]) s₁ outs

def ReachableC (s : State) : Prop :=
  ∃ (w : World) (p : Nat) (s₀ : State) (ops : List Op) (outs : List Out), w.Fits ∧ initPool w p = Except.ok s₀ ∧ RunC s₀ ops s outs

def stepDC (s : State) (op : Op) : State :=
  match stepC s op with
  | Except.ok (s', _) => s'
  | Except.error _ => s

def runStepC (acc : State × List Out) (op : Op) : State × List Out :=
  match stepC acc.1 op with
  | Except.ok (s', o) => (s', acc.2 ++ [o])
  | Except.error _ => acc

theorem stepDC_of_ok {s s2 : State} {op : Op} {o : Out} (h : stepC s op = Except.ok (s2, o)) : stepDC s op = s2 := by
  unfold stepDC; rw [h]

theorem stepDC_of_err {s : State} {op : Op} {e : Err} (h : stepC s op = Except.error e) : stepDC s op = s := by
  unfold stepDC; rw [h]

theorem runC_foldl_rev (s0 : State) (l : List Op) : ∃ outs, RunC s0 l.reverse (l.reverse.foldl stepDC s0) outs := by
  induction l with
  | nil => exact ⟨[], RunC.nil _⟩
  | cons op ops ih =>
    obtain ⟨outs, hr⟩ := ih
    rw [List.reverse_cons, List.foldl_append]
    simp only [List.foldl_cons, List.foldl_nil]
    cases hs : stepC (ops.reverse.foldl stepDC s0) op with
    | ok r =>
      obtain ⟨s2, o⟩ := r
      rw [stepDC_of_ok hs]
      exact ⟨outs ++ [o], RunC.ok hr hs⟩
    | error e =>
      rw [stepDC_of_err hs]
      exact ⟨outs, RunC.err hr hs⟩

theorem runC_foldl (s0 : State) (ops : List Op) : ∃ outs, RunC s0 ops (ops.foldl stepDC s0) outs := by
  have := runC_foldl_rev s0 ops.reverse
  rw [List.reverse_reverse] at this
  exact this

theorem runC_fold (s0 : State) : ∀ (ops pre : List Op) (acc : State × List Out), RunC s0 pre acc.1 acc.2 →
    RunC s0 (pre ++ ops) (ops.foldl runStepC acc).1 (ops.foldl runStepC acc).2 := by
  intro ops
  induction ops with
  | nil =>
    intro pre acc h
    rw [List.append_nil]
    exact h
  | cons op ops ih =>
    intro pre acc h
    have hstep : RunC s0 (pre ++ [op]) (runStepC acc op).1 (runStepC acc op).2 := by
      unfold runStepC
      cases hs : stepC acc.1 op with
      | ok r =>
        obtain ⟨s2, o⟩ := r
        exact RunC.ok h hs
      | error e => exact RunC.err h hs
    have := ih (pre ++ [op]) (runStepC acc op) hstep
    rw [List.append_assoc] at this
    exact this

/-- The state of the instance, run by the mutant: a funded position (the wide one) earns fees from a swap, a third position over [-64, 64] is opened, funded with 10^12 liquidity and emptied of the same. -/
def wm_inc : Op := Op.increase 0 (-64) 64 1000000000000 1000000000000000 1000000000000000 (-5632) 0
def wm_dec : Op := Op.decrease 0 (-64) 64 1000000000000 0 0 (-5632) 0
def wc1_state : State := (w_ops ++ [wf_swap]).foldl stepDC w_start
def wc2_state : State := stepDC wc1_state wf_open
def wc3_state : State := stepDC wc2_state wm_inc
def wc4_state : State := stepDC wc3_state wm_dec
def wm_ops : List Op := w_ops ++ [wf_swap, wf_open, wm_inc, wm_dec, wf_col]

def isModify : Out → Bool
  | Out.modify _ _ => true
  | _ => false

theorem stepC_modify_of {s : State} {op : Op} (h : (stepC s op).toOption.map (fun r => isModify r.2) = some true) :
    ∃ (s' : State) (a0 a1 : Nat), stepC s op = Except.ok (s', Out.modify a0 a1) := by
  cases hh : stepC s op with
  | error e => rw [hh] at h; simp [Except.toOption] at h
  | ok r =>
    obtain ⟨s', o⟩ := r
    rw [hh] at h
    cases o with
    | modify a0 a1 => exact ⟨s', a0, a1, rfl⟩
    | nothing => simp [Except.toOption, isModify] at h
    | collect a0 a1 => simp [Except.toOption, isModify] at h
    | swap z a b c d e => simp [Except.toOption, isModify] at h

theorem reachableC_stepD {s : State} (h : ReachableC s) {op : Op} (hs : (stepC s op).toOption.isSome = true) : ReachableC (stepDC s op) := by
  obtain ⟨w, p, s0, ops, outs, hw, hi, hr⟩ := h
  cases hh : stepC s op with
  | error e => rw [hh] at hs; simp [Except.toOption] at hs
  | ok r =>
    obtain ⟨s2, o⟩ := r
    rw [stepDC_of_ok hh]
    exact ⟨w, p, s0, ops ++ [op], outs ++ [o], hw, hi, RunC.ok hr hh⟩

theorem w_init_c : initPool w_world w_price = Except.ok w_start := w_init_k

theorem reachableC_foldl (ops : List Op) : ReachableC (ops.foldl stepDC w_start) := by
  obtain ⟨outs, hr⟩ := runC_foldl w_start ops
  exact ⟨w_world, w_price, w_start, ops, outs, by unfold World.Fits; decide +kernel, w_init_k, hr⟩

/-- The kernel-checked facts about the instance: the position over [-64, 64] is empty and owed nothing before it is funded; the mutant's engine owes it something after it is funded and emptied. -/
theorem over_credit_instance :
    (wc2_state.find (0, -64, 64)).map (fun p => (p.liq, p.owed0, p.owed1)) = some (0, 0, 0) ∧
    (wc4_state.find (0, -64, 64)).map (fun p => (p.liq, decide (0 < p.owed0))) = some (0, true) ∧
    (stepC wc2_state wm_inc).toOption.map (fun r => isModify r.2) = some true ∧
    (stepC wc3_state wm_dec).toOption.map (fun r => isModify r.2) = some true := by
  and_intros <;> decide +kernel

/-- The pinned statement `open_then_close_credits_nothing`, for the mutant: false. The position over [-64, 64] is empty, an increase of 10^12 and a decrease of the same both return, and the position is then
    owed fees it never earned. -/
theorem over_credit_open_then_close_false :
    ¬ (∀ (s s₁ s₂ : State) (w : Nat) (lo hi : Int) (d m0 m1 : Nat) (la ua : Int) (a0 a1 b0 b1 : Nat) (p : Position),
        ReachableC s → s.find (w, lo, hi) = some p → p.liq = 0 →
        stepC s (Op.increase w lo hi d m0 m1 la ua) = Except.ok (s₁, Out.modify a0 a1) →
        stepC s₁ (Op.decrease w lo hi d 0 0 la ua) = Except.ok (s₂, Out.modify b0 b1) →
        b0 ≤ a0 ∧ b1 ≤ a1 ∧ ∃ p₂, s₂.find (w, lo, hi) = some p₂ ∧ p₂.owed0 = p.owed0 ∧ p₂.owed1 = p.owed1) := by
  intro h
  obtain ⟨h1', h2, h3, h4⟩ := over_credit_instance
  have hr2 : ReachableC wc2_state := reachableC_stepD (reachableC_foldl (w_ops ++ [wf_swap])) (by decide +kernel)
  obtain ⟨s₁, a0, a1, e1⟩ := stepC_modify_of h3
  have es1 : s₁ = wc3_state := (stepDC_of_ok e1).symm
  rw [es1] at e1
  obtain ⟨s₂, b0, b1, e2⟩ := stepC_modify_of h4
  have es2 : s₂ = wc4_state := (stepDC_of_ok e2).symm
  rw [es2] at e2
  obtain ⟨pC, hfind⟩ : ∃ pC, wc2_state.find (0, -64, 64) = some pC := by
    cases hh : wc2_state.find (0, -64, 64) with
    | none => rw [hh] at h1'; simp at h1'
    | some p => exact ⟨p, rfl⟩
  have hpC : pC.liq = 0 ∧ pC.owed0 = 0 ∧ pC.owed1 = 0 := by
    rw [hfind] at h1'
    simpa using h1'
  have key := h wc2_state wc3_state wc4_state 0 (-64) 64 1000000000000 1000000000000000 1000000000000000 (-5632) 0 a0 a1 b0 b1 pC hr2 hfind hpC.1 e1 e2
  obtain ⟨_, _, p₂, hf2, ho0, ho1⟩ := key
  rw [hf2] at h2
  simp at h2
  omega

/-- The pinned statement `modify_conserves`, for the mutant: false. The decrease of the funded position over [-64, 64] returns, and the fees it is owed afterwards are not what it was owed plus what it had pending. -/
theorem over_credit_modify_conserves_false :
    ¬ (∀ (s s' : State) (op : Op) (a0 a1 : Nat) (w : Nat) (lo hi : Int) (d b0 b1 : Nat) (la ua : Int) (up : Bool),
        ReachableC s → op = (if up then Op.increase w lo hi d b0 b1 la ua else Op.decrease w lo hi d b0 b1 la ua) →
        stepC s op = Except.ok (s', Out.modify a0 a1) → ∀ p : Position, s.find (w, lo, hi) = some p →
        ∃ p', s'.find (w, lo, hi) = some p' ∧ (p'.liq : Int) = p.liq + liqDelta up d ∧ (s'.pool.posLiq : Int) = s.pool.posLiq + liqDelta up d ∧
          (s'.pool.liq : Int) = s.pool.liq + (if p.lo ≤ s.pool.cur ∧ s.pool.cur < p.hi then liqDelta up d else 0) ∧
          s'.pool.cur = s.pool.cur ∧ s'.pool.sqrtP = s.pool.sqrtP ∧ s'.pool.fg0 = s.pool.fg0 ∧ s'.pool.fg1 = s.pool.fg1 ∧
          amountsForLiquidity s.pool.sqrtP s.pool.cur lo hi d (decide (0 ≤ liqDelta up d)) = Except.ok (a0, a1) ∧
          (0 ≤ liqDelta up d → s'.vault0 = s.vault0 + a0 ∧ s'.vault1 = s.vault1 + a1) ∧
          (liqDelta up d < 0 → s'.vault0 + a0 = s.vault0 ∧ s'.vault1 + a1 = s.vault1) ∧
          p'.owed0 = p.owed0 + pending s p Tok.t0 ∧ p'.owed1 = p.owed1 + pending s p Tok.t1 ∧
          pending s' p' Tok.t0 = 0 ∧ pending s' p' Tok.t1 = 0 ∧
          (∀ q ∈ s.positions, q.key ≠ p.key → q ∈ s'.positions ∧ pending s' q Tok.t0 = pending s q Tok.t0 ∧ pending s' q Tok.t1 = pending s q Tok.t1)) := by
  intro h
  obtain ⟨_, h2, h3, h4⟩ := over_credit_instance
  have hr3 : ReachableC wc3_state :=
    reachableC_stepD (reachableC_stepD (reachableC_foldl (w_ops ++ [wf_swap])) (by decide +kernel)) (by decide +kernel)
  obtain ⟨s₁, a0, a1, e1⟩ := stepC_modify_of h3
  have es1 : s₁ = wc3_state := (stepDC_of_ok e1).symm
  rw [es1] at e1
  obtain ⟨s₂, b0, b1, e2⟩ := stepC_modify_of h4
  have es2 : s₂ = wc4_state := (stepDC_of_ok e2).symm
  rw [es2] at e2
  have hk : (wc3_state.find (0, -64, 64)).map (fun p => (p.owed0, pending wc3_state p Tok.t0)) = some (0, 0) := by decide +kernel
  obtain ⟨pC, hfind⟩ : ∃ pC, wc3_state.find (0, -64, 64) = some pC := by
    cases hh : wc3_state.find (0, -64, 64) with
    | none => rw [hh] at hk; simp at hk
    | some p => exact ⟨p, rfl⟩
  have hpC : pC.owed0 = 0 ∧ pending wc3_state pC Tok.t0 = 0 := by
    rw [hfind] at hk
    simpa using hk
  have key := h wc3_state wc4_state (Op.decrease 0 (-64) 64 1000000000000 0 0 (-5632) 0) b0 b1 0 (-64) 64 1000000000000 0 0 (-5632) 0 false hr3 rfl e2 pC hfind
  obtain ⟨p', hf', _, _, _, _, _, _, _, _, _, _, hov, _⟩ := key
  rw [hf'] at h2
  simp at h2
  omega

/-- The pinned statement `fees_owed_le_paid`, for the mutant: false. Over the history of the instance, the positions are owed and have collected more than the swap paid. -/
theorem over_credit_fees_owed_false :
    ¬ (∀ (w : World) (p : Nat) (s₀ s : State) (ops : List Op) (outs : List Out),
        initPool w p = Except.ok s₀ → RunC s₀ ops s outs → ∀ x : Tok,
        sumN s.positions (fun q => q.owed x + pending s q x) + collected outs x ≤ feesIn outs x) := by
  intro h
  have hrun := runC_fold w_start wm_ops [] (w_start, []) (RunC.nil _)
  rw [List.nil_append] at hrun
  have key := h w_world w_price w_start _ wm_ops _ w_init_k hrun Tok.t0
  have hk : feesIn (wm_ops.foldl runStepC (w_start, [])).2 Tok.t0 <
      sumN (wm_ops.foldl runStepC (w_start, [])).1.positions (fun q => q.owed Tok.t0 + pending (wm_ops.foldl runStepC (w_start, [])).1 q Tok.t0) +
        collected (wm_ops.foldl runStepC (w_start, [])).2 Tok.t0 := by
    decide +kernel
  omega

/-- The kernel-checked facts for the solvency statements, on the same state: the vault of token 0 holds more than the principals the positions would be paid out (the fee obligations are what it cannot cover), and
    less than the payouts together with what the positions are owed and have pending, and, as fractions, less than the exact principals together with the exact fee claims. -/
theorem over_credit_vault_instance :
    sumN wc4_state.positions (fun q => payOut wc4_state q Tok.t0) ≤ wc4_state.vault0 ∧
    wc4_state.vault0 < sumN wc4_state.positions (fun q => payOut wc4_state q Tok.t0 + q.owed Tok.t0 + pending wc4_state q Tok.t0) ∧
    wc4_state.vault0 * (frSum (wc4_state.positions.map (fun q => Fr.add (exactPrincipal wc4_state q Tok.t0) (feeClaim wc4_state q Tok.t0)))).d <
      (frSum (wc4_state.positions.map (fun q => Fr.add (exactPrincipal wc4_state q Tok.t0) (feeClaim wc4_state q Tok.t0)))).n := by
  and_intros <;> decide +kernel

theorem reachableC_wc4 : ReachableC wc4_state :=
  reachableC_stepD (reachableC_stepD (reachableC_stepD (reachableC_foldl (w_ops ++ [wf_swap])) (by decide +kernel)) (by decide +kernel)) (by decide +kernel)

/-- The pinned statement `vault_covers_payouts`, for the mutant: false. After the position over [-64, 64] is funded and emptied, it is owed fees it never earned, and the vault of token 0 holds less than the payouts together
    with what the positions are owed and have pending, though it holds more than the payouts alone. -/
theorem over_credit_vault_covers_false :
    ¬ (∀ (s : State), ReachableC s → ∀ x : Tok,
        (∀ q ∈ s.positions, ∃ a0 a1, amountsForLiquidity s.pool.sqrtP s.pool.cur q.lo q.hi q.liq false = Except.ok (a0, a1)) ∧
        sumN s.positions (fun q => payOut s q x + q.owed x + pending s q x) ≤ s.vault x) := by
  intro h
  have h2 := (h wc4_state reachableC_wc4 Tok.t0).2
  have hi := over_credit_vault_instance
  have h0 : wc4_state.vault Tok.t0 = wc4_state.vault0 := rfl
  rw [h0] at h2
  have h3 := hi.2.1
  omega

/-- The pinned statement `vault_covers_exact`, for the mutant: false, on the same state. -/
theorem over_credit_vault_exact_false :
    ¬ (∀ (s : State), ReachableC s → ∀ x : Tok,
        (frSum (s.positions.map (fun q => Fr.add (exactPrincipal s q x) (feeClaim s q x)))).LeNat (s.vault x)) := by
  intro h
  have h2 := h wc4_state reachableC_wc4 Tok.t0
  have hi := over_credit_vault_instance
  have h0 : wc4_state.vault Tok.t0 = wc4_state.vault0 := rfl
  rw [h0] at h2
  unfold Fr.LeNat at h2
  have h4 := hi.2.2
  omega

/-! A deposit that never reaches the vault. A liquidity increase takes the tokens out of the user's account but does not put them into the vault (the transfer into the vault is left out), so a position is funded
    and the vault holds nothing for it. The mutant's liquidity change is the model's, with the vault balances put back as they were when the liquidity goes up. -/

def doModifyE (s : State) (owner : Nat) (lo hi : Int) (delta : Int) (b0 b1 : Nat) (la ua : Int) : M (State × Out) := do
  let (s', out) ← doModify s owner lo hi delta b0 b1 la ua
  if 0 ≤ delta then pure ({ s' with vault0 := s.vault0, vault1 := s.vault1 }, out) else pure (s', out)

def stepE (s : State) (op : Op) : M (State × Out) := do
  dispatchCheck op
  match op with
  | .increase o lo hi d m0 m1 la ua => doModifyE s o lo hi (d : Int) m0 m1 la ua
  | .decrease o lo hi d m0 m1 la ua => doModifyE s o lo hi (-(d : Int)) m0 m1 la ua
  | _ => stepOp s op

inductive RunE : State → List Op → State → List Out → Prop where
  | nil (s : State) : RunE s [] s []
  | ok {s : State} {ops : List Op} {s₁ : State} {outs : List Out} {op : Op} {s₂ : State} {o : Out} :
      RunE s ops s₁ outs → stepE s₁ op = Except.ok (s₂, o) → RunE s (ops ++ [op]) s₂ (outs ++ [o])
  | err {s : State} {ops : List Op} {s₁ : State} {outs : List Out} {op : Op} {e : Err} :
      RunE s ops s₁ outs → stepE s₁ op = Except.error e → RunE s (ops ++ [op]) s₁ outs

def ReachableE (s : State) : Prop :=
  ∃ (w : World) (p : Nat) (s₀ : State) (ops : List Op) (outs : List Out), w.Fits ∧ initPool w p = Except.ok s₀ ∧ RunE s₀ ops s outs

def stepDE (s : State) (op : Op) : State :=
  match stepE s op with
  | Except.ok (s', _) => s'
  | Except.error _ => s

theorem stepDE_of_ok {s s2 : State} {op : Op} {o : Out} (h : stepE s op = Except.ok (s2, o)) : stepDE s op = s2 := by
  unfold stepDE; rw [h]

theorem stepDE_of_err {s : State} {op : Op} {e : Err} (h : stepE s op = Except.error e) : stepDE s op = s := by
  unfold stepDE; rw [h]

theorem runE_foldl_rev (s0 : State) (l : List Op) : ∃ outs, RunE s0 l.reverse (l.reverse.foldl stepDE s0) outs := by
  induction l with
  | nil => exact ⟨[], RunE.nil _⟩
  | cons op ops ih =>
    obtain ⟨outs, hr⟩ := ih
    rw [List.reverse_cons, List.foldl_append]
    simp only [List.foldl_cons, List.foldl_nil]
    cases hs : stepE (ops.reverse.foldl stepDE s0) op with
    | ok r =>
      obtain ⟨s2, o⟩ := r
      rw [stepDE_of_ok hs]
      exact ⟨outs ++ [o], RunE.ok hr hs⟩
    | error e =>
      rw [stepDE_of_err hs]
      exact ⟨outs, RunE.err hr hs⟩

theorem runE_foldl (s0 : State) (ops : List Op) : ∃ outs, RunE s0 ops (ops.foldl stepDE s0) outs := by
  have := runE_foldl_rev s0 ops.reverse
  rw [List.reverse_reverse] at this
  exact this

/-- The first instance's two funded positions, with the mutant's deposits. -/
def wd_state : State := w_ops.foldl stepDE w_start

theorem reachableE_wd : ReachableE wd_state := by
  obtain ⟨outs, hr⟩ := runE_foldl w_start w_ops
  exact ⟨w_world, w_price, w_start, w_ops, outs, by unfold World.Fits; decide +kernel, w_init_k, hr⟩

/-- The kernel-checked facts about the instance: both positions are funded with 10^12 liquidity, the vaults hold nothing, and what the positions would be paid out of token 0 is more than 0 (and so is the exact principal). -/
theorem missing_deposit_instance :
    wd_state.positions.map (fun p => p.liq) = [1000000000000, 1000000000000] ∧ wd_state.vault0 = 0 ∧
    0 < sumN wd_state.positions (fun q => payOut wd_state q Tok.t0 + q.owed Tok.t0 + pending wd_state q Tok.t0) ∧
    wd_state.vault0 * (frSum (wd_state.positions.map (fun q => Fr.add (exactPrincipal wd_state q Tok.t0) (feeClaim wd_state q Tok.t0)))).d <
      (frSum (wd_state.positions.map (fun q => Fr.add (exactPrincipal wd_state q Tok.t0) (feeClaim wd_state q Tok.t0)))).n := by
  and_intros <;> decide +kernel

/-- The pinned statement `vault_covers_payouts`, for the mutant: false. In its reachable state with two funded positions the vault of token 0 holds nothing and the positions would be paid out more. -/
theorem missing_deposit_payouts_false :
    ¬ (∀ (s : State), ReachableE s → ∀ x : Tok,
        (∀ q ∈ s.positions, ∃ a0 a1, amountsForLiquidity s.pool.sqrtP s.pool.cur q.lo q.hi q.liq false = Except.ok (a0, a1)) ∧
        sumN s.positions (fun q => payOut s q x + q.owed x + pending s q x) ≤ s.vault x) := by
  intro h
  have h2 := (h wd_state reachableE_wd Tok.t0).2
  have hi := missing_deposit_instance
  have h0 : wd_state.vault Tok.t0 = 0 := hi.2.1
  rw [h0] at h2
  have h3 := hi.2.2.1
  omega

/-- The pinned statement `vault_covers_exact`, for the mutant: false, on the same state. -/
theorem missing_deposit_exact_false :
    ¬ (∀ (s : State), ReachableE s → ∀ x : Tok,
        (frSum (s.positions.map (fun q => Fr.add (exactPrincipal s q x) (feeClaim s q x)))).LeNat (s.vault x)) := by
  intro h
  have h2 := h wd_state reachableE_wd Tok.t0
  have hi := missing_deposit_instance
  have h0 : wd_state.vault Tok.t0 = 0 := hi.2.1
  rw [h0] at h2
  unfold Fr.LeNat at h2
  have h4 := hi.2.2.2
  have h5 : wd_state.vault0 = 0 := hi.2.1
  rw [h5] at h4
  omega

/-! The exit of every position, for the same copy. The exit is the model's (`exitOne`, `exitAll`) with the copy's step. -/

def exitOneE (s : State) (k : Nat × Int × Int) : M State := do
  let p ← orErr Err.IllegalOwner (s.find k)
  let la := tickArrayStartIndex p.lo s.pool.spacing
  let ua := tickArrayStartIndex p.hi s.pool.spacing
  let s1 : State ←
    if p.liq ≠ 0 then do
      let (s', _) ← stepE s (.decrease p.owner p.lo p.hi p.liq 0 0 la ua)
      pure s'
    else pure s
  let (s2, _) ← stepE s1 (.collect p.owner p.lo p.hi)
  let (s3, _) ← stepE s2 (.close p.owner p.lo p.hi)
  pure s3

def exitAllE (s : State) : List (Nat × Int × Int) → M State
  | [] => pure s
  | k :: ks => do
      let s' ← exitOneE s k
      exitAllE s' ks

/-- On the first instance with the copy's deposits (the vault of token 0 holds nothing) the exit of the wide position is refused: the vault cannot pay what the position is owed. -/
theorem missing_deposit_exit_instance : (exitAllE wd_state [(0, -640, 640)]).toOption.isNone = true := by
  decide +kernel

/-- The pinned statement `everyone_can_exit`, for the mutant: false. The state is reachable for the copy, its position liquidity is below 2^127, the key exists, and the exit is refused. -/
theorem missing_deposit_exit_false :
    ¬ (∀ (s : State), ReachableE s → s.pool.posLiq < 2 ^ 127 → ∀ (order : List (Nat × Int × Int)), order.Nodup →
        (∀ k ∈ order, (s.find k).isSome) → ∃ s', exitAllE s order = Except.ok s' ∧ ∀ k ∈ order, s'.find k = none) := by
  intro h
  obtain ⟨s', hs', _⟩ := h wd_state reachableE_wd (by decide +kernel) [(0, -640, 640)] (by decide +kernel) (by decide +kernel)
  have hi := missing_deposit_exit_instance
  rw [hs'] at hi
  simp [Except.toOption] at hi

/-! The swaps of the same copy. A pool whose vaults were never credited cannot pay a swap out: the call is refused for a lack of tokens in the vault, which is neither a missing array nor an argument the program refuses. -/

def wd_swap : Op := Op.swap 0 true 1000000 0 0 [-5632, 0]

/-- On the first instance with the copy's deposits (the vault of token 1 holds nothing) a swap of 1,000,000 of token 0 over the two arrays it reads is refused with `Token(Custom(1))`, not enough tokens in the vault. -/
theorem missing_deposit_swap_instance :
    (match stepE wd_state wd_swap with | Except.ok _ => false | Except.error e => decide (e = Err.TokenInsufficientFunds)) = true := by
  decide +kernel

/-- The pinned statement `swap_only_refused_for_arrays`, for the mutant: false. The state is reachable for the copy, its position liquidity is below 2^127, the swap is valid (not zero, a `u64`, the default limit, two arrays that exist, an owner
    holding the amount), and the call is neither accepted nor refused with `InvalidTickArraySequence`. -/
theorem missing_deposit_swap_only_arrays_false :
    ¬ (∀ (s : State), ReachableE s → s.pool.posLiq < 2 ^ 127 → ∀ (o : Nat) (z : Bool) (amt lim : Nat) (arrs : List Int),
        (0 < amt ∧ amt ≤ U64_MAX) → lim < 2 ^ 128 → validLimit s z (default_limit z lim) → (∀ a ∈ arrs, a ∈ s.arrays) →
        amt ≤ balTok (balOf s.bal o) (tokIn z) →
        (∃ s' out, stepE s (Op.swap o z amt 0 lim arrs) = Except.ok (s', out)) ∨
          stepE s (Op.swap o z amt 0 lim arrs) = Except.error Err.InvalidTickArraySequence) := by
  intro h
  have hv : validLimit wd_state true (default_limit true 0) := by unfold validLimit; decide +kernel
  have h1 := h wd_state reachableE_wd (by decide +kernel) 0 true 1000000 0 [-5632, 0] (by decide +kernel) (by decide +kernel) hv
    (by decide +kernel) (by decide +kernel)
  have hi := missing_deposit_swap_instance
  unfold wd_swap at hi
  rcases h1 with ⟨s', out, hs⟩ | hs
  · rw [hs] at hi
    simp at hi
  · rw [hs] at hi
    simp at hi

/-- The pinned statement `swap_succeeds_with_its_arrays`, for the mutant: false, on the same call. On the first instance with the copy's deposits `needed` is [0, -5632], so `k` is 0, 1 or 2, and for each the list that holds the first `k` arrays
    ([], [0] or [0, -5632], distinct, at most three, all exist) gives a call the copy refuses (for a missing array over the first two, and for the empty vault over the two arrays). -/
theorem missing_deposit_swap_succeeds_false :
    ¬ (∀ (s : State), ReachableE s → s.pool.posLiq < 2 ^ 127 → ∀ (o : Nat) (z : Bool) (amt lim : Nat),
        (0 < amt ∧ amt ≤ U64_MAX) → lim < 2 ^ 128 → validLimit s z (default_limit z lim) → amt ≤ balTok (balOf s.bal o) (tokIn z) →
        arraysForAmount s z amt (default_limit z lim) ≤ (needed s z (default_limit z lim)).length ∧
          ∀ arrs : List Int, arrs.Nodup → arrs.length ≤ 3 → (∀ a ∈ arrs, a ∈ s.arrays) →
            ((∃ s' out, stepE s (Op.swap o z amt 0 lim arrs) = Except.ok (s', out)) ↔
              ∀ a ∈ (needed s z (default_limit z lim)).take (arraysForAmount s z amt (default_limit z lim)), a ∈ arrs)) := by
  intro h
  have hv : validLimit wd_state true (default_limit true 0) := by unfold validLimit; decide +kernel
  have hn : needed wd_state true (default_limit true 0) = [0, -5632] := by decide +kernel
  have hr0 : (stepE wd_state (Op.swap 0 true 1000000 0 0 [])).toOption.isSome = false := by decide +kernel
  have hr1 : (stepE wd_state (Op.swap 0 true 1000000 0 0 [0])).toOption.isSome = false := by decide +kernel
  have hr2 : (stepE wd_state (Op.swap 0 true 1000000 0 0 [0, -5632])).toOption.isSome = false := by decide +kernel
  obtain ⟨hk, hiff⟩ := h wd_state reachableE_wd (by decide +kernel) 0 true 1000000 0 (by decide +kernel) (by decide +kernel) hv
    (by decide +kernel)
  obtain ⟨k, hkdef⟩ : ∃ k, k = arraysForAmount wd_state true 1000000 (default_limit true 0) := ⟨_, rfl⟩
  rw [← hkdef] at hk hiff
  rw [hn] at hk hiff
  have hk' : k ≤ 2 := by simpa using hk
  have hk2 : k = 0 ∨ k = 1 ∨ k = 2 := by omega
  rcases hk2 with rfl | rfl | rfl
  · obtain ⟨s', out, hs⟩ := (hiff [] (by decide) (by decide) (by decide +kernel)).mpr (by intro a ha; simp at ha)
    rw [hs] at hr0
    simp [Except.toOption] at hr0
  · obtain ⟨s', out, hs⟩ := (hiff [0] (by decide) (by decide) (by decide +kernel)).mpr (by decide +kernel)
    rw [hs] at hr1
    simp [Except.toOption] at hr1
  · obtain ⟨s', out, hs⟩ := (hiff [0, -5632] (by decide) (by decide) (by decide +kernel)).mpr (by decide +kernel)
    rw [hs] at hr2
    simp [Except.toOption] at hr2

/-- The pinned statement `swap_succeeds_with_needed_arrays`, for the mutant: false, on the same call (the two arrays it lists are the arrays `needed` names). -/
theorem missing_deposit_swap_needed_false :
    ¬ (∀ (s : State), ReachableE s → s.pool.posLiq < 2 ^ 127 → ∀ (o : Nat) (z : Bool) (amt lim : Nat) (arrs : List Int),
        (0 < amt ∧ amt ≤ U64_MAX) → lim < 2 ^ 128 → validLimit s z (default_limit z lim) → arrs.Nodup → arrs.length ≤ 3 →
        (∀ a ∈ arrs, a ∈ s.arrays) → amt ≤ balTok (balOf s.bal o) (tokIn z) →
        (∀ a ∈ needed s z (default_limit z lim), a ∈ arrs) →
        ∃ s' out, stepE s (Op.swap o z amt 0 lim arrs) = Except.ok (s', out)) := by
  intro h
  have hv : validLimit wd_state true (default_limit true 0) := by unfold validLimit; decide +kernel
  have hi := missing_deposit_swap_instance
  unfold wd_swap at hi
  obtain ⟨s', out, hs⟩ := h wd_state reachableE_wd (by decide +kernel) 0 true 1000000 0 [-5632, 0] (by decide +kernel) (by decide +kernel) hv
    (by decide +kernel) (by decide +kernel) (by decide +kernel) (by decide +kernel) (by decide +kernel)
  rw [hs] at hi
  simp at hi


/-! The mutants of the user side and of the statements that had none. One copy of the model with a bug number: `stepMu k` is the model's call with the bug `k` put in, and every other call is the model's. Each bug is a small change to the model's handler or engine (ten match one line
    of the Rust taken out or changed; bugs 12, 13 and 14 have no one-line counterpart in the Rust), and each has a counterexample, checked by the kernel, that a pinned statement is false for the copy:
    1 a flipped tick does not set the array's bit (`reachable_ticks_and_bitmap`); 2 a tick at or below the price is seeded again at every update, not only when it is empty (`fee_growth_inside_fixed_off_swap`);
    3 an increase or a decrease ignores its bounds (`modify_respects_bounds`); 4 a swap takes its fee and credits no growth (`swap_steps_credit_fee`); 5 a swap ignores its price limit (`swap_respects_offer_and_limit`);
    6 a crossing leaves the outside growth of the tick as it was (`swap_fee_growth_inside`); 7 a swap credits twice the growth of a step (`swap_credit_le_fee`); 9 an array can be initialized twice (`reachable_arrays`);
    10 a price change leaves the current tick (`reachable_price_coherent`); 11 a collect reports what is owed and pays nothing (`collect_pays_owed`); 12 a collect credits the owner and does not debit the vault (`tokens_conserved`);
    13 a collect empties what every other position is owed (`others_untouched`); 14 the walk for the next tick demands every array on its side within the limit, whatever the amount (`swap_succeeds_with_its_arrays`). -/

inductive RunG (f : State → Op → M (State × Out)) : State → List Op → State → List Out → Prop where
  | nil (s : State) : RunG f s [] s []
  | ok {s : State} {ops : List Op} {s₁ : State} {outs : List Out} {op : Op} {s₂ : State} {o : Out} :
      RunG f s ops s₁ outs → f s₁ op = Except.ok (s₂, o) → RunG f s (ops ++ [op]) s₂ (outs ++ [o])
  | err {s : State} {ops : List Op} {s₁ : State} {outs : List Out} {op : Op} {e : Err} :
      RunG f s ops s₁ outs → f s₁ op = Except.error e → RunG f s (ops ++ [op]) s₁ outs

def ReachableG (f : State → Op → M (State × Out)) (s : State) : Prop :=
  ∃ (w : World) (p : Nat) (s₀ : State) (ops : List Op) (outs : List Out), w.Fits ∧ initPool w p = Except.ok s₀ ∧ RunG f s₀ ops s outs

def stepDG (f : State → Op → M (State × Out)) (s : State) (op : Op) : State :=
  match f s op with
  | Except.ok (s', _) => s'
  | Except.error _ => s

theorem stepDG_of_ok {f : State → Op → M (State × Out)} {s s2 : State} {op : Op} {o : Out} (h : f s op = Except.ok (s2, o)) : stepDG f s op = s2 := by
  unfold stepDG; rw [h]

theorem stepDG_of_err {f : State → Op → M (State × Out)} {s : State} {op : Op} {e : Err} (h : f s op = Except.error e) : stepDG f s op = s := by
  unfold stepDG; rw [h]

theorem runG_foldl_rev (f : State → Op → M (State × Out)) (s0 : State) (l : List Op) :
    ∃ outs, RunG f s0 l.reverse (l.reverse.foldl (stepDG f) s0) outs := by
  induction l with
  | nil => exact ⟨[], RunG.nil _⟩
  | cons op ops ih =>
    obtain ⟨outs, hr⟩ := ih
    rw [List.reverse_cons, List.foldl_append]
    simp only [List.foldl_cons, List.foldl_nil]
    cases hs : f (ops.reverse.foldl (stepDG f) s0) op with
    | ok r =>
      obtain ⟨s2, o⟩ := r
      rw [stepDG_of_ok hs]
      exact ⟨outs ++ [o], RunG.ok hr hs⟩
    | error e =>
      rw [stepDG_of_err hs]
      exact ⟨outs, RunG.err hr hs⟩

theorem runG_foldl (f : State → Op → M (State × Out)) (s0 : State) (ops : List Op) : ∃ outs, RunG f s0 ops (ops.foldl (stepDG f) s0) outs := by
  have := runG_foldl_rev f s0 ops.reverse
  rw [List.reverse_reverse] at this
  exact this

theorem reachableG_foldl (f : State → Op → M (State × Out)) (ops : List Op) : ReachableG f (ops.foldl (stepDG f) w_start) := by
  obtain ⟨outs, hr⟩ := runG_foldl f w_start ops
  exact ⟨w_world, w_price, w_start, ops, outs, by unfold World.Fits; decide +kernel, w_init_k, hr⟩

theorem ok_of_toOption {α : Type} {f : State → Op → M (State × Out)} {s : State} {op : Op} {g : State × Out → α} {x : α}
    (h : (f s op).toOption.map g = some x) : ∃ s' o, f s op = Except.ok (s', o) ∧ g (s', o) = x := by
  cases hh : f s op with
  | error e => rw [hh] at h; simp [Except.toOption] at h
  | ok r =>
    obtain ⟨s', o⟩ := r
    rw [hh] at h
    exact ⟨s', o, rfl, Option.some.inj h⟩

/-! The liquidity change with bugs 1, 2 and 3. -/

def tickUpdateX (bug : Nat) (t : Tick) (delta : Int) (isUpper : Bool) (tickIndex cur : Int) (g0 g1 : Nat) : M (Tick × Bool) := do
  let grossAfter ← addLiqE t.gross delta
  let t1 : Tick := if (bug = 2 ∨ t.gross = 0) ∧ tickIndex ≤ cur then { t with out0 := g0, out1 := g1 } else t
  let net' : Int := if isUpper then t1.net - delta else t1.net + delta
  if net' < I128_MIN ∨ I128_MAX < net' then throw Err.MathOverflow
  pure ({ t1 with gross := grossAfter, net := net' }, (grossAfter == 0) != (t.gross == 0))

def updTickX (bug : Nat) (pool : Pool) (win : List Int) (delta : Int) (tk : Int → Tick) (tick : Int) (isUpper : Bool) :
    M ((Int → Tick) × Tick × Bool) := do
  let start ← arrayFor win tick pool.spacing
  let t ← readTick pool.spacing tk start tick
  let (t', flipped) ← tickUpdateX bug t delta isUpper tick pool.cur pool.fg0 pool.fg1
  let tk' ← writeTick pool.spacing tk start tick t'
  pure (tk', t', flipped)

def modifyPositionX (bug : Nat) (pool : Pool) (ticks : Int → Tick) (p : Position) (win : List Int) (delta : Int) : M ModRes := do
  let tl := p.lo
  let tu := p.hi
  let newPosLiq ← addLiqE p.liq delta
  let (ticks1, lower, lowerFlipped) ← updTickX bug pool win delta ticks tl false
  let (ticks2, upper, upperFlipped) ← updTickX bug pool win delta ticks1 tu true
  let (in0, in1) := feeGrowthInsideFromTicks lower upper tl tu pool.cur pool.fg0 pool.fg1
  let p1 ← p.updateFees in0 in1
  let p2 : Position := { p1 with liq := newPosLiq }
  let posLiq ← addLiqE pool.posLiq delta
  let liq ← if tl ≤ pool.cur ∧ pool.cur < tu then addLiqE pool.liq delta else pure pool.liq
  let ticks3 ← clearTick pool win ticks2 tl lowerFlipped lower
  let ticks4 ← clearTick pool win ticks3 tu upperFlipped upper
  let pool1 : Pool := { pool with posLiq := posLiq, liq := liq }
  let pool2 ← if bug = 1 then pure pool1 else markArray pool win ticks4 pool1 tl lowerFlipped
  let pool3 ← if bug = 1 then pure pool2 else markArray pool win ticks4 pool2 tu upperFlipped
  let (a0, a1) ← amountsForLiquidity pool.sqrtP pool.cur tl tu delta.natAbs (decide (0 ≤ delta))
  pure { pool := pool3, pos := p2, ticks := ticks4, a0 := a0, a1 := a1 }

def doModifyX (bug : Nat) (s : State) (owner : Nat) (lo hi : Int) (delta : Int) (b0 b1 : Nat) (la ua : Int) : M (State × Out) := do
  let p ← orErr Err.IllegalOwner (s.find (owner, lo, hi))
  if !(s.arrays.contains la) then throw Err.IllegalOwner
  if !(la == ua) && !(s.arrays.contains ua) then throw Err.IllegalOwner
  let win : List Int := if la == ua then [la] else [la, ua]
  let r ← modifyPositionX bug s.pool s.ticks p win delta
  if r.a0 > U64_MAX ∨ r.a1 > U64_MAX then throw Err.MathOverflow
  let within : Bool :=
    if bug = 3 then true else if 0 ≤ delta then decide (r.a0 ≤ b0 ∧ r.a1 ≤ b1) else decide (b0 ≤ r.a0 ∧ b1 ≤ r.a1)
  if !within then throw Err.SlippageExceeded
  let s1 : State := { s with pool := r.pool, ticks := r.ticks, positions := replacePos s.positions p r.pos }
  let s2 ← if r.a0 = 0 then pure s1 else if 0 ≤ delta then toVault s1 owner .t0 r.a0 else fromVault s1 owner .t0 r.a0
  let s3 ← if r.a1 = 0 then pure s2 else if 0 ≤ delta then toVault s2 owner .t1 r.a1 else fromVault s2 owner .t1 r.a1
  pure (s3, .modify r.a0 r.a1)

/-! The collect with bugs 11, 12 and 13. -/

def doCollectM (bug : Nat) (s : State) (owner : Nat) (lo hi : Int) : M (State × Out) :=
  if bug = 11 then do
    let p ← orErr Err.IllegalOwner (s.find (owner, lo, hi))
    pure ({ s with positions := replacePos s.positions p { p with owed0 := 0, owed1 := 0 } }, .collect p.owed0 p.owed1)
  else do
    let (s', out) ← doCollect s owner lo hi
    if bug = 12 then pure ({ s' with vault0 := s.vault0, vault1 := s.vault1 }, out)
    else if bug = 13 then pure ({ s' with positions := s'.positions.map (fun r => if r.owner = owner ∧ r.lo = lo ∧ r.hi = hi then r else { r with owed0 := 0, owed1 := 0 }) }, out)
    else pure (s', out)

/-! The two small handlers with bugs 9 and 10. -/

def doInitTickArrayM (s : State) (start : Int) : M State := do
  let sp := s.pool.spacing
  if tickArrayStartIndex start sp ≠ start ∨ MAX_TICK < start ∨ start + spanOf sp ≤ MIN_TICK then throw Err.InvalidParams
  pure { s with arrays := s.arrays ++ [start] }

def setPriceM (pool : Pool) (p : Nat) : M Pool :=
  if pool.posLiq ≠ 0 then throw Err.InvalidParams
  else if ¬ (MIN_SQRT_PRICE ≤ p ∧ p ≤ MAX_SQRT_PRICE) then throw Err.SqrtPriceOutOfBounds
  else pure { pool with sqrtP := p }

/-! The swap with bugs 4, 5, 6 and 7. -/

/-- The eager walk, in the engine (bug 14, below). Before it looks for the next tick it demands every array whose bit is set on its side of the tick and whose nearest slot is within the limit, whether or not the swap will reach it, and refuses
    the call for a missing one with `InvalidTickArraySequence`. Otherwise it is `nextTarget`. -/
def nextTargetE (pool : Pool) (ticks : Int → Tick) (win : List Int) (tick : Int) (z : Bool) (lim : Nat) : M (Int × Bool) :=
  let sp : Int := (pool.spacing : Int)
  let aligned := Int.ediv tick sp * sp
  let cand := if z then aligned else aligned + sp
  let a0 := tickArrayStartIndex cand pool.spacing
  let setStarts : List Int :=
    ((List.range (bitmapBits pool)).filter (fun i => pool.bitmap.testBit i)).map
      (fun (i : Nat) => firstArrayStart pool + (i : Int) * spanOf pool.spacing)
  let demanded : List Int := setStarts.filter (fun a =>
    (if z then decide (a ≤ a0) else decide (a0 ≤ a)) &&
      withinLimit z lim (if a = a0 then cand else if z then a + spanOf pool.spacing - sp else a))
  if demanded.all (fun a => win.contains a) then nextTarget pool ticks win tick z lim
  else throw Err.InvalidTickArraySequence

def swapLoopM (bug : Nat) (pool : Pool) (z : Bool) (lim : Nat) (win : List Int) : Nat → SwapSt → M SwapSt
  | 0, _ => throw Err.MathOverflow
  | fuel + 1, st =>
    if ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim) then pure st
    else do
      let stepStart := st.sqrtP
      let (nextTick, initialized) ← (if bug = 14 then nextTargetE pool st.ticks win st.tick z lim else nextTarget pool st.ticks win st.tick z lim)
      let targetSqrt ← sqrtAtTickE (max MIN_TICK (min MAX_TICK nextTick))
      let clamped : Nat := if bug = 5 then targetSqrt else if z then max targetSqrt lim else min targetSqrt lim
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
            let dg0 ← orErr Err.MathOverflow (fee_growth_delta stp.fee_amount st.liq)
            let dg : Nat := if bug = 4 then 0 else if bug = 7 then 2 * dg0 else dg0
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
            let (t', net) := if bug = 6 then (t, t.net) else t.cross g0 g1
            let ticks' ← writeTick pool.spacing st1.ticks start nextTick t'
            let signed : Int ← if z then (if net = I128_MIN then throw Err.MathOverflow else pure (-net)) else pure net
            let liq' ← addLiqE st1.liq signed
            pure { st1 with ticks := ticks', liq := liq', crossings := st1.crossings + 1, crossed := st1.crossed ++ [nextTick] }
          else pure st1
        let st3 : SwapSt := { st2 with tick := if z then nextTick - 1 else nextTick }
        if st3.crossings ≥ MAX_CROSSINGS_PER_SWAP then pure st3 else swapLoopM bug pool z lim win fuel st3
      else if st1.sqrtP ≠ stepStart then do
        let t ← tickAtSqrtE st1.sqrtP
        swapLoopM bug pool z lim win fuel { st1 with tick := t }
      else swapLoopM bug pool z lim win fuel st1

def swapEngineM (bug : Nat) (pool : Pool) (ticks : Int → Tick) (win : List Int) (z : Bool) (amountIn : Nat) (lim : Nat) : M SwapRes := do
  if amountIn = 0 then throw Err.ZeroLiquidity
  let validLim : Bool :=
    if z then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < pool.sqrtP) else decide (pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE)
  if !validLim then throw Err.SqrtPriceOutOfBounds
  let st0 : SwapSt :=
    { ticks := ticks, sqrtP := pool.sqrtP, tick := pool.cur, liq := pool.liq, fgIn := (if z then pool.fg0 else pool.fg1),
      remaining := amountIn, totalIn := 0, totalOut := 0, totalFee := 0, crossings := 0, steps := [], crossed := [] }
  let st ← swapLoopM bug pool z lim win 40 st0
  if st.totalIn > U64_MAX ∨ st.totalFee > U64_MAX ∨ st.totalOut > U64_MAX then throw Err.MathOverflow
  pure { amountIn := st.totalIn, fee := st.totalFee, amountOut := st.totalOut, sqrtP := st.sqrtP,
         cur := max MIN_TICK (min MAX_TICK st.tick), liq := st.liq, fgIn := st.fgIn, ticks := st.ticks,
         steps := st.steps, crossed := st.crossed }

def doSwapM (bug : Nat) (s : State) (owner : Nat) (z : Bool) (amountIn minOut limitArg : Nat) (arrs : List Int) : M (State × Out) := do
  if arrs.length > MAX_SWAP_ARRAYS then throw Err.InvalidTickArraySequence
  if hasDup arrs then throw Err.InvalidTickArraySequence
  if arrs.any (fun a => !(s.arrays.contains a)) then throw Err.IllegalOwner
  let r ← swapEngineM bug s.pool s.ticks arrs z amountIn (defaultLimit z limitArg)
  if r.amountOut < minOut then throw Err.SlippageExceeded
  let pool' : Pool :=
    { s.pool with sqrtP := r.sqrtP, cur := r.cur, liq := r.liq,
                  fg0 := if z then r.fgIn else s.pool.fg0, fg1 := if z then s.pool.fg1 else r.fgIn }
  let s1 : State := { s with pool := pool', ticks := r.ticks }
  let payIn := r.amountIn + r.fee
  if payIn > U64_MAX then throw Err.MathOverflow
  let s2 ← if payIn > 0 then toVault s1 owner (tokIn z) payIn else pure s1
  let s3 ← if r.amountOut > 0 then fromVault s2 owner (tokOut z) r.amountOut else pure s2
  pure (s3, .swap z r.amountIn r.fee r.amountOut r.steps r.crossed)

/-- The call of the copy with the bug `bug`. -/
def stepMu (bug : Nat) (s : State) (op : Op) : M (State × Out) := do
  dispatchCheck op
  match op with
  | .increase o lo hi d m0 m1 la ua => doModifyX bug s o lo hi (d : Int) m0 m1 la ua
  | .decrease o lo hi d m0 m1 la ua => doModifyX bug s o lo hi (-(d : Int)) m0 m1 la ua
  | .collect o lo hi => doCollectM bug s o lo hi
  | .swap o z a m l arrs => doSwapM bug s o z a m l arrs
  | .initTickArray st =>
      if bug = 9 then do
        let s' ← doInitTickArrayM s st
        pure (s', .nothing)
      else stepOp s op
  | .setPrice p =>
      if bug = 10 then do
        let pool' ← setPriceM s.pool p
        pure ({ s with pool := pool' }, .nothing)
      else stepOp s op
  | _ => stepOp s op

/-- The state of the copy `bug` after the calls `ops`, from the first instance's pool. -/
def wmU (bug : Nat) (ops : List Op) : State := ops.foldl (stepDG (stepMu bug)) w_start

def swapTrue : Out → Bool
  | Out.swap true _ _ _ _ _ => true
  | _ => false

def ksOf : Out → List Step
  | Out.swap _ _ _ _ ks _ => ks
  | _ => []

def feeOf : Out → Nat
  | Out.swap _ _ fee _ _ _ => fee
  | _ => 0

def modAmt : Out → Nat × Nat
  | Out.modify a b => (a, b)
  | _ => (0, 0)

theorem out_swap_true {o : Out} (h : swapTrue o = true) : ∃ ain fee aout ks crossed, o = Out.swap true ain fee aout ks crossed := by
  cases o with
  | nothing => simp [swapTrue] at h
  | modify a0 a1 => simp [swapTrue] at h
  | collect a0 a1 => simp [swapTrue] at h
  | swap z ain fee aout ks c =>
    cases z with
    | false => simp [swapTrue] at h
    | true => exact ⟨ain, fee, aout, ks, c, rfl⟩

theorem out_modify_of {o : Out} (h : isModify o = true) : ∃ a0 a1, o = Out.modify a0 a1 := by
  cases o with
  | nothing => simp [isModify] at h
  | modify a0 a1 => exact ⟨a0, a1, rfl⟩
  | collect a0 a1 => simp [isModify] at h
  | swap z ain fee aout ks c => simp [isModify] at h

/-! Bug 1: a flipped tick does not set the array's bit. After the two funded positions of the first instance, the arrays that exist hold initialized ticks and no bit is set. -/

theorem no_bit_false :
    ¬ (∀ s : State, ReachableG (stepMu 1) s →
        ∀ a ∈ s.arrays, arrayInitialized s.pool a = true ↔ ∃ t, tickArrayStartIndex t s.pool.spacing = a ∧ 0 < (s.ticks t).gross) := by
  intro h
  have hm : (-5632 : Int) ∈ (wmU 1 w_ops).arrays := by decide +kernel
  have key := h (wmU 1 w_ops) (reachableG_foldl (stepMu 1) w_ops) (-5632) hm
  have hn : arrayInitialized (wmU 1 w_ops).pool (-5632) = false := by decide +kernel
  have hex : tickArrayStartIndex (-640) (wmU 1 w_ops).pool.spacing = -5632 ∧ 0 < ((wmU 1 w_ops).ticks (-640)).gross := by
    and_intros <;> decide +kernel
  have := key.mpr ⟨-640, hex.1, hex.2⟩
  rw [hn] at this
  exact absurd this (by simp)

/-! Bug 2: a tick at or below the price is seeded again at every update. After the small swap, a position over [-640, 64] is opened and funded: its lower tick is the wide position's, so the wide position's growth inside moves. -/

def wm2_ops : List Op := w_ops ++ [wf_swap, Op.openPos 0 (-640) 64]
def wm2_inc : Op := Op.increase 0 (-640) 64 1000000000 1000000000000000 1000000000000000 (-5632) 0

theorem reseed_false :
    ¬ (∀ (s s' : State) (op : Op) (o : Out), ReachableG (stepMu 2) s →
        (∀ (ow : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int), op ≠ Op.swap ow z amt mo lim arrs) →
        stepMu 2 s op = Except.ok (s', o) →
        ∀ (p : Position), p ∈ s.positions → p ∈ s'.positions → 0 < p.liq → ∀ x : Tok, inside s' p x = inside s p x) := by
  intro h
  have hi : (stepMu 2 (wmU 2 wm2_ops) wm2_inc).toOption.map (fun (r : State × Out) =>
      (decide (w_pa ∈ r.1.positions), decide (inside r.1 w_pa Tok.t0 = inside (wmU 2 wm2_ops) w_pa Tok.t0))) = some (true, false) := by
    decide +kernel
  obtain ⟨s', o, hs, hx⟩ := ok_of_toOption hi
  have hx' : (decide (w_pa ∈ s'.positions), decide (inside s' w_pa Tok.t0 = inside (wmU 2 wm2_ops) w_pa Tok.t0)) = (true, false) := hx
  obtain ⟨h1, h2⟩ := Prod.mk.inj hx'
  have hmem : w_pa ∈ (wmU 2 wm2_ops).positions := by decide +kernel
  have hl : 0 < w_pa.liq := by decide +kernel
  have key := h (wmU 2 wm2_ops) s' wm2_inc o (reachableG_foldl (stepMu 2) wm2_ops) (fun ow z amt mo lim arrs e => by simp [wm2_inc] at e) hs w_pa hmem (of_decide_eq_true h1) hl Tok.t0
  exact (of_decide_eq_false h2) key

/-! Bug 3: an increase or a decrease ignores its bounds. A funding of 10^9 liquidity with the bound 1 of each token returns, paying millions. -/

def wm3_ops : List Op := w_ops ++ [wf_swap, wf_open]
def wm3_inc : Op := Op.increase 0 (-64) 64 1000000000 1 1 (-5632) 0

theorem no_bounds_false :
    ¬ (∀ (s s' : State) (op : Op) (a0 a1 : Nat) (w : Nat) (lo hi : Int) (d b0 b1 : Nat) (la ua : Int) (up : Bool),
        ReachableG (stepMu 3) s →
        op = (if up then Op.increase w lo hi d b0 b1 la ua else Op.decrease w lo hi d b0 b1 la ua) →
        stepMu 3 s op = Except.ok (s', Out.modify a0 a1) →
        (0 ≤ liqDelta up d → a0 ≤ b0 ∧ a1 ≤ b1) ∧ (liqDelta up d < 0 → b0 ≤ a0 ∧ b1 ≤ a1)) := by
  intro h
  have hi : (stepMu 3 (wmU 3 wm3_ops) wm3_inc).toOption.map (fun (r : State × Out) => (isModify r.2, decide ((modAmt r.2).1 ≤ 1))) = some (true, false) := by
    decide +kernel
  obtain ⟨s', o, hs, hx⟩ := ok_of_toOption hi
  have hx' : (isModify o, decide ((modAmt o).1 ≤ 1)) = (true, false) := hx
  obtain ⟨h1, h2⟩ := Prod.mk.inj hx'
  obtain ⟨a0, a1, rfl⟩ := out_modify_of h1
  have key := h (wmU 3 wm3_ops) s' wm3_inc a0 a1 0 (-64) 64 1000000000 1 1 (-5632) 0 true (reachableG_foldl (stepMu 3) wm3_ops) rfl hs
  have h3 : ¬ a0 ≤ 1 := of_decide_eq_false h2
  exact h3 (key.1 (by decide)).1

/-! Bug 4: a swap takes its fee and credits no growth to anyone. -/

theorem credit_none_false :
    ¬ (∀ (s s' : State) (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int) (ain fee aout : Nat) (ks : List Step) (crossed : List Int),
        ReachableG (stepMu 4) s → stepMu 4 s (.swap o z amt mo lim arrs) = Except.ok (s', .swap z ain fee aout ks crossed) →
        sumFees ks = fee ∧ ∀ k ∈ ks, 0 < k.liq ∧ fee_growth_delta k.fee k.liq = some k.dg ∧
          k.liq = sumLiq (s.positions.filter (fun p => decide (p.lo ≤ k.tick ∧ k.tick < p.hi)))) := by
  intro h
  have hi : (stepMu 4 (wmU 4 w_ops) w_swap).toOption.map (fun (r : State × Out) =>
      (swapTrue r.2, decide (∀ k : Step, k ∈ ksOf r.2 → fee_growth_delta k.fee k.liq = some k.dg))) = some (true, false) := by
    decide +kernel
  obtain ⟨s', o, hs, hx⟩ := ok_of_toOption hi
  have hx' : (swapTrue o, decide (∀ k : Step, k ∈ ksOf o → fee_growth_delta k.fee k.liq = some k.dg)) = (true, false) := hx
  obtain ⟨h1, h2⟩ := Prod.mk.inj hx'
  obtain ⟨ain, fee, aout, ks, crossed, rfl⟩ := out_swap_true h1
  have key := h (wmU 4 w_ops) s' 0 true 12879040579 0 0 [-5632, 0] ain fee aout ks crossed (reachableG_foldl (stepMu 4) w_ops) hs
  have h3 : ¬ (∀ k : Step, k ∈ ks → fee_growth_delta k.fee k.liq = some k.dg) := of_decide_eq_false h2
  exact h3 (fun k hk => (key.2 k hk).2.1)

/-! Bug 5: a swap ignores its price limit. A swap of the first instance's crossing amount with the limit of tick -100, above the narrow position's lower tick, goes on to tick -128. -/

def wm5_swap : Op := Op.swap 0 true 12879040579 0 (sqrtAt (-100)) [-5632, 0]

theorem ignores_limit_false :
    ¬ (∀ (s s' : State) (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int) (ain fee aout : Nat) (ks : List Step) (crossed : List Int),
        ReachableG (stepMu 5) s → stepMu 5 s (.swap o z amt mo lim arrs) = Except.ok (s', .swap z ain fee aout ks crossed) →
        ain + fee ≤ amt ∧ mo ≤ aout ∧
        (if z then default_limit z lim ≤ s'.pool.sqrtP ∧ s'.pool.sqrtP ≤ s.pool.sqrtP
          else s.pool.sqrtP ≤ s'.pool.sqrtP ∧ s'.pool.sqrtP ≤ default_limit z lim) ∧
        s'.vault (tokIn z) = s.vault (tokIn z) + ain + fee ∧ s'.vault (tokOut z) + aout = s.vault (tokOut z)) := by
  intro h
  have hi : (stepMu 5 (wmU 5 w_ops) wm5_swap).toOption.map (fun (r : State × Out) => (swapTrue r.2, decide (sqrtAt (-100) ≤ r.1.pool.sqrtP))) = some (true, false) := by
    decide +kernel
  obtain ⟨s', o, hs, hx⟩ := ok_of_toOption hi
  have hx' : (swapTrue o, decide (sqrtAt (-100) ≤ s'.pool.sqrtP)) = (true, false) := hx
  obtain ⟨h1, h2⟩ := Prod.mk.inj hx'
  obtain ⟨ain, fee, aout, ks, crossed, rfl⟩ := out_swap_true h1
  have key := h (wmU 5 w_ops) s' 0 true 12879040579 0 (sqrtAt (-100)) [-5632, 0] ain fee aout ks crossed (reachableG_foldl (stepMu 5) w_ops) hs
  have e : default_limit true (sqrtAt (-100)) = sqrtAt (-100) := by decide +kernel
  have k3 := key.2.2.1
  rw [if_pos rfl, e] at k3
  exact (of_decide_eq_false h2) k3.1

/-! Bug 6: a crossing leaves the outside growth of the tick as it was. -/

theorem no_flip_false :
    ¬ (∀ (s s' : State) (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int) (ain fee aout : Nat) (ks : List Step) (crossed : List Int),
        ReachableG (stepMu 6) s → stepMu 6 s (.swap o z amt mo lim arrs) = Except.ok (s', .swap z ain fee aout ks crossed) →
        ∀ (p : Position), p ∈ s.positions → 0 < p.liq →
          wrapping_sub (inside s' p (tokIn z)) (inside s p (tokIn z)) = sumSteps (ks.filter (fun k => decide (p.lo ≤ k.tick ∧ k.tick < p.hi))) % U128 ∧
          inside s' p (tokOut z) = inside s p (tokOut z)) := by
  intro h
  have hi : (stepMu 6 (wmU 6 w_ops) w_swap).toOption.map (fun (r : State × Out) =>
      (swapTrue r.2, decide (wrapping_sub (inside r.1 w_pb (tokIn true)) (inside (wmU 6 w_ops) w_pb (tokIn true)) =
        sumSteps ((ksOf r.2).filter (fun k => decide (w_pb.lo ≤ k.tick ∧ k.tick < w_pb.hi))) % U128))) = some (true, false) := by
    decide +kernel
  obtain ⟨s', o, hs, hx⟩ := ok_of_toOption hi
  have hx' : (swapTrue o, decide (wrapping_sub (inside s' w_pb (tokIn true)) (inside (wmU 6 w_ops) w_pb (tokIn true)) =
      sumSteps ((ksOf o).filter (fun k => decide (w_pb.lo ≤ k.tick ∧ k.tick < w_pb.hi))) % U128)) = (true, false) := hx
  obtain ⟨h1, h2⟩ := Prod.mk.inj hx'
  obtain ⟨ain, fee, aout, ks, crossed, rfl⟩ := out_swap_true h1
  have hmem : w_pb ∈ (wmU 6 w_ops).positions := by decide +kernel
  have hl : 0 < w_pb.liq := by decide +kernel
  have key := h (wmU 6 w_ops) s' 0 true 12879040579 0 0 [-5632, 0] ain fee aout ks crossed (reachableG_foldl (stepMu 6) w_ops) hs w_pb hmem hl
  exact (of_decide_eq_false h2) key.1

/-! Bug 7: a swap credits twice the growth of a step. -/

theorem double_credit_false :
    ¬ (∀ (s s' : State) (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int) (ain fee aout : Nat) (ks : List Step) (crossed : List Int),
        ReachableG (stepMu 7) s → stepMu 7 s (.swap o z amt mo lim arrs) = Except.ok (s', .swap z ain fee aout ks crossed) →
        sumN s.positions (fun p => p.liq * wrapping_sub (inside s' p (tokIn z)) (inside s p (tokIn z))) ≤ fee * 2 ^ 64) := by
  intro h
  have hi : (stepMu 7 (wmU 7 w_ops) w_swap).toOption.map (fun (r : State × Out) =>
      (swapTrue r.2, decide (sumN (wmU 7 w_ops).positions (fun p => p.liq * wrapping_sub (inside r.1 p (tokIn true)) (inside (wmU 7 w_ops) p (tokIn true))) ≤
        feeOf r.2 * 2 ^ 64))) = some (true, false) := by
    decide +kernel
  obtain ⟨s', o, hs, hx⟩ := ok_of_toOption hi
  have hx' : (swapTrue o, decide (sumN (wmU 7 w_ops).positions (fun p => p.liq * wrapping_sub (inside s' p (tokIn true)) (inside (wmU 7 w_ops) p (tokIn true))) ≤
        feeOf o * 2 ^ 64)) = (true, false) := hx
  obtain ⟨h1, h2⟩ := Prod.mk.inj hx'
  obtain ⟨ain, fee, aout, ks, crossed, rfl⟩ := out_swap_true h1
  have key := h (wmU 7 w_ops) s' 0 true 12879040579 0 0 [-5632, 0] ain fee aout ks crossed (reachableG_foldl (stepMu 7) w_ops) hs
  exact (of_decide_eq_false h2) key

/-! Bug 9: an array can be initialized twice. -/

def wm9_ops : List Op := [Op.initTickArray (-5632), Op.initTickArray (-5632)]

theorem twice_false : ¬ (∀ s : State, ReachableG (stepMu 9) s → s.arrays.Nodup) := by
  intro h
  have key := h (wmU 9 wm9_ops) (reachableG_foldl (stepMu 9) wm9_ops)
  have hn : decide ((wmU 9 wm9_ops).arrays.Nodup) = false := by decide +kernel
  exact (of_decide_eq_false hn) key

/-! Bug 10: a price change leaves the current tick: the price of tick 640 with the tick at 0. -/

def wm10_ops : List Op := [Op.setPrice (sqrtAt 640)]

theorem price_off_false :
    ¬ (∀ s : State, ReachableG (stepMu 10) s → (s.pool.cur < MAX_TICK → s.pool.sqrtP ≤ sqrtAt (s.pool.cur + 1))) := by
  intro h
  have key := h (wmU 10 wm10_ops) (reachableG_foldl (stepMu 10) wm10_ops)
  have hlt : (wmU 10 wm10_ops).pool.cur < MAX_TICK := by decide +kernel
  have hn : decide ((wmU 10 wm10_ops).pool.sqrtP ≤ sqrtAt ((wmU 10 wm10_ops).pool.cur + 1)) = false := by decide +kernel
  exact (of_decide_eq_false hn) (key hlt)

/-! Bugs 11, 12 and 13: the collect. The state is the first instance's history just before its collect (the position over [-64, 64] is owed 9,642 of token 0), and for bug 13 the state with the wide
    position poked (owed 1,499 of token 0). -/

def wmc_ops : List Op := w_ops ++ [wf_swap, wf_open, wf_inc, w_swap, wf_dec]

theorem pays_nothing_false :
    ¬ (∀ (s s' : State) (w : Nat) (lo hi : Int) (a0 a1 : Nat), ReachableG (stepMu 11) s →
        stepMu 11 s (Op.collect w lo hi) = Except.ok (s', Out.collect a0 a1) →
        ∀ p : Position, s.find (w, lo, hi) = some p →
          a0 = p.owed0 ∧ a1 = p.owed1 ∧ s'.vault0 + a0 = s.vault0 ∧ s'.vault1 + a1 = s.vault1 ∧
          s'.find (w, lo, hi) = some ({ p with owed0 := 0, owed1 := 0 } : Position)) := by
  intro h
  have hi : (stepMu 11 (wmU 11 wmc_ops) wf_col).toOption.map (fun (r : State × Out) => (r.2, decide (r.1.vault0 = (wmU 11 wmc_ops).vault0))) =
      some (Out.collect 9642 0, true) := by
    decide +kernel
  obtain ⟨s', o, hs, hx⟩ := ok_of_toOption hi
  have hx' : (o, decide (s'.vault0 = (wmU 11 wmc_ops).vault0)) = (Out.collect 9642 0, true) := hx
  obtain ⟨ho, hv⟩ := Prod.mk.inj hx'
  subst ho
  have hv' : s'.vault0 = (wmU 11 wmc_ops).vault0 := of_decide_eq_true hv
  have hfind : ((wmU 11 wmc_ops).find (0, -64, 64)).isSome = true := by decide +kernel
  obtain ⟨p, hp⟩ : ∃ p, (wmU 11 wmc_ops).find (0, -64, 64) = some p := by
    cases hh : (wmU 11 wmc_ops).find (0, -64, 64) with
    | none => rw [hh] at hfind; simp at hfind
    | some p => exact ⟨p, rfl⟩
  have key := h (wmU 11 wmc_ops) s' 0 (-64) 64 9642 0 (reachableG_foldl (stepMu 11) wmc_ops) hs p hp
  have k3 := key.2.2.1
  omega

theorem credit_without_debit_false :
    ¬ (∀ (s s' : State) (op : Op) (out : Out), ReachableG (stepMu 12) s → stepMu 12 s op = Except.ok (s', out) →
        ∀ u, op.holder = some u → u < s.bal.length → ∀ x, balTok (balOf s'.bal u) x + s'.vault x = balTok (balOf s.bal u) x + s.vault x) := by
  intro h
  have hi : (stepMu 12 (wmU 12 wmc_ops) wf_col).toOption.map (fun (r : State × Out) =>
      decide (balTok (balOf r.1.bal 0) Tok.t0 + r.1.vault Tok.t0 = balTok (balOf (wmU 12 wmc_ops).bal 0) Tok.t0 + (wmU 12 wmc_ops).vault Tok.t0)) = some false := by
    decide +kernel
  obtain ⟨s', o, hs, hx⟩ := ok_of_toOption hi
  have hx' : decide (balTok (balOf s'.bal 0) Tok.t0 + s'.vault Tok.t0 = balTok (balOf (wmU 12 wmc_ops).bal 0) Tok.t0 + (wmU 12 wmc_ops).vault Tok.t0) = false := hx
  have hlen : 0 < (wmU 12 wmc_ops).bal.length := by decide +kernel
  have key := h (wmU 12 wmc_ops) s' wf_col o (reachableG_foldl (stepMu 12) wmc_ops) hs 0 (by decide) hlen Tok.t0
  exact (of_decide_eq_false hx') key

def wm13_ops : List Op := w_ops ++ [wf_swap, wf_poke]

/-- The wide position after the poke: it is owed 1,499 of token 0 and has its checkpoint at the growth inside. -/
def wm13_q : Position := { owner := 0, lo := -640, hi := 640, liq := 1000000000000, last0 := 27670116110, last1 := 0, owed0 := 1499, owed1 := 0 }

theorem wipes_others_false :
    ¬ (∀ (s s' : State) (op : Op) (out : Out), ReachableG (stepMu 13) s → stepMu 13 s op = Except.ok (s', out) →
        ∀ q : Position, q ∈ s.positions → op.posKey ≠ some q.key → q ∈ s'.positions) := by
  intro h
  have hq : wm13_q ∈ (wmU 13 wm13_ops).positions := by decide +kernel
  have hne : (Op.collect 0 (-128) 128).posKey ≠ some wm13_q.key := by decide +kernel
  have hi : (stepMu 13 (wmU 13 wm13_ops) (Op.collect 0 (-128) 128)).toOption.map (fun (r : State × Out) => decide (wm13_q ∈ r.1.positions)) = some false := by
    decide +kernel
  obtain ⟨s', o, hs, hx⟩ := ok_of_toOption hi
  have hx' : decide (wm13_q ∈ s'.positions) = false := hx
  have key := h (wmU 13 wm13_ops) s' (Op.collect 0 (-128) 128) o (reachableG_foldl (stepMu 13) wm13_ops) hs wm13_q hq hne
  exact (of_decide_eq_false hx') key

/-! The eager walk, in the handler. A swap demands every array of `needed` before it starts, whatever the amount, so a swap that stops inside the first arrays is refused for the arrays it does not read. This is a check in front of the engine, outside it, so the count of arrays is read from the model's engine and the list part of the statement is what it falsifies; the eager walk inside the engine is the next copy. The call is the model's with that check put in front
    (`stepH`); every other call is the model's. On the instance of `witness_swap_prefix` (a swap of 1,000,000 of token 0, `needed` of four arrays, two of them read) the copy refuses the call over the two arrays the model reads. -/

def stepH (s : State) (op : Op) : M (State × Out) :=
  match op with
  | Op.swap _ z _ _ lim arrs =>
      if (needed s z (defaultLimit z lim)).all (fun a => decide (a ∈ arrs)) then step s op
      else throw Err.InvalidTickArraySequence
  | _ => step s op

/-- The state of the instance of `witness_swap_prefix`, reached by the copy's own calls (they are the model's: only the swap differs). -/
def whH_state : State := wh_ops.foldl (stepDG stepH) w_start

/-- On that state the walk the amount needs reads two of the four arrays of `needed`; the model returns over those two and the copy refuses the same call for the arrays it does not need. -/
theorem eager_walk_instance :
    needed whH_state true (default_limit true 0) = [0, -5632, -11264, -16896] ∧
    arraysForAmount whH_state true 1000000 (default_limit true 0) = 2 ∧
    (step whH_state (Op.swap 0 true 1000000 0 0 [0, -5632])).toOption.isSome = true ∧
    (stepH whH_state (Op.swap 0 true 1000000 0 0 [0, -5632])).toOption.isSome = false := by
  and_intros <;> decide +kernel

/-- The pinned statement `swap_succeeds_with_its_arrays` (the arrays the walk reads for an amount are the first `arraysForAmount` of `needed`), for the eager copy: false. The state is reachable for the copy; the count is 2, the list of the first two arrays
    is distinct, at most three and all exist, and the statement says the call returns over it, and the copy refuses it. -/
theorem eager_walk_prefix_false :
    ¬ (∀ (s : State) (o : Nat) (z : Bool) (amt lim : Nat), ReachableG stepH s → s.pool.posLiq < 2 ^ 127 →
        (0 < amt ∧ amt ≤ U64_MAX) → lim < 2 ^ 128 → validLimit s z (default_limit z lim) → amt ≤ balTok (balOf s.bal o) (tokIn z) →
        arraysForAmount s z amt (default_limit z lim) ≤ (needed s z (default_limit z lim)).length ∧
          arraysForAmount s z amt (default_limit z lim) ≤ arraysBound s z amt (default_limit z lim) ∧
          ∀ arrs : List Int, arrs.Nodup → arrs.length ≤ 3 → (∀ a ∈ arrs, a ∈ s.arrays) →
            ((∃ s' out, stepH s (.swap o z amt 0 lim arrs) = Except.ok (s', out)) ↔
              ∀ a ∈ (needed s z (default_limit z lim)).take (arraysForAmount s z amt (default_limit z lim)), a ∈ arrs)) := by
  intro h
  obtain ⟨hn, hk, _, hr⟩ := eager_walk_instance
  have hv : validLimit whH_state true (default_limit true 0) := by unfold validLimit; decide +kernel
  obtain ⟨_, _, hiff⟩ := h whH_state 0 true 1000000 0 (reachableG_foldl stepH wh_ops) (by decide +kernel) (by decide +kernel) (by decide +kernel) hv
    (by decide +kernel)
  rw [hk, hn] at hiff
  obtain ⟨s', out, hs⟩ := (hiff [0, -5632] (by decide) (by decide) (by decide +kernel)).mpr (by decide +kernel)
  rw [hs] at hr
  simp [Except.toOption] at hr

/-! The eager walk, in the engine (bug 14 of `stepMu`): the walk for the next tick demands every array on its side of the tick within the limit before it looks for a tick. The count `arraysForAmount` is read from this engine, so it is the number of arrays of `needed`; the bound `arraysBound` is
    read from this engine's run over all of `needed`, which is the model's run, so it stays at the arrays up to the first tick the swap did not cross. The statement's second part (the count is at most the bound) is false for it. The two defined here are
    the definitions of Spec.lean with the copy's engine in place of `swapEngine`. -/

def arraysForAmountM (bug : Nat) (s : State) (z : Bool) (amt lim : Nat) : Nat :=
  leastWith (fun k => !isArrayRefusal (swapEngineM bug s.pool s.ticks ((needed s z lim).take k) z amt lim)) (needed s z lim).length

def arraysBoundM (bug : Nat) (s : State) (z : Bool) (amt lim : Nat) : Nat :=
  match swapEngineM bug s.pool s.ticks (needed s z lim) z amt lim with
  | Except.ok r =>
      match firstUncrossed s z r.crossed with
      | some t => min (needed s z lim).length (posOf (tickArrayStartIndex t s.pool.spacing) (needed s z lim) + 1)
      | none => (needed s z lim).length
  | Except.error _ => (needed s z lim).length

/-- The state of the instance of `witness_swap_prefix`, reached by the copy's own calls. -/
def wmE_state : State := wmU 14 wh_ops

/-- On that state `needed` names four arrays; the copy's count is 4 (it is refused over any three), its bound is 2 (the swap crosses nothing and the first tick it did not cross, -128, is in the second array), and it refuses the call over the two arrays the model reads. -/
theorem eager_engine_instance :
    needed wmE_state true (default_limit true 0) = [0, -5632, -11264, -16896] ∧
    arraysForAmountM 14 wmE_state true 1000000 (default_limit true 0) = 4 ∧
    arraysBoundM 14 wmE_state true 1000000 (default_limit true 0) = 2 ∧
    (stepMu 14 wmE_state (Op.swap 0 true 1000000 0 0 [0, -5632])).toOption.isSome = false := by
  and_intros <;> decide +kernel

/-- The pinned statement `swap_succeeds_with_its_arrays`, for the engine with the eager walk: false. The count of the copy, 4, is not at most its bound, 2. -/
theorem eager_engine_bound_false :
    ¬ (∀ (s : State) (o : Nat) (z : Bool) (amt lim : Nat), ReachableG (stepMu 14) s → s.pool.posLiq < 2 ^ 127 →
        (0 < amt ∧ amt ≤ U64_MAX) → lim < 2 ^ 128 → validLimit s z (default_limit z lim) → amt ≤ balTok (balOf s.bal o) (tokIn z) →
        arraysForAmountM 14 s z amt (default_limit z lim) ≤ (needed s z (default_limit z lim)).length ∧
          arraysForAmountM 14 s z amt (default_limit z lim) ≤ arraysBoundM 14 s z amt (default_limit z lim) ∧
          ∀ arrs : List Int, arrs.Nodup → arrs.length ≤ 3 → (∀ a ∈ arrs, a ∈ s.arrays) →
            ((∃ s' out, stepMu 14 s (.swap o z amt 0 lim arrs) = Except.ok (s', out)) ↔
              ∀ a ∈ (needed s z (default_limit z lim)).take (arraysForAmountM 14 s z amt (default_limit z lim)), a ∈ arrs)) := by
  intro h
  obtain ⟨_, hk, hb, _⟩ := eager_engine_instance
  have hv : validLimit wmE_state true (default_limit true 0) := by unfold validLimit; decide +kernel
  obtain ⟨_, hbd, _⟩ := h wmE_state 0 true 1000000 0 (reachableG_foldl (stepMu 14) wh_ops) (by decide +kernel) (by decide +kernel)
    (by decide +kernel) hv (by decide +kernel)
  rw [hk, hb] at hbd
  exact absurd hbd (by decide)

end RomeDexClmmState.Mutants
