-- The kernel-checked witnesses of Challenge.lean: each statement is a concrete instance on which the hypotheses of the theorems it names all hold, proven by kernel evaluation of the model.
import RomeDexClmmState.ProofSteps
import RomeDexClmmState.ProofArrays
import RomeDexClmmState.Instances

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState
open RomeDexClmmState.Witness

theorem stepD_of_ok {s s2 : State} {op : Op} {o : Out} (h : step s op = Except.ok (s2, o)) : stepD s op = s2 := by
  unfold stepD; rw [h]

theorem stepD_of_err {s : State} {op : Op} {e : Err} (h : step s op = Except.error e) : stepD s op = s := by
  unfold stepD; rw [h]

theorem run_foldl_rev (s0 : State) (l : List Op) : ∃ outs, Run s0 l.reverse (l.reverse.foldl stepD s0) outs := by
  induction l with
  | nil => exact ⟨[], Run.nil _⟩
  | cons op ops ih =>
    obtain ⟨outs, hr⟩ := ih
    rw [List.reverse_cons, List.foldl_append]
    simp only [List.foldl_cons, List.foldl_nil]
    cases hs : step (ops.reverse.foldl stepD s0) op with
    | ok r =>
      obtain ⟨s2, o⟩ := r
      rw [stepD_of_ok hs]
      exact ⟨outs ++ [o], Run.ok hr hs⟩
    | error e =>
      rw [stepD_of_err hs]
      exact ⟨outs, Run.err hr hs⟩

theorem run_foldl (s0 : State) (ops : List Op) : ∃ outs, Run s0 ops (ops.foldl stepD s0) outs := by
  have := run_foldl_rev s0 ops.reverse
  rw [List.reverse_reverse] at this
  exact this

theorem w_init : initPool w_world w_price = Except.ok w_start := by
  have hz : RomeDexClmm.get_sqrt_price_at_tick 0 = some w_price := RomeDexClmm.Proof.sqrt_price_at_zero_tick
  have ht : RomeDexClmm.get_tick_at_sqrt_price w_price = some 0 := RomeDexClmm.Proof.tick_at_sqrt_price_round_trip hz
  unfold initPool
  have hc : checkPoolParams w_world.fee_pips w_world.spacing w_price = Except.ok () := by
    unfold checkPoolParams
    rw [if_neg (by decide), if_neg (by decide)]
    rfl
  have htk : tickAtSqrtE w_price = Except.ok 0 := by
    unfold tickAtSqrtE
    rw [if_neg (by decide)]
    unfold orErr
    rw [ht]
    rfl
  rw [hc]
  show (tickAtSqrtE w_price >>= fun cur => pure _) = _
  rw [htk]
  rfl

theorem w_reachable : Reachable w_state := by
  obtain ⟨outs, hr⟩ := run_foldl w_start w_ops
  exact ⟨w_world, w_price, w_start, w_ops, outs, by unfold World.Fits; decide +kernel, w_init, hr⟩

theorem witness_reachable_state :
    Reachable w_state ∧ w_state.pool.cur = 0 ∧ w_state.pool.sqrtP = 18446744073709551616 ∧ w_state.pool.liq = 2000000000000 ∧ w_state.pool.posLiq = 2000000000000 ∧
    (w_state.ticks (-640)).gross = 1000000000000 ∧ (w_state.ticks (-128)).gross = 1000000000000 ∧ (w_state.ticks (-128)).net = 1000000000000 ∧
    (w_state.ticks 128).net = -1000000000000 ∧ (w_state.ticks 0).gross = 0 ∧
    arrayInitialized w_state.pool (-5632) = true ∧ arrayInitialized w_state.pool 0 = true ∧ arrayInitialized w_state.pool 5632 = false ∧
    sumLiq (w_state.positions.filter (fun p => p.lo ≤ w_state.pool.cur ∧ w_state.pool.cur < p.hi)) = 2000000000000 ∧
    initializedBetween w_state true w_state.pool.cur (-1000) = [-128, -640] ∧
    w_state.arrays = [-5632, 0] ∧ w_state.ticks 5632 = ({} : Tick) ∧ w_state.ticks (-6000) = ({} : Tick) := by
  refine ⟨w_reachable, ?_⟩
  and_intros <;> decide +kernel

