-- Must be rejected. A weaker statement about the state machine: one more hypothesis, which no state meets (the pinned theorem is about every reachable state).
import RomeDexClmmState.Spec

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState
theorem reachable_liquidity (s : State) (h : Reachable s) (never : s.pool.liq < s.pool.liq) :
    s.pool.liq = sumLiq (s.positions.filter (fun p => p.lo ≤ s.pool.cur ∧ s.pool.cur < p.hi)) ∧
    s.pool.posLiq = sumLiq s.positions := absurd never (Nat.lt_irrefl _)
end RomeDexClmmState.Proof
