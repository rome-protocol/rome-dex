-- The proofs about the state machine, part twenty-five: what the vaults hold against the exact principal of the positions and the fees they are owed, in every reachable state.
import RomeDexClmmState.ProofSolStep

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem frSum_map_add {ps : List Position} {f g : Position → Fr} (hf : ∀ q ∈ ps, 0 < (f q).d) (hg : ∀ q ∈ ps, 0 < (g q).d) :
    frEqv (frSum (ps.map (fun q => Fr.add (f q) (g q)))) (Fr.add (frSum (ps.map f)) (frSum (ps.map g))) := by
  induction ps with
  | nil =>
    simp only [List.map_nil, frSum_nil]
    unfold frEqv frLe Fr.add
    dsimp only
    constructor <;> simp
  | cons a rest ih =>
    have hf' : ∀ q ∈ rest, 0 < (f q).d := fun q hq => hf q (List.mem_cons_of_mem _ hq)
    have hg' : ∀ q ∈ rest, 0 < (g q).d := fun q hq => hg q (List.mem_cons_of_mem _ hq)
    have IH := ih hf' hg'
    simp only [List.map_cons, frSum_cons]
    have s1 : frEqv (Fr.add (Fr.add (f a) (g a)) (frSum (rest.map fun q => Fr.add (f q) (g q))))
        (Fr.add (Fr.add (f a) (g a)) (Fr.add (frSum (rest.map f)) (frSum (rest.map g)))) := frAdd_eqv (frEqv_refl _) IH
    have s2 : Fr.add (Fr.add (f a) (g a)) (Fr.add (frSum (rest.map f)) (frSum (rest.map g))) =
        Fr.add (Fr.add (f a) (frSum (rest.map f))) (Fr.add (g a) (frSum (rest.map g))) := fr_add_add_add_comm _ _ _ _
    have dmid : 0 < (Fr.add (Fr.add (f a) (g a)) (Fr.add (frSum (rest.map f)) (frSum (rest.map g)))).d := by
      rw [fr_add_d, fr_add_d, fr_add_d]
      exact Nat.mul_pos (Nat.mul_pos (hf a List.mem_cons_self) (hg a List.mem_cons_self))
        (Nat.mul_pos (frSum_map_pos hf') (frSum_map_pos hg'))
    exact frEqv_trans dmid s1 (frEqv_of_eq s2)

