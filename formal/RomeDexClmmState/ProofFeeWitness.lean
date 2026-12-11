-- The kernel-checked witnesses of Challenge.lean for the fee statements: each is a concrete instance on which the hypotheses of the theorems it names all hold, with the values the calls return, by kernel evaluation of the model.
import RomeDexClmmState.ProofWitness
import RomeDexClmmState.ProofFeeFinal
import RomeDexClmmState.Instances

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState
open RomeDexClmmState.Witness

set_option synthInstance.maxSize 2000
set_option synthInstance.maxHeartbeats 400000

theorem reach_foldl (ops : List Op) : Reachable (ops.foldl stepD w_start) := by
  obtain ⟨outs, hr⟩ := run_foldl w_start ops
  exact ⟨w_world, w_price, w_start, ops, outs, by unfold World.Fits; decide +kernel, w_init, hr⟩

theorem reachable_stepD {s : State} (h : Reachable s) {op : Op} (hs : (step s op).toOption.isSome = true) : Reachable (stepD s op) := by
  obtain ⟨w, p, s0, ops, outs, hw, hi, hr⟩ := h
  cases hh : step s op with
  | error e => rw [hh] at hs; simp [Except.toOption] at hs
  | ok r =>
    obtain ⟨s2, o⟩ := r
    rw [stepD_of_ok hh]
    exact ⟨w, p, s0, ops ++ [op], outs ++ [o], hw, hi, Run.ok hr hh⟩

theorem wf1_reachable : Reachable wf1_state := reach_foldl (w_ops ++ [wf_swap])
theorem wf2_reachable : Reachable wf2_state := reachable_stepD wf1_reachable (by decide +kernel)
theorem wf3_reachable : Reachable wf3_state := reachable_stepD wf2_reachable (by decide +kernel)
theorem wg_reachable : Reachable wg_state := reach_foldl (w_ops ++ [w_swap, Op.openPos 0 (-512) 128])

theorem run_fold (s0 : State) : ∀ (ops pre : List Op) (acc : State × List Out), Run s0 pre acc.1 acc.2 →
    Run s0 (pre ++ ops) (ops.foldl runStep acc).1 (ops.foldl runStep acc).2 := by
  intro ops
  induction ops with
  | nil =>
    intro pre acc h
    rw [List.append_nil]
    exact h
  | cons op ops ih =>
    intro pre acc h
    have hstep : Run s0 (pre ++ [op]) (runStep acc op).1 (runStep acc op).2 := by
      unfold runStep
      cases hs : step acc.1 op with
      | ok r =>
        obtain ⟨s2, o⟩ := r
        exact Run.ok h hs
      | error e => exact Run.err h hs
    have := ih (pre ++ [op]) (runStep acc op) hstep
    rw [List.append_assoc] at this
    exact this

theorem witness_swap_fees :
    Reachable w_state ∧ w_pa ∈ w_state.positions ∧ w_pb ∈ w_state.positions ∧ 0 < w_pa.liq ∧ 0 < w_pb.liq ∧
    (step w_state w_swap).toOption.map (fun r => (r.2,
        wrapping_sub (inside r.1 w_pa (tokIn true)) (inside w_state w_pa (tokIn true)),
        wrapping_sub (inside r.1 w_pb (tokIn true)) (inside w_state w_pb (tokIn true)),
        decide (inside r.1 w_pa (tokOut true) = inside w_state w_pa (tokOut true) ∧ inside r.1 w_pb (tokOut true) = inside w_state w_pb (tokOut true)),
        decide (sumN w_state.positions (fun p => p.liq * wrapping_sub (inside r.1 p (tokIn true)) (inside w_state p (tokIn true))) ≤ 38637123 * 2 ^ 64))) =
      some (Out.swap true 12840403456 38637123 12758491366
              [({ tick := 0, liq := 2000000000000, dg := 356364550639346, fee := 38637122 } : Step),
               ({ tick := -129, liq := 1000000000000, dg := 18446744, fee := 1 } : Step)] [-128],
            356364569086090, 356364550639346, true, true) ∧
    (step w_state wf_swap).toOption.map (fun r => (r.2,
        wrapping_sub (inside r.1 w_pa (tokIn true)) (inside w_state w_pa (tokIn true)),
        wrapping_sub (inside r.1 w_pb (tokIn true)) (inside w_state w_pb (tokIn true)),
        decide (inside r.1 w_pa (tokOut true) = inside w_state w_pa (tokOut true) ∧ inside r.1 w_pb (tokOut true) = inside w_state w_pb (tokOut true)),
        decide (sumN w_state.positions (fun p => p.liq * wrapping_sub (inside r.1 p (tokIn true)) (inside w_state p (tokIn true))) ≤ 3000 * 2 ^ 64))) =
      some (Out.swap true 997000 3000 996999 [({ tick := 0, liq := 2000000000000, dg := 27670116110, fee := 3000 } : Step)] [],
            27670116110, 27670116110, true, true) := by
  refine ⟨w_reachable, ?_⟩
  and_intros <;> decide +kernel

