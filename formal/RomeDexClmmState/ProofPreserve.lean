-- The proofs about the state machine, part five: every call but a swap keeps the structure invariant.
import RomeDexClmmState.ProofHandlers

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- A summand that depends on a position's bounds and liquidity only. -/
def Loc (f : Position → Nat) : Prop := ∀ a b : Position, a.lo = b.lo → a.hi = b.hi → a.liq = b.liq → f a = f b
/-- A summand that is zero for a position without liquidity. -/
def Zer (f : Position → Nat) : Prop := ∀ r : Position, r.liq = 0 → f r = 0

theorem loc_gross (t : Int) : Loc (fun r => if r.lo = t ∨ r.hi = t then r.liq else 0) := fun a b h1 h2 h3 => by simp only [h1, h2, h3]
theorem loc_lo (t : Int) : Loc (fun r => if r.lo = t then r.liq else 0) := fun a b h1 h2 h3 => by simp only [h1, h2, h3]
theorem loc_hi (t : Int) : Loc (fun r => if r.hi = t then r.liq else 0) := fun a b h1 h2 h3 => by simp only [h1, h2, h3]
theorem loc_liq (c : Int) : Loc (fun r => if r.lo ≤ c ∧ c < r.hi then r.liq else 0) := fun a b h1 h2 h3 => by simp only [h1, h2, h3]
theorem loc_pos : Loc (fun r => r.liq) := fun a b _ _ h3 => h3
theorem zer_gross (t : Int) : Zer (fun r => if r.lo = t ∨ r.hi = t then r.liq else 0) := fun r hr => by simp [hr]
theorem zer_lo (t : Int) : Zer (fun r => if r.lo = t then r.liq else 0) := fun r hr => by simp [hr]
theorem zer_hi (t : Int) : Zer (fun r => if r.hi = t then r.liq else 0) := fun r hr => by simp [hr]
theorem zer_liq (c : Int) : Zer (fun r => if r.lo ≤ c ∧ c < r.hi then r.liq else 0) := fun r hr => by simp [hr]
theorem zer_pos : Zer (fun r => r.liq) := fun r hr => hr

