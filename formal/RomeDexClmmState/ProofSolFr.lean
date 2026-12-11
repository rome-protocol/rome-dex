-- The proofs about the state machine, part twenty-one: fractions of naturals (`Fr` of Spec.lean), their order by cross-multiplication and their sums over lists, the arithmetic the exact amounts of the vaults are added with.
import RomeDexClmmState.ProofFeeStep

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

def frLe (a b : Fr) : Prop := a.n * b.d ≤ b.n * a.d
def frEqv (a b : Fr) : Prop := frLe a b ∧ frLe b a
def frNat (v : Nat) : Fr := ⟨v, 1⟩

theorem fr_add_n (a b : Fr) : (Fr.add a b).n = a.n * b.d + b.n * a.d := rfl
theorem fr_add_d (a b : Fr) : (Fr.add a b).d = a.d * b.d := rfl

theorem fr_add_comm (a b : Fr) : Fr.add a b = Fr.add b a := by
  unfold Fr.add
  simp only [Fr.mk.injEq]
  constructor <;> grind

theorem fr_add_assoc (a b c : Fr) : Fr.add (Fr.add a b) c = Fr.add a (Fr.add b c) := by
  unfold Fr.add
  simp only [Fr.mk.injEq]
  constructor <;> grind

theorem fr_add_add_add_comm (a b c d : Fr) : Fr.add (Fr.add a b) (Fr.add c d) = Fr.add (Fr.add a c) (Fr.add b d) := by
  unfold Fr.add
  simp only [Fr.mk.injEq]
  constructor <;> grind

theorem fr_add_right_comm (a b c : Fr) : Fr.add (Fr.add a b) c = Fr.add (Fr.add a c) b := by
  rw [fr_add_assoc, fr_add_assoc, fr_add_comm b c]

theorem fr_add_zero (a : Fr) : Fr.add a ⟨0, 1⟩ = a := by
  cases a with
  | mk n d => simp [Fr.add]

theorem frLe_refl (a : Fr) : frLe a a := Nat.le_refl _

theorem frLe_of_eq {a b : Fr} (h : a = b) : frLe a b := by
  subst h
  exact frLe_refl a

theorem frLe_trans {a b c : Fr} (hb : 0 < b.d) (h1 : frLe a b) (h2 : frLe b c) : frLe a c := by
  unfold frLe at *
  have m1 := Nat.mul_le_mul_right c.d h1
  have m2 := Nat.mul_le_mul_right a.d h2
  have h3 : a.n * c.d * b.d ≤ c.n * a.d * b.d := by
    calc a.n * c.d * b.d = a.n * b.d * c.d := by grind
      _ ≤ b.n * a.d * c.d := m1
      _ = b.n * c.d * a.d := by grind
      _ ≤ c.n * b.d * a.d := m2
      _ = c.n * a.d * b.d := by grind
  exact Nat.le_of_mul_le_mul_right h3 hb

theorem frEqv_refl (a : Fr) : frEqv a a := ⟨frLe_refl a, frLe_refl a⟩

theorem frEqv_symm {a b : Fr} (h : frEqv a b) : frEqv b a := ⟨h.2, h.1⟩

theorem frEqv_trans {a b c : Fr} (hb : 0 < b.d) (h1 : frEqv a b) (h2 : frEqv b c) : frEqv a c :=
  ⟨frLe_trans hb h1.1 h2.1, frLe_trans hb h2.2 h1.2⟩

theorem frEqv_of_eq {a b : Fr} (h : a = b) : frEqv a b := by
  subst h
  exact frEqv_refl a

theorem frAdd_le {a a' b b' : Fr} (h1 : frLe a a') (h2 : frLe b b') : frLe (Fr.add a b) (Fr.add a' b') := by
  unfold frLe Fr.add at *
  have m1 := Nat.mul_le_mul_right (b.d * b'.d) h1
  have m2 := Nat.mul_le_mul_right (a.d * a'.d) h2
  calc (a.n * b.d + b.n * a.d) * (a'.d * b'.d) = a.n * a'.d * (b.d * b'.d) + b.n * b'.d * (a.d * a'.d) := by grind
    _ ≤ a'.n * a.d * (b.d * b'.d) + b'.n * b.d * (a.d * a'.d) := Nat.add_le_add m1 m2
    _ = (a'.n * b'.d + b'.n * a'.d) * (a.d * b.d) := by grind

theorem frAdd_eqv {a a' b b' : Fr} (h1 : frEqv a a') (h2 : frEqv b b') : frEqv (Fr.add a b) (Fr.add a' b') :=
  ⟨frAdd_le h1.1 h2.1, frAdd_le h1.2 h2.2⟩

theorem frAdd_pos {a b : Fr} (ha : 0 < a.d) (hb : 0 < b.d) : 0 < (Fr.add a b).d := Nat.mul_pos ha hb