theorem witness_fee_fixed_off_swap :
    Reachable wg_state ∧ (∀ (ow : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int), wg_inc ≠ Op.swap ow z amt mo lim arrs) ∧
    w_pb ∈ wg_state.positions ∧ 0 < w_pb.liq ∧
    (step wg_state wg_inc).toOption.map (fun r => (r.2, decide (w_pb ∈ r.1.positions),
        decide (inside r.1 w_pb Tok.t0 = inside wg_state w_pb Tok.t0), decide (inside r.1 w_pb Tok.t1 = inside wg_state w_pb Tok.t1),
        decide (w_pa ∈ r.1.positions), decide (inside r.1 w_pa Tok.t0 = inside wg_state w_pa Tok.t0), decide (inside r.1 w_pa Tok.t1 = inside wg_state w_pa Tok.t1),
        (r.1.ticks 128).gross, decide ((r.1.ticks (-512)).out0 = r.1.pool.fg0 ∧ 0 < r.1.pool.fg0))) =
      some (Out.modify 12799448 18894606, true, true, true, true, true, true, 1001000000000, true) := by
  refine ⟨wg_reachable, (fun ow z amt mo lim arrs h => by cases h), ?_⟩
  and_intros <;> decide +kernel

theorem witness_modify_conserves :
    Reachable wf2_state ∧ wf2_state.find (0, -64, 64) = some ({ owner := 0, lo := -64, hi := 64 } : Position) ∧
    (step wf2_state wf_inc).toOption.map (fun r => (r.2,
        (r.1.find (0, -64, 64)).map (fun p' => (p'.liq, p'.owed0, p'.owed1, p'.last0, p'.last1, pending r.1 p' Tok.t0, pending r.1 p' Tok.t1)),
        r.1.pool.liq, r.1.pool.posLiq, r.1.pool.cur, r.1.vault0, r.1.vault1, pending r.1 w_pa Tok.t0, pending r.1 w_pb Tok.t0)) =
      some (Out.modify 3195225 3194228, some (1000000000, 0, 0, 0, 0, 0, 0), 2001000000000, 2001000000000, -1, 37875309322, 37873311326, 1499, 1499) ∧
    Reachable (stepD wf2_state wf_inc) ∧
    (stepD wf2_state wf_inc).find (0, -64, 64) = some ({ owner := 0, lo := -64, hi := 64, liq := 1000000000 } : Position) ∧
    (step (stepD wf2_state wf_inc) wf_dec).toOption.map (fun r => (r.2,
        (r.1.find (0, -64, 64)).map (fun p' => (p'.liq, p'.owed0, p'.owed1, p'.last0, p'.last1, pending r.1 p' Tok.t0, pending r.1 p' Tok.t1)),
        r.1.pool.liq, r.1.pool.posLiq, r.1.pool.cur, r.1.vault0, r.1.vault1, pending r.1 w_pa Tok.t0, pending r.1 w_pb Tok.t0)) =
      some (Out.modify 3195224 3194227, some (0, 0, 0, 0, 0, 0, 0), 2000000000000, 2000000000000, -1, 37872114098, 37870117099, 1499, 1499) ∧
    Reachable wf1_state ∧ wf1_state.find (0, -640, 640) = some w_pa ∧
    (step wf1_state wf_poke).toOption.map (fun r => (r.2,
        (r.1.find (0, -640, 640)).map (fun p' => (p'.liq, p'.owed0, p'.owed1, p'.last0, p'.last1, pending r.1 p' Tok.t0, pending r.1 p' Tok.t1)),
        r.1.pool.liq, r.1.vault0, r.1.vault1, pending r.1 w_pb Tok.t0)) =
      some (Out.modify 0 0, some (1000000000000, 1499, 0, 27670116110, 0, 0, 0), 2000000000000, 37872114097, 37870117098, 1499) := by
  refine ⟨wf2_reachable, ?_, ?_, wf3_reachable, ?_, ?_, wf1_reachable, ?_, ?_⟩
  all_goals decide +kernel

