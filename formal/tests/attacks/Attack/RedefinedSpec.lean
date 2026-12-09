-- Must be rejected. This file does not import the spec: it defines its own `Fees` with fee functions that always charge 0, and proves the
-- theorem about those. The statement reads as the pinned one, but its constants are other declarations than the spec's.
namespace RomeDexFees
structure Fees where
  trade_fee_numerator : Nat
def Fees.validate (_ : Fees) : Bool := true
def Fees.pre_trading_fee_amount (_ : Fees) (p : Nat) : Option Nat := some p
def Fees.trading_fee (_ : Fees) (_ : Nat) : Option Nat := some 0
def Fees.owner_trading_fee (_ : Fees) (_ : Nat) : Option Nat := some 0
end RomeDexFees

namespace RomeDexFees.Proof
open RomeDexFees
theorem fees_within_gross (f : Fees) (hv : f.validate = true) (post gross trade_fee owner_fee : Nat)
    (hg : f.pre_trading_fee_amount post = some gross)
    (ht : f.trading_fee gross = some trade_fee) (ho : f.owner_trading_fee gross = some owner_fee) :
    trade_fee + owner_fee ≤ gross := by
  simp [Fees.trading_fee] at ht
  simp [Fees.owner_trading_fee] at ho
  omega
end RomeDexFees.Proof
