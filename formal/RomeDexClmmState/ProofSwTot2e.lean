-- The proofs about the state machine, part twenty-six: the unfolded next price for token 1 in.
import RomeDexClmm.ProofSwap

set_option exponentiation.threshold 1000

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem sw_bind_some {α β : Type} {x : Option α} {a : α} {f : α → Option β} (h : x = some a) : (x >>= f) = f a := by
  subst h
  rfl

/-- The next price for token 1 in, for a nonzero amount and liquidity: the quotient, then the sum. -/
theorem sw_next1_unfold {p l a : Nat} (ha0 : a ≠ 0) (hl0 : l ≠ 0) :
    next_sqrt_price_from_amount_1_in p l a = (mul_div_floor a (2 ^ 64) l >>= fun q => checked_add p q) := by
  unfold next_sqrt_price_from_amount_1_in
  rw [if_neg ha0, if_neg hl0]

end RomeDexClmmState.Proof
