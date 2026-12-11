-- The proofs about the state machine, part twenty-six: the next price for token 1 in, for an amount of 0.
import RomeDexClmm.ProofSwap

set_option exponentiation.threshold 1000

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- The next price for token 1 in, for an amount of 0, is the price. -/
theorem sw_next1_zero {p l : Nat} : next_sqrt_price_from_amount_1_in p l 0 = some p := by
  unfold next_sqrt_price_from_amount_1_in
  rw [if_pos (rfl : (0 : Nat) = 0)]

end RomeDexClmmState.Proof
