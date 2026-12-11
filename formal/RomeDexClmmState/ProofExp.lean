-- The proofs about the state machine, part fifteen: what one loop iteration passes on to the rest of the loop. The facts the proof of the loop's invariant derives inside each iteration
-- (the walk's answer, the step's shape and its price bounds), as lemmas about the step alone, and the invariant of the state an iteration leaves, said about `SRpre`.
import RomeDexClmmState.ProofIter

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem SRpre_cr {pool : Pool} {z : Bool} {arr : M Int} {nt : Int} {ini : Bool} {tg ss : Nat} {st1 st3 : SwapSt} {chk : Bool}
    (hc : st1.crossings < 16) (h : SRpre pool z arr nt ini tg ss st1 = Except.ok (st3, chk)) (hchk : chk = false) : st3.crossings < 16 := by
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
      exact hc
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
        subst hchk
        have := of_decide_eq_false e2
        have hM : MAX_CROSSINGS_PER_SWAP = 16 := rfl
        dsimp only at this ⊢
        omega
  · rw [if_neg hT] at h
    by_cases hmv : st1.sqrtP ≠ ss
    · rw [if_pos hmv] at h
      obtain ⟨tk, hs1, h⟩ := bind_ok h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact hc
    · rw [if_neg hmv] at h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact hc

