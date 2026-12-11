-- The proofs about the state machine, part eighteen: two runs of the swap loop over arrays given in two lists give the same result when the lists differ only in arrays the walk does not need. The
-- loop is compared one iteration at a time: the walk's answers agree (or both end beyond the limit, which moves the swap the same way), the step and the tail are then the same computation, and the
-- state an iteration leaves is one the invariant holds for, so the rest of the loop is compared by the same argument.
import RomeDexClmmState.ProofNeeded

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

def clampTo (z : Bool) (tg lim : Nat) : Nat := if z then max tg lim else min tg lim

theorem contLim {s : State} {z : Bool} {lim amt : Nat} {st : SwapSt} (hli : LI s z lim amt st) (hc : 0 < st.remaining ∧ st.sqrtP ≠ lim) :
    (if z = true then lim < st.sqrtP else st.sqrtP < lim) := by
  cases z
  · exact Nat.lt_of_le_of_ne ((hli.diru rfl).2.1) hc.2
  · exact Nat.lt_of_le_of_ne ((hli.dirz rfl).1) (Ne.symm hc.2)

theorem prelude_any {s : State} {lim amt : Nat} {win : List Int} (z : Bool) (hI : Inv s) (hl : LimOk s z lim) (hamt : amt ≤ U128_MAX)
    {st : SwapSt} (hli : LI s z lim amt st) (hcont : if z = true then lim < st.sqrtP else st.sqrtP < lim)
    {nt : Int} {ini : Bool} (h1 : nextTarget s.pool st.ticks win st.tick z lim = Except.ok (nt, ini))
    {tg : Nat} (h2 : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg)
    {st1 : SwapSt} (h : stComp s.pool st (clampTo z tg lim) = Except.ok st1) :
    NextSpec s.pool s.ticks win z lim st.tick nt ini ∧
    (st1.ticks = st.ticks ∧ st1.tick = st.tick ∧ st1.liq = st.liq ∧ st1.crossed = st.crossed ∧ st1.crossings = st.crossings) ∧
    st1.totalIn + st1.totalFee + st1.remaining = amt ∧
    (if z = true then (max tg lim ≤ st1.sqrtP ∧ st1.sqrtP ≤ st.sqrtP) else (st1.sqrtP ≤ min tg lim ∧ st.sqrtP ≤ st1.sqrtP)) := by
  cases z
  · exact prelude_up hI hl hamt hli hcont h1 h2 h
  · exact prelude_z hI hl hamt hli hcont h1 h2 h

theorem tail_expose_any {s : State} {lim amt : Nat} {win : List Int} (z : Bool) (hI : Inv s) (hl : LimOk s z lim)
    {st st1 : SwapSt} (hli : LI s z lim amt st) (hcr : st.crossings < 16) (hcont : if z = true then lim < st.sqrtP else st.sqrtP < lim)
    (hst1 : st1.ticks = st.ticks ∧ st1.tick = st.tick ∧ st1.liq = st.liq ∧ st1.crossed = st.crossed ∧ st1.crossings = st.crossings)
    (hamt1 : st1.totalIn + st1.totalFee + st1.remaining = amt)
    {nt : Int} {ini : Bool} {tg : Nat} (hns : NextSpec s.pool s.ticks win z lim st.tick nt ini)
    (htg : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg)
    (hrng : if z = true then (max tg lim ≤ st1.sqrtP ∧ st1.sqrtP ≤ st.sqrtP) else (st1.sqrtP ≤ min tg lim ∧ st.sqrtP ≤ st1.sqrtP))
    {st3 : SwapSt} {chk : Bool} (h : SRpre s.pool z (arrayFor win nt s.pool.spacing) nt ini tg st.sqrtP st1 = Except.ok (st3, chk)) :
    LI s z lim amt st3 ∧ (chk = false → st3.crossings < 16) := by
  cases z
  · exact tail_expose_up hI hl hli hcr hcont hst1 hamt1 hns htg hrng h
  · exact tail_expose_z hI hl hli hcr hcont hst1 hamt1 hns htg hrng h

theorem arrayFor_of_mem {win : List Int} {tick : Int} {sp : Nat} (h : tickArrayStartIndex tick sp ∈ win) :
    arrayFor win tick sp = Except.ok (tickArrayStartIndex tick sp) := by
  unfold arrayFor
  dsimp only
  rw [if_pos (contains_iff.mpr h)]
  rfl