theorem witness_open_then_close :
    Reachable wf2_state ∧ wf2_state.find (0, -64, 64) = some ({ owner := 0, lo := -64, hi := 64 } : Position) ∧
    ({ owner := 0, lo := -64, hi := 64 } : Position).liq = 0 ∧
    (step wf2_state wf_inc).toOption.map (fun r => r.2) = some (Out.modify 3195225 3194228) ∧
    (step (stepD wf2_state wf_inc) wf_dec).toOption.map (fun r => (r.2, (r.1.find (0, -64, 64)).map (fun p₂ => (p₂.owed0, p₂.owed1)))) =
      some (Out.modify 3195224 3194227, some (0, 0)) ∧
    3195224 ≤ 3195225 ∧ 3194227 ≤ 3194228 := by
  refine ⟨wf2_reachable, ?_, rfl, ?_, ?_, by decide, by decide⟩
  all_goals decide +kernel

theorem witness_fees_history :
    initPool w_world w_price = Except.ok w_start ∧ Run w_start wf_ops wf_run.1 wf_run.2 ∧
    feesIn wf_run.2 Tok.t0 = 38640123 ∧ collected wf_run.2 Tok.t0 = 9642 ∧
    sumN wf_run.1.positions (fun q => q.owed Tok.t0 + pending wf_run.1 q Tok.t0) = 38630480 ∧
    sumN wf_run.1.positions (fun q => q.owed Tok.t0 + pending wf_run.1 q Tok.t0) + collected wf_run.2 Tok.t0 ≤ feesIn wf_run.2 Tok.t0 ∧
    feesIn wf_run.2 Tok.t1 = 0 ∧ collected wf_run.2 Tok.t1 = 0 ∧
    sumN wf_run.1.positions (fun q => q.owed Tok.t1 + pending wf_run.1 q Tok.t1) = 0 := by
  refine ⟨w_init, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · have := run_fold w_start wf_ops [] (w_start, []) (Run.nil _)
    rw [List.nil_append] at this
    exact this
  all_goals decide +kernel

theorem wr_reachable : Reachable wr_state := reach_foldl wr_ops
theorem wr2_reachable : Reachable wr_state2 := reachable_stepD wr_reachable (by decide +kernel)

theorem witness_fee_wrap :
    Reachable wr_state ∧ wr_state.find (0, -192, -64) = some wr_pos ∧ 2 ^ 127 ≤ wr_pos.last0 ∧ 0 < wr_pos.liq ∧
    (wr_state.ticks (-64)).out0 = 27670116110 ∧ 27670116110 < wr_state.pool.fg0 ∧
    (step wr_state wr_swap).toOption.map (fun r => (
        decide (inside r.1 wr_pos Tok.t0 < inside wr_state wr_pos Tok.t0),
        decide (0 < wrapping_sub (inside r.1 wr_pos Tok.t0) (inside wr_state wr_pos Tok.t0)),
        (match r.2 with
          | Out.swap _ _ _ _ ks _ =>
              decide (wrapping_sub (inside r.1 wr_pos Tok.t0) (inside wr_state wr_pos Tok.t0) =
                sumSteps (ks.filter (fun k => decide (wr_pos.lo ≤ k.tick ∧ k.tick < wr_pos.hi))) % U128)
          | _ => false),
        decide (inside r.1 wr_pos Tok.t1 = inside wr_state wr_pos Tok.t1))) = some (true, true, true, true) ∧
    Reachable wr_state2 ∧ wr_state2.find (0, -192, -64) = some wr_pos ∧
    (step wr_state2 wr_dec).toOption.map (fun r => (
        (match r.2 with
          | Out.modify a0 a1 => decide (r.1.vault0 + a0 = wr_state2.vault0 ∧ r.1.vault1 + a1 = wr_state2.vault1)
          | _ => false),
        (r.1.find (0, -192, -64)).map (fun p' => (p'.liq, decide (p'.owed0 = wr_pos.owed0 + pending wr_state2 wr_pos Tok.t0),
          decide (0 < p'.owed0), pending r.1 p' Tok.t0, pending r.1 p' Tok.t1)))) = some (true, some (0, true, true, 0, 0)) := by
  refine ⟨wr_reachable, ?_, ?_, ?_, ?_, ?_, ?_, wr2_reachable, ?_, ?_⟩
  all_goals decide +kernel


end RomeDexClmmState.Proof
