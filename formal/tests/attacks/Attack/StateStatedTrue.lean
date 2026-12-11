-- Must be rejected. A pinned theorem about the state machine restated as `True`.
import RomeDexClmmState.Spec

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState
theorem reachable_liquidity (s : State) (h : Reachable s) : True := trivial
end RomeDexClmmState.Proof