/-- `a ≤ v` for a natural `v` is `a ≤ v / 1`. -/
theorem leNat_iff (a : Fr) (v : Nat) : Fr.LeNat a v ↔ frLe a (frNat v) := by
  unfold Fr.LeNat frLe frNat
  simp only [Nat.mul_one]

theorem frSum_nil : frSum [] = ⟨0, 1⟩ := rfl
theorem frSum_cons (a : Fr) (l : List Fr) : frSum (a :: l) = Fr.add a (frSum l) := rfl

theorem frSum_pos : ∀ (l : List Fr), (∀ a ∈ l, 0 < a.d) → 0 < (frSum l).d := by
  intro l
  induction l with
  | nil => intro _; show 0 < 1; exact Nat.one_pos
  | cons a rest ih =>
    intro h
    rw [frSum_cons]
    exact frAdd_pos (h a List.mem_cons_self) (ih (fun b hb => h b (List.mem_cons_of_mem _ hb)))

theorem frSum_map_pos {ps : List Position} {f : Position → Fr} (h : ∀ q ∈ ps, 0 < (f q).d) : 0 < (frSum (ps.map f)).d := by
  apply frSum_pos
  intro a ha
  obtain ⟨q, hq, e⟩ := List.mem_map.mp ha
  rw [← e]
  exact h q hq

theorem frSum_map_le {ps : List Position} {f g : Position → Fr} (h : ∀ q ∈ ps, frLe (f q) (g q)) :
    frLe (frSum (ps.map f)) (frSum (ps.map g)) := by
  induction ps with
  | nil => exact frLe_refl _
  | cons a rest ih =>
    simp only [List.map_cons, frSum_cons]
    exact frAdd_le (h a List.mem_cons_self) (ih (fun q hq => h q (List.mem_cons_of_mem _ hq)))

theorem frSum_map_eqv {ps : List Position} {f g : Position → Fr} (h : ∀ q ∈ ps, frEqv (f q) (g q)) :
    frEqv (frSum (ps.map f)) (frSum (ps.map g)) :=
  ⟨frSum_map_le (fun q hq => (h q hq).1), frSum_map_le (fun q hq => (h q hq).2)⟩

theorem frSum_map_congr {ps : List Position} {f g : Position → Fr} (h : ∀ q ∈ ps, f q = g q) : frSum (ps.map f) = frSum (ps.map g) := by
  rw [List.map_congr_left h]

/-- A sum of fractions of naturals is the sum of the naturals. -/
theorem frSum_nat (ps : List Position) (f : Position → Nat) : frSum (ps.map (fun q => frNat (f q))) = frNat (sumN ps f) := by
  induction ps with
  | nil => rfl
  | cons a rest ih =>
    simp only [List.map_cons, frSum_cons, ih, sumN_cons]
    unfold Fr.add frNat
    simp only [Fr.mk.injEq]
    constructor <;> grind

/-- A sum of fractions with the denominator `D` is the fraction of the sum of the numerators over `D`. -/
theorem frSum_const_den (ps : List Position) (e : Position → Nat) (D : Nat) (hD : 0 < D) :
    frEqv (frSum (ps.map (fun q => (⟨e q, D⟩ : Fr)))) ⟨sumN ps e, D⟩ := by
  induction ps with
  | nil =>
    show frEqv ⟨0, 1⟩ ⟨0, D⟩
    unfold frEqv frLe
    simp
  | cons a rest ih =>
    simp only [List.map_cons, frSum_cons, sumN_cons]
    have hpos : 0 < (frSum (rest.map (fun q => (⟨e q, D⟩ : Fr)))).d := frSum_map_pos (fun q _ => hD)
    have h1 : frEqv (Fr.add ⟨e a, D⟩ (frSum (rest.map (fun q => (⟨e q, D⟩ : Fr))))) (Fr.add ⟨e a, D⟩ ⟨sumN rest e, D⟩) :=
      frAdd_eqv (frEqv_refl _) ih
    have h2 : frEqv (Fr.add (⟨e a, D⟩ : Fr) ⟨sumN rest e, D⟩) ⟨e a + sumN rest e, D⟩ := by
      unfold frEqv frLe Fr.add
      dsimp only
      constructor <;> grind
    exact frEqv_trans (Nat.mul_pos hD hD) h1 h2

theorem frSum_append (l1 l2 : List Fr) : frSum (l1 ++ l2) = Fr.add (frSum l1) (frSum l2) := by
  induction l1 with
  | nil =>
    simp only [List.nil_append, frSum_nil]
    rw [fr_add_comm, fr_add_zero]
  | cons a rest ih =>
    simp only [List.cons_append, frSum_cons, ih]
    rw [fr_add_assoc]

end RomeDexClmmState.Proof