theorem SRpre_arr_false {pool : Pool} {z : Bool} {arr arr' : M Int} {nt : Int} {tg ss : Nat} {st1 : SwapSt} :
    SRpre pool z arr nt false tg ss st1 = SRpre pool z arr' nt false tg ss st1 := by
  unfold SRpre
  simp only [ite_false_eq]

theorem SRpre_ne {pool : Pool} {z : Bool} {arr : M Int} {nt : Int} {ini : Bool} {tg ss : Nat} {st1 : SwapSt} (hne : st1.sqrtP ≠ tg) :
    SRpre pool z arr nt ini tg ss st1 =
      if st1.sqrtP ≠ ss then (tickAtSqrtE st1.sqrtP >>= fun t => pure ({ st1 with tick := t }, false)) else pure (st1, false) := by
  unfold SRpre
  rw [if_neg hne]

theorem clamp_bey {z : Bool} {lim : Nat} {c : Int} (hb : BeyC z lim c) :
    (if z = true then max (sqrtAt (clampT c)) lim else min (sqrtAt (clampT c)) lim) = lim := by
  cases z
  · rw [BeyC_false] at hb
    simp only [Bool.false_eq_true, if_false]
    omega
  · rw [BeyC_true] at hb
    simp only [if_true]
    omega

theorem bind_ok_eq {α β : Type} (a : α) (f : α → M β) : ((Except.ok a : M α) >>= f) = f a := rfl

theorem sqrtAtTickE_clamp (c : Int) : sqrtAtTickE (max MIN_TICK (min MAX_TICK c)) = Except.ok (sqrtAt (clampT c)) := by
  have hmm : MIN_TICK ≤ MAX_TICK := by decide
  exact sqrtAtTickE_of_band ⟨by omega, by omega⟩

/-- Two runs of the walk from one state, over arrays in two lists that differ only in arrays the swap does not need, answer alike. -/
theorem nt_rel {s : State} {z : Bool} {lim amt : Nat} {st : SwapSt} {W W' : List Int} (hI : Inv s) (hli : LI s z lim amt st) (hcr : st.crossings < 16)
    (hsub : ∀ a ∈ W', a ∈ W) (hN : ∀ a ∈ W, a ∈ needed s z lim → a ∈ W') :
    NTrel z lim (nextTarget s.pool st.ticks W st.tick z lim) (nextTarget s.pool st.ticks W' st.tick z lim) := by
  have hs := hI.tier
  have hsp := tier_pos hs
  have hsp128 : (s.pool.spacing : Int) ≤ 128 := by rcases hs with h | h | h <;> omega
  have H := NTH_of hI (t2 := st.ticks) (fun t => (hli.ticks t).1)
  obtain ⟨a1, a2, a3⟩ := aligned_facts hs st.tick
  have htk := hli.tickr
  have hcmA : ∀ x : Int, x % (s.pool.spacing : Int) = 0 → (x + (s.pool.spacing : Int)) % (s.pool.spacing : Int) = 0 := by
    intro x hx
    rcases hs with h | h | h <;> simp only [h] at * <;> omega
  unfold nextTarget
  dsimp only
  cases z
  · simp only [ite_false_eq]
    have hmin : MIN_TICK - 128 ≤ Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) + (s.pool.spacing : Int) := by omega
    have hmax : Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) + (s.pool.spacing : Int) ≤ MAX_TICK + 128 := by omega
    obtain ⟨b1, b2⟩ := arr_bounds_w hs hmin hmax
    have hm := arr_mod_w hs hmin hmax
    have hK := K_up hI hli hcr
    refine CL (g := bitmapBits s.pool) H hsub hm b1 b2 (hcmA _ a3) ?_ ?_
    · intro hB hw hw'
      refine Classical.byContradiction (fun hnb => ?_)
      exact hw' (hN _ hw (hK.1 hB hnb))
    · intro a2' hn hns hw hw'
      refine Classical.byContradiction (fun hnb => ?_)
      exact hw' (hN _ hw (hK.2 a2' hn (fun t ht hwk => hns t (by rw [(hli.ticks t).1]; exact ht) hwk) hnb))
  · simp only [ite_true_eq]
    have hmin : MIN_TICK - 128 ≤ Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) := by omega
    have hmax : Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) ≤ MAX_TICK + 128 := by omega
    obtain ⟨b1, b2⟩ := arr_bounds_w hs hmin hmax
    have hm := arr_mod_w hs hmin hmax
    have hK := K_z hI hli hcr
    refine CL (g := bitmapBits s.pool) H hsub hm b1 b2 a3 ?_ ?_
    · intro hB hw hw'
      refine Classical.byContradiction (fun hnb => ?_)
      exact hw' (hN _ hw (hK.1 hB hnb))
    · intro a2' hn hns hw hw'
      refine Classical.byContradiction (fun hnb => ?_)
      exact hw' (hN _ hw (hK.2 a2' hn (fun t ht hwk => hns t (by rw [(hli.ticks t).1]; exact ht) hwk) hnb))

