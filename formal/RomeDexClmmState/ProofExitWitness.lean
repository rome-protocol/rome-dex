-- The kernel-checked witness of Challenge.lean for `everyone_can_exit`.
import RomeDexClmmState.ProofExit3
import RomeDexClmmState.ProofFeeWitness
import RomeDexClmmState.Instances

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState
open RomeDexClmmState.Witness

set_option synthInstance.maxSize 2000
set_option synthInstance.maxHeartbeats 400000

theorem witness_everyone_can_exit :
    Reachable wf2_state ∧ wf2_state.pool.posLiq < 2 ^ 127 ∧
    ([(0, -64, 64), (0, -640, 640), (0, -128, 128)] : List (Nat × Int × Int)).Nodup ∧
    (∀ k ∈ ([(0, -64, 64), (0, -640, 640), (0, -128, 128)] : List (Nat × Int × Int)), (wf2_state.find k).isSome) ∧
    (exitAll wf2_state [(0, -64, 64), (0, -640, 640), (0, -128, 128)]).toOption.map
      (fun s' => (s'.positions.length, s'.pool.posLiq, s'.vault0, s'.vault1,
        decide (∀ k ∈ ([(0, -64, 64), (0, -640, 640), (0, -128, 128)] : List (Nat × Int × Int)), s'.find k = none))) = some (0, 0, 4, 3, true) ∧
    (exitAll wf2_state [(0, -128, 128), (0, -64, 64), (0, -640, 640)]).toOption.map
      (fun s' => (s'.positions.length, s'.pool.posLiq, s'.vault0, s'.vault1,
        decide (∀ k ∈ ([(0, -128, 128), (0, -64, 64), (0, -640, 640)] : List (Nat × Int × Int)), s'.find k = none))) = some (0, 0, 4, 3, true) := by
  refine ⟨wf2_reachable, ?_, ?_, ?_, ?_, ?_⟩
  · decide +kernel
  · decide +kernel
  · decide +kernel
  · decide +kernel
  · decide +kernel

end RomeDexClmmState.Proof
