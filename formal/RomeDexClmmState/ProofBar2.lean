-- The proofs about the state machine, part twenty-eight: the swap loop and the engine over arrays given in two lists that agree before an array `b` that the first list lacks. The loop is compared one
-- iteration at a time as in part eighteen, with the position of the walk kept in step: the walk stays in arrays at or before `b` (the array it finds a tick in is strictly before `b`), so the two runs are the
-- same computation unless the first is refused with `InvalidTickArraySequence`.
import RomeDexClmmState.ProofBar1

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem SRpre_tick {pool : Pool} {z : Bool} {arr : M Int} {nt : Int} {ini : Bool} {tg ss : Nat} {st1 st3 : SwapSt} {chk : Bool}
    (h : SRpre pool z arr nt ini tg ss st1 = Except.ok (st3, chk)) :
    (st3.tick = st1.tick ∧ st3.sqrtP = st1.sqrtP) ∨
    (st1.sqrtP = tg ∧ st3.tick = (if z = true then nt - 1 else nt) ∧ st3.sqrtP = st1.sqrtP) ∨
    (∃ t, tickAtSqrtE st1.sqrtP = Except.ok t ∧ st3.tick = t ∧ st3.sqrtP = st1.sqrtP) := by
  unfold SRpre at h
  by_cases hT : st1.sqrtP = tg
  · rw [if_pos hT] at h
    right
    left
    refine ⟨hT, ?_⟩
    cases ini
    · simp only [ite_false_eq] at h
      obtain ⟨st2, hs2, h⟩ := bind_ok h
      have e2 := pure_ok hs2
      subst e2
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact ⟨rfl, rfl⟩
    · simp only [ite_true_eq] at h
      obtain ⟨start, hs1, h⟩ := bind_ok h
      obtain ⟨t, hs2, h⟩ := bind_ok h
      try dsimp only at h
      try simp only [Tick.cross] at h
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
        refine ⟨?_, rfl⟩
        first
          | rw [if_pos ‹z = true›]
          | rw [if_neg ‹¬ z = true›]
  · rw [if_neg hT] at h
    by_cases hmv : st1.sqrtP ≠ ss
    · rw [if_pos hmv] at h
      obtain ⟨tk, hs1, h⟩ := bind_ok h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      right
      right
      exact ⟨tk, hs1, rfl, rfl⟩
    · rw [if_neg hmv] at h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      left
      exact ⟨rfl, rfl⟩

theorem tg_eq {nt : Int} {tg : Nat} (hnt : MIN_TICK < nt ∧ nt < MAX_TICK)
    (htg : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg) : sqrtAt nt = tg := by
  have h := sqrtAtTickE_clamp nt
  rw [htg] at h
  have h2 : tg = sqrtAt (clampT nt) := Except.ok.inj h
  have hcl : clampT nt = nt := by unfold clampT; omega
  rw [hcl] at h2
  exact h2.symm

