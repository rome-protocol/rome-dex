-- The proofs about the state machine, part twenty-nine: the tail of an iteration of the swap loop (the crossing of the tick, the new tick of the price) never fails, an iteration that does not cross a tick ends the loop,
-- and so a swap given every array its walk reads is never refused: the loop returns, or the walk reports a missing array.
import RomeDexClmmState.ProofSwBud

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem TT_ok {α : Type} (a : α) : TT (Except.ok a : M α) := ⟨a, rfl⟩

theorem sw_tickSlot_TT {sp : Nat} (hs : IsTier sp) {start t : Int} (hst : start % spanOf sp = 0) (h1 : start ≤ t) (h2 : t < start + spanOf sp)
    (hm : t % (sp : Int) = 0) : TT (tickSlot start sp t) := by
  have hsp := tier_pos hs
  obtain ⟨k, hk, hc, _⟩ := slot_index hs hst h1 h2 hm
  have hT : TICK_ARRAY_SIZE = 88 := rfl
  have e : t - start = (k : Int) * (sp : Int) := by omega
  have hd : Int.ediv ((k : Int) * (sp : Int)) (sp : Int) = (k : Int) := by
    rw [ediv_eq, Int.mul_ediv_cancel _ (by omega : (sp : Int) ≠ 0)]
  unfold tickSlot
  dsimp only
  rw [e, if_neg (by rw [Int.mul_emod_left]; simp), hd, if_neg (by omega)]
  exact ⟨_, rfl⟩

theorem sw_readTick_TT {sp : Nat} (hs : IsTier sp) {ticks : Int → Tick} {start t : Int} (hst : start % spanOf sp = 0) (h1 : start ≤ t)
    (h2 : t < start + spanOf sp) (hm : t % (sp : Int) = 0) : TT (readTick sp ticks start t) := by
  unfold readTick
  exact TT_bind (sw_tickSlot_TT hs hst h1 h2 hm) (fun _ _ => TT_pure _)

theorem sw_writeTick_TT {sp : Nat} (hs : IsTier sp) {ticks : Int → Tick} {start t : Int} {v : Tick} (hst : start % spanOf sp = 0) (h1 : start ≤ t)
    (h2 : t < start + spanOf sp) (hm : t % (sp : Int) = 0) : TT (writeTick sp ticks start t v) := by
  unfold writeTick
  exact TT_bind (sw_tickSlot_TT hs hst h1 h2 hm) (fun _ _ => TT_pure _)

theorem sw_addLiq_TT {l : Nat} {d : Int} (hl : l ≤ U128_MAX) (h0 : 0 ≤ (l : Int) + d) (h1 : (l : Int) + d ≤ (U128_MAX : Int)) : TT (addLiqE l d) := by
  unfold addLiqE
  exact TT_orErr (a := ((l : Int) + d).toNat) (by rw [RomeDexClmm.Proof.add_liquidity_delta_eq hl, if_pos (And.intro h0 h1)])

theorem sw_tickAtSqrt_TT {p : Nat} (h1 : MIN_SQRT_PRICE ≤ p) (h2 : p ≤ MAX_SQRT_PRICE) : TT (tickAtSqrtE p) := by
  obtain ⟨t, ht⟩ := RomeDexClmm.Proof.tick_at_sqrt_price_total h1 h2
  unfold tickAtSqrtE
  rw [if_neg (Decidable.not_not.mpr (And.intro h1 h2))]
  exact TT_orErr ht

theorem sw_Lsum_le (ps : List Position) (x : Int) : Lsum ps x ≤ sumN ps (fun r => r.liq) := by
  induction ps with
  | nil => rw [Lsum_nil, sumN_nil]; exact Nat.le_refl _
  | cons q rest ih =>
    rw [Lsum_cons, sumN_cons]
    have : lq x q ≤ q.liq := by
      unfold lq
      split <;> omega
    omega

