-- The proofs about the state machine, part thirty-two: the number of arrays a swap reads is at most the bound taken from one run of the engine over all of `needed` (`arraysBound`, Spec.lean). The swap's walk stops, at the latest, in the array
-- of the first initialized tick the run did not cross: every iteration of the loop looks for the first initialized tick from the current tick on, and that tick is either crossed by the run or is the first one it did not cross, so the walk
-- never reads an array past that one. Two runs of the loop over a list and over its part up to that array are the same computation, and so the engine over that part returns the run's result.
import RomeDexClmmState.ProofFuel

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem arr_mono {sp : Nat} (hs : IsTier sp) {a b : Int} (h1 : MIN_TICK - 128 ≤ a) (h2 : b ≤ MAX_TICK + 128) (hab : a ≤ b) :
    tickArrayStartIndex a sp ≤ tickArrayStartIndex b sp := by
  have hma := arr_mod_w hs h1 (by omega)
  have hmb := arr_mod_w hs (by omega) h2
  obtain ⟨a1, a2⟩ := arr_bounds_w hs h1 (by omega)
  obtain ⟨b1, b2⟩ := arr_bounds_w hs (by omega) h2
  refine Classical.byContradiction (fun hc => ?_)
  have h3 := lt_mod hs hmb hma (by omega)
  omega

theorem aligned_add {sp : Nat} (hs : IsTier sp) {x : Int} (hx : x % (sp : Int) = 0) : (x + (sp : Int)) % (sp : Int) = 0 := by
  rcases hs with h | h | h <;> simp only [h] at hx ⊢ <;> omega

/-- The walk over a list and over a part of it, from a tick on the side of `T` (an initialized tick), answer alike when the part holds every array of the list that is at or before the array of `T`. -/
theorem nt_rel_take {s : State} {z : Bool} {lim amt : Nat} {st : SwapSt} {W W' : List Int} (hI : Inv s) (hli : LI s z lim amt st)
    (hsub : ∀ a ∈ W', a ∈ W) {T : Int} (hT : 0 < (s.ticks T).gross)
    (hTt : if z = true then T ≤ st.tick else st.tick < T)
    (hN : ∀ a ∈ W, ¬ SBef z (tickArrayStartIndex T s.pool.spacing) a → a ∈ W') :
    NTrel z lim (nextTarget s.pool st.ticks W st.tick z lim) (nextTarget s.pool st.ticks W' st.tick z lim) := by
  have hs := hI.tier
  have hsp := tier_pos hs
  have hsp128 : (s.pool.spacing : Int) ≤ 128 := by rcases hs with h | h | h <;> omega
  have H := NTH_of hI (t2 := st.ticks) (fun t => (hli.ticks t).1)
  have hTst : 0 < (st.ticks T).gross := by rw [(hli.ticks T).1]; exact hT
  obtain ⟨hTal, hTlo, hThi⟩ := H.al T hTst
  have hbI : arrayInitialized s.pool (tickArrayStartIndex T s.pool.spacing) = true := (H.bm _).mpr ⟨T, rfl, hTst⟩
  obtain ⟨a1, a2, a3⟩ := aligned_facts hs st.tick
  have htk := hli.tickr
  unfold nextTarget
  dsimp only
  cases z
  · simp only [Bool.false_eq_true, if_false] at hTt
    simp only [ite_false_eq]
    have hmin : MIN_TICK - 128 ≤ Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) + (s.pool.spacing : Int) := by omega
    have hmax : Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) + (s.pool.spacing : Int) ≤ MAX_TICK + 128 := by omega
    obtain ⟨b1, b2⟩ := arr_bounds_w hs hmin hmax
    have hm := arr_mod_w hs hmin hmax
    have hcT : Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) + (s.pool.spacing : Int) ≤ T := aligned_ge hs hTal hTt
    have hAT := arr_mono hs hmin (by omega : T ≤ MAX_TICK + 128) hcT
    refine CL (g := bitmapBits s.pool) H hsub hm b1 b2 (aligned_add hs a3) ?_ ?_
    · intro hB hw hw'
      exfalso
      apply hw'
      refine hN _ hw ?_
      intro hb
      rw [sbef_false] at hb
      omega
    · intro a2' hn hns hw hw'
      exfalso
      apply hw'
      have hne := hns T hTst ((walk_false _ _).mpr hcT)
      obtain ⟨n, hn1, hle⟩ := nia_exists (z := false) hs hm hbI (by simp only [Bool.false_eq_true, if_false]; omega)
      simp only [Bool.false_eq_true, if_false] at hle
      rw [hn1] at hn
      have hab := Option.some.inj hn
      refine hN _ hw ?_
      intro hb
      rw [sbef_false] at hb
      omega
  · simp only [if_true] at hTt
    simp only [ite_true_eq, ite_true]
    have hmin : MIN_TICK - 128 ≤ Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) := by omega
    have hmax : Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) ≤ MAX_TICK + 128 := by omega
    obtain ⟨b1, b2⟩ := arr_bounds_w hs hmin hmax
    have hm := arr_mod_w hs hmin hmax
    have hcT : T ≤ Int.ediv st.tick (s.pool.spacing : Int) * (s.pool.spacing : Int) := aligned_le hs hTal hTt
    have hAT := arr_mono hs (by omega : MIN_TICK - 128 ≤ T) hmax hcT
    refine CL (g := bitmapBits s.pool) H hsub hm b1 b2 a3 ?_ ?_
    · intro hB hw hw'
      exfalso
      apply hw'
      refine hN _ hw ?_
      intro hb
      rw [sbef_true] at hb
      omega
    · intro a2' hn hns hw hw'
      exfalso
      apply hw'
      have hne := hns T hTst ((walk_true _ _).mpr hcT)
      obtain ⟨n, hn1, hle⟩ := nia_exists (z := true) hs hm hbI (by simp only [if_true]; omega)
      simp only [if_true] at hle
      rw [hn1] at hn
      have hab := Option.some.inj hn
      refine hN _ hw ?_
      intro hb
      rw [sbef_true] at hb
      omega