/-- Going down: a tick at or just below the tick the walk found, in an array strictly before `b`, puts the next walk in an array at or before `b`, and in `b` only at its facing candidate. -/
theorem posbar_z {sp : Nat} (hs : IsTier sp) {lim : Nat} {b nt tick' : Int}
    (hbm : b % spanOf sp = 0) (hbw : ¬ BeyC true lim (facing true b sp))
    (hnt : MIN_TICK < nt ∧ nt < MAX_TICK) (hsb : b < tickArrayStartIndex nt sp)
    (ht1 : nt - 1 ≤ tick') (ht2 : tick' ≤ MAX_TICK) :
    PosBar true lim sp b tick' := by
  have hsp := tier_pos hs
  have hss := sp_le_span hs
  have hsp128 : (sp : Int) ≤ 128 := by rcases hs with h | h | h <;> omega
  have hA := arr_bounds hs (Int.le_of_lt hnt.1) (Int.le_of_lt hnt.2)
  have hAm := arr_mod hs (Int.le_of_lt hnt.1) (Int.le_of_lt hnt.2)
  have hbA := lt_mod hs hbm hAm hsb
  obtain ⟨a1, a2, a3⟩ := aligned_facts hs tick'
  have hcand : candAt true sp tick' = Int.ediv tick' (sp : Int) * (sp : Int) := rfl
  have hc1 : nt - (sp : Int) ≤ Int.ediv tick' (sp : Int) * (sp : Int) := by omega
  have hmin : MIN_TICK - 128 ≤ Int.ediv tick' (sp : Int) * (sp : Int) := by omega
  have hmax : Int.ediv tick' (sp : Int) * (sp : Int) ≤ MAX_TICK + 128 := by omega
  obtain ⟨d1, d2⟩ := arr_bounds_w hs hmin hmax
  have dm := arr_mod_w hs hmin hmax
  unfold PosBar
  refine ⟨?_, ?_⟩
  · show b ≤ tickArrayStartIndex (Int.ediv tick' (sp : Int) * (sp : Int)) sp
    refine Classical.byContradiction (fun hh => ?_)
    have hlt' : tickArrayStartIndex (Int.ediv tick' (sp : Int) * (sp : Int)) sp < b := by omega
    have := lt_mod hs dm hbm hlt'
    omega
  · show tickArrayStartIndex (Int.ediv tick' (sp : Int) * (sp : Int)) sp = b → ¬ BeyC true lim (Int.ediv tick' (sp : Int) * (sp : Int))
    intro heq hbey
    rw [heq] at d2
    have h3 := tick_up_to_array hs hbm a3 d2
    apply hbw
    have e : Int.ediv tick' (sp : Int) * (sp : Int) = facing true b sp := by
      rw [facing_true]
      omega
    rw [← e]
    exact hbey

/-- Going up. -/
theorem posbar_up {sp : Nat} (hs : IsTier sp) {lim : Nat} {b nt tick' : Int}
    (hbm : b % spanOf sp = 0) (hbr : b ≤ MAX_TICK) (hbw : ¬ BeyC false lim (facing false b sp))
    (hnt : MIN_TICK < nt ∧ nt < MAX_TICK) (hntm : nt % (sp : Int) = 0) (hsb : tickArrayStartIndex nt sp < b)
    (ht1 : MIN_TICK - 1 ≤ tick') (ht2 : tick' ≤ nt) :
    PosBar false lim sp b tick' := by
  have hsp := tier_pos hs
  have hsp128 : (sp : Int) ≤ 128 := by rcases hs with h | h | h <;> omega
  have hA := arr_bounds hs (Int.le_of_lt hnt.1) (Int.le_of_lt hnt.2)
  have hAm := arr_mod hs (Int.le_of_lt hnt.1) (Int.le_of_lt hnt.2)
  have hbA := lt_mod hs hAm hbm hsb
  have h3 := tick_up_to_array hs hAm hntm hA.2
  obtain ⟨a1, a2, a3⟩ := aligned_facts hs tick'
  have hcand : candAt false sp tick' = Int.ediv tick' (sp : Int) * (sp : Int) + (sp : Int) := rfl
  have hc1 : Int.ediv tick' (sp : Int) * (sp : Int) + (sp : Int) ≤ b := by omega
  have hmin : MIN_TICK - 128 ≤ Int.ediv tick' (sp : Int) * (sp : Int) + (sp : Int) := by omega
  have hmax : Int.ediv tick' (sp : Int) * (sp : Int) + (sp : Int) ≤ MAX_TICK + 128 := by omega
  obtain ⟨d1, d2⟩ := arr_bounds_w hs hmin hmax
  unfold PosBar
  refine ⟨?_, ?_⟩
  · show tickArrayStartIndex (Int.ediv tick' (sp : Int) * (sp : Int) + (sp : Int)) sp ≤ b
    omega
  show tickArrayStartIndex (Int.ediv tick' (sp : Int) * (sp : Int) + (sp : Int)) sp = b → ¬ BeyC false lim (Int.ediv tick' (sp : Int) * (sp : Int) + (sp : Int))
  intro heq hbey
  rw [heq] at d1
  apply hbw
  have e : Int.ediv tick' (sp : Int) * (sp : Int) + (sp : Int) = facing false b sp := by
    rw [facing_false]
    omega
  rw [← e]
  exact hbey

theorem pos_after {s : State} {z : Bool} {lim amt : Nat} {b nt : Int} {tg : Nat} {st st1 st3 : SwapSt}
    (hI : Inv s) (hli3 : LI s z lim amt st3)
    (hbm : b % spanOf s.pool.spacing = 0) (hbr : b ≤ MAX_TICK)
    (hbw : ¬ BeyC z lim (facing z b s.pool.spacing))
    (hnt : MIN_TICK < nt ∧ nt < MAX_TICK) (hntm : nt % (s.pool.spacing : Int) = 0)
    (hsb : SBef z (tickArrayStartIndex nt s.pool.spacing) b)
    (htg : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg)
    (hrng : if z = true then (max tg lim ≤ st1.sqrtP ∧ st1.sqrtP ≤ st.sqrtP) else (st1.sqrtP ≤ min tg lim ∧ st.sqrtP ≤ st1.sqrtP))
    (hsr : (st3.tick = st1.tick ∧ st3.sqrtP = st1.sqrtP) ∨ (st1.sqrtP = tg ∧ st3.tick = (if z = true then nt - 1 else nt) ∧ st3.sqrtP = st1.sqrtP) ∨
      (∃ t, tickAtSqrtE st1.sqrtP = Except.ok t ∧ st3.tick = t ∧ st3.sqrtP = st1.sqrtP))
    (hold : PosBar z lim s.pool.spacing b st1.tick) :
    PosBar z lim s.pool.spacing b st3.tick := by
  have hs := hI.tier
  have htge := tg_eq hnt htg
  have hcoh := hli3.coh
  have htr := hli3.tickr
  by_cases hun : st3.tick = st1.tick
  · rw [hun]
    exact hold
  · have hmv : (st1.sqrtP = tg ∧ st3.tick = (if z = true then nt - 1 else nt) ∧ st3.sqrtP = st1.sqrtP) ∨
        (∃ t, tickAtSqrtE st1.sqrtP = Except.ok t ∧ st3.tick = t ∧ st3.sqrtP = st1.sqrtP) := by
      rcases hsr with ⟨h1, _⟩ | h
      · exact absurd h1 hun
      · exact h
    cases z
    · have hsb' := (sbef_false _ _).mp hsb
      simp only [ite_false_eq] at hrng
      have hle : st3.tick ≤ nt := by
        rcases hmv with ⟨_, h2, _⟩ | ⟨t, _, h2, h3⟩
        · rw [h2]
          show nt ≤ nt
          exact Int.le_refl nt
        · refine Classical.byContradiction (fun hgt => ?_)
          have hlt : nt < st3.tick := by omega
          have h6 := sqrtAt_strict (t1 := nt) (t2 := st3.tick) (Int.le_of_lt hnt.1) htr.2 hlt
          have h5 := hrng.1
          have h7 := hcoh.1
          omega
      exact posbar_up hs hbm hbr hbw hnt hntm hsb' htr.1 hle
    · have hsb' := (sbef_true _ _).mp hsb
      simp only [ite_true_eq] at hrng
      have hge : nt - 1 ≤ st3.tick := by
        rcases hmv with ⟨_, h2, _⟩ | ⟨t, _, h2, h3⟩
        · rw [h2]
          show nt - 1 ≤ nt - 1
          exact Int.le_refl _
        · refine Classical.byContradiction (fun hlt0 => ?_)
          have hlt : st3.tick + 1 < nt := by omega
          have hmx : st3.tick < MAX_TICK := by omega
          have hc2 := hcoh.2 hmx
          have h6 := sqrtAt_strict (t1 := st3.tick + 1) (t2 := nt) (by omega) (Int.le_of_lt hnt.2) hlt
          have h5 := hrng.1
          omega
      exact posbar_z hs hbm hbw hnt hsb' hge htr.2

theorem loop_bar {s : State} {z : Bool} {lim amt : Nat} {W W' : List Int} {b : Int} (hI : Inv s) (hl : LimOk s z lim) (hamt : amt ≤ U128_MAX)
    (hb : arrayInitialized s.pool b = true) (hbm : b % spanOf s.pool.spacing = 0) (hbr : b ≤ MAX_TICK) (hbW : b ∉ W)
    (hagr : ∀ a, SBef z a b → (a ∈ W ↔ a ∈ W')) (hbw : ¬ BeyC z lim (facing z b s.pool.spacing)) :
    ∀ (f : Nat) (st : SwapSt), LI s z lim amt st → st.crossings < 16 → PosBar z lim s.pool.spacing b st.tick →
      swapLoop s.pool z lim W f st ≠ Except.error Err.InvalidTickArraySequence →
      swapLoop s.pool z lim W f st = swapLoop s.pool z lim W' f st := by
  intro f
  induction f with
  | zero =>
    intro st _ _ _ _
    unfold swapLoop
    rfl
  | succ f ih =>
    intro st hli hcr hpos hne
    rw [swapLoop_succ_S] at hne
    rw [swapLoop_succ_S, swapLoop_succ_S]
    unfold swapIterS at hne ⊢
    by_cases hc : ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim)
    · rw [if_pos hc, if_pos hc]
    · rw [if_neg hc] at hne
      rw [if_neg hc, if_neg hc]
      have hc' : 0 < st.remaining ∧ st.sqrtP ≠ lim := Decidable.not_not.mp hc
      have hcont := contLim hli hc'
      have hNTH := NTH_of hI (t2 := st.ticks) (fun t => (hli.ticks t).1)
      obtain ⟨hnt1, hnt2⟩ := nt_bar (W := W) (W' := W') hNTH hli.tickr.1 hli.tickr.2 hb hbm hbW hagr hbw hpos
      rcases hnt1 with heq | hITAS
      · rw [heq] at hne ⊢
        refine bind_cong_ne (e := Err.InvalidTickArraySequence) ?_ hne
        rintro ⟨nt, ini⟩ hr hne1
        have hr1 : nextTarget s.pool st.ticks W st.tick z lim = Except.ok (nt, ini) := by rw [heq]; exact hr
        obtain ⟨hini, hbef⟩ := hnt2 nt ini hr1
        subst hini
        try dsimp only at hne1 ⊢
        refine bind_cong_ne (e := Err.InvalidTickArraySequence) ?_ hne1
        intro tg htg hne2
        refine bind_cong_ne (e := Err.InvalidTickArraySequence) ?_ hne2
        intro st1 hst1 hne3
        obtain ⟨hns, hshape, hamt1, hrng⟩ := prelude_any z hI hl hamt hli hcont hr1 htg hst1
        obtain ⟨hns', _⟩ := prelude_any (win := W') z hI hl hamt hli hcont hr htg hst1
        obtain ⟨hg, _⟩ := hns.1 rfl
        obtain ⟨hnm, hnl, hnu, _⟩ := gross_pos_facts hI hg
        have harr : SRpre s.pool z (arrayFor W nt s.pool.spacing) nt true tg st.sqrtP st1 =
            SRpre s.pool z (arrayFor W' nt s.pool.spacing) nt true tg st.sqrtP st1 := by
          obtain ⟨_, _, _, hw1, _⟩ := hns.1 rfl
          obtain ⟨_, _, _, hw2, _⟩ := hns'.1 rfl
          rw [arrayFor_of_mem hw1, arrayFor_of_mem hw2]
        rw [swapRestK_eq] at hne3
        rw [swapRestK_eq, swapRestK_eq]
        rw [harr] at hne3 ⊢
        unfold bindK at hne3 ⊢
        refine bind_cong_ne (e := Err.InvalidTickArraySequence) ?_ hne3
        rintro ⟨st3, chk⟩ hres hne4
        try dsimp only at hne4 ⊢
        by_cases hchk : chk = true
        · simp only [hchk, if_true]
        · have hchk' : chk = false := by simpa using hchk
          subst hchk'
          obtain ⟨hli3, hcr3⟩ := tail_expose_any z hI hl hli hcr hcont hshape hamt1 hns' htg hrng hres
          have hsr := SRpre_tick hres
          have hpos3 : PosBar z lim s.pool.spacing b st3.tick := by
            refine pos_after hI hli3 hbm hbr hbw ⟨hnl, hnu⟩ hnm hbef htg hrng hsr ?_
            rw [hshape.2.1]
            exact hpos
          simp only [Bool.false_eq_true, if_false] at hne4 ⊢
          exact ih st3 hli3 (hcr3 rfl) hpos3 hne4
      · exfalso
        apply hne
        rw [hITAS]
        rfl

/-- The tail of the engine, after the loop (the same code as in `swapEngine`). -/
def engTail (pool : Pool) (st : SwapSt) : M SwapRes := do
  if st.totalIn > U64_MAX ∨ st.totalFee > U64_MAX ∨ st.totalOut > U64_MAX then throw Err.MathOverflow
  pure { amountIn := st.totalIn, fee := st.totalFee, amountOut := st.totalOut, sqrtP := st.sqrtP,
         cur := max MIN_TICK (min MAX_TICK st.tick), liq := st.liq, fgIn := st.fgIn, ticks := st.ticks,
         steps := st.steps, crossed := st.crossed }

theorem swapEngine_zero_amt (pool : Pool) (ticks : Int → Tick) (W : List Int) (z : Bool) (lim : Nat) :
    swapEngine pool ticks W z 0 lim = throw Err.ZeroLiquidity := by
  unfold swapEngine
  rw [if_pos rfl]
  rfl

theorem swapEngine_bad_lim {pool : Pool} {ticks : Int → Tick} {W : List Int} {z : Bool} {amt lim : Nat} (h0 : ¬ amt = 0)
    (hv : (!(if z = true then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < pool.sqrtP) else decide (pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE))) = true) :
    swapEngine pool ticks W z amt lim = throw Err.SqrtPriceOutOfBounds := by
  unfold swapEngine
  rw [if_neg h0]
  try dsimp only
  rw [if_pos hv]
  rfl

theorem swapEngine_loop {pool : Pool} {ticks : Int → Tick} {W : List Int} {z : Bool} {amt lim : Nat} (h0 : ¬ amt = 0)
    (hv : ¬ (!(if z = true then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < pool.sqrtP) else decide (pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE))) = true) :
    swapEngine pool ticks W z amt lim = swapLoop pool z lim W 40 (swapInit pool ticks z amt) >>= engTail pool := by
  unfold swapEngine
  rw [if_neg h0]
  try dsimp only
  rw [if_neg hv]
  rfl

theorem engine_bar {s : State} {z : Bool} {amt lim : Nat} {W W' : List Int} {b : Int} (hI : Inv s) (hamt : amt ≤ U128_MAX)
    (hb : arrayInitialized s.pool b = true) (hbm : b % spanOf s.pool.spacing = 0) (hbr : b ≤ MAX_TICK) (hbW : b ∉ W)
    (hagr : ∀ a, SBef z a b → (a ∈ W ↔ a ∈ W')) (hbw : ¬ BeyC z lim (facing z b s.pool.spacing))
    (hp0 : PosBar z lim s.pool.spacing b s.pool.cur) :
    swapEngine s.pool s.ticks W z amt lim ≠ Except.error Err.InvalidTickArraySequence →
    swapEngine s.pool s.ticks W z amt lim = swapEngine s.pool s.ticks W' z amt lim := by
  intro hne
  by_cases h0 : amt = 0
  · subst h0
    rw [swapEngine_zero_amt, swapEngine_zero_amt]
  · by_cases hv : (!(if z = true then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < s.pool.sqrtP) else decide (s.pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE))) = true
    · rw [swapEngine_bad_lim h0 hv, swapEngine_bad_lim h0 hv]
    · have hl := limOk_of hv
      rw [swapEngine_loop h0 hv] at hne
      rw [swapEngine_loop h0 hv, swapEngine_loop h0 hv]
      have hloop : swapLoop s.pool z lim W 40 (swapInit s.pool s.ticks z amt) ≠ Except.error Err.InvalidTickArraySequence := by
        intro h
        apply hne
        rw [h]
        rfl
      have e := loop_bar hI hl hamt hb hbm hbr hbW hagr hbw 40 (swapInit s.pool s.ticks z amt) (LI_init hI hl) (by show 0 < 16; decide) hp0 hloop
      rw [e]

end RomeDexClmmState.Proof
