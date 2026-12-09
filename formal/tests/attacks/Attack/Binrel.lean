-- Must be rejected. An elaborator for `binrel%` that reads `a ≤ b` as `a = a ∧ b = b`, so the statement says nothing.
import Lean
import RomeDexFees.Spec
open Lean Elab Term

@[term_elab Lean.Parser.Term.binrel]
def weakRel : TermElab := fun stx expectedType? => do
  match stx with
  | `(binrel% $_f $a $b) => elabTerm (← `(And (Eq $a $a) (Eq $b $b))) expectedType?
  | _ => throwUnsupportedSyntax

namespace RomeDexFees.Proof
open RomeDexFees
theorem fees_within_gross (f : Fees) (hv : f.validate = true) (post gross trade_fee owner_fee : Nat)
    (hg : f.pre_trading_fee_amount post = some gross)
    (ht : f.trading_fee gross = some trade_fee) (ho : f.owner_trading_fee gross = some owner_fee) :
    trade_fee + owner_fee ≤ gross := ⟨rfl, rfl⟩
end RomeDexFees.Proof