/-- Another list of positions with the same sums, and the facts about each position, is as good as the first. -/
theorem InvP.of_sums {pool : Pool} {ticks : Int → Tick} {ps ps' : List Position} {arrays : List Int}
    (h : InvP pool ticks ps arrays) (hnd : ps'.Pairwise (fun a b => ¬ SameKey a b))
    (hpo : ∀ p ∈ ps', p.lo < p.hi ∧ MIN_TICK < p.lo ∧ p.hi < MAX_TICK ∧ p.lo % (pool.spacing : Int) = 0 ∧
      p.hi % (pool.spacing : Int) = 0 ∧ p.liq ≤ U128_MAX ∧
      (0 < p.liq → tickArrayStartIndex p.lo pool.spacing ∈ arrays ∧ tickArrayStartIndex p.hi pool.spacing ∈ arrays))
    (hs : ∀ f : Position → Nat, Loc f → Zer f → sumN ps' f = sumN ps f) : InvP pool ticks ps' arrays where
  tier := h.tier
  nodup := hnd
  posOk := hpo
  gross := fun t => by rw [hs _ (loc_gross t) (zer_gross t)]; exact h.gross t
  net := fun t => by rw [hs _ (loc_lo t) (zer_lo t), hs _ (loc_hi t) (zer_hi t)]; exact h.net t
  bitmap := h.bitmap
  liq := by rw [hs _ (loc_liq pool.cur) (zer_liq pool.cur)]; exact h.liq
  posLiq := by rw [hs _ loc_pos zer_pos]; exact h.posLiq
  price := h.price
  arrs := h.arrs

theorem arr_mod_ww {sp : Nat} (hs : IsTier sp) {t : Int} (h1 : MIN_TICK - 20000 ≤ t) (h2 : t ≤ MAX_TICK + 20000) :
    tickArrayStartIndex t sp % spanOf sp = 0 := by
  rcases hs with rfl | rfl | rfl <;>
    simp only [tickArrayStartIndex, spanOf_8, spanOf_64, spanOf_128, ediv_eq, MIN_TICK, MAX_TICK] at * <;> omega

theorem inv_initTickArray {s s' : State} (h : Inv s) {start : Int} (hd : doInitTickArray s start = Except.ok s') : Inv s' := by
  obtain ⟨e, hn, hal, hmax, hmin⟩ := doInitTickArray_ok hd
  subst e
  have hsp := h.tier
  have hm : start % spanOf s.pool.spacing = 0 := by
    have := arr_mod_ww hsp (t := start) (by have := (span_le_20000 hsp); omega) (by omega)
    rw [hal] at this
    exact this
  unfold Inv at *
  refine { h with posOk := ?_, arrs := ?_ }
  · intro p hp
    obtain ⟨a1, a2, a3, a4, a5, a6, a7⟩ := h.posOk p hp
    exact ⟨a1, a2, a3, a4, a5, a6, fun hl => ⟨List.mem_append_left _ (a7 hl).1, List.mem_append_left _ (a7 hl).2⟩⟩
  · refine ⟨?_, ?_⟩
    · rw [List.nodup_append]
      refine ⟨h.arrs.1, List.nodup_cons.mpr ⟨by simp, List.nodup_nil⟩, ?_⟩
      intro a ha b hb hab
      have hb' : b = start := List.mem_singleton.mp hb
      subst hb'
      subst hab
      exact hn (contains_iff.mpr ha)
    · intro a ha
      rcases List.mem_append.mp ha with ha | ha
      · exact h.arrs.2 a ha
      · have : a = start := List.mem_singleton.mp ha
        subst this
        exact hm

theorem inv_open {s s' : State} (h : Inv s) {o : Nat} {lo hi : Int} (hd : doOpen s o lo hi = Except.ok s') : Inv s' := by
  obtain ⟨e, c1, c2, c3, d1, d2, d3, hlt, hnone⟩ := doOpen_ok hd
  subst e
  unfold Inv at *
  have hs := h.tier
  obtain ⟨l1, l2⟩ := tick_inside hs c1 c2 c3
  obtain ⟨u1, u2⟩ := tick_inside hs d1 d2 d3
  refine InvP.of_sums h ?_ ?_ ?_
  · show (s.positions ++ [({ owner := o, lo := lo, hi := hi } : Position)]).Pairwise _
    rw [List.pairwise_append]
    refine ⟨h.nodup, List.pairwise_singleton _ _, ?_⟩
    intro a ha b hb hk
    have hb' : b = ({ owner := o, lo := lo, hi := hi } : Position) := List.mem_singleton.mp hb
    subst hb'
    have := List.find?_eq_none.mp hnone a ha
    simp only [decide_eq_true_eq] at this
    exact this ⟨hk.1, hk.2.1, hk.2.2⟩
  · intro p hp
    rcases List.mem_append.mp hp with hp | hp
    · exact h.posOk p hp
    · have hp' : p = ({ owner := o, lo := lo, hi := hi } : Position) := List.mem_singleton.mp hp
      subst hp'
      exact ⟨hlt, l1, u2, c3, d3, Nat.zero_le _, fun hl => absurd hl (by simp)⟩
  · intro f hl hz
    rw [sumN_append]
    have : f ({ owner := o, lo := lo, hi := hi } : Position) = 0 := hz _ rfl
    simp [sumN_cons, sumN_nil, this]

theorem inv_collect {s s' : State} (h : Inv s) {o : Nat} {lo hi : Int} {out : Out} (hd : doCollect s o lo hi = Except.ok (s', out)) : Inv s' := by
  obtain ⟨p, hf, hpool, hticks, harr, hpos⟩ := doCollect_ok hd
  have hpm : p ∈ s.positions := by
    have := List.find?_some hf
    exact List.mem_of_find?_eq_some hf
  unfold Inv at *
  rw [hpool, hticks, harr, hpos]
  have hk : ({ p with owed0 := 0, owed1 := 0 } : Position).owner = p.owner ∧ ({ p with owed0 := 0, owed1 := 0 } : Position).lo = p.lo ∧
      ({ p with owed0 := 0, owed1 := 0 } : Position).hi = p.hi := ⟨rfl, rfl, rfl⟩
  refine InvP.of_sums h (pairwise_replace h.nodup hk) ?_ ?_
  · intro q hq
    unfold replacePos at hq
    obtain ⟨a, ha, haq⟩ := List.mem_map.mp hq
    by_cases hc : a.owner = p.owner ∧ a.lo = p.lo ∧ a.hi = p.hi
    · rw [if_pos hc] at haq
      subst haq
      have := h.posOk p hpm
      exact this
    · rw [if_neg hc] at haq
      subst haq
      exact h.posOk a ha
  · intro f hl hz
    have := sumN_replace h.nodup hpm hk f
    have hfq : f ({ p with owed0 := 0, owed1 := 0 } : Position) = f p := hl _ _ rfl rfl rfl
    omega

theorem inv_close {s s' : State} (h : Inv s) {o : Nat} {lo hi : Int} {out : Out} (hd : doClose s o lo hi = Except.ok (s', out)) : Inv s' := by
  obtain ⟨p, hf, hp0, e⟩ := doClose_ok hd
  have hpm : p ∈ s.positions := List.mem_of_find?_eq_some hf
  subst e
  unfold Inv at *
  refine InvP.of_sums h ?_ ?_ ?_
  · exact List.Pairwise.sublist List.filter_sublist h.nodup
  · intro q hq
    exact h.posOk q (List.mem_filter.mp hq).1
  · intro f hl hz
    have := sumN_remove h.nodup hpm f
    have hfp : f p = 0 := hz p hp0
    show sumN (s.positions.filter (fun q => decide (¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi)))) f = sumN s.positions f
    omega

