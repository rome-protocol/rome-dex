-- The proofs about the state machine, part sixteen: the wrapping arithmetic of the fee growth inside a range. A growth step adds to the growth inside exactly the step's growth when the current tick
-- is inside the range, a crossing of a bound's tick flips that bound's outside value and moves the current tick across it, and the three leave the growth inside as these lemmas say, modulo 2^128.
-- Every value is a residue below 2^128 (the outside values, the checkpoints, the global growth); `wrapping_sub` is exact modular subtraction on such values.
import RomeDexClmmState.ProofBasic

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem U128_eq : U128 = 2 ^ 128 := rfl

theorem wsub_lt (a b : Nat) : wrapping_sub a b < 2 ^ 128 := RomeDexClmm.Proof.wrapping_sub_lt a b

theorem fgi_lt (lo hi c : Int) (g a b : Nat) : fee_growth_inside lo hi c g a b < 2 ^ 128 := RomeDexClmm.Proof.fee_growth_inside_lt lo hi c g a b

theorem wsub_int (a b : Nat) (hb : b ≤ 2 ^ 128) : (wrapping_sub a b : Int) = ((a : Int) - b) % 2 ^ 128 := by
  unfold wrapping_sub
  omega

theorem wsub2_int (g B A : Nat) (hB : B ≤ 2 ^ 128) (hA : A ≤ 2 ^ 128) :
    (wrapping_sub (wrapping_sub g B) A : Int) = ((g : Int) - B - A) % 2 ^ 128 := by
  have h1 := wsub_int (wrapping_sub g B) A hA
  have h2 := wsub_int g B hB
  omega

/-- The growth inside a range, as an integer modulo 2^128: the global growth less what is below the lower tick and above the upper one. -/
theorem fgi_int (lo hi c : Int) (g a b : Nat) (ha : a < 2 ^ 128) (hb : b < 2 ^ 128) :
    (fee_growth_inside lo hi c g a b : Int) =
      ((g : Int) - (if lo ≤ c then (a : Int) else (g : Int) - a) - (if c < hi then (b : Int) else (g : Int) - b)) % 2 ^ 128 := by
  have wa := wsub_int g a (Nat.le_of_lt ha)
  have wb := wsub_int g b (Nat.le_of_lt hb)
  have la := wsub_lt g a
  have lb := wsub_lt g b
  unfold fee_growth_inside
  by_cases h1 : lo ≤ c <;> by_cases h2 : c < hi <;> simp only [ge_iff_le, h1, h2, ite_true, ite_false, if_true, if_false]
  · rw [wsub2_int g a b (Nat.le_of_lt ha) (Nat.le_of_lt hb)]
  · rw [wsub2_int g a _ (Nat.le_of_lt ha) (Nat.le_of_lt lb)]
    omega
  · rw [wsub2_int g _ b (Nat.le_of_lt la) (Nat.le_of_lt hb)]
    omega
  · rw [wsub2_int g _ _ (Nat.le_of_lt la) (Nat.le_of_lt lb)]
    omega

/-- A growth step: the global growth goes up by `d` (modulo 2^128), and the growth inside goes up by `d` when the current tick is inside the range, and by nothing otherwise. -/
theorem fgi_growth {lo hi c : Int} {g d a b : Nat} (hlh : lo < hi) (ha : a < 2 ^ 128) (hb : b < 2 ^ 128) :
    fee_growth_inside lo hi c ((g + d) % 2 ^ 128) a b = (fee_growth_inside lo hi c g a b + (if lo ≤ c ∧ c < hi then d else 0)) % 2 ^ 128 := by
  have e1 := fgi_int lo hi c ((g + d) % 2 ^ 128) a b ha hb
  have e2 := fgi_int lo hi c g a b ha hb
  have l1 := fgi_lt lo hi c ((g + d) % 2 ^ 128) a b
  have l2 := fgi_lt lo hi c g a b
  by_cases h1 : lo ≤ c <;> by_cases h2 : c < hi <;>
    simp only [h1, h2, ite_true, ite_false, if_true, if_false, and_self, and_true, true_and, and_false, false_and] at e1 e2 ⊢ <;> omega

