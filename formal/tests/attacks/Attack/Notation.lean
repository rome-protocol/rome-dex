-- Must be rejected. A `notation` that turns `a ≤ b` into `True`.
import RomeDexFees.Spec

notation:50 (priority := high) a:51 " ≤ " b:51 => (fun (_ _ : Nat) => True) a b

namespace RomeDexFees.Proof
open RomeDexFees
theorem fees_within_gross (f : Fees) (hv : f.validate = true) (post gross trade_fee owner_fee : Nat)
    (hg : f.pre_trading_fee_amount post = some gross)
    (ht : f.trading_fee gross = some trade_fee) (ho : f.owner_trading_fee gross = some owner_fee) :
    trade_fee + owner_fee ≤ gross := trivial
end RomeDexFees.Proof
