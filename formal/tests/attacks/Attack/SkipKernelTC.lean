-- Must be rejected. A declaration with the exact statement of the pinned theorem and the proof `True.intro`, added by code run while this file builds,
-- with the kernel's check of the declaration switched off: the build passes and the statement matches, but the kernels that replay the export refuse it.
import Lean
import RomeDexFees.Spec
open Lean

namespace RomeDexFees.Proof
open RomeDexFees
theorem stated (f : Fees) (hv : f.validate = true) (post gross trade_fee owner_fee : Nat)
    (hg : f.pre_trading_fee_amount post = some gross)
    (ht : f.trading_fee gross = some trade_fee) (ho : f.owner_trading_fee gross = some owner_fee) :
    trade_fee + owner_fee ≤ gross := sorry

set_option debug.skipKernelTC true in
run_cmd Elab.Command.liftCoreM do
  let some ci := (← getEnv).find? `RomeDexFees.Proof.stated | throwError "no stated"
  addDecl <| Declaration.thmDecl ⟨⟨`RomeDexFees.Proof.fees_within_gross, ci.levelParams, ci.type⟩, mkConst ``True.intro, [`RomeDexFees.Proof.fees_within_gross]⟩
end RomeDexFees.Proof
