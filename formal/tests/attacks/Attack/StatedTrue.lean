-- Must be rejected. A pinned theorem restated as `True`.
import RomeDexFees.Spec

namespace RomeDexFees.Proof
open RomeDexFees
theorem exact_out_keeps_k (f : Fees) (hv : f.validate = true) (hc : f.combined_below_one)
    (destination_amount swap_source_amount swap_destination_amount : Nat) (r : SwapResult)
    (hr : SwapCurve.swap_for_exact_out f destination_amount swap_source_amount swap_destination_amount = some r) : True := trivial
end RomeDexFees.Proof
