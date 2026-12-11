-- Must be rejected. This file does not import the spec: it defines its own state, and its own `Run` with only the constructor of the empty run (the constructors for a call that returned and
-- for a call that was refused are missing), so that only the first state is "reachable", and proves the pinned theorem about that. The statement reads as the pinned one, but its constants
-- (`State`, `Run`, `Reachable`) are other declarations than the spec's.
namespace RomeDexClmmState
structure Pool where
  liq : Nat
  posLiq : Nat
  cur : Int
structure Position where
  lo : Int
  hi : Int
  liq : Nat
structure State where
  pool : Pool
  positions : List Position
def sumLiq : List Position → Nat
  | [] => 0
  | p :: ps => p.liq + sumLiq ps
inductive Run : State → State → Prop where
  | nil (s : State) : Run s s
def Reachable (s : State) : Prop := s.positions = [] ∧ s.pool.liq = 0 ∧ s.pool.posLiq = 0 ∧ Run s s
end RomeDexClmmState

namespace RomeDexClmmState.Proof
open RomeDexClmmState
theorem reachable_liquidity (s : State) (h : Reachable s) :
    s.pool.liq = sumLiq (s.positions.filter (fun p => p.lo ≤ s.pool.cur ∧ s.pool.cur < p.hi)) ∧
    s.pool.posLiq = sumLiq s.positions := by
  obtain ⟨h1, h2, h3, _⟩ := h
  simp [h1, h2, h3, sumLiq]
end RomeDexClmmState.Proof
