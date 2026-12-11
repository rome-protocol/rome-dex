-- The proofs about the state machine, part twenty-six: the run of the next price for token 0 in.
import RomeDexClmm.ProofSwap
import RomeDexClmmState.ProofSwTot2e

set_option exponentiation.threshold 1000

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- The next price for token 0 in, as the rounded-up quotient. -/
theorem sw_next0_run {p l a : Nat} (hl0 : l ≠ 0) (ha0 : a ≠ 0) (hsh : u512_shl l 64 = l * 2 ^ 64) (hap : a * p < 2 ^ 512)
    (hden : l * 2 ^ 64 + a * p < 2 ^ 512) (hnum : l * 2 ^ 64 * p < 2 ^ 512)
    (hdiv : u512_div_ceil (l * 2 ^ 64 * p) (l * 2 ^ 64 + a * p) =
        some ((l * 2 ^ 64 * p + (l * 2 ^ 64 + a * p - 1)) / (l * 2 ^ 64 + a * p))) :
    next_sqrt_price_from_amount_0_in p l a = some ((l * 2 ^ 64 * p + (l * 2 ^ 64 + a * p - 1)) / (l * 2 ^ 64 + a * p)) := by
  unfold next_sqrt_price_from_amount_0_in
  rw [if_neg ha0, if_neg hl0]
  try dsimp only
  rw [hsh, sw_bind_some (RomeDexClmm.Proof.u512_mul_some hap), sw_bind_some (RomeDexClmm.Proof.u512_add_some hden),
    sw_bind_some (RomeDexClmm.Proof.u512_mul_some hnum)]
  exact hdiv

end RomeDexClmmState.Proof