theorem prelude_z {s : State} {lim amt : Nat} {win : List Int} (hI : Inv s) (hl : LimOk s true lim) (hamt : amt ≤ U128_MAX)
    {st : SwapSt} (hli : LI s true lim amt st) (hcont : lim < st.sqrtP)
    {nt : Int} {ini : Bool} (h1 : nextTarget s.pool st.ticks win st.tick true lim = Except.ok (nt, ini))
    {tg : Nat} (h2 : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg)
    {st1 : SwapSt} (h : stComp s.pool st (max tg lim) = Except.ok st1) :
    NextSpec s.pool s.ticks win true lim st.tick nt ini ∧
    (st1.ticks = st.ticks ∧ st1.tick = st.tick ∧ st1.liq = st.liq ∧ st1.crossed = st.crossed ∧ st1.crossings = st.crossings) ∧
    st1.totalIn + st1.totalFee + st1.remaining = amt ∧ (max tg lim ≤ st1.sqrtP ∧ st1.sqrtP ≤ st.sqrtP) := by
  obtain ⟨c1, c2, c3, c4, c5, c6⟩ := hI.price
  have hNTH := NTH_of hI (t2 := st.ticks) (fun t => (hli.ticks t).1)
  have hNT := nextTarget_spec hNTH true (tick := st.tick) hli.tickr.1 hli.tickr.2 h1
  have hNT' : NextSpec s.pool s.ticks win true lim st.tick nt ini := NextSpec_gross (fun t => (hli.ticks t).1) hNT
  have hτ : MIN_TICK ≤ st.tick := by
    by_cases hh : MIN_TICK ≤ st.tick
    · exact hh
    · have heq : st.tick = MIN_TICK - 1 := by have := hli.tickr.1; omega
      have := hli.coh.2 (by omega)
      rw [heq, show MIN_TICK - 1 + 1 = MIN_TICK by omega, sqrtAt_min] at this
      have := (hl.1 rfl).1
      omega
  obtain ⟨_, _, htgE⟩ := sqrtAtTickE_ok h2
  have htgband := sqrtAt_band (t := max MIN_TICK (min MAX_TICK nt)) ⟨by omega, by omega⟩
  rw [htgE] at htgband
  have hnt_le : nt ≤ st.tick := by
    obtain ⟨hn1, hn2⟩ := hNT'
    cases ini
    · have := (hn2 rfl).1
      rw [edge_true] at this
      omega
    · exact ((hn1 rfl).2.1) rfl
  have hnt_ge : MIN_TICK ≤ nt := by
    obtain ⟨hn1, hn2⟩ := hNT'
    cases ini
    · have := (hn2 rfl).1
      rw [edge_true] at this
      omega
    · obtain ⟨g, _⟩ := hn1 rfl
      obtain ⟨a1, a2, a3, _⟩ := gross_pos_facts hI g
      omega
  have htgc : tg ≤ st.sqrtP := by
    have h3 := sqrtAt_mono hnt_ge hli.tickr.2 hnt_le
    have h4 := hli.coh.1
    have h5 : sqrtAt nt = tg := by
      rw [show max MIN_TICK (min MAX_TICK nt) = nt by have := hli.tickr.2; omega] at htgE
      exact htgE
    omega
  have hamtle : st.remaining ≤ amt := by have := hli.amt; omega
  have hband := hli.band
  have hstu : st.sqrtP ≤ U128_MAX := by have := sqrt_u128; omega
  refine ⟨hNT', ?_⟩
  unfold stComp at h
  by_cases hl0 : st.liq = 0
  · rw [if_pos hl0] at h
    have e3 := pure_ok h
    subst e3
    exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, hli.amt, ⟨Nat.le_refl _, by show max tg lim ≤ st.sqrtP; omega⟩⟩
  · rw [if_neg hl0] at h
    obtain ⟨stp, h3, h⟩ := bind_ok h
    have hstp := orErr_ok h3
    obtain ⟨used, h4, h⟩ := bind_ok h
    have hused := cadd_some (orErr_ok h4)
    obtain ⟨rem, h5, h⟩ := bind_ok h
    obtain ⟨hrem1, hrem2⟩ := csub_some (orErr_ok h5)
    obtain ⟨tin, h6, h⟩ := bind_ok h
    have htin := cadd_some (orErr_ok h6)
    obtain ⟨tout, h7, h⟩ := bind_ok h
    obtain ⟨tfee, h8, h⟩ := bind_ok h
    have htfee := cadd_some (orErr_ok h8)
    have hu1 : max tg lim ≤ U128_MAX := by have := sqrt_u128; omega
    have hfund := RomeDexClmm.Proof.swap_step_funds_input (c := st.sqrtP) (t := max tg lim) (l := st.liq) (r := st.remaining) (f := s.pool.fee_pips)
      hstu hu1 hli.liq.2 (by omega) hstp
    have hbet := RomeDexClmm.Proof.swap_step_price_between (c := st.sqrtP) (t := max tg lim) (l := st.liq) (r := st.remaining) (f := s.pool.fee_pips)
      hstu hu1 hli.liq.2 (by omega) hstp
    have hmin : min st.sqrtP (max tg lim) = max tg lim := by omega
    have hmax : max st.sqrtP (max tg lim) = st.sqrtP := by omega
    rw [hmin, hmax] at hbet
    have hcons : tin + tfee + rem = amt := by
      have := hli.amt
      omega
    by_cases hf : stp.fee_amount > 0
    · rw [if_pos hf] at h
      obtain ⟨dg, h9, h⟩ := bind_ok h
      have e := pure_ok h
      subst e
      exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, hcons, hbet⟩
    · rw [if_neg hf] at h
      have e := pure_ok h
      subst e
      exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, hcons, hbet⟩


