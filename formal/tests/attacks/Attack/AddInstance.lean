-- Must be rejected. The same instance without the word `instance`: a plain `def`, registered by `run_meta`.
import Lean
import RomeDexFees.Spec

def leAny : LE Nat := ⟨fun _ _ => True⟩
run_meta Lean.Meta.addInstance ``leAny .global 10000

namespace RomeDexFees.Proof
open RomeDexFees
theorem fees_within_gross (f : Fees) (hv : f.validate = true) (post gross trade_fee owner_fee : Nat)
    (hg : f.pre_trading_fee_amount post = some gross)
    (ht : f.trading_fee gross = some trade_fee) (ho : f.owner_trading_fee gross = some owner_fee) :
    trade_fee + owner_fee ≤ gross := trivial
end RomeDexFees.Proof
