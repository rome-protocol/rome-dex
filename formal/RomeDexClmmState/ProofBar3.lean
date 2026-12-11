-- The proofs about the state machine, part twenty-nine: an array that `needed` names meets the conditions of the barrier proof (its bit is set, it is within the limit, the walk starts at or before it), and
-- `needed` is in the order of the walk. From these, the engine over two lists that agree before such an array and of which the first lacks it is the same computation unless the first is refused with
-- `InvalidTickArraySequence` (`engine_bar_needed`); and two lists that agree on the arrays `needed` names give the same engine result (`engine_agree`).
import RomeDexClmmState.ProofBar2
import RomeDexClmmState.ProofIgnore

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem walkArrays_eq (s : State) (z : Bool) :
    walkArrays s z =
      (if arrayInitialized s.pool (tickArrayStartIndex (firstCandidate s z) s.pool.spacing) = true then [tickArrayStartIndex (firstCandidate s z) s.pool.spacing] else []) ++
      (if z = true then ((bitStarts s.pool).filter (fun a => decide (a < tickArrayStartIndex (firstCandidate s z) s.pool.spacing))).reverse
       else (bitStarts s.pool).filter (fun a => decide (tickArrayStartIndex (firstCandidate s z) s.pool.spacing < a))) := rfl

theorem init_of_mem_bitStarts {p : Pool} (hs : IsTier p.spacing) {y : Int} (h : y ∈ bitStarts p) : arrayInitialized p y = true := by
  unfold bitStarts at h
  obtain ⟨i, hi, hy⟩ := List.mem_map.mp h
  obtain ⟨hr, htb⟩ := List.mem_filter.mp hi
  have hlt := List.mem_range.mp hr
  have hy' : firstArrayStart p + (i : Int) * spanOf p.spacing = y := hy
  rw [← hy']
  unfold arrayInitialized
  rw [arrayBit_of_index hs hlt]
  exact htb

theorem bitStarts_sorted {p : Pool} (hs : IsTier p.spacing) : (bitStarts p).Pairwise (· < ·) := by
  have hspan := span_pos hs
  unfold bitStarts
  rw [List.pairwise_map]
  have h1 : ((List.range (bitmapBits p)).filter (fun i => p.bitmap.testBit i)).Pairwise (· < ·) :=
    List.Pairwise.filter _ List.pairwise_lt_range
  refine List.Pairwise.imp ?_ h1
  intro i j hij
  have := Int.mul_lt_mul_of_pos_right (show (i : Int) < (j : Int) by omega) hspan
  show firstArrayStart p + (i : Int) * spanOf p.spacing < firstArrayStart p + (j : Int) * spanOf p.spacing
  omega

theorem sbef_asym (z : Bool) {a b : Int} (h : SBef z a b) : ¬ SBef z b a := by
  cases z
  · rw [sbef_false] at h ⊢
    omega
  · rw [sbef_true] at h ⊢
    omega

theorem mem_walk_inv {s : State} (hI : Inv s) {z : Bool} {y : Int} (h : y ∈ walkArrays s z) :
    arrayInitialized s.pool y = true ∧
    (y = tickArrayStartIndex (firstCandidate s z) s.pool.spacing ∨ SBef z (tickArrayStartIndex (firstCandidate s z) s.pool.spacing) y) := by
  have hs := hI.tier
  rw [walkArrays_eq] at h
  rcases List.mem_append.mp h with h1 | h2
  · by_cases hc : arrayInitialized s.pool (tickArrayStartIndex (firstCandidate s z) s.pool.spacing) = true
    · rw [if_pos hc] at h1
      have hy : y = tickArrayStartIndex (firstCandidate s z) s.pool.spacing := List.mem_singleton.mp h1
      rw [hy]
      exact ⟨hc, Or.inl rfl⟩
    · rw [if_neg hc] at h1
      exact absurd h1 (by simp)
  · cases z
    · simp only [ite_false_eq] at h2
      obtain ⟨hm, hp⟩ := List.mem_filter.mp h2
      refine ⟨init_of_mem_bitStarts hs hm, Or.inr ((sbef_false _ _).mpr ?_)⟩
      simpa using hp
    · simp only [ite_true_eq] at h2
      obtain ⟨hm, hp⟩ := List.mem_filter.mp (List.mem_reverse.mp h2)
      refine ⟨init_of_mem_bitStarts hs hm, Or.inr ((sbef_true _ _).mpr ?_)⟩
      simpa using hp

theorem walk_sorted {s : State} (hI : Inv s) (z : Bool) : (walkArrays s z).Pairwise (SBef z) := by
  have hbs := bitStarts_sorted hI.tier
  rw [walkArrays_eq]
  refine List.pairwise_append.mpr ⟨?_, ?_, ?_⟩
  · by_cases hc : arrayInitialized s.pool (tickArrayStartIndex (firstCandidate s z) s.pool.spacing) = true
    · rw [if_pos hc]
      exact List.pairwise_singleton _ _
    · rw [if_neg hc]
      exact List.Pairwise.nil
  · cases z
    · simp only [ite_false_eq]
      exact List.Pairwise.imp (fun {a b} h => (sbef_false a b).mpr h) (List.Pairwise.filter _ hbs)
    · refine List.pairwise_reverse.mpr ?_
      exact List.Pairwise.imp (fun {a b} h => (sbef_true b a).mpr h) (List.Pairwise.filter _ hbs)
  · intro x hx y hy
    by_cases hc : arrayInitialized s.pool (tickArrayStartIndex (firstCandidate s z) s.pool.spacing) = true
    · rw [if_pos hc] at hx
      have hxe : x = tickArrayStartIndex (firstCandidate s z) s.pool.spacing := List.mem_singleton.mp hx
      rw [hxe]
      cases z
      · simp only [ite_false_eq] at hy
        obtain ⟨_, hp⟩ := List.mem_filter.mp hy
        exact (sbef_false _ _).mpr (by simpa using hp)
      · simp only [ite_true_eq] at hy
        obtain ⟨_, hp⟩ := List.mem_filter.mp (List.mem_reverse.mp hy)
        exact (sbef_true _ _).mpr (by simpa using hp)
    · rw [if_neg hc] at hx
      exact absurd hx (by simp)

theorem needed_sublist (s : State) (z : Bool) (lim : Nat) : (needed s z lim).Sublist (walkArrays s z) := by
  rw [needed_eq]
  by_cases hl : (withinOf s z lim).length < MAX_CROSSINGS_PER_SWAP
  · rw [if_pos hl]
    exact List.filter_sublist
  · rw [if_neg hl]
    exact List.Sublist.trans List.filter_sublist List.filter_sublist

theorem needed_sorted {s : State} (hI : Inv s) (z : Bool) (lim : Nat) : (needed s z lim).Pairwise (SBef z) :=
  List.Pairwise.sublist (needed_sublist s z lim) (walk_sorted hI z)

theorem mem_ws_of_needed {s : State} {z : Bool} {lim : Nat} {b : Int} (hbN : b ∈ needed s z lim) : b ∈ wsOf s z lim := by
  rw [needed_eq] at hbN
  by_cases hl : (withinOf s z lim).length < MAX_CROSSINGS_PER_SWAP
  · rw [if_pos hl] at hbN
    exact hbN
  · rw [if_neg hl] at hbN
    exact (List.mem_filter.mp hbN).1

theorem hcand_fc (s : State) (z : Bool) : candAt z s.pool.spacing s.pool.cur = firstCandidate s z := by
  cases z
  · exact (fc_false s).symm
  · exact (fc_true s).symm

theorem notBey_of_within {z : Bool} {lim : Nat} {c : Int} (h : withinLimit z lim c = true) : ¬ BeyC z lim c := by
  cases z
  · rw [withinLimit_false_iff] at h
    rw [BeyC_false]
    omega
  · rw [withinLimit_true_iff] at h
    rw [BeyC_true]
    omega

/-- An array that `needed` names: its bit is set, the walk from the pool's tick starts at or before it, and the candidate facing it is within the limit. -/
theorem needed_facts {s : State} (hI : Inv s) {z : Bool} {lim : Nat} {b : Int} (hbN : b ∈ needed s z lim) :
    arrayInitialized s.pool b = true ∧ b % spanOf s.pool.spacing = 0 ∧ b ≤ MAX_TICK ∧ ¬ BeyC z lim (facing z b s.pool.spacing) ∧
    PosBar z lim s.pool.spacing b s.pool.cur := by
  have hs := hI.tier
  have hws := mem_ws_of_needed hbN
  obtain ⟨hbw0, hwithin⟩ := List.mem_filter.mp hws
  obtain ⟨hB, hcase⟩ := mem_walk_inv hI hbw0
  have hbm : b % spanOf s.pool.spacing = 0 := by
    obtain ⟨j, hj, _⟩ := arrayInit_bit hB
    exact arrayBit_mod hs hj
  have hmax : b ≤ MAX_TICK := by
    obtain ⟨t, hat, hg⟩ := (hI.bitmap b).mp hB
    obtain ⟨_, a2, a3, _⟩ := gross_pos_facts hI hg
    have hh := arr_bounds hs (Int.le_of_lt a2) (Int.le_of_lt a3)
    rw [hat] at hh
    omega
  obtain ⟨c1, c2, c3, c4, c5, c6⟩ := hI.price
  have hcur1 : MIN_TICK - 1 ≤ s.pool.cur := by omega
  obtain ⟨f1, f2, f3, f4⟩ := cand_facts hs z hcur1 c2
  rw [hcand_fc] at f1 f2 f3 f4
  refine ⟨hB, hbm, hmax, ?_, ?_⟩
  · rcases hcase with hb0 | hbf
    · have hnear : nearTick s z b = firstCandidate s z := by
        unfold nearTick
        dsimp only
        rw [if_pos hb0]
      have hnb : ¬ BeyC z lim (firstCandidate s z) := notBey_of_within (by rw [← hnear]; exact hwithin)
      intro hbey
      apply hnb
      refine bey_far ?_ hbey
      cases z
      · show facing false b s.pool.spacing ≤ firstCandidate s false
        rw [facing_false]
        omega
      · show firstCandidate s true ≤ facing true b s.pool.spacing
        rw [facing_true]
        have := tick_up_to_array hs f1 f4 f3
        omega
    · have hne : ¬ b = tickArrayStartIndex (firstCandidate s z) s.pool.spacing := by
        intro he
        have := sbef_asym z hbf
        rw [he] at hbf
        cases z
        · have := (sbef_false _ _).mp hbf
          omega
        · have := (sbef_true _ _).mp hbf
          omega
      have hnear : nearTick s z b = facing z b s.pool.spacing := by
        unfold nearTick
        dsimp only
        rw [if_neg hne]
        cases z <;> rfl
      exact notBey_of_within (by rw [← hnear]; exact hwithin)
  · unfold PosBar
    rw [hcand_fc]
    rcases hcase with hb0 | hbf
    · have hnear : nearTick s z b = firstCandidate s z := by
        unfold nearTick
        dsimp only
        rw [if_pos hb0]
      have hnb : ¬ BeyC z lim (firstCandidate s z) := notBey_of_within (by rw [← hnear]; exact hwithin)
      rw [← hb0]
      refine ⟨?_, fun _ => hnb⟩
      cases z <;> exact Int.le_refl b
    · refine ⟨?_, fun h => ?_⟩
      · cases z
        · have := (sbef_false _ _).mp hbf
          show tickArrayStartIndex (firstCandidate s false) s.pool.spacing ≤ b
          omega
        · have := (sbef_true _ _).mp hbf
          show b ≤ tickArrayStartIndex (firstCandidate s true) s.pool.spacing
          omega
      · exfalso
        cases z
        · have := (sbef_false _ _).mp hbf
          omega
        · have := (sbef_true _ _).mp hbf
          omega

theorem engine_bar_needed {s : State} {z : Bool} {amt lim : Nat} {W W' : List Int} {b : Int} (hI : Inv s) (hamt : amt ≤ U128_MAX)
    (hbN : b ∈ needed s z lim) (hbW : b ∉ W) (hagr : ∀ a, SBef z a b → (a ∈ W ↔ a ∈ W')) :
    swapEngine s.pool s.ticks W z amt lim ≠ Except.error Err.InvalidTickArraySequence →
    swapEngine s.pool s.ticks W z amt lim = swapEngine s.pool s.ticks W' z amt lim := by
  obtain ⟨hb, hbm, hbr, hbw, hp0⟩ := needed_facts hI hbN
  exact engine_bar hI hamt hb hbm hbr hbW hagr hbw hp0

theorem engine_ni_cover {s : State} (hI : Inv s) {z : Bool} {amt lim : Nat} {W : List Int} (hamt : amt ≤ U128_MAX)
    (hcover : ∀ a ∈ needed s z lim, a ∈ W) :
    swapEngine s.pool s.ticks W z amt lim ≠ Except.error Err.InvalidTickArraySequence := by
  have heq := engine_cong (z := z) (lim := lim) (W := W ++ bitStarts s.pool) (W' := W) hI hamt
    (fun a ha => List.mem_append_left _ ha) (fun a _ hn => hcover a hn)
  have hni := engine_noiseq (z := z) (lim := lim) (W := W ++ bitStarts s.pool) hI hamt
    (fun a ha => List.mem_append_right _ (mem_bitStarts ha))
  intro h
  have h2 : swapEngine s.pool s.ticks (W ++ bitStarts s.pool) z amt lim = Except.error Err.InvalidTickArraySequence := by
    rw [heq]
    exact h
  exact hni _ h2 rfl

theorem engine_agree {s : State} (hI : Inv s) {z : Bool} {amt lim : Nat} {W W' : List Int} (hamt : amt ≤ U128_MAX)
    (hag : ∀ a ∈ needed s z lim, (a ∈ W ↔ a ∈ W')) :
    swapEngine s.pool s.ticks W z amt lim = swapEngine s.pool s.ticks W' z amt lim := by
  have e1 := engine_cong (z := z) (lim := lim) (W := W ++ W') (W' := W) hI hamt (fun a ha => List.mem_append_left _ ha)
    (fun a ha hn => by
      rcases List.mem_append.mp ha with h | h
      · exact h
      · exact (hag a hn).mpr h)
  have e2 := engine_cong (z := z) (lim := lim) (W := W ++ W') (W' := W') hI hamt (fun a ha => List.mem_append_right _ ha)
    (fun a ha hn => by
      rcases List.mem_append.mp ha with h | h
      · exact (hag a hn).mp h
      · exact h)
  exact e1.symm.trans e2

end RomeDexClmmState.Proof