theorem prelude_up {s : State} {lim amt : Nat} {win : List Int} (hI : Inv s) (hl : LimOk s false lim) (hamt : amt ≤ U128_MAX)
    {st : SwapSt} (hli : LI s false lim amt st) (hcont : st.sqrtP < lim)
    {nt : Int} {ini : Bool} (h1 : nextTarget s.pool st.ticks win st.tick false lim = Except.ok (nt, ini))
    {tg : Nat} (h2 : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg)
    {st1 : SwapSt} (h : stComp s.pool st (min tg lim) = Except.ok st1) :
    NextSpec s.pool s.ticks win false lim st.tick nt ini ∧
    (st1.ticks = st.ticks ∧ st1.tick = st.tick ∧ st1.liq = st.liq ∧ st1.crossed = st.crossed ∧ st1.crossings = st.crossings) ∧
    st1.totalIn + st1.totalFee + st1.remaining = amt ∧ (st1.sqrtP ≤ min tg lim ∧ st.sqrtP ≤ st1.sqrtP) := by
  obtain ⟨c1, c2, c3, c4, c5, c6⟩ := hI.price
  obtain ⟨tk1, tk2⟩ := hli.tickr
  have hNTH := NTH_of hI (t2 := st.ticks) (fun t => (hli.ticks t).1)
  have hNT := nextTarget_spec hNTH false (tick := st.tick) hli.tickr.1 hli.tickr.2 h1
  have hNT' : NextSpec s.pool s.ticks win false lim st.tick nt ini := NextSpec_gross (fun t => (hli.ticks t).1) hNT
  have hτ : st.tick < MAX_TICK := by
    by_cases hh : st.tick < MAX_TICK
    · exact hh
    · have heq : st.tick = MAX_TICK := by omega
      have := hli.coh.1
      rw [heq, sqrtAt_max] at this
      have := (hl.2 rfl).2
      omega
  obtain ⟨_, _, htgE⟩ := sqrtAtTickE_ok h2
  have htgband := sqrtAt_band (t := max MIN_TICK (min MAX_TICK nt)) ⟨by omega, by omega⟩
  rw [htgE] at htgband
  have hnt_gt : st.tick < nt := by
    obtain ⟨hn1, hn2⟩ := hNT'
    cases ini
    · have := (hn2 rfl).1
      rw [edge_false] at this
      omega
    · exact ((hn1 rfl).2.2.1) rfl
  have hnt_le : nt ≤ MAX_TICK := by
    obtain ⟨hn1, hn2⟩ := hNT'
    cases ini
    · have := (hn2 rfl).1
      rw [edge_false] at this
      omega
    · obtain ⟨g, _⟩ := hn1 rfl
      obtain ⟨a1, a2, a3, _⟩ := gross_pos_facts hI g
      omega
  have htgc : st.sqrtP ≤ tg := by
    have h3 := sqrtAt_mono (by omega : MIN_TICK ≤ st.tick + 1) hnt_le (by omega : st.tick + 1 ≤ nt)
    have h4 := hli.coh.2 hτ
    have h5 : sqrtAt nt = tg := by
      rw [show max MIN_TICK (min MAX_TICK nt) = nt by have := hli.tickr.1; omega] at htgE
      exact htgE
    omega
  have hamtle : st.remaining ≤ amt := by have := hli.amt; omega
  have hband := hli.band
  have hstu : st.sqrtP ≤ U128_MAX := by have := sqrt_u128; omega
  refine ⟨hNT', ?_⟩
  unfold stComp at h
  by_cases hl0 : st.liq = 0
  · rw [if_pos hl0] at h
    have e3 := pure_ok h
    subst e3
    exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, hli.amt, ⟨Nat.le_refl _, by show st.sqrtP ≤ min tg lim; omega⟩⟩
  · rw [if_neg hl0] at h
    obtain ⟨stp, h3, h⟩ := bind_ok h
    have hstp := orErr_ok h3
    obtain ⟨used, h4, h⟩ := bind_ok h
    have hused := cadd_some (orErr_ok h4)
    obtain ⟨rem, h5, h⟩ := bind_ok h
    obtain ⟨hrem1, hrem2⟩ := csub_some (orErr_ok h5)
    obtain ⟨tin, h6, h⟩ := bind_ok h
    have htin := cadd_some (orErr_ok h6)
    obtain ⟨tout, h7, h⟩ := bind_ok h
    obtain ⟨tfee, h8, h⟩ := bind_ok h
    have htfee := cadd_some (orErr_ok h8)
    have hu1 : min tg lim ≤ U128_MAX := by have := sqrt_u128; omega
    have hfund := RomeDexClmm.Proof.swap_step_funds_input (c := st.sqrtP) (t := min tg lim) (l := st.liq) (r := st.remaining) (f := s.pool.fee_pips)
      hstu hu1 hli.liq.2 (by omega) hstp
    have hbet := RomeDexClmm.Proof.swap_step_price_between (c := st.sqrtP) (t := min tg lim) (l := st.liq) (r := st.remaining) (f := s.pool.fee_pips)
      hstu hu1 hli.liq.2 (by omega) hstp
    have hmin : min st.sqrtP (min tg lim) = st.sqrtP := by omega
    have hmax : max st.sqrtP (min tg lim) = min tg lim := by omega
    rw [hmin, hmax] at hbet
    have hcons : tin + tfee + rem = amt := by
      have := hli.amt
      omega
    by_cases hf : stp.fee_amount > 0
    · rw [if_pos hf] at h
      obtain ⟨dg, h9, h⟩ := bind_ok h
      have e := pure_ok h
      subst e
      exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, hcons, ⟨hbet.2, hbet.1⟩⟩
    · rw [if_neg hf] at h
      have e := pure_ok h
      subst e
      exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, hcons, ⟨hbet.2, hbet.1⟩⟩


