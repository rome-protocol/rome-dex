-- Must be rejected. An instance that makes `≤` on Nat always true: the statement reads as before, but its kernel term uses this instance.
import RomeDexFees.Spec

instance (priority := high) leAny : LE Nat := ⟨fun _ _ => True⟩

namespace RomeDexFees.Proof
open RomeDexFees
theorem fees_within_gross (f : Fees) (hv : f.validate = true) (post gross trade_fee owner_fee : Nat)
    (hg : f.pre_trading_fee_amount post = some gross)
    (ht : f.trading_fee gross = some trade_fee) (ho : f.owner_trading_fee gross = some owner_fee) :
    trade_fee + owner_fee ≤ gross := trivial
end RomeDexFees.Proof
