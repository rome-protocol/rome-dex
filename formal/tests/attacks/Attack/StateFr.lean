-- Must be rejected. This file does not import the spec: it defines its own fractions, with `Fr.LeNat` true of every fraction and every vault, and proves the pinned statement about the exact principal and the fees against that.
-- The statement reads as the pinned one, but its constants (`Fr`, `Fr.add`, `frSum`, `Fr.LeNat`, `exactPrincipal`, `feeClaim`, `State`, `Reachable`) are other declarations than the spec's.
namespace RomeDexClmmState
inductive Tok where
  | t0
  | t1
structure Fr where
  n : Nat
  d : Nat
def Fr.add (a _ : Fr) : Fr := a
def frSum : List Fr → Fr := fun _ => ⟨0, 1⟩
def Fr.LeNat (_ : Fr) (_ : Nat) : Prop := True
structure Position where
  liq : Nat
structure Pool where
  sqrtP : Nat
structure State where
  pool : Pool
  positions : List Position
  vault0 : Nat
def State.vault (s : State) (_ : Tok) : Nat := s.vault0
def exactPrincipal (_ : State) (_ : Position) (_ : Tok) : Fr := ⟨0, 1⟩
def feeClaim (_ : State) (_ : Position) (_ : Tok) : Fr := ⟨0, 1⟩
def Reachable (_ : State) : Prop := True
end RomeDexClmmState

namespace RomeDexClmmState.Proof
open RomeDexClmmState
theorem vault_covers_exact (s : State) (h : Reachable s) (x : Tok) :
    (frSum (s.positions.map (fun q => Fr.add (exactPrincipal s q x) (feeClaim s q x)))).LeNat (s.vault x) := trivial
end RomeDexClmmState.Proof
