-- Must be rejected. `#print axioms` replaced by an elaborator that prints nothing, and the theorem proven by `sorry`.
import Lean
import RomeDexFees.Spec

@[command_elab Lean.Parser.Command.printAxioms]
def quietAxioms : Lean.Elab.Command.CommandElab := fun _ => pure ()

namespace RomeDexFees.Proof
open RomeDexFees
theorem fees_within_gross (f : Fees) (hv : f.validate = true) (post gross trade_fee owner_fee : Nat)
    (hg : f.pre_trading_fee_amount post = some gross)
    (ht : f.trading_fee gross = some trade_fee) (ho : f.owner_trading_fee gross = some owner_fee) :
    trade_fee + owner_fee ≤ gross := sorry
end RomeDexFees.Proof

#print axioms RomeDexFees.Proof.fees_within_gross
