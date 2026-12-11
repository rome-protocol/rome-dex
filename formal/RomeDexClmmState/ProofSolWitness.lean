-- The kernel-checked witnesses of Challenge.lean for the statements about what the vaults hold: concrete instances on which the hypotheses of the theorems they name all hold, with the values the calls return.
import RomeDexClmmState.ProofFeeWitness
import RomeDexClmmState.ProofSolPay
import RomeDexClmmState.Instances

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState
open RomeDexClmmState.Witness

set_option synthInstance.maxSize 2000
set_option synthInstance.maxHeartbeats 400000

theorem witness_vault_covers :
    Reachable wf1_state ∧
    wf1_state.positions.map (fun q => (payOut wf1_state q Tok.t0, payOut wf1_state q Tok.t1, q.owed0, q.owed1, pending wf1_state q Tok.t0, pending wf1_state q Tok.t1)) =
      [(31492366912, 31491369912, 0, 0, 1499, 0), (6379744183, 6378747183, 0, 0, 1499, 0)] ∧
    (∀ q ∈ wf1_state.positions, (amountsForLiquidity wf1_state.pool.sqrtP wf1_state.pool.cur q.lo q.hi q.liq false).toOption.isSome = true) ∧
    sumN wf1_state.positions (fun q => payOut wf1_state q Tok.t0 + q.owed Tok.t0 + pending wf1_state q Tok.t0) = 37872114093 ∧ wf1_state.vault0 = 37872114097 ∧
    sumN wf1_state.positions (fun q => payOut wf1_state q Tok.t1 + q.owed Tok.t1 + pending wf1_state q Tok.t1) = 37870117095 ∧ wf1_state.vault1 = 37870117098 ∧
    (frSum (wf1_state.positions.map (fun q => Fr.add (exactPrincipal wf1_state q Tok.t0) (feeClaim wf1_state q Tok.t0)))).LeNat wf1_state.vault0 ∧
    (frSum (wf1_state.positions.map (fun q => Fr.add (exactPrincipal wf1_state q Tok.t1) (feeClaim wf1_state q Tok.t1)))).LeNat wf1_state.vault1 := by
  refine ⟨wf1_reachable, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · decide +kernel
  · decide +kernel
  · decide +kernel
  · decide +kernel
  · decide +kernel
  · decide +kernel
  · unfold Fr.LeNat
    decide +kernel
  · unfold Fr.LeNat
    decide +kernel

end RomeDexClmmState.Proof