theorem inv_setPrice {s s' : State} (h : Inv s) {p : Nat} (hd : setPriceE s.pool p = Except.ok s'.pool)
    (hq : s'.positions = s.positions) (ht : s'.ticks = s.ticks) (ha : s'.arrays = s.arrays) : Inv s' := by
  obtain ⟨hp0, hp1, hp2, t, htk, e⟩ := setPriceE_ok hd
  obtain ⟨c1, c2, c3, c4, c5, _⟩ := tickAt_spec htk
  have hz : ∀ f : Position → Nat, Zer f → sumN s.positions f = 0 := by
    intro f hz
    have hsum : sumN s.positions (fun r => r.liq) = 0 := by rw [← h.posLiq.1]; exact hp0
    have hall := sumN_zero_of hsum
    have : sumN s.positions f = sumN s.positions (fun _ => 0) := sumN_congr (fun r hr => hz r (hall r hr))
    rw [this]
    clear this
    induction s.positions with
    | nil => rfl
    | cons a rest ih => rw [sumN_cons]; simp [ih]
  unfold Inv at *
  rw [ht, hq, ha, e]
  exact {
    tier := h.tier
    nodup := h.nodup
    posOk := h.posOk
    gross := h.gross
    net := h.net
    bitmap := h.bitmap
    liq := ⟨by
      have := h.liq.1
      rw [hz _ (zer_liq _)] at this
      show s.pool.liq = _
      rw [hz _ (zer_liq t)]
      exact this, h.liq.2⟩
    posLiq := h.posLiq
    price := ⟨c1, c2, hp1, hp2, c3, fun hlt => Nat.le_of_lt (c4 hlt)⟩
    arrs := h.arrs }


/-! The arithmetic of the three tiers. -/

theorem start_of_slot {sp : Nat} (hs : IsTier sp) {tick : Int} (h1 : MIN_TICK ≤ tick) (h2 : tick ≤ MAX_TICK) {k : Int}
    (hk0 : 0 ≤ k) (hk1 : k < 88) :
    tickArrayStartIndex (tickArrayStartIndex tick sp + k * (sp : Int)) sp = tickArrayStartIndex tick sp := by
  rcases hs with rfl | rfl | rfl <;>
    simp only [tickArrayStartIndex, spanOf_8, spanOf_64, spanOf_128, ediv_eq, MIN_TICK, MAX_TICK] at * <;> omega

theorem slot_of_start {sp : Nat} (hs : IsTier sp) {tick t : Int} (h1 : MIN_TICK ≤ tick) (h2 : tick ≤ MAX_TICK)
    (hal : t % (sp : Int) = 0) (hb1 : MIN_TICK ≤ t) (hb2 : t ≤ MAX_TICK)
    (he : tickArrayStartIndex t sp = tickArrayStartIndex tick sp) :
    ∃ k : Nat, k < 88 ∧ t = tickArrayStartIndex tick sp + (k : Int) * (sp : Int) := by
  refine ⟨((t - tickArrayStartIndex tick sp) / (sp : Int)).toNat, ?_, ?_⟩
  all_goals
    rcases hs with rfl | rfl | rfl <;>
      simp only [tickArrayStartIndex, spanOf_8, spanOf_64, spanOf_128, ediv_eq, MIN_TICK, MAX_TICK] at * <;> omega

theorem hasInit_iff {sp : Nat} (hs : IsTier sp) {tick : Int} (h1 : MIN_TICK ≤ tick) (h2 : tick ≤ MAX_TICK) (tk : Int → Tick)
    (hal : ∀ t, 0 < (tk t).gross → t % (sp : Int) = 0 ∧ MIN_TICK ≤ t ∧ t ≤ MAX_TICK) :
    arrayHasInitialized sp tk (tickArrayStartIndex tick sp) = true ↔
      ∃ t, tickArrayStartIndex t sp = tickArrayStartIndex tick sp ∧ 0 < (tk t).gross := by
  unfold arrayHasInitialized
  rw [List.any_eq_true]
  constructor
  · rintro ⟨k, hk, hsl⟩
    have hk' : k < 88 := List.mem_range.mp hk
    refine ⟨tickArrayStartIndex tick sp + (k : Int) * (sp : Int), ?_, ?_⟩
    · exact start_of_slot hs h1 h2 (by omega) (by omega)
    · unfold slotInit at hsl
      simp only [bne_iff_ne, ne_eq] at hsl
      exact Nat.pos_of_ne_zero hsl
  · rintro ⟨t, he, hpos⟩
    obtain ⟨a1, a2, a3⟩ := hal t hpos
    obtain ⟨k, hk, ht⟩ := slot_of_start hs h1 h2 a1 a2 a3 he
    refine ⟨k, List.mem_range.mpr hk, ?_⟩
    unfold slotInit
    rw [← ht]
    simp only [bne_iff_ne, ne_eq]
    omega

/-! The sums after one position is replaced by another with the same bounds. -/

theorem rep_gross {ps : List Position} {p q : Position} (hnd : ps.Pairwise (fun a b => ¬ SameKey a b)) (hp : p ∈ ps)
    (hk : q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi) (t : Int) :
    (sumN (replacePos ps p q) (fun r => if r.lo = t ∨ r.hi = t then r.liq else 0) : Int) =
      (sumN ps (fun r => if r.lo = t ∨ r.hi = t then r.liq else 0) : Int) + (if p.lo = t ∨ p.hi = t then (q.liq : Int) - p.liq else 0) := by
  have e := sumN_replace hnd hp hk (fun r => if r.lo = t ∨ r.hi = t then r.liq else 0)
  by_cases c : p.lo = t ∨ p.hi = t
  · have cq : q.lo = t ∨ q.hi = t := by rw [hk.2.1, hk.2.2]; exact c
    simp only [if_pos c, if_pos cq] at e ⊢
    omega
  · have cq : ¬ (q.lo = t ∨ q.hi = t) := by rw [hk.2.1, hk.2.2]; exact c
    simp only [if_neg c, if_neg cq] at e ⊢
    omega

theorem rep_lo {ps : List Position} {p q : Position} (hnd : ps.Pairwise (fun a b => ¬ SameKey a b)) (hp : p ∈ ps)
    (hk : q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi) (t : Int) :
    (sumN (replacePos ps p q) (fun r => if r.lo = t then r.liq else 0) : Int) =
      (sumN ps (fun r => if r.lo = t then r.liq else 0) : Int) + (if p.lo = t then (q.liq : Int) - p.liq else 0) := by
  have e := sumN_replace hnd hp hk (fun r => if r.lo = t then r.liq else 0)
  by_cases c : p.lo = t
  · have cq : q.lo = t := by rw [hk.2.1]; exact c
    simp only [if_pos c, if_pos cq] at e ⊢
    omega
  · have cq : ¬ q.lo = t := by rw [hk.2.1]; exact c
    simp only [if_neg c, if_neg cq] at e ⊢
    omega

theorem rep_hi {ps : List Position} {p q : Position} (hnd : ps.Pairwise (fun a b => ¬ SameKey a b)) (hp : p ∈ ps)
    (hk : q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi) (t : Int) :
    (sumN (replacePos ps p q) (fun r => if r.hi = t then r.liq else 0) : Int) =
      (sumN ps (fun r => if r.hi = t then r.liq else 0) : Int) + (if p.hi = t then (q.liq : Int) - p.liq else 0) := by
  have e := sumN_replace hnd hp hk (fun r => if r.hi = t then r.liq else 0)
  by_cases c : p.hi = t
  · have cq : q.hi = t := by rw [hk.2.2]; exact c
    simp only [if_pos c, if_pos cq] at e ⊢
    omega
  · have cq : ¬ q.hi = t := by rw [hk.2.2]; exact c
    simp only [if_neg c, if_neg cq] at e ⊢
    omega

theorem rep_liq {ps : List Position} {p q : Position} (hnd : ps.Pairwise (fun a b => ¬ SameKey a b)) (hp : p ∈ ps)
    (hk : q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi) (c : Int) :
    (sumN (replacePos ps p q) (fun r => if r.lo ≤ c ∧ c < r.hi then r.liq else 0) : Int) =
      (sumN ps (fun r => if r.lo ≤ c ∧ c < r.hi then r.liq else 0) : Int) + (if p.lo ≤ c ∧ c < p.hi then (q.liq : Int) - p.liq else 0) := by
  have e := sumN_replace hnd hp hk (fun r => if r.lo ≤ c ∧ c < r.hi then r.liq else 0)
  by_cases hc : p.lo ≤ c ∧ c < p.hi
  · have cq : q.lo ≤ c ∧ c < q.hi := by rw [hk.2.1, hk.2.2]; exact hc
    simp only [if_pos hc, if_pos cq] at e ⊢
    omega
  · have cq : ¬ (q.lo ≤ c ∧ c < q.hi) := by rw [hk.2.1, hk.2.2]; exact hc
    simp only [if_neg hc, if_neg cq] at e ⊢
    omega


theorem inv_modify {s s' : State} (h : Inv s) {o : Nat} {lo hi : Int} {delta : Int} {b0 b1 : Nat} {la ua : Int} {out : Out}
    (hd : doModify s o lo hi delta b0 b1 la ua = Except.ok (s', out)) : Inv s' := by
  obtain ⟨p, r, win, hf, hwin, hm, hpool, hticks, harr, hpos⟩ := doModify_ok hd
  have hpm : p ∈ s.positions := List.mem_of_find?_eq_some hf
  obtain ⟨p1, p2, p3, p4, p5, p6, p7⟩ := h.posOk p hpm
  obtain ⟨⟨rp1, rp2, rp3, rp4, rp5⟩, ⟨q1, q2, q3, q4, q5, q6⟩, ⟨pl1, pl2⟩, ⟨lq1, lq2⟩, hg, hn, hwl, hwu, flL, flU, f1, f2, f3, f4, fb⟩ :=
    modifyPosition_ok p1 hm
  have hk : r.pos.owner = p.owner ∧ r.pos.lo = p.lo ∧ r.pos.hi = p.hi := ⟨rp1, rp2, rp3⟩
  have hsp : r.pool.spacing = s.pool.spacing := q1
  unfold Inv at *
  rw [hpool, hticks, harr, hpos]
  have hposOk : ∀ q ∈ replacePos s.positions p r.pos, q.lo < q.hi ∧ MIN_TICK < q.lo ∧ q.hi < MAX_TICK ∧
      q.lo % (r.pool.spacing : Int) = 0 ∧ q.hi % (r.pool.spacing : Int) = 0 ∧ q.liq ≤ U128_MAX ∧
      (0 < q.liq → tickArrayStartIndex q.lo r.pool.spacing ∈ s.arrays ∧ tickArrayStartIndex q.hi r.pool.spacing ∈ s.arrays) := by
    intro q hq
    rw [hsp]
    unfold replacePos at hq
    obtain ⟨a, ha, haq⟩ := List.mem_map.mp hq
    by_cases hc : a.owner = p.owner ∧ a.lo = p.lo ∧ a.hi = p.hi
    · rw [if_pos hc] at haq
      subst haq
      refine ⟨by rw [rp2, rp3]; exact p1, by rw [rp2]; exact p2, by rw [rp3]; exact p3, by rw [rp2]; exact p4,
        by rw [rp3]; exact p5, rp5 p6, fun _ => ⟨by rw [rp2]; exact hwin _ hwl, by rw [rp3]; exact hwin _ hwu⟩⟩
    · rw [if_neg hc] at haq
      subst haq
      exact h.posOk a ha
  have hgrossNew : ∀ t, (r.ticks t).gross = sumN (replacePos s.positions p r.pos) (fun x => if x.lo = t ∨ x.hi = t then x.liq else 0) := by
    intro t
    have e := rep_gross h.nodup hpm hk t
    have g := hg t
    have g0 := h.gross t
    by_cases c : p.lo = t ∨ p.hi = t
    · have c' : t = p.lo ∨ t = p.hi := by omega
      rw [if_pos c'] at g
      rw [if_pos c] at e
      omega
    · have c' : ¬ (t = p.lo ∨ t = p.hi) := by omega
      rw [if_neg c'] at g
      rw [if_neg c] at e
      omega
  have halNew : ∀ t, 0 < (r.ticks t).gross → t % (s.pool.spacing : Int) = 0 ∧ MIN_TICK ≤ t ∧ t ≤ MAX_TICK := by
    intro t ht
    rw [hgrossNew t] at ht
    obtain ⟨q, hq, hf2⟩ := sumN_pos_exists ht
    obtain ⟨a1, a2, a3, a4, a5, a6, a7⟩ := hposOk q hq
    rw [hsp] at a4 a5
    by_cases hc : q.lo = t ∨ q.hi = t
    · rw [if_pos hc] at hf2
      rcases hc with hc | hc
      · subst hc; exact ⟨a4, by omega, by omega⟩
      · subst hc; exact ⟨a5, by omega, by omega⟩
    · rw [if_neg hc] at hf2; exact absurd hf2 (by omega)
  refine { tier := by rw [hsp]; exact h.tier, nodup := pairwise_replace h.nodup hk, posOk := hposOk, gross := hgrossNew, net := ?_,
           bitmap := ?_, liq := ?_, posLiq := ?_, price := ?_, arrs := by rw [hsp]; exact h.arrs }
  · intro t
    have e1 := rep_lo h.nodup hpm hk t
    have e2 := rep_hi h.nodup hpm hk t
    have n := hn t
    have n0 := h.net t
    by_cases c1 : p.lo = t
    · have c1' : t = p.lo := by omega
      have c2' : ¬ t = p.hi := by omega
      rw [if_pos c1] at e1
      rw [if_neg (by omega : ¬ p.hi = t)] at e2
      rw [if_pos c1', if_neg c2'] at n
      omega
    · by_cases c2 : p.hi = t
      · have c2' : t = p.hi := by omega
        have c1' : ¬ t = p.lo := by omega
        rw [if_neg c1] at e1
        rw [if_pos c2] at e2
        rw [if_neg c1', if_pos c2'] at n
        omega
      · rw [if_neg c1] at e1
        rw [if_neg c2] at e2
        rw [if_neg (by omega : ¬ t = p.lo), if_neg (by omega : ¬ t = p.hi)] at n
        omega
  · intro a
    rw [fb a, hsp]
    by_cases cond : (flU = true ∧ a = tickArrayStartIndex p.hi s.pool.spacing) ∨ (flL = true ∧ a = tickArrayStartIndex p.lo s.pool.spacing)
    · rw [if_pos cond]
      rcases cond with ⟨_, rfl⟩ | ⟨_, rfl⟩
      · exact hasInit_iff h.tier (by omega) (by omega) r.ticks halNew
      · exact hasInit_iff h.tier (by omega) (by omega) r.ticks halNew
    · rw [if_neg cond, h.bitmap a]
      have key : ∀ t, tickArrayStartIndex t s.pool.spacing = a → (0 < (r.ticks t).gross ↔ 0 < (s.ticks t).gross) := by
        intro t ht
        by_cases c1 : t = p.lo
        · subst c1
          cases hfl : flL
          · exact f1 hfl
          · exact absurd (Or.inr ⟨hfl, ht.symm⟩) cond
        · by_cases c2 : t = p.hi
          · subst c2
            cases hfl : flU
            · exact f3 hfl
            · exact absurd (Or.inl ⟨hfl, ht.symm⟩) cond
          · have g := hg t
            rw [if_neg (by omega : ¬ (t = p.lo ∨ t = p.hi))] at g
            omega
      constructor
      · rintro ⟨t, ht, hpos⟩
        exact ⟨t, ht, (key t ht).mpr hpos⟩
      · rintro ⟨t, ht, hpos⟩
        exact ⟨t, ht, (key t ht).mp hpos⟩
  · rw [q3]
    have e := rep_liq h.nodup hpm hk s.pool.cur
    have l1 := h.liq.1
    by_cases c : p.lo ≤ s.pool.cur ∧ s.pool.cur < p.hi
    · rw [if_pos c] at e lq1
      refine ⟨by omega, lq2 h.liq.2⟩
    · rw [if_neg c] at e lq1
      refine ⟨by omega, lq2 h.liq.2⟩
  · have e : (sumN (replacePos s.positions p r.pos) (fun x => x.liq) : Int) = (sumN s.positions (fun x => x.liq) : Int) - p.liq + r.pos.liq :=
      sumN_replace h.nodup hpm hk (fun x => x.liq)
    have l1 := h.posLiq.1
    exact ⟨by omega, pl2 h.posLiq.2⟩
  · rw [q3, q4]
    exact h.price

end RomeDexClmmState.Proof
