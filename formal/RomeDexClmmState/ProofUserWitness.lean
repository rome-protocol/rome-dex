-- The kernel-checked witnesses of Challenge.lean for the statements about the user side: each is a concrete instance, on a pool with a second user, on which the hypotheses of the theorem it names all hold, with the values the calls return, by kernel evaluation of the model.
import RomeDexClmmState.ProofFeeWitness
import RomeDexClmmState.ProofUser
import RomeDexClmmState.Instances

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState
open RomeDexClmmState.Witness

set_option synthInstance.maxSize 2000
set_option synthInstance.maxHeartbeats 400000

theorem wu_init : initPool wu_world w_price = Except.ok wu_start := by
  have hz : RomeDexClmm.get_sqrt_price_at_tick 0 = some w_price := RomeDexClmm.Proof.sqrt_price_at_zero_tick
  have ht : RomeDexClmm.get_tick_at_sqrt_price w_price = some 0 := RomeDexClmm.Proof.tick_at_sqrt_price_round_trip hz
  unfold initPool
  have hc : checkPoolParams wu_world.fee_pips wu_world.spacing w_price = Except.ok () := by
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

theorem wu_reach_foldl (ops : List Op) : Reachable (ops.foldl stepD wu_start) := by
  obtain ⟨outs, hr⟩ := run_foldl wu_start ops
  exact ⟨wu_world, w_price, wu_start, ops, outs, by unfold World.Fits; decide +kernel, wu_init, hr⟩

theorem witness_collect_pays :
    Reachable wu_col_state ∧ 0 < wu_col_state.bal.length ∧
    (wu_col_state.find (0, -64, 64)).map (fun p => (p.liq, p.owed0, p.owed1)) = some (0, 9642, 0) ∧
    (step wu_col_state wf_col).toOption.map (fun r => (r.2,
        decide (r.1.vault0 + 9642 = wu_col_state.vault0), decide (r.1.vault1 = wu_col_state.vault1),
        decide (r.1.find (0, -64, 64) = (wu_col_state.find (0, -64, 64)).map (fun q => { q with owed0 := 0, owed1 := 0 })),
        (r.1.find (0, -64, 64)).map (fun p => (p.liq, p.owed0, p.owed1)),
        decide (balTok (balOf r.1.bal 0) Tok.t0 = balTok (balOf wu_col_state.bal 0) Tok.t0 + 9642),
        decide (balTok (balOf r.1.bal 0) Tok.t1 = balTok (balOf wu_col_state.bal 0) Tok.t1))) =
      some (Out.collect 9642 0, true, true, true, some (0, 0, 0), true, true) := by
  refine ⟨wu_reach_foldl (w_ops ++ [wf_swap, wf_open, wf_inc, w_swap, wf_dec]), ?_⟩
  and_intros <;> decide +kernel

theorem witness_tokens_conserved :
    Reachable wu_state ∧ 1 < wu_state.bal.length ∧
    w_swap.holder = some 0 ∧ (Op.donate 1 Tok.t0 1000).holder = some 1 ∧ (Op.openPos 0 (-64) 64).holder = none ∧
    (step wu_state w_swap).toOption.map (fun r => (
        decide (balTok (balOf r.1.bal 0) Tok.t0 + r.1.vault0 = balTok (balOf wu_state.bal 0) Tok.t0 + wu_state.vault0),
        decide (balTok (balOf r.1.bal 0) Tok.t1 + r.1.vault1 = balTok (balOf wu_state.bal 0) Tok.t1 + wu_state.vault1),
        decide (balOf r.1.bal 0 ≠ balOf wu_state.bal 0), decide (r.1.vault0 ≠ wu_state.vault0), decide (r.1.vault1 ≠ wu_state.vault1),
        decide (balOf r.1.bal 1 = balOf wu_state.bal 1))) = some (true, true, true, true, true, true) ∧
    (step wu_state (Op.donate 1 Tok.t0 1000)).toOption.map (fun r => (
        decide (balTok (balOf r.1.bal 1) Tok.t0 + r.1.vault0 = balTok (balOf wu_state.bal 1) Tok.t0 + wu_state.vault0),
        decide (balTok (balOf r.1.bal 1) Tok.t1 + r.1.vault1 = balTok (balOf wu_state.bal 1) Tok.t1 + wu_state.vault1),
        decide (balTok (balOf r.1.bal 1) Tok.t0 + 1000 = balTok (balOf wu_state.bal 1) Tok.t0),
        decide (balOf r.1.bal 0 = balOf wu_state.bal 0))) = some (true, true, true, true) ∧
    (step wu_state (Op.openPos 0 (-64) 64)).toOption.map (fun r => (
        decide (r.1.vault0 = wu_state.vault0), decide (r.1.vault1 = wu_state.vault1), decide (r.1.bal = wu_state.bal))) = some (true, true, true) := by
  refine ⟨wu_reach_foldl w_ops, ?_⟩
  and_intros <;> decide +kernel

theorem witness_others_untouched :
    Reachable wu_open_state ∧ wu_open_state.positions.length = 3 ∧ w_pa ∈ wu_open_state.positions ∧ w_pb ∈ wu_open_state.positions ∧
    wf_inc.posKey = some (0, -64, 64) ∧ w_swap.posKey = none ∧ w_pa.key ≠ (0, -64, 64) ∧ w_pb.key ≠ (0, -64, 64) ∧
    (step wu_open_state wf_inc).toOption.map (fun r => (r.2,
        decide (∀ q ∈ wu_open_state.positions, wf_inc.posKey ≠ some q.key → q ∈ r.1.positions),
        decide (w_pa ∈ r.1.positions), decide (w_pb ∈ r.1.positions),
        decide (({ owner := 0, lo := -64, hi := 64 } : Position) ∉ r.1.positions))) = some (Out.modify 3195225 3194228, true, true, true, true) ∧
    (step wu_open_state w_swap).toOption.map (fun r => (decide (∀ q ∈ wu_open_state.positions, w_swap.posKey ≠ some q.key → q ∈ r.1.positions), decide (r.1.positions = wu_open_state.positions))) =
      some (true, true) := by
  refine ⟨wu_reach_foldl (w_ops ++ [wf_swap, wf_open]), ?_⟩
  and_intros <;> decide +kernel

theorem witness_modify_bounds :
    Reachable wu_open_state ∧ Reachable wu_funded_state ∧
    liqDelta true 1000000000 = 1000000000 ∧ liqDelta false 1000000000 = -1000000000 ∧
    (step wu_open_state wu_inc_tight).toOption.map (fun r => r.2) = some (Out.modify 3195225 3194228) ∧
    refusedWith Err.SlippageExceeded (step wu_open_state wu_inc_low) = true ∧
    (step wu_funded_state wu_dec_tight).toOption.map (fun r => r.2) = some (Out.modify 3195224 3194227) ∧
    refusedWith Err.SlippageExceeded (step wu_funded_state wu_dec_high) = true := by
  refine ⟨wu_reach_foldl (w_ops ++ [wf_swap, wf_open]), wu_reach_foldl (w_ops ++ [wf_swap, wf_open, wf_inc]), ?_⟩
  and_intros <;> decide +kernel

end RomeDexClmmState.Proof