/-- Crossing a tick downward: the liquidity after it fits, and the net is not the one `i128` the negation refuses. -/
theorem sw_cross_z {s : State} (hI : Inv s) (hcap : s.pool.posLiq < 2 ^ 127) {lim amt : Nat} {st st1 : SwapSt} (hli : LI s true lim amt st)
    (hst1l : st1.liq = st.liq) (hst1t : st1.ticks = st.ticks) {nt : Int} (hnn : nt ≤ st.tick)
    (hnear : ∀ t, 0 < (s.ticks t).gross → t ≤ st.tick → t ≤ nt) :
    0 ≤ (st1.liq : Int) + (-(st1.ticks nt).net) ∧ (st1.liq : Int) + (-(st1.ticks nt).net) ≤ (U128_MAX : Int) ∧ (st1.ticks nt).net ≠ I128_MIN := by
  have hnoI1 : ∀ t, 0 < (s.ticks t).gross → ¬ (nt < t ∧ t ≤ st.tick) := by
    intro t ht hh
    have := hnear t ht hh.2
    omega
  have hL1 : Lsum s.positions st.tick = Lsum s.positions nt := Lsum_eq hI hnn hnoI1
  have hsh := Lsum_shift hI nt
  have hnet : (st1.ticks nt).net = (s.ticks nt).net := by rw [hst1t]; exact (hli.ticks nt).2
  have e1 : (st1.liq : Int) = Lsum s.positions nt := by rw [hst1l, hli.liq.1, hL1]
  have hP := hI.posLiq.1
  have hb1 := sw_Lsum_le s.positions (nt - 1)
  have hb2 := sw_Lsum_le s.positions nt
  have hU : U128_MAX = 2 ^ 128 - 1 := rfl
  have hM : I128_MIN = -(2 ^ 127) := rfl
  rw [hP] at hcap
  refine ⟨by omega, by omega, ?_⟩
  intro hh
  omega

/-- Crossing a tick upward. -/
theorem sw_cross_up {s : State} (hI : Inv s) (hcap : s.pool.posLiq < 2 ^ 127) {lim amt : Nat} {st st1 : SwapSt} (hli : LI s false lim amt st)
    (hst1l : st1.liq = st.liq) (hst1t : st1.ticks = st.ticks) {nt : Int} (hnn : st.tick < nt)
    (hnear : ∀ t, 0 < (s.ticks t).gross → st.tick < t → nt ≤ t) :
    0 ≤ (st1.liq : Int) + (st1.ticks nt).net ∧ (st1.liq : Int) + (st1.ticks nt).net ≤ (U128_MAX : Int) := by
  have hnoI : ∀ t, 0 < (s.ticks t).gross → ¬ (st.tick < t ∧ t ≤ nt - 1) := by
    intro t ht hh
    have := hnear t ht hh.1
    omega
  have hL1 : Lsum s.positions (nt - 1) = Lsum s.positions st.tick := Lsum_eq hI (by omega) hnoI
  have hsh := Lsum_shift hI nt
  have hnet : (st1.ticks nt).net = (s.ticks nt).net := by rw [hst1t]; exact (hli.ticks nt).2
  have e1 : (st1.liq : Int) = Lsum s.positions (nt - 1) := by rw [hst1l, hli.liq.1, hL1]
  have hP := hI.posLiq.1
  have hb2 := sw_Lsum_le s.positions nt
  have hU : U128_MAX = 2 ^ 128 - 1 := rfl
  rw [hP] at hcap
  refine ⟨by omega, by omega⟩

