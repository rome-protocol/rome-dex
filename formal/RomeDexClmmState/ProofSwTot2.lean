-- The proofs about the state machine, part twenty-six: the next price for token 1 in returns.
import RomeDexClmm.ProofSwap
import RomeDexClmmState.ProofSwTot1
import RomeDexClmmState.ProofSwTot2e
import RomeDexClmmState.ProofSwTot2f

set_option exponentiation.threshold 1000

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- The next price for token 1 in returns when the quotient and the sum fit. -/
theorem sw_next1_total {p l a : Nat} (hl0 : l ≠ 0) (ha : a ≤ U128_MAX) (hq : a * 2 ^ 64 / l ≤ U128_MAX)
    (hs : p + a * 2 ^ 64 / l ≤ U128_MAX) : next_sqrt_price_from_amount_1_in p l a = some (p + a * 2 ^ 64 / l) := by
  by_cases ha0 : a = 0
  · subst ha0
    rw [sw_next1_zero, Nat.zero_mul, Nat.zero_div, Nat.add_zero]
  · have h2 : (2 : Nat) ^ 64 ≤ U128_MAX := by decide
    rw [sw_next1_unfold ha0 hl0, sw_bind_some (sw_mdf_total ha h2 hl0 hq)]
    exact RomeDexClmm.Proof.ca_some hs

end RomeDexClmmState.Proof