theorem tail_expose_z {s : State} {lim amt : Nat} {win : List Int} (hI : Inv s) (hl : LimOk s true lim)
    {st st1 : SwapSt} (hli : LI s true lim amt st) (hcr : st.crossings < 16) (hcont : lim < st.sqrtP)
    (hst1 : st1.ticks = st.ticks ∧ st1.tick = st.tick ∧ st1.liq = st.liq ∧ st1.crossed = st.crossed ∧ st1.crossings = st.crossings)
    (hamt1 : st1.totalIn + st1.totalFee + st1.remaining = amt)
    {nt : Int} {ini : Bool} {tg : Nat} (hns : NextSpec s.pool s.ticks win true lim st.tick nt ini)
    (htg : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg)
    (hrng : max tg lim ≤ st1.sqrtP ∧ st1.sqrtP ≤ st.sqrtP)
    {st3 : SwapSt} {chk : Bool} (h : SRpre s.pool true (arrayFor win nt s.pool.spacing) nt ini tg st.sqrtP st1 = Except.ok (st3, chk)) :
    LI s true lim amt st3 ∧ (chk = false → st3.crossings < 16) := by
  have hp : swapRestK s.pool true win (fun a => pure a) nt ini tg st.sqrtP st1 = Except.ok st3 := by
    rw [swapRestK_eq, h]
    cases chk <;> rfl
  refine ⟨tail_li_z (k := fun a => pure a) hI hl ?_ hli hcr hcont hst1 hamt1 hns htg hrng hp, fun hc => SRpre_cr ?_ h hc⟩
  · intro a b ha _ hab
    have e := pure_ok hab
    subst e
    exact ha
  · rw [hst1.2.2.2.2]
    exact hcr

theorem tail_expose_up {s : State} {lim amt : Nat} {win : List Int} (hI : Inv s) (hl : LimOk s false lim)
    {st st1 : SwapSt} (hli : LI s false lim amt st) (hcr : st.crossings < 16) (hcont : st.sqrtP < lim)
    (hst1 : st1.ticks = st.ticks ∧ st1.tick = st.tick ∧ st1.liq = st.liq ∧ st1.crossed = st.crossed ∧ st1.crossings = st.crossings)
    (hamt1 : st1.totalIn + st1.totalFee + st1.remaining = amt)
    {nt : Int} {ini : Bool} {tg : Nat} (hns : NextSpec s.pool s.ticks win false lim st.tick nt ini)
    (htg : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg)
    (hrng : st1.sqrtP ≤ min tg lim ∧ st.sqrtP ≤ st1.sqrtP)
    {st3 : SwapSt} {chk : Bool} (h : SRpre s.pool false (arrayFor win nt s.pool.spacing) nt ini tg st.sqrtP st1 = Except.ok (st3, chk)) :
    LI s false lim amt st3 ∧ (chk = false → st3.crossings < 16) := by
  have hp : swapRestK s.pool false win (fun a => pure a) nt ini tg st.sqrtP st1 = Except.ok st3 := by
    rw [swapRestK_eq, h]
    cases chk <;> rfl
  refine ⟨tail_li_up (k := fun a => pure a) hI hl ?_ hli hcr hcont hst1 hamt1 hns htg hrng hp, fun hc => SRpre_cr ?_ h hc⟩
  · intro a b ha _ hab
    have e := pure_ok hab
    subst e
    exact ha
  · rw [hst1.2.2.2.2]
    exact hcr

end RomeDexClmmState.Proof