/-- When the walk's answers are the same, the tails (and so the rest of the loop) are the same. -/
theorem tail_cong_eq {s : State} {z : Bool} {lim amt f : Nat} {W W' : List Int} (hI : Inv s) (hl : LimOk s z lim)
    (IH : ∀ a : SwapSt, LI s z lim amt a → a.crossings < 16 → swapLoop s.pool z lim W f a = swapLoop s.pool z lim W' f a)
    {st st1 : SwapSt} (hli : LI s z lim amt st) (hcr : st.crossings < 16) (hcont : if z = true then lim < st.sqrtP else st.sqrtP < lim)
    (hst1 : st1.ticks = st.ticks ∧ st1.tick = st.tick ∧ st1.liq = st.liq ∧ st1.crossed = st.crossed ∧ st1.crossings = st.crossings)
    (hamt1 : st1.totalIn + st1.totalFee + st1.remaining = amt)
    {nt : Int} {ini : Bool} {tg : Nat} (hns : NextSpec s.pool s.ticks W z lim st.tick nt ini) (hns' : NextSpec s.pool s.ticks W' z lim st.tick nt ini)
    (htg : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg)
    (hrng : if z = true then (max tg lim ≤ st1.sqrtP ∧ st1.sqrtP ≤ st.sqrtP) else (st1.sqrtP ≤ min tg lim ∧ st.sqrtP ≤ st1.sqrtP)) :
    swapRestK s.pool z W (swapLoop s.pool z lim W f) nt ini tg st.sqrtP st1 =
      swapRestK s.pool z W' (swapLoop s.pool z lim W' f) nt ini tg st.sqrtP st1 := by
  rw [swapRestK_eq, swapRestK_eq]
  have harr : SRpre s.pool z (arrayFor W nt s.pool.spacing) nt ini tg st.sqrtP st1 = SRpre s.pool z (arrayFor W' nt s.pool.spacing) nt ini tg st.sqrtP st1 := by
    cases ini
    · exact SRpre_arr_false
    · obtain ⟨_, _, _, hw1, _⟩ := hns.1 rfl
      obtain ⟨_, _, _, hw2, _⟩ := hns'.1 rfl
      rw [arrayFor_of_mem hw1, arrayFor_of_mem hw2]
  rw [harr]
  unfold bindK
  apply bind_congr_ok
  rintro ⟨st3, chk⟩ hres
  by_cases hchk : chk = true
  · simp only [hchk, if_true]
  · have hchk' : chk = false := by simpa using hchk
    subst hchk'
    obtain ⟨hli3, hcr3⟩ := tail_expose_any z hI hl hli hcr hcont hst1 hamt1 hns' htg hrng hres
    simp only [Bool.false_eq_true, if_false]
    exact IH st3 hli3 (hcr3 rfl)

/-- When the walk's answers both end beyond the limit, the step goes to the limit, and the tails are the same. -/
theorem tail_cong_bey {s : State} {z : Bool} {lim amt f : Nat} {W W' : List Int} (hI : Inv s) (hl : LimOk s z lim)
    (IH : ∀ a : SwapSt, LI s z lim amt a → a.crossings < 16 → swapLoop s.pool z lim W f a = swapLoop s.pool z lim W' f a)
    {st st1 : SwapSt} (hli : LI s z lim amt st) (hcr : st.crossings < 16) (hcont : if z = true then lim < st.sqrtP else st.sqrtP < lim)
    (hst1 : st1.ticks = st.ticks ∧ st1.tick = st.tick ∧ st1.liq = st.liq ∧ st1.crossed = st.crossed ∧ st1.crossings = st.crossings)
    (hamt1 : st1.totalIn + st1.totalFee + st1.remaining = amt)
    {nt : Int} {ini : Bool} {tg : Nat} (hns : NextSpec s.pool s.ticks W z lim st.tick nt ini)
    (htg : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg)
    (hrng : if z = true then (max tg lim ≤ st1.sqrtP ∧ st1.sqrtP ≤ st.sqrtP) else (st1.sqrtP ≤ min tg lim ∧ st.sqrtP ≤ st1.sqrtP))
    (hne : st1.sqrtP ≠ tg) {nt' : Int} {ini' : Bool} {tg' : Nat} (hne' : st1.sqrtP ≠ tg') :
    swapRestK s.pool z W (swapLoop s.pool z lim W f) nt ini tg st.sqrtP st1 =
      swapRestK s.pool z W' (swapLoop s.pool z lim W' f) nt' ini' tg' st.sqrtP st1 := by
  unfold swapRestK
  rw [if_neg hne, if_neg hne']
  by_cases hmv : st1.sqrtP ≠ st.sqrtP
  · rw [if_pos hmv, if_pos hmv]
    apply bind_congr_ok
    intro t ht
    have hres : SRpre s.pool z (arrayFor W nt s.pool.spacing) nt ini tg st.sqrtP st1 = Except.ok ({ st1 with tick := t }, false) := by
      rw [SRpre_ne hne, if_pos hmv, ht]
      rfl
    obtain ⟨hli3, hcr3⟩ := tail_expose_any z hI hl hli hcr hcont hst1 hamt1 hns htg hrng hres
    exact IH _ hli3 (hcr3 rfl)
  · rw [if_neg hmv, if_neg hmv]
    have hres : SRpre s.pool z (arrayFor W nt s.pool.spacing) nt ini tg st.sqrtP st1 = Except.ok (st1, false) := by
      rw [SRpre_ne hne, if_neg hmv]
      rfl
    obtain ⟨hli3, hcr3⟩ := tail_expose_any z hI hl hli hcr hcont hst1 hamt1 hns htg hrng hres
    exact IH _ hli3 (hcr3 rfl)

theorem loop_cong {s : State} {z : Bool} {lim amt : Nat} {W W' : List Int} (hI : Inv s) (hl : LimOk s z lim) (hamt : amt ≤ U128_MAX)
    (hsub : ∀ a ∈ W', a ∈ W) (hN : ∀ a ∈ W, a ∈ needed s z lim → a ∈ W') :
    ∀ (f : Nat) (st : SwapSt), LI s z lim amt st → st.crossings < 16 → swapLoop s.pool z lim W f st = swapLoop s.pool z lim W' f st := by
  intro f
  induction f with
  | zero =>
    intro st _ _
    unfold swapLoop
    rfl
  | succ f ih =>
    intro st hli hcr
    rw [swapLoop_succ_S, swapLoop_succ_S]
    unfold swapIterS
    by_cases hc : ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim)
    · rw [if_pos hc, if_pos hc]
    · rw [if_neg hc, if_neg hc]
      have hc' : 0 < st.remaining ∧ st.sqrtP ≠ lim := Decidable.not_not.mp hc
      have hcont := contLim hli hc'
      have IH : ∀ a : SwapSt, LI s z lim amt a → a.crossings < 16 → swapLoop s.pool z lim W f a = swapLoop s.pool z lim W' f a :=
        fun a ha hca => ih a ha hca
      rcases nt_rel hI hli hcr hsub hN with heq | ⟨p, q, hp, hq, hbp, hbq⟩
      · rw [heq]
        apply bind_congr_ok
        rintro ⟨nt, ini⟩ hr
        have hr1 : nextTarget s.pool st.ticks W st.tick z lim = Except.ok (nt, ini) := by rw [heq]; exact hr
        dsimp only
        apply bind_congr_ok
        intro tg htg
        apply bind_congr_ok
        intro st1 hst1
        obtain ⟨hns, hshape, hamt1, hrng⟩ := prelude_any z hI hl hamt hli hcont hr1 htg hst1
        obtain ⟨hns', _⟩ := prelude_any (win := W') z hI hl hamt hli hcont hr htg hst1
        exact tail_cong_eq hI hl IH hli hcr hcont hshape hamt1 hns hns' htg hrng
      · obtain ⟨nt, ini⟩ := p
        obtain ⟨nt', ini'⟩ := q
        rw [hp, hq]
        simp only [bind_ok_eq]
        try dsimp only
        rw [sqrtAtTickE_clamp nt, sqrtAtTickE_clamp nt']
        simp only [bind_ok_eq]
        rw [clamp_bey hbp, clamp_bey hbq]
        apply bind_congr_ok
        intro st1 hst1
        have hBp : BeyC z lim nt := hbp
        have hBq : BeyC z lim nt' := hbq
        have htgE : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok (sqrtAt (clampT nt)) := sqrtAtTickE_clamp nt
        have hst1' : stComp s.pool st (clampTo z (sqrtAt (clampT nt)) lim) = Except.ok st1 := by
          unfold clampTo
          rw [clamp_bey hbp]
          exact hst1
        obtain ⟨hns, hshape, hamt1, hrng⟩ := prelude_any z hI hl hamt hli hcont hp htgE hst1'
        have hne1 : st1.sqrtP ≠ sqrtAt (clampT nt) ∧ st1.sqrtP ≠ sqrtAt (clampT nt') := by
          cases z
          · rw [BeyC_false] at hBp hBq
            simp only [Bool.false_eq_true, if_false] at hrng
            exact ⟨by omega, by omega⟩
          · rw [BeyC_true] at hBp hBq
            simp only [if_true] at hrng
            exact ⟨by omega, by omega⟩
        exact tail_cong_bey hI hl IH hli hcr hcont hshape hamt1 hns htgE hrng hne1.1 hne1.2

end RomeDexClmmState.Proof