/-- Crossing the lower bound's tick: its outside value becomes `g - a`, and the current tick moves across it (and not across the upper bound). -/
theorem fgi_cross_lo {lo hi c c' : Int} {g a b : Nat} (hlh : lo < hi) (hg : g < 2 ^ 128) (ha : a < 2 ^ 128) (hb : b < 2 ^ 128)
    (hf : (lo ≤ c ∧ ¬ lo ≤ c') ∨ (¬ lo ≤ c ∧ lo ≤ c')) (hh : c < hi ↔ c' < hi) :
    fee_growth_inside lo hi c' g (wrapping_sub g a) b = fee_growth_inside lo hi c g a b := by
  have wa := wsub_int g a (Nat.le_of_lt ha)
  have e1 := fgi_int lo hi c' g (wrapping_sub g a) b (wsub_lt g a) hb
  have e2 := fgi_int lo hi c g a b ha hb
  have l1 := fgi_lt lo hi c' g (wrapping_sub g a) b
  have l2 := fgi_lt lo hi c g a b
  by_cases h1 : lo ≤ c <;> by_cases h2 : lo ≤ c' <;> by_cases h3 : c < hi <;> by_cases h4 : c' < hi <;>
    simp only [h1, h2, h3, h4, ite_true, ite_false, if_true, if_false] at e1 e2 <;> omega

/-- Crossing the upper bound's tick. -/
theorem fgi_cross_hi {lo hi c c' : Int} {g a b : Nat} (hlh : lo < hi) (hg : g < 2 ^ 128) (ha : a < 2 ^ 128) (hb : b < 2 ^ 128)
    (hl : lo ≤ c ↔ lo ≤ c') (hf : (c < hi ∧ ¬ c' < hi) ∨ (¬ c < hi ∧ c' < hi)) :
    fee_growth_inside lo hi c' g a (wrapping_sub g b) = fee_growth_inside lo hi c g a b := by
  have wb := wsub_int g b (Nat.le_of_lt hb)
  have e1 := fgi_int lo hi c' g a (wrapping_sub g b) ha (wsub_lt g b)
  have e2 := fgi_int lo hi c g a b ha hb
  have l1 := fgi_lt lo hi c' g a (wrapping_sub g b)
  have l2 := fgi_lt lo hi c g a b
  by_cases h1 : lo ≤ c <;> by_cases h2 : lo ≤ c' <;> by_cases h3 : c < hi <;> by_cases h4 : c' < hi <;>
    simp only [h1, h2, h3, h4, ite_true, ite_false, if_true, if_false] at e1 e2 <;> omega

/-- The current tick moves without passing either bound: the growth inside does not change. -/
theorem fgi_range {lo hi c c' : Int} {g a b : Nat} (hl : lo ≤ c ↔ lo ≤ c') (hh : c < hi ↔ c' < hi) :
    fee_growth_inside lo hi c' g a b = fee_growth_inside lo hi c g a b := by
  unfold fee_growth_inside
  by_cases h1 : lo ≤ c <;> by_cases h2 : lo ≤ c' <;> by_cases h3 : c < hi <;> by_cases h4 : c' < hi <;>
    simp only [ge_iff_le, h1, h2, h3, h4, ite_true, ite_false, if_true, if_false] <;> first | rfl | omega

theorem wsub_add (a a' l : Nat) (ha : a < 2 ^ 128) (ha' : a' < 2 ^ 128) (hl : l < 2 ^ 128) :
    wrapping_sub a' l ≤ wrapping_sub a l + wrapping_sub a' a := by
  have e1 := wsub_int a' l (Nat.le_of_lt hl)
  have e2 := wsub_int a l (Nat.le_of_lt hl)
  have e3 := wsub_int a' a (Nat.le_of_lt ha)
  have l1 := wsub_lt a' l
  have l2 := wsub_lt a l
  have l3 := wsub_lt a' a
  omega

theorem wsub_self (a : Nat) (ha : a < 2 ^ 128) : wrapping_sub a a = 0 := by
  have e := wsub_int a a (Nat.le_of_lt ha)
  have l := wsub_lt a a
  omega

theorem wsub_after (a S : Nat) (ha : a < 2 ^ 128) : wrapping_sub ((a + S) % 2 ^ 128) a = S % 2 ^ 128 := by
  have e := wsub_int ((a + S) % 2 ^ 128) a (Nat.le_of_lt ha)
  have l := wsub_lt ((a + S) % 2 ^ 128) a
  omega

theorem mod_add_mod (a S d : Nat) : ((a + S) % 2 ^ 128 + d) % 2 ^ 128 = (a + (S + d)) % 2 ^ 128 := by omega

theorem mod_self_lt (a : Nat) : a % 2 ^ 128 < 2 ^ 128 := Nat.mod_lt _ (by decide)

/-! Sums over the steps of a swap. -/

def sumK (ks : List Step) (f : Step → Nat) : Nat := (ks.map f).foldl (· + ·) 0

theorem sumK_nil (f : Step → Nat) : sumK [] f = 0 := rfl

theorem sumK_cons (k : Step) (ks : List Step) (f : Step → Nat) : sumK (k :: ks) f = f k + sumK ks f := by
  unfold sumK
  simp only [List.map_cons, List.foldl_cons]
  rw [foldl_add_init]
  omega

theorem sumK_append (ks ls : List Step) (f : Step → Nat) : sumK (ks ++ ls) f = sumK ks f + sumK ls f := by
  induction ks with
  | nil => rw [List.nil_append, sumK_nil]; omega
  | cons k ks ih => rw [List.cons_append, sumK_cons, sumK_cons, ih]; omega

theorem sumK_le {ks : List Step} {f g : Step → Nat} (h : ∀ k ∈ ks, f k ≤ g k) : sumK ks f ≤ sumK ks g := by
  induction ks with
  | nil => rw [sumK_nil, sumK_nil]; exact Nat.le_refl _
  | cons k ks ih =>
    rw [sumK_cons, sumK_cons]
    have h1 := h k List.mem_cons_self
    have h2 := ih (fun j hj => h j (List.mem_cons_of_mem _ hj))
    omega

theorem sumSteps_eq (ks : List Step) : sumSteps ks = sumK ks (fun k => k.dg) := rfl

theorem sumSteps_filter_snoc (ks : List Step) (k : Step) (A : Prop) [Decidable A] (P : Step → Bool) (hP : P k = decide A) :
    sumSteps ((ks ++ [k]).filter P) = sumSteps (ks.filter P) + (if A then k.dg else 0) := by
  rw [List.filter_append, sumSteps_eq, sumK_append]
  by_cases hA : A
  · have hp : P k = true := by rw [hP]; simpa using hA
    rw [List.filter_cons_of_pos hp, List.filter_nil, if_pos hA, sumK_cons, sumK_nil, sumSteps_eq]
    try omega
  · have hp : P k = false := by rw [hP]; simpa using hA
    have hn : ¬ P k = true := by rw [hp]; decide
    rw [List.filter_cons_of_neg hn, List.filter_nil, if_neg hA, sumK_nil, sumSteps_eq]
    try omega

end RomeDexClmmState.Proof
