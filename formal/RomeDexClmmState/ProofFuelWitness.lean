-- The kernel-checked witnesses of Challenge.lean for the fuel statements: concrete instances on which every hypothesis holds, with the values the model returns, for several fuels.
import RomeDexClmmState.ProofWitness
import RomeDexClmmState.Instances

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState
open RomeDexClmmState.Witness

set_option synthInstance.maxSize 2000
set_option synthInstance.maxHeartbeats 400000

theorem witness_swap_fuel :
    Reachable w_state ∧ 12879040579 ≤ U64_MAX ∧ 18 ≤ 18 ∧ 18 ≤ 19 ∧ 18 ≤ 40 ∧ 18 ≤ 1000 ∧
    (swapEngine w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) =
      some (12840403456, 38637123, 12758491366, 18329067761203520318, -129, 1000000000000, [-128]) ∧
    (swapEngineF 18 w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) =
      (swapEngine w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) ∧
    (swapEngineF 19 w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) =
      (swapEngine w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) ∧
    (swapEngineF 40 w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) =
      (swapEngine w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) ∧
    (swapEngineF 1000 w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) =
      (swapEngine w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) := by
  refine ⟨w_reachable, ?_⟩
  and_intros <;> decide +kernel

theorem witness_next_target_fuel :
    Reachable w_state ∧ (MIN_TICK - 1 ≤ 0 ∧ (0 : Int) ≤ MAX_TICK) ∧ (MIN_TICK - 1 ≤ 700 ∧ (700 : Int) ≤ MAX_TICK) ∧ bitmapBits w_state.pool + 2 ≤ 160 ∧
    (nextTarget w_state.pool w_state.ticks [-5632, 0] 0 true (default_limit true 0)).toOption = some (-128, true) ∧
    (nextTargetF 160 w_state.pool w_state.ticks [-5632, 0] 0 true (default_limit true 0)).toOption = some (-128, true) ∧
    (nextTargetF 161 w_state.pool w_state.ticks [-5632, 0] 0 true (default_limit true 0)).toOption = some (-128, true) ∧
    (nextTargetF 1000 w_state.pool w_state.ticks [-5632, 0] 0 true (default_limit true 0)).toOption = some (-128, true) ∧
    (nextTarget w_state.pool w_state.ticks [0] 700 false (default_limit false 0)).toOption = some (443636, false) ∧
    (nextTargetF 160 w_state.pool w_state.ticks [0] 700 false (default_limit false 0)).toOption = some (443636, false) ∧
    (nextTargetF 161 w_state.pool w_state.ticks [0] 700 false (default_limit false 0)).toOption = some (443636, false) ∧
    (nextTargetF 1000 w_state.pool w_state.ticks [0] 700 false (default_limit false 0)).toOption = some (443636, false) := by
  refine ⟨w_reachable, ?_⟩
  and_intros <;> decide +kernel

end RomeDexClmmState.Proof
