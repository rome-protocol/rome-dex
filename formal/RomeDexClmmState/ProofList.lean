-- The proofs about the state machine, part ten: the list of every initialized tick, in order.
import RomeDexClmmState.ProofSwap

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- Two strictly ordered lists with the same members are equal. -/
theorem list_eq_of_ordered {R : Int → Int → Prop} (hasym : ∀ a b, R a b → ¬ R b a) :
    ∀ (l1 l2 : List Int), l1.Pairwise R → l2.Pairwise R → (∀ x, x ∈ l1 ↔ x ∈ l2) → l1 = l2 := by
  intro l1
  induction l1 with
  | nil =>
    intro l2 _ _ hm
    cases l2 with
    | nil => rfl
    | cons b rest => exact absurd ((hm b).mpr List.mem_cons_self) (by simp)
  | cons a rest ih =>
    intro l2 h1 h2 hm
    cases l2 with
    | nil => exact absurd ((hm a).mp List.mem_cons_self) (by simp)
    | cons b rest2 =>
      rw [List.pairwise_cons] at h1 h2
      have hab : a = b := by
        have ha : a ∈ b :: rest2 := (hm a).mp List.mem_cons_self
        have hb : b ∈ a :: rest := (hm b).mpr List.mem_cons_self
        rcases List.mem_cons.mp ha with h | h
        · exact h
        · rcases List.mem_cons.mp hb with h' | h'
          · exact h'.symm
          · exact absurd (h1.1 b h') (hasym _ _ (h2.1 a h))
      subst hab
      have : rest = rest2 := by
        apply ih rest2 h1.2 h2.2
        intro x
        constructor
        · intro hx
          have := (hm x).mp (List.mem_cons_of_mem _ hx)
          rcases List.mem_cons.mp this with h | h
          · subst h; exact absurd (h1.1 _ hx) (by intro hh; exact hasym _ _ hh hh)
          · exact h
        · intro hx
          have := (hm x).mpr (List.mem_cons_of_mem _ hx)
          rcases List.mem_cons.mp this with h | h
          · subst h; exact absurd (h2.1 _ hx) (by intro hh; exact hasym _ _ hh hh)
          · exact h
      rw [this]

/-! Insertion sort. -/

theorem insertInt_perm (x : Int) (l : List Int) : (insertInt x l).Perm (x :: l) := by
  induction l with
  | nil => exact List.Perm.refl _
  | cons y ys ih =>
    unfold insertInt
    split
    · exact List.Perm.refl _
    · exact (List.Perm.cons y ih).trans (List.Perm.swap x y ys)

theorem sortInts_perm (l : List Int) : (sortInts l).Perm l := by
  induction l with
  | nil => exact List.Perm.refl _
  | cons x xs ih =>
    unfold sortInts at *
    simp only [List.foldr_cons]
    exact (insertInt_perm x _).trans (List.Perm.cons x ih)

theorem insertInt_sorted (x : Int) (l : List Int) (h : l.Pairwise (· ≤ ·)) : (insertInt x l).Pairwise (· ≤ ·) := by
  induction l with
  | nil => simp [insertInt]
  | cons y ys ih =>
    rw [List.pairwise_cons] at h
    unfold insertInt
    split
    · rename_i hxy
      rw [List.pairwise_cons]
      refine ⟨?_, List.pairwise_cons.mpr h⟩
      intro b hb
      rcases List.mem_cons.mp hb with h' | h'
      · omega
      · exact Int.le_trans hxy (h.1 b h')
    · rename_i hxy
      rw [List.pairwise_cons]
      refine ⟨?_, ih h.2⟩
      intro b hb
      have := (insertInt_perm x ys).mem_iff.mp hb
      rcases List.mem_cons.mp this with h' | h'
      · omega
      · exact h.1 b h'

theorem sortInts_sorted (l : List Int) : (sortInts l).Pairwise (· ≤ ·) := by
  induction l with
  | nil => simp [sortInts]
  | cons x xs ih =>
    unfold sortInts at *
    simp only [List.foldr_cons]
    exact insertInt_sorted x _ ih

theorem lt_of_sorted_nodup {l : List Int} (hs : l.Pairwise (· ≤ ·)) (hn : l.Nodup) : l.Pairwise (· < ·) := by
  induction l with
  | nil => exact List.Pairwise.nil
  | cons a rest ih =>
    rw [List.pairwise_cons] at hs
    rw [List.nodup_cons] at hn
    refine List.pairwise_cons.mpr ⟨fun b hb => ?_, ih hs.2 hn.2⟩
    have h1 := hs.1 b hb
    have h2 : a ≠ b := fun h => hn.1 (h ▸ hb)
    omega


/-! Every initialized tick. -/

def slotsOf (sp : Nat) (a : Int) : List Int := (List.range TICK_ARRAY_SIZE).map (fun (k : Nat) => a + (k : Int) * (sp : Int))

def flat : List (List Int) → List Int
  | [] => []
  | l :: ls => l ++ flat ls

theorem foldl_flat (ls : List (List Int)) (a : List Int) : ls.foldl (· ++ ·) a = a ++ flat ls := by
  induction ls generalizing a with
  | nil => simp [flat]
  | cons l ls ih => simp only [List.foldl_cons]; rw [ih]; simp [flat, List.append_assoc]

theorem mem_flat (ls : List (List Int)) (x : Int) : x ∈ flat ls ↔ ∃ l ∈ ls, x ∈ l := by
  induction ls with
  | nil => simp [flat]
  | cons l ls ih =>
    simp only [flat, List.mem_append, ih, List.mem_cons]
    constructor
    · rintro (h | ⟨l', h1, h2⟩)
      · exact ⟨l, Or.inl rfl, h⟩
      · exact ⟨l', Or.inr h1, h2⟩
    · rintro ⟨l', h1 | h1, h2⟩
      · subst h1; exact Or.inl h2
      · exact Or.inr ⟨l', h1, h2⟩

theorem mem_slots {sp : Nat} {a t : Int} : t ∈ slotsOf sp a ↔ ∃ k : Nat, k < 88 ∧ t = a + (k : Int) * (sp : Int) := by
  unfold slotsOf
  simp only [List.mem_map, List.mem_range]
  constructor
  · rintro ⟨k, hk, e⟩; exact ⟨k, hk, e.symm⟩
  · rintro ⟨k, hk, e⟩; exact ⟨k, hk, e.symm⟩

theorem nodup_slots {sp : Nat} (hs : IsTier sp) (a : Int) : (slotsOf sp a).Nodup := by
  unfold slotsOf
  have hsp := tier_pos hs
  exact List.Pairwise.map _ (fun x y hxy hf => by
    apply hxy
    have h1 : (x : Int) * sp ≤ (y : Int) * sp := by omega
    have h2 : (y : Int) * sp ≤ (x : Int) * sp := by omega
    have := (slot_le hsp).mp h1
    have := (slot_le hsp).mp h2
    omega) List.nodup_range

theorem disjoint_slots {sp : Nat} (hs : IsTier sp) {a b t : Int} (ha : a % spanOf sp = 0) (hb : b % spanOf sp = 0) (hab : a ≠ b)
    (h1 : t ∈ slotsOf sp a) (h2 : t ∈ slotsOf sp b) : False := by
  obtain ⟨k, hk, ek⟩ := mem_slots.mp h1
  obtain ⟨j, hj, ej⟩ := mem_slots.mp h2
  have hsp := tier_pos hs
  have hk88 : (k : Int) * sp < spanOf sp := by
    rw [span_eq]; exact Int.mul_lt_mul_of_pos_right (by omega : (k : Int) < 88) (by omega)
  have hj88 : (j : Int) * sp < spanOf sp := by
    rw [span_eq]; exact Int.mul_lt_mul_of_pos_right (by omega : (j : Int) < 88) (by omega)
  have hk0 : 0 ≤ (k : Int) * sp := Int.mul_nonneg (Int.natCast_nonneg k) (by omega)
  have hj0 : 0 ≤ (j : Int) * sp := Int.mul_nonneg (Int.natCast_nonneg j) (by omega)
  rcases Int.lt_or_gt_of_ne hab with h | h
  · have := lt_mod hs ha hb h
    omega
  · have := lt_mod hs hb ha h
    omega

theorem nodup_flat_slots {sp : Nat} (hs : IsTier sp) : ∀ (as : List Int), as.Nodup → (∀ a ∈ as, a % spanOf sp = 0) →
    (flat (as.map (slotsOf sp))).Nodup := by
  intro as
  induction as with
  | nil => intro _ _; simp [flat]
  | cons a rest ih =>
    intro hn hm
    rw [List.nodup_cons] at hn
    simp only [List.map_cons, flat]
    rw [List.nodup_append]
    refine ⟨nodup_slots hs a, ih hn.2 (fun b hb => hm b (List.mem_cons_of_mem _ hb)), ?_⟩
    intro x hx y hy hxy
    subst hxy
    obtain ⟨l, hl, hyl⟩ := (mem_flat _ _).mp hy
    obtain ⟨b, hb, hlb⟩ := List.mem_map.mp hl
    subst hlb
    exact disjoint_slots hs (hm a List.mem_cons_self) (hm b (List.mem_cons_of_mem _ hb)) (fun h => hn.1 (h ▸ hb)) hx hyl

theorem allInit_eq (s : State) : allInitTicks s =
    sortInts ((flat (s.arrays.map (slotsOf s.pool.spacing))).filter (fun t => (s.ticks t).gross != 0)) := by
  unfold allInitTicks
  dsimp only
  rw [foldl_flat]
  simp only [List.nil_append]
  rfl

theorem mem_allInit {s : State} (hI : Inv s) (t : Int) : t ∈ allInitTicks s ↔ 0 < (s.ticks t).gross := by
  rw [allInit_eq, (sortInts_perm _).mem_iff, List.mem_filter, mem_flat]
  constructor
  · rintro ⟨_, h⟩
    exact Nat.pos_of_ne_zero (by simpa using h)
  · intro hg
    refine ⟨?_, by simpa using Nat.pos_iff_ne_zero.mp hg⟩
    obtain ⟨a1, a2, a3, a4⟩ := gross_pos_facts hI hg
    obtain ⟨b1, b2⟩ := arr_bounds hI.tier (Int.le_of_lt a2) (Int.le_of_lt a3)
    have hm := arr_mod hI.tier (Int.le_of_lt a2) (Int.le_of_lt a3)
    obtain ⟨k, hk, hkt⟩ := slot_of hI.tier hm a1 b1 b2
    refine ⟨slotsOf s.pool.spacing (tickArrayStartIndex t s.pool.spacing), List.mem_map.mpr ⟨_, a4, rfl⟩, ?_⟩
    exact mem_slots.mpr ⟨k, hk, hkt⟩

theorem allInit_nodup {s : State} (hI : Inv s) : (allInitTicks s).Nodup := by
  rw [allInit_eq]
  rw [(sortInts_perm _).nodup_iff]
  exact (nodup_flat_slots hI.tier _ hI.arrs.1 hI.arrs.2).filter _

theorem allInit_sorted {s : State} (hI : Inv s) : (allInitTicks s).Pairwise (· < ·) := by
  have h1 := allInit_nodup hI
  have h2 : (allInitTicks s).Pairwise (· ≤ ·) := by rw [allInit_eq]; exact sortInts_sorted _
  exact lt_of_sorted_nodup h2 h1

/-- The ticks a swap crosses are exactly the initialized ticks between its start and end tick, in walking order. -/
theorem crossed_eq {s : State} (hI : Inv s) {z : Bool} {a b : Int} {c : List Int}
    (hz : z = true → c.Pairwise (fun x y => y < x) ∧ ∀ t, t ∈ c ↔ 0 < (s.ticks t).gross ∧ b < t ∧ t ≤ a)
    (hu : z = false → c.Pairwise (fun x y => x < y) ∧ ∀ t, t ∈ c ↔ 0 < (s.ticks t).gross ∧ a < t ∧ t ≤ b) :
    c = initializedBetween s z a b := by
  unfold initializedBetween
  cases z
  · obtain ⟨hp, hm⟩ := hu rfl
    simp only [Bool.false_eq_true, ite_false]
    apply list_eq_of_ordered (R := fun x y => x < y) (fun x y h h' => by omega) _ _ hp
    · exact List.Pairwise.filter _ (allInit_sorted hI)
    · intro t
      rw [hm t, List.mem_filter, mem_allInit hI]
      simp
  · obtain ⟨hp, hm⟩ := hz rfl
    simp only [ite_true]
    apply list_eq_of_ordered (R := fun x y => y < x) (fun x y h h' => by omega) _ _ hp
    · rw [List.pairwise_reverse]
      exact (List.Pairwise.filter _ (allInit_sorted hI))
    · intro t
      rw [hm t, List.mem_reverse, List.mem_filter, mem_allInit hI]
      simp

end RomeDexClmmState.Proof