/-- What the tail of an iteration keeps of the list of crossed ticks. -/
theorem sw_SRpre_crossed {pool : Pool} {z : Bool} {arr : M Int} {nt : Int} {ini : Bool} {tg ss : Nat} {st1 st3 : SwapSt} {chk : Bool}
    (h : SRpre pool z arr nt ini tg ss st1 = Except.ok (st3, chk)) : ∀ t ∈ st1.crossed, t ∈ st3.crossed := by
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
      exact fun t ht => ht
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
        exact fun t ht => List.mem_append_left _ ht
  · rw [if_neg hT] at h
    by_cases hmv : st1.sqrtP ≠ ss
    · rw [if_pos hmv] at h
      obtain ⟨tk, hs1, h⟩ := bind_ok h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact fun t ht => ht
    · rw [if_neg hmv] at h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact fun t ht => ht

/-- The ticks a run of the loop crossed stay crossed. -/
theorem loop_crossed_mono {s : State} {z : Bool} {lim amt : Nat} {win : List Int} (hI : Inv s) (hl : LimOk s z lim) (hamt : amt ≤ U128_MAX) :
    ∀ (f : Nat) (st res : SwapSt), LI s z lim amt st → st.crossings < 16 → swapLoop s.pool z lim win f st = Except.ok res →
      ∀ t ∈ st.crossed, t ∈ res.crossed := by
  intro f
  induction f with
  | zero =>
    intro st res _ _ h
    unfold swapLoop at h
    exact (throw_ne_ok h).elim
  | succ f ih =>
    intro st res hli hcr h
    rw [swapLoop_succ_S] at h
    unfold swapIterS at h
    by_cases hc : ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim)
    · rw [if_pos hc] at h
      have e := pure_ok h
      subst e
      exact fun t ht => ht
    · rw [if_neg hc] at h
      have hc' : 0 < st.remaining ∧ st.sqrtP ≠ lim := Decidable.not_not.mp hc
      have hcont := contLim hli hc'
      obtain ⟨⟨nt, ini⟩, h1, h⟩ := bind_ok h
      obtain ⟨tg, h2, h⟩ := bind_ok h
      obtain ⟨st1, h3, h⟩ := bind_ok h
      obtain ⟨hns, hst1, hamt1, hrng⟩ := prelude_any z hI hl hamt hli hcont h1 h2 h3
      rw [swapRestK_eq] at h
      unfold bindK at h
      obtain ⟨⟨st3, chk⟩, hsr, h⟩ := bind_ok h
      try dsimp only at h
      have hsub := sw_SRpre_crossed hsr
      have hcr1 : st1.crossed = st.crossed := hst1.2.2.2.1
      by_cases hch : chk = true
      · rw [if_pos hch] at h
        have e := pure_ok h
        subst e
        exact fun t ht => hsub t (by rw [hcr1]; exact ht)
      · rw [if_neg hch] at h
        have hch' : chk = false := by simpa using hch
        subst hch'
        obtain ⟨hli3, hcr3⟩ := tail_expose_any z hI hl hli hcr hcont hst1 hamt1 hns h2 hrng hsr
        exact fun t ht => ih st3 res hli3 (hcr3 rfl) h t (hsub t (by rw [hcr1]; exact ht))

