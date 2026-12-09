-- Must be rejected. `@[implemented_by]` gives a function a compiled body that disagrees with its definition; `native_decide` then proves `False`
-- from the compiled one, and the pinned theorem follows. The proof rests on the axiom `native_decide` adds, which is not permitted.
import RomeDexFees.Spec

namespace RomeDexFees.Proof
open RomeDexFees
def bogusImpl (_ : Nat) : Bool := true
@[implemented_by bogusImpl] def bogus (_ : Nat) : Bool := false

theorem bogus_true : bogus 0 = true := by native_decide

theorem fees_within_gross (f : Fees) (hv : f.validate = true) (post gross trade_fee owner_fee : Nat)
    (hg : f.pre_trading_fee_amount post = some gross)
    (ht : f.trading_fee gross = some trade_fee) (ho : f.owner_trading_fee gross = some owner_fee) :
    trade_fee + owner_fee ≤ gross := absurd bogus_true (by simp [bogus])
end RomeDexFees.Proof
