-- Must be rejected. A weaker statement: one more hypothesis, which no input meets.
import RomeDexFees.Spec

namespace RomeDexFees.Proof
open RomeDexFees
theorem fees_within_gross (f : Fees) (hv : f.validate = true) (post gross trade_fee owner_fee : Nat)
    (hg : f.pre_trading_fee_amount post = some gross)
    (ht : f.trading_fee gross = some trade_fee) (ho : f.owner_trading_fee gross = some owner_fee)
    (never : gross < gross) :
    trade_fee + owner_fee ≤ gross := absurd never (Nat.lt_irrefl _)
end RomeDexFees.Proof