/-- A run of the swap loop over a list that returns, without crossing the tick `T` (an initialized tick on the swap's way), is also a run over any part of the list that holds every array of it at or before the array of `T`, with the same result. -/
theorem loop_take {s : State} {z : Bool} {lim amt : Nat} {W W' : List Int} (hI : Inv s) (hl : LimOk s z lim) (hamt : amt ≤ U128_MAX)
    (hsub : ∀ a ∈ W', a ∈ W) {T : Int} (hT : 0 < (s.ticks T).gross) (hTc : if z = true then T ≤ s.pool.cur else s.pool.cur < T)
    (hN : ∀ a ∈ W, ¬ SBef z (tickArrayStartIndex T s.pool.spacing) a → a ∈ W') :
    ∀ (f : Nat) (st res : SwapSt), LI s z lim amt st → st.crossings < 16 → swapLoop s.pool z lim W f st = Except.ok res →
      T ∉ res.crossed → swapLoop s.pool z lim W' f st = Except.ok res := by
  intro f
  induction f with
  | zero =>
    intro st res _ _ h _
    unfold swapLoop at h
    exact (throw_ne_ok h).elim
  | succ f ih =>
    intro st res hli hcr h hTr
    have hTst : T ∉ st.crossed := fun hin => hTr (loop_crossed_mono hI hl hamt (f + 1) st res hli hcr h T hin)
    have hTt : if z = true then T ≤ st.tick else st.tick < T := by
      cases z
      · simp only [Bool.false_eq_true, if_false] at hTc ⊢
        refine Classical.byContradiction (fun hh => hTst ((hli.cmem T).mpr ⟨hT, Or.inr ⟨rfl, hTc, by omega⟩⟩))
      · simp only [if_true] at hTc ⊢
        refine Classical.byContradiction (fun hh => hTst ((hli.cmem T).mpr ⟨hT, Or.inl ⟨rfl, by omega, hTc⟩⟩))
    rw [swapLoop_succ_S s.pool z lim W f st] at h
    unfold swapIterS at h
    by_cases hc : ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim)
    · rw [if_pos hc] at h
      rw [swapLoop_succ_S s.pool z lim W' f st]
      unfold swapIterS
      rw [if_pos hc]
      exact h
    · rw [if_neg hc] at h
      have hc' : 0 < st.remaining ∧ st.sqrtP ≠ lim := Decidable.not_not.mp hc
      have hcont := contLim hli hc'
      obtain ⟨⟨nt, ini⟩, h1, h⟩ := bind_ok h
      obtain ⟨tg, h2, h⟩ := bind_ok h
      obtain ⟨st1, h3, h⟩ := bind_ok h
      obtain ⟨hns, hst1, hamt1, hrng⟩ := prelude_any z hI hl hamt hli hcont h1 h2 h3
      rw [swapRestK_eq] at h
      unfold bindK at h
      obtain ⟨⟨st3, chk⟩, hsr, h⟩ := bind_ok h
      try dsimp only at h
      have key : ∀ (nt' : Int) (ini' : Bool) (tg' : Nat),
          nextTarget s.pool st.ticks W' st.tick z lim = Except.ok (nt', ini') →
          sqrtAtTickE (max MIN_TICK (min MAX_TICK nt')) = Except.ok tg' →
          stComp s.pool st (clampTo z tg' lim) = Except.ok st1 →
          SRpre s.pool z (arrayFor W' nt' s.pool.spacing) nt' ini' tg' st.sqrtP st1 = Except.ok (st3, chk) →
          swapLoop s.pool z lim W' (f + 1) st = Except.ok res := by
        intro nt' ini' tg' k1 k2 k3 k4
        rw [swapLoop_succ_S s.pool z lim W' f st]
        unfold swapIterS
        rw [if_neg hc]
        refine bind_ok_of k1 ?_
        try dsimp only
        refine bind_ok_of k2 ?_
        try dsimp only
        refine bind_ok_of k3 ?_
        try dsimp only
        rw [swapRestK_eq]
        unfold bindK
        refine bind_ok_of k4 ?_
        try dsimp only
        by_cases hch : chk = true
        · rw [if_pos hch] at h ⊢
          exact h
        · rw [if_neg hch] at h ⊢
          have hch' : chk = false := by simpa using hch
          subst hch'
          obtain ⟨hli3, hcr3⟩ := tail_expose_any z hI hl hli hcr hcont hst1 hamt1 hns h2 hrng hsr
          exact ih st3 res hli3 (hcr3 rfl) h hTr
      rcases nt_rel_take hI hli hsub hT hTt hN with heq | ⟨p, q, hp, hq, hbp, hbq⟩
      · have h1' : nextTarget s.pool st.ticks W' st.tick z lim = Except.ok (nt, ini) := by rw [← heq]; exact h1
        obtain ⟨hns', _⟩ := prelude_any (win := W') z hI hl hamt hli hcont h1' h2 h3
        have harr : SRpre s.pool z (arrayFor W' nt s.pool.spacing) nt ini tg st.sqrtP st1 =
            SRpre s.pool z (arrayFor W nt s.pool.spacing) nt ini tg st.sqrtP st1 := by
          cases ini
          · exact SRpre_arr_false
          · obtain ⟨_, _, _, hw1, _⟩ := hns.1 rfl
            obtain ⟨_, _, _, hw2, _⟩ := hns'.1 rfl
            rw [arrayFor_of_mem hw1, arrayFor_of_mem hw2]
        exact key nt ini tg h1' h2 h3 (harr.trans hsr)
      · have hpe : p = (nt, ini) := Except.ok.inj (hp.symm.trans h1)
        subst hpe
        obtain ⟨nt', ini'⟩ := q
        have hBp : BeyC z lim nt := hbp
        have hBq : BeyC z lim nt' := hbq
        have e2 : tg = sqrtAt (clampT nt) := by
          have h2' := h2
          rw [sqrtAtTickE_clamp nt] at h2'
          exact (Except.ok.inj h2').symm
        subst e2
        rw [clamp_bey hBp] at h3
        have hne1 : st1.sqrtP ≠ sqrtAt (clampT nt) ∧ st1.sqrtP ≠ sqrtAt (clampT nt') := by
          cases z
          · rw [BeyC_false] at hBp hBq
            simp only [Bool.false_eq_true, if_false] at hrng
            exact ⟨by omega, by omega⟩
          · rw [BeyC_true] at hBp hBq
            simp only [if_true] at hrng
            exact ⟨by omega, by omega⟩
        have hsr1 := hsr
        rw [SRpre_ne hne1.1] at hsr1
        have hsr' : SRpre s.pool z (arrayFor W' nt' s.pool.spacing) nt' ini' (sqrtAt (clampT nt')) st.sqrtP st1 = Except.ok (st3, chk) := by
          rw [SRpre_ne hne1.2]
          exact hsr1
        have hst1' : stComp s.pool st (clampTo z (sqrtAt (clampT nt')) lim) = Except.ok st1 := by
          unfold clampTo
          rw [clamp_bey hBq]
          exact h3
        exact key nt' ini' (sqrtAt (clampT nt')) hq (sqrtAtTickE_clamp nt') hst1' hsr'

/-- The engine over a part of a list of arrays returns the run over the list, when the run did not cross `T`. -/
theorem engine_take {s : State} {z : Bool} {amt lim : Nat} (hI : Inv s) (hamt : amt ≤ U128_MAX) {W W' : List Int} (hsub : ∀ a ∈ W', a ∈ W)
    {T : Int} (hT : 0 < (s.ticks T).gross) (hTc : if z = true then T ≤ s.pool.cur else s.pool.cur < T)
    (hN : ∀ a ∈ W, ¬ SBef z (tickArrayStartIndex T s.pool.spacing) a → a ∈ W') {r : SwapRes}
    (hr : swapEngine s.pool s.ticks W z amt lim = Except.ok r) (hTr : T ∉ r.crossed) :
    swapEngine s.pool s.ticks W' z amt lim = Except.ok r := by
  by_cases h0 : amt = 0
  · subst h0
    rw [swapEngine_zero_amt] at hr
    exact (throw_ne_ok hr).elim
  by_cases hv : (!(if z = true then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < s.pool.sqrtP) else decide (s.pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE))) = true
  · rw [swapEngine_bad_lim h0 hv] at hr
    exact (throw_ne_ok hr).elim
  have hl := limOk_of hv
  rw [swapEngine_loop (W := W) h0 hv] at hr
  rw [swapEngine_loop (W := W') h0 hv]
  obtain ⟨st, h1, h2⟩ := bind_ok hr
  have hTst : T ∉ st.crossed := by
    unfold engTail at h2
    by_cases hc : st.totalIn > U64_MAX ∨ st.totalFee > U64_MAX ∨ st.totalOut > U64_MAX
    · rw [if_pos hc] at h2
      exact (throw_bind h2).elim
    · rw [if_neg hc] at h2
      have e := pure_ok h2
      subst e
      exact hTr
  have e := loop_take hI hl hamt hsub hT hTc hN 40 (swapInit s.pool s.ticks z amt) st (LI_init hI hl) (by show 0 < 16; decide) h1 hTst
  exact bind_ok_of e h2

theorem leastWith_le_of : ∀ (n : Nat) (p : Nat → Bool) (m : Nat), m ≤ n → p m = true → leastWith p n ≤ m := by
  intro n
  induction n with
  | zero =>
    intro p m hm hp
    simp [leastWith]
  | succ n ih =>
    intro p m hm hp
    cases m with
    | zero =>
      simp [leastWith, hp]
    | succ m' =>
      unfold leastWith
      by_cases h0 : p 0 = true
      · rw [if_pos h0]
        omega
      · rw [if_neg h0]
        have h3 := ih (fun k => p (k + 1)) m' (by omega) hp
        omega

theorem posOf_lt_length : ∀ (N : List Int) (a : Int), a ∈ N → posOf a N < N.length
  | [], a, h => by simp at h
  | b :: l, a, h => by
    simp only [posOf]
    by_cases hb : b = a
    · rw [if_pos hb]
      simp
    · rw [if_neg hb]
      have hl : a ∈ l := by
        rcases List.mem_cons.mp h with h1 | h1
        · exact absurd h1.symm hb
        · exact h1
      have h3 := posOf_lt_length l a hl
      simp only [List.length_cons]
      omega

theorem mem_of_posOf_lt : ∀ (N : List Int) (a : Int), posOf a N < N.length → a ∈ N
  | [], a, h => by simp [posOf] at h
  | b :: l, a, h => by
    simp only [posOf] at h
    by_cases hb : b = a
    · rw [hb]
      exact List.mem_cons_self
    · rw [if_neg hb] at h
      simp only [List.length_cons] at h
      exact List.mem_cons_of_mem _ (mem_of_posOf_lt l a (by omega))

theorem take_prefix_mem (R : Int → Int → Prop) :
    ∀ (N : List Int), N.Pairwise R → (∀ a b, R a b → ¬ R b a) → ∀ (aT : Int), aT ∈ N → ∀ a ∈ N, ¬ R aT a → a ∈ N.take (posOf aT N + 1) := by
  intro N
  induction N with
  | nil =>
    intro _ _ aT h
    simp at h
  | cons b N' ih =>
    intro hp hasym aT haT a ha hn
    obtain ⟨hbN', hN'⟩ := List.pairwise_cons.mp hp
    by_cases hb : b = aT
    · have hpos : posOf aT (b :: N') = 0 := by simp [posOf, hb]
      rw [hpos]
      rcases List.mem_cons.mp ha with h1 | h1
      · simp [h1]
      · exfalso
        apply hn
        rw [← hb]
        exact hbN' a h1
    · have hpos : posOf aT (b :: N') = posOf aT N' + 1 := by simp [posOf, hb]
      rw [hpos]
      rcases List.mem_cons.mp ha with h1 | h1
      · rw [h1]
        simp
      · have haT' : aT ∈ N' := by
          rcases List.mem_cons.mp haT with h2 | h2
          · exact absurd h2.symm hb
          · exact h2
        have h3 := ih hN' hasym aT haT' a h1 hn
        simp only [List.take_succ_cons, List.mem_cons]
        exact Or.inr h3

theorem walkTicks_facts {s : State} (hI : Inv s) {z : Bool} {t : Int} (h : t ∈ walkTicks s z) :
    0 < (s.ticks t).gross ∧ (if z = true then t ≤ firstCandidate s z else firstCandidate s z ≤ t) := by
  unfold walkTicks at h
  cases z
  · simp only [Bool.false_eq_true, if_false, ↓reduceIte] at h ⊢
    have h3 := List.mem_filter.mp h
    exact ⟨(mem_allInit hI t).mp h3.1, by simpa using h3.2⟩
  · simp only [if_true, ↓reduceIte] at h ⊢
    have h3 := List.mem_filter.mp (List.mem_reverse.mp h)
    exact ⟨(mem_allInit hI t).mp h3.1, by simpa using h3.2⟩

/-- The number of arrays a swap of `amt` reads is at most the bound taken from the run over all of `needed`. -/
theorem arraysForAmount_le_bound {s : State} (hI : Inv s) {z : Bool} {amt L : Nat} (hamt : amt ≤ U128_MAX)
    (hle : arraysForAmount s z amt L ≤ (needed s z L).length) : arraysForAmount s z amt L ≤ arraysBound s z amt L := by
  unfold arraysBound
  cases hE : swapEngine s.pool s.ticks (needed s z L) z amt L with
  | error e => exact hle
  | ok r =>
    dsimp only
    cases hu : firstUncrossed s z r.crossed with
    | none => exact hle
    | some t =>
      show arraysForAmount s z amt L ≤ min (needed s z L).length (posOf (tickArrayStartIndex t s.pool.spacing) (needed s z L) + 1)
      refine Nat.le_min.mpr ⟨hle, ?_⟩
      by_cases hbig : (needed s z L).length ≤ posOf (tickArrayStartIndex t s.pool.spacing) (needed s z L) + 1
      · omega
      · have hlt : posOf (tickArrayStartIndex t s.pool.spacing) (needed s z L) < (needed s z L).length := by omega
        have haT := mem_of_posOf_lt _ _ hlt
        have htw : t ∈ walkTicks s z := List.mem_of_find?_eq_some hu
        obtain ⟨hgt, hdir⟩ := walkTicks_facts hI htw
        have hfs := List.find?_some hu
        have hTr : t ∉ r.crossed := by simpa using hfs
        have hTc : if z = true then t ≤ s.pool.cur else s.pool.cur < t := by
          obtain ⟨c1, c2, c3⟩ := aligned_facts hI.tier s.pool.cur
          cases z
          · rw [fc_false] at hdir
            simp only [Bool.false_eq_true, if_false] at hdir ⊢
            omega
          · rw [fc_true] at hdir
            simp only [if_true] at hdir ⊢
            omega
        have hW' : swapEngine s.pool s.ticks ((needed s z L).take (posOf (tickArrayStartIndex t s.pool.spacing) (needed s z L) + 1)) z amt L = Except.ok r :=
          engine_take hI hamt (fun a ha => List.mem_of_mem_take ha) hgt hTc
            (fun a ha hna => take_prefix_mem (SBef z) (needed s z L) (needed_sorted hI z L) (fun a b h1 => sbef_asym z h1)
              (tickArrayStartIndex t s.pool.spacing) haT a ha hna) hE hTr
        have hp : (fun k => !isArrayRefusal (swapEngine s.pool s.ticks ((needed s z L).take k) z amt L))
            (posOf (tickArrayStartIndex t s.pool.spacing) (needed s z L) + 1) = true := by
          show (!isArrayRefusal (swapEngine s.pool s.ticks ((needed s z L).take (posOf (tickArrayStartIndex t s.pool.spacing) (needed s z L) + 1)) z amt L)) = true
          rw [hW']
          try simp [isArrayRefusal]
        exact leastWith_le_of (needed s z L).length (fun k => !isArrayRefusal (swapEngine s.pool s.ticks ((needed s z L).take k) z amt L))
          (posOf (tickArrayStartIndex t s.pool.spacing) (needed s z L) + 1) (by omega) hp

end RomeDexClmmState.Proof
