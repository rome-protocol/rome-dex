-- The proofs about the state machine, part seventeen: sums over the positions and over the steps of a swap. What the steps of a swap credit to the positions, added up position by position, is
-- what the steps credit, added up step by step, with each step's liquidity the sum of the liquidity of the positions whose range holds the step's tick.
import RomeDexClmmState.ProofFeeArith
import RomeDexClmmState.ProofLsum

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem sumSteps_nil : sumSteps [] = 0 := rfl

theorem sumSteps_cons (k : Step) (ks : List Step) : sumSteps (k :: ks) = k.dg + sumSteps ks := by
  rw [sumSteps_eq, sumSteps_eq, sumK_cons]

theorem sumK_mul (ks : List Step) (f : Step → Nat) (c : Nat) : sumK ks (fun k => f k * c) = sumK ks f * c := by
  induction ks with
  | nil => rw [sumK_nil, sumK_nil, Nat.zero_mul]
  | cons k ks ih => rw [sumK_cons, sumK_cons, ih, Nat.add_mul]

theorem sumN_mul_const (ps : List Position) (c : Nat) (f : Position → Nat) : sumN ps (fun p => c * f p) = c * sumN ps f := by
  induction ps with
  | nil => rw [sumN_nil, sumN_nil, Nat.mul_zero]
  | cons a rest ih => rw [sumN_cons, sumN_cons, ih, Nat.mul_add]

theorem sumN_mono {ps : List Position} {f g : Position → Nat} (h : ∀ r ∈ ps, f r ≤ g r) : sumN ps f ≤ sumN ps g := by
  induction ps with
  | nil => rw [sumN_nil, sumN_nil]; exact Nat.le_refl _
  | cons a rest ih =>
    rw [sumN_cons, sumN_cons]
    have h1 := h a List.mem_cons_self
    have h2 := ih (fun r hr => h r (List.mem_cons_of_mem _ hr))
    omega

theorem steps_interchange (ps : List Position) (ks : List Step) :
    sumN ps (fun p => p.liq * sumSteps (ks.filter (fun k => decide (p.lo ≤ k.tick ∧ k.tick < p.hi)))) =
      sumK ks (fun k => k.dg * Lsum ps k.tick) := by
  induction ks with
  | nil =>
    rw [sumK_nil]
    have e : sumN ps (fun p => p.liq * sumSteps (([] : List Step).filter (fun k => decide (p.lo ≤ k.tick ∧ k.tick < p.hi)))) = sumN ps (fun _ => 0) :=
      sumN_congr (fun p _ => by rw [List.filter_nil, sumSteps_nil, Nat.mul_zero])
    rw [e, sumN_zero_fn]
  | cons k ks ih =>
    rw [sumK_cons]
    have e : ∀ p : Position, p.liq * sumSteps ((k :: ks).filter (fun j => decide (p.lo ≤ j.tick ∧ j.tick < p.hi))) =
        k.dg * (if p.lo ≤ k.tick ∧ k.tick < p.hi then p.liq else 0) + p.liq * sumSteps (ks.filter (fun j => decide (p.lo ≤ j.tick ∧ j.tick < p.hi))) := by
      intro p
      by_cases hA : p.lo ≤ k.tick ∧ k.tick < p.hi
      · have hp : (fun j : Step => decide (p.lo ≤ j.tick ∧ j.tick < p.hi)) k = true := by simpa using hA
        rw [List.filter_cons_of_pos (p := fun j : Step => decide (p.lo ≤ j.tick ∧ j.tick < p.hi)) (a := k) hp, sumSteps_cons, if_pos hA, Nat.mul_add, Nat.mul_comm p.liq k.dg]
      · have hn : ¬ (fun j : Step => decide (p.lo ≤ j.tick ∧ j.tick < p.hi)) k = true := by simpa using hA
        rw [List.filter_cons_of_neg (p := fun j : Step => decide (p.lo ≤ j.tick ∧ j.tick < p.hi)) (a := k) hn, if_neg hA, Nat.mul_zero, Nat.zero_add]
    have e2 : sumN ps (fun p => p.liq * sumSteps ((k :: ks).filter (fun j => decide (p.lo ≤ j.tick ∧ j.tick < p.hi)))) =
        sumN ps (fun p => k.dg * (if p.lo ≤ k.tick ∧ k.tick < p.hi then p.liq else 0) + p.liq * sumSteps (ks.filter (fun j => decide (p.lo ≤ j.tick ∧ j.tick < p.hi)))) :=
      sumN_congr (fun p _ => e p)
    rw [e2, sumN_add, sumN_mul_const, ih]
    try rfl

end RomeDexClmmState.Proof