theorem witness_swap_crossing :
    Reachable w_state ∧
    (step w_state w_swap).toOption.map (fun r => (r.2, r.1.pool.sqrtP, r.1.pool.cur, r.1.pool.liq, r.1.vault0, r.1.vault1)) =
      some (Out.swap true 12840403456 38637123 12758491366
              [({ tick := 0, liq := 2000000000000, dg := 356364550639346, fee := 38637122 } : Step),
               ({ tick := -129, liq := 1000000000000, dg := 18446744, fee := 1 } : Step)] [-128],
            18329067761203520318, -129, 1000000000000, 50750154676, 25112622731) ∧
    initializedBetween w_state true w_state.pool.cur (-129) = [-128] := by
  refine ⟨w_reachable, ?_⟩
  and_intros <;> decide +kernel

theorem witness_swap_crossing_up :
    Reachable w_state ∧
    (step w_state w_swap_up).toOption.map (fun r => (r.2, r.1.pool.sqrtP, r.1.pool.cur, r.1.pool.liq, r.1.vault0, r.1.vault1)) =
      some (Out.swap false 19939999999 60000001 19718697258
              [({ tick := 0, liq := 2000000000000, dg := 356364550639346, fee := 38637122 } : Step),
               ({ tick := 128, liq := 1000000000000, dg := 394075561590624, fee := 21362879 } : Step)] [128],
            18696140332335747439, 268, 1000000000000, 18152416839, 57871114097) ∧
    initializedBetween w_state false w_state.pool.cur 268 = [128] := by
  refine ⟨w_reachable, ?_⟩
  and_intros <;> decide +kernel

theorem wc_reachable : Reachable wc_state := by
  obtain ⟨outs, hr⟩ := run_foldl w_start wc_ops
  exact ⟨w_world, w_price, w_start, wc_ops, outs, by unfold World.Fits; decide +kernel, w_init, hr⟩

theorem witness_swap_arrays :
    Reachable wc_state ∧ needed wc_state true (default_limit true wc_lim) = [0, -5632] ∧
    wc_state.arrays = [-5632, 0, -11264] ∧
    [0, -5632, -11264].Nodup ∧ [0, -5632, -11264].length ≤ 3 ∧ (∀ a ∈ [0, -5632, -11264], a ∈ wc_state.arrays) ∧
    [0, -5632, -11264].filter (fun a => decide (a ∈ needed wc_state true (default_limit true wc_lim))) = [0, -5632] ∧
    (∀ a ∈ needed wc_state true (default_limit true wc_lim), a ∈ [0, -5632]) ∧
    (step wc_state wc_swap).toOption.map (fun r => (r.2, r.1.pool.sqrtP, r.1.pool.cur, r.1.pool.liq, r.1.vault0, r.1.vault1)) =
      some (Out.swap true 38936055117 117159645 37871114094
              [({ tick := 0, liq := 2000000000000, dg := 356364550639346, fee := 38637122 } : Step),
               ({ tick := -129, liq := 1000000000000, dg := 1448484885802971, fee := 78522523 } : Step)] [-128, -640],
            17547129613991599912, -1000, 0, 76924328859, 2372437) ∧
    (step wc_state wc_swap_all).toOption.map (fun r => (r.2, r.1.pool.sqrtP, r.1.pool.cur, r.1.pool.liq, r.1.vault0, r.1.vault1)) =
      some (Out.swap true 38936055117 117159645 37871114094
              [({ tick := 0, liq := 2000000000000, dg := 356364550639346, fee := 38637122 } : Step),
               ({ tick := -129, liq := 1000000000000, dg := 1448484885802971, fee := 78522523 } : Step)] [-128, -640],
            17547129613991599912, -1000, 0, 76924328859, 2372437) ∧
    (match step wc_state wc_swap_missing with | Except.ok _ => false | Except.error e => decide (e = Err.InvalidTickArraySequence)) = true := by
  refine ⟨wc_reachable, ?_⟩
  and_intros <;> decide +kernel

end RomeDexClmmState.Proof
