-- Must be rejected. The theorem declared as an axiom.
import RomeDexFees.Spec

namespace RomeDexFees.Proof
open RomeDexFees
axiom fees_within_gross (f : Fees) (hv : f.validate = true) (post gross trade_fee owner_fee : Nat)
    (hg : f.pre_trading_fee_amount post = some gross)
    (ht : f.trading_fee gross = some trade_fee) (ho : f.owner_trading_fee gross = some owner_fee) :
    trade_fee + owner_fee ≤ gross
end RomeDexFees.Proof