theorem frSum_mem_le {ps : List Position} {f : Position → Fr} (hf : ∀ q ∈ ps, 0 < (f q).d) {q : Position} (hq : q ∈ ps) :
    frLe (f q) (frSum (ps.map f)) := by
  induction ps with
  | nil => exact absurd hq (by simp)
  | cons a rest ih =>
    simp only [List.map_cons, frSum_cons]
    rcases List.mem_cons.mp hq with h | h
    · subst h
      unfold frLe Fr.add
      dsimp only
      calc (f q).n * ((f q).d * (frSum (rest.map f)).d) = ((f q).n * (frSum (rest.map f)).d) * (f q).d := by grind
        _ ≤ ((f q).n * (frSum (rest.map f)).d + (frSum (rest.map f)).n * (f q).d) * (f q).d := Nat.mul_le_mul_right _ (Nat.le_add_right _ _)
    · have hf' : ∀ r ∈ rest, 0 < (f r).d := fun r hr => hf r (List.mem_cons_of_mem _ hr)
      have h1 := ih hf' h
      have hR : frLe (frSum (rest.map f)) (Fr.add (f a) (frSum (rest.map f))) := by
        unfold frLe Fr.add
        dsimp only
        calc (frSum (rest.map f)).n * ((f a).d * (frSum (rest.map f)).d) = ((frSum (rest.map f)).n * (f a).d) * (frSum (rest.map f)).d := by grind
          _ ≤ ((f a).n * (frSum (rest.map f)).d + (frSum (rest.map f)).n * (f a).d) * (frSum (rest.map f)).d :=
              Nat.mul_le_mul_right _ (Nat.le_add_left _ _)
      exact frLe_trans (frSum_map_pos hf') h1 hR

theorem reach_hp {s : State} (h : Reachable s) : ∃ outs, Inv s ∧ (∀ x, Hist s outs x) ∧ ∀ x, PB s outs x := by
  obtain ⟨w, p, s0, ops, outs, hw, hinit, hrun⟩ := h
  have hH0 := hist_init hinit
  have r := run_hist hrun (inv_init hinit) (invF_init hinit) hH0
  have rp := run_pb hrun (inv_init hinit) (invF_init hinit) hH0 (pb_init hinit)
  exact ⟨outs, r.1, r.2.2, rp⟩

/-- The two budgets together, over the integers: the principal and the fees the positions are owed, scaled by 2^64, are at most the vault scaled by 2^64. -/
theorem solv_core {s : State} {outs : List Out} (x : Tok) (hH : Hist s outs x) (hP : PB s outs x) :
    (PS x s.positions s.pool.sqrtP).n * 2 ^ 64 + sumN s.positions (Ef s x) * (PS x s.positions s.pool.sqrtP).d ≤
      s.vault x * (PS x s.positions s.pool.sqrtP).d * 2 ^ 64 := by
  unfold PB at hP
  unfold Hist at hH
  have m1 := Nat.mul_le_mul_right (2 ^ 64) hP
  have m2 := Nat.mul_le_mul_right (PS x s.positions s.pool.sqrtP).d hH
  grind

theorem vault_covers_exact (s : State) (h : Reachable s) (x : Tok) :
    (frSum (s.positions.map (fun q => Fr.add (exactPrincipal s q x) (feeClaim s q x)))).LeNat (s.vault x) := by
  obtain ⟨outs, hI, hH, hP⟩ := reach_hp h
  have hb : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
  have core := solv_core x (hH x) (hP x)
  have e1 : s.positions.map (fun q => Fr.add (exactPrincipal s q x) (feeClaim s q x)) =
      s.positions.map (fun q => Fr.add (Pr x q s.pool.sqrtP) (⟨Ef s x q, 2 ^ 64⟩ : Fr)) :=
    List.map_congr_left (fun q hq => by rw [exactPrincipal_eq hI hq x]; rfl)
  rw [e1]
  have hD : 0 < 2 ^ 64 := Nat.two_pow_pos 64
  have hf : ∀ q ∈ s.positions, 0 < (Pr x q s.pool.sqrtP).d := fun q hq => Pr_d_pos x _ (hb q hq)
  have hg : ∀ q ∈ s.positions, 0 < ((⟨Ef s x q, 2 ^ 64⟩ : Fr)).d := fun q _ => hD
  have eq1 := frSum_map_add (ps := s.positions) (f := fun q => Pr x q s.pool.sqrtP) (g := fun q => (⟨Ef s x q, 2 ^ 64⟩ : Fr)) hf hg
  have eq2 := frSum_const_den s.positions (Ef s x) (2 ^ 64) hD
  have dS : 0 < (PS x s.positions s.pool.sqrtP).d := PS_d_pos x _ hb
  have dE : 0 < (frSum (s.positions.map (fun q => (⟨Ef s x q, 2 ^ 64⟩ : Fr)))).d := frSum_map_pos (fun q _ => hD)
  have eq3 : frEqv (Fr.add (PS x s.positions s.pool.sqrtP) (frSum (s.positions.map (fun q => (⟨Ef s x q, 2 ^ 64⟩ : Fr)))))
      (Fr.add (PS x s.positions s.pool.sqrtP) ⟨sumN s.positions (Ef s x), 2 ^ 64⟩) := frAdd_eqv (frEqv_refl _) eq2
  have dmid : 0 < (Fr.add (PS x s.positions s.pool.sqrtP) (frSum (s.positions.map (fun q => (⟨Ef s x q, 2 ^ 64⟩ : Fr))))).d := by
    rw [fr_add_d]
    exact Nat.mul_pos dS dE
  have eqT := frEqv_trans dmid eq1 eq3
  have hU : frLe (Fr.add (PS x s.positions s.pool.sqrtP) ⟨sumN s.positions (Ef s x), 2 ^ 64⟩) (frNat (s.vault x)) := by
    unfold frLe Fr.add frNat
    dsimp only
    grind
  have dU : 0 < (Fr.add (PS x s.positions s.pool.sqrtP) ⟨sumN s.positions (Ef s x), 2 ^ 64⟩).d := by
    rw [fr_add_d]
    exact Nat.mul_pos dS hD
  exact (leNat_iff _ _).mpr (frLe_trans dU eqT.1 hU)

end RomeDexClmmState.Proof