/-- The tail of an iteration returns. -/
theorem sw_SRpre_total {s : State} (hI : Inv s) {z : Bool} {lim amt : Nat} (hl : LimOk s z lim) (hcap : s.pool.posLiq < 2 ^ 127) {win : List Int}
    {st st1 : SwapSt} (hli : LI s z lim amt st)
    (hst1 : st1.ticks = st.ticks ∧ st1.tick = st.tick ∧ st1.liq = st.liq ∧ st1.crossed = st.crossed ∧ st1.crossings = st.crossings)
    {nt : Int} {ini : Bool} {tg : Nat} (hns : NextSpec s.pool s.ticks win z lim st.tick nt ini)
    (hrng : if z = true then (max tg lim ≤ st1.sqrtP ∧ st1.sqrtP ≤ st.sqrtP) else (st1.sqrtP ≤ min tg lim ∧ st.sqrtP ≤ st1.sqrtP)) :
    TT (SRpre s.pool z (arrayFor win nt s.pool.spacing) nt ini tg st.sqrtP st1) := by
  obtain ⟨hst1t, _, hst1l, _, _⟩ := hst1
  have hs := hI.tier
  have hband := hli.band
  have hl1 : MIN_SQRT_PRICE ≤ st1.sqrtP ∧ st1.sqrtP ≤ MAX_SQRT_PRICE := by
    cases z
    · simp only [Bool.false_eq_true, if_false] at hrng
      have := (hl.2 rfl).2
      omega
    · simp only [if_true] at hrng
      have := (hl.1 rfl).1
      omega
  have hliq128 : st1.liq ≤ U128_MAX := by rw [hst1l]; exact hli.liq.2
  unfold SRpre
  by_cases hT : st1.sqrtP = tg
  · rw [if_pos hT]
    cases ini
    · simp only [ite_false_eq]
      exact TT_bind (TT_pure _) (fun _ _ => TT_pure _)
    · simp only [ite_true_eq]
      obtain ⟨hg, hwk1, hwk2, hwin, hnear⟩ := hns.1 rfl
      obtain ⟨a1, a2, a3, a4⟩ := gross_pos_facts hI hg
      have hA1 := arr_mod hs (Int.le_of_lt a2) (Int.le_of_lt a3)
      obtain ⟨hA2, hA3⟩ := arr_bounds hs (Int.le_of_lt a2) (Int.le_of_lt a3)
      rw [arrayFor_of_mem hwin]
      refine TT_bind (TT_ok _) (fun start hstart => ?_)
      have hs0 : start = tickArrayStartIndex nt s.pool.spacing := (Except.ok.inj hstart).symm
      subst hs0
      refine TT_bind (sw_readTick_TT hs hA1 hA2 hA3 a1) (fun t ht => ?_)
      cases z
      · simp only [Bool.false_eq_true, ↓reduceIte, if_false, Tick.cross]
        refine TT_bind (sw_writeTick_TT hs hA1 hA2 hA3 a1) (fun ticks' _ => ?_)
        refine TT_bind (TT_pure _) (fun signed hsg => ?_)
        have hsg' : t.net = signed := pure_ok hsg
        have htv : t = st1.ticks nt := readTick_ok ht
        have hc := sw_cross_up hI hcap hli hst1l hst1t (nt := nt) (hwk2 rfl) (fun t ht h => ((hnear t ht).2 rfl h))
        refine TT_bind (sw_addLiq_TT hliq128 ?_ ?_) (fun liq' _ => TT_pure _)
        · rw [← hsg', htv]; exact hc.1
        · rw [← hsg', htv]; exact hc.2
      · simp only [↓reduceIte, if_true, Tick.cross]
        refine TT_bind (sw_writeTick_TT hs hA1 hA2 hA3 a1) (fun ticks' _ => ?_)
        have htv : t = st1.ticks nt := readTick_ok ht
        have hc := sw_cross_z hI hcap hli hst1l hst1t (nt := nt) (hwk1 rfl) (fun t ht h => ((hnear t ht).1 rfl h))
        have hnet : t.net ≠ I128_MIN := by rw [htv]; exact hc.2.2
        refine TT_bind (by rw [if_neg hnet]; exact TT_pure _) (fun signed hsg => ?_)
        have hsg' : -t.net = signed := by
          rw [if_neg hnet] at hsg
          exact pure_ok hsg
        refine TT_bind (sw_addLiq_TT hliq128 ?_ ?_) (fun liq' _ => TT_pure _)
        · rw [← hsg', htv]; exact hc.1
        · rw [← hsg', htv]; exact hc.2.1
  · rw [if_neg hT]
    by_cases hmv : st1.sqrtP ≠ st.sqrtP
    · rw [if_pos hmv]
      exact TT_bind (sw_tickAtSqrt_TT hl1.1 hl1.2) (fun _ _ => TT_pure _)
    · rw [if_neg hmv]
      exact TT_pure _

/-- What the tail does to the fields the termination argument reads, and when it crosses. -/
theorem sw_SRpre_shape {pool : Pool} {z : Bool} {arr : M Int} {nt : Int} {ini : Bool} {tg ss : Nat} {st1 st3 : SwapSt} {chk : Bool}
    (h : SRpre pool z arr nt ini tg ss st1 = Except.ok (st3, chk)) :
    st3.remaining = st1.remaining ∧ st3.sqrtP = st1.sqrtP ∧
      ((ini = true ∧ st1.sqrtP = tg → st3.crossings = st1.crossings + 1) ∧ (¬ (ini = true ∧ st1.sqrtP = tg) → st3.crossings = st1.crossings)) := by
  unfold SRpre at h
  by_cases hT : st1.sqrtP = tg
  · rw [if_pos hT] at h
    cases ini
    · simp only [ite_false_eq] at h
      obtain ⟨st2, hs2, h⟩ := bind_ok h
      have e2 := pure_ok hs2
      subst e2
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact ⟨rfl, rfl, fun hh => absurd hh.1 (by decide), fun _ => rfl⟩
    · simp only [ite_true_eq] at h
      obtain ⟨start, hs1, h⟩ := bind_ok h
      obtain ⟨t, hs2, h⟩ := bind_ok h
      try dsimp only at h
      simp only [Tick.cross] at h
      obtain ⟨ticks', hs3, h⟩ := bind_ok h
      split at h
      all_goals
        obtain ⟨signed, hs4, h⟩ := bind_ok h
        obtain ⟨liq', hs5, h⟩ := bind_ok h
        obtain ⟨st2, hs6, h⟩ := bind_ok h
        have e6 := pure_ok hs6
        subst e6
        have e := pure_ok h
        simp only [Prod.mk.injEq] at e
        obtain ⟨e1, e2⟩ := e
        subst e1
        exact ⟨rfl, rfl, ⟨fun _ => rfl, fun hh => absurd ⟨rfl, hT⟩ hh⟩⟩
  · rw [if_neg hT] at h
    by_cases hmv : st1.sqrtP ≠ ss
    · rw [if_pos hmv] at h
      obtain ⟨tk, hs1, h⟩ := bind_ok h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact ⟨rfl, rfl, ⟨fun hh => absurd hh.2 hT, fun _ => rfl⟩⟩
    · rw [if_neg hmv] at h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact ⟨rfl, rfl, ⟨fun hh => absurd hh.2 hT, fun _ => rfl⟩⟩

/-- A step that did not reach the price it was sent toward spent the whole amount left. -/
theorem sw_stComp_rem {pool : Pool} {st st1 : SwapSt} {cl : Nat} (hc : st.sqrtP ≤ U128_MAX) (ht : cl ≤ U128_MAX) (hl : st.liq ≤ U128_MAX)
    (hr : st.remaining ≤ U128_MAX) (h : stComp pool st cl = Except.ok st1) : st1.sqrtP = cl ∨ st1.remaining = 0 := by
  unfold stComp at h
  by_cases hl0 : st.liq = 0
  · rw [if_pos hl0] at h
    have e3 := pure_ok h
    subst e3
    exact Or.inl rfl
  · rw [if_neg hl0] at h
    obtain ⟨stp, h3, h⟩ := bind_ok h
    have hstp := orErr_ok h3
    obtain ⟨used, h4, h⟩ := bind_ok h
    have hused := cadd_some (orErr_ok h4)
    obtain ⟨rem, h5, h⟩ := bind_ok h
    obtain ⟨hrem1, hrem2⟩ := csub_some (orErr_ok h5)
    obtain ⟨tin, h6, h⟩ := bind_ok h
    obtain ⟨tout, h7, h⟩ := bind_ok h
    obtain ⟨tfee, h8, h⟩ := bind_ok h
    by_cases hf : stp.fee_amount > 0
    · rw [if_pos hf] at h
      obtain ⟨dg, h9, h⟩ := bind_ok h
      have e := pure_ok h
      subst e
      by_cases hne : stp.sqrt_price_next = cl
      · exact Or.inl hne
      · right
        have := RomeDexClmm.Proof.swap_step_spends_all_unless_target hc ht hl hr hstp hne
        show rem = 0
        omega
    · rw [if_neg hf] at h
      have e := pure_ok h
      subst e
      by_cases hne : stp.sqrt_price_next = cl
      · exact Or.inl hne
      · right
        have := RomeDexClmm.Proof.swap_step_spends_all_unless_target hc ht hl hr hstp hne
        show rem = 0
        omega

/-- After an iteration that returned and did not end the loop: a tick was crossed, or the amount is spent, or the price is at the limit. -/
theorem sw_iter_term {s : State} {z : Bool} {lim amt : Nat} {win : List Int} (hl : LimOk s z lim) (hamt : amt ≤ U128_MAX) {st st1 st3 : SwapSt} {chk : Bool}
    (hli : LI s z lim amt st)
    (hst1 : st1.ticks = st.ticks ∧ st1.tick = st.tick ∧ st1.liq = st.liq ∧ st1.crossed = st.crossed ∧ st1.crossings = st.crossings)
    {nt : Int} {ini : Bool} {tg : Nat} (hns : NextSpec s.pool s.ticks win z lim st.tick nt ini) (htg' : sqrtAt nt = tg)
    (hrng : if z = true then (max tg lim ≤ st1.sqrtP ∧ st1.sqrtP ≤ st.sqrtP) else (st1.sqrtP ≤ min tg lim ∧ st.sqrtP ≤ st1.sqrtP))
    (hst : stComp s.pool st (clampTo z tg lim) = Except.ok st1)
    (hr : SRpre s.pool z (arrayFor win nt s.pool.spacing) nt ini tg st.sqrtP st1 = Except.ok (st3, chk)) :
    st3.crossings = st.crossings + 1 ∨ st3.remaining = 0 ∨ st3.sqrtP = lim := by
  obtain ⟨_, _, _, _, hcr1⟩ := hst1
  obtain ⟨hrem, hsq, hx1, hx2⟩ := sw_SRpre_shape hr
  by_cases hX : ini = true ∧ st1.sqrtP = tg
  · left
    rw [hx1 hX, hcr1]
  · have hnc := hx2 hX
    have hband := hli.band
    have hu : st.sqrtP ≤ U128_MAX := by have := sqrt_u128; omega
    have hr' : st.remaining ≤ U128_MAX := by have := hli.amt; omega
    have hclU : clampTo z tg lim ≤ U128_MAX := by
      have := sqrt_u128
      cases z
      · simp only [Bool.false_eq_true, if_false] at hrng
        have := (hl.2 rfl).2
        unfold clampTo
        simp only [Bool.false_eq_true, if_false]
        omega
      · simp only [if_true] at hrng
        unfold clampTo
        simp only [if_true]
        omega
    rcases sw_stComp_rem hu hclU hli.liq.2 hr' hst with hq | hq0
    · right
      right
      rw [hsq]
      cases z
      · simp only [Bool.false_eq_true, if_false] at hrng
        have hq' : st1.sqrtP = min tg lim := hq
        have hl2 := (hl.2 rfl).2
        by_cases hlt : lim ≤ tg
        · omega
        · have h1 : st1.sqrtP = tg := by omega
          have hini : ini = false := by
            cases hi : ini
            · rfl
            · exact absurd ⟨hi, h1⟩ hX
          obtain ⟨hnt, _⟩ := hns.2 hini
          rw [edge_false] at hnt
          rw [hnt, sqrtAt_max] at htg'
          omega
      · simp only [if_true] at hrng
        have hq' : st1.sqrtP = max tg lim := hq
        have hl1 := (hl.1 rfl).1
        by_cases hlt : tg ≤ lim
        · omega
        · have h1 : st1.sqrtP = tg := by omega
          have hini : ini = false := by
            cases hi : ini
            · rfl
            · exact absurd ⟨hi, h1⟩ hX
          obtain ⟨hnt, _⟩ := hns.2 hini
          rw [edge_true] at hnt
          rw [hnt, sqrtAt_min] at htg'
          omega
    · right
      left
      rw [hrem]
      exact hq0

end RomeDexClmmState.Proof
