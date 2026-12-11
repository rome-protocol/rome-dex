-- The proofs about the state machine, part eight: what one run of the swap loop keeps.
import RomeDexClmmState.ProofLsum

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- What the swap loop keeps, relative to the state `s` the swap started from. -/
structure LI (s : State) (z : Bool) (lim amt : Nat) (st : SwapSt) : Prop where
  ticks : ∀ t, (st.ticks t).gross = (s.ticks t).gross ∧ (st.ticks t).net = (s.ticks t).net
  band : MIN_SQRT_PRICE ≤ st.sqrtP ∧ st.sqrtP ≤ MAX_SQRT_PRICE
  tickr : MIN_TICK - 1 ≤ st.tick ∧ st.tick ≤ MAX_TICK
  coh : sqrtAt st.tick ≤ st.sqrtP ∧ (st.tick < MAX_TICK → st.sqrtP ≤ sqrtAt (st.tick + 1))
  liq : st.liq = Lsum s.positions st.tick ∧ st.liq ≤ U128_MAX
  dirz : z = true → lim ≤ st.sqrtP ∧ st.sqrtP ≤ s.pool.sqrtP ∧ st.tick ≤ s.pool.cur
  diru : z = false → s.pool.sqrtP ≤ st.sqrtP ∧ st.sqrtP ≤ lim ∧ s.pool.cur ≤ st.tick
  amt : st.totalIn + st.totalFee + st.remaining = amt
  cmem : ∀ t, t ∈ st.crossed ↔ (0 < (s.ticks t).gross ∧
    ((z = true ∧ st.tick < t ∧ t ≤ s.pool.cur) ∨ (z = false ∧ s.pool.cur < t ∧ t ≤ st.tick)))
  cord : (z = true → st.crossed.Pairwise (fun a b => b < a)) ∧ (z = false → st.crossed.Pairwise (fun a b => a < b))
  clim : ∀ t ∈ st.crossed, (z = true → lim ≤ sqrtAt t) ∧ (z = false → sqrtAt t ≤ lim)
  cnt : st.crossings = st.crossed.length ∧ st.crossings ≤ 16

theorem sqrt_u128 : MAX_SQRT_PRICE ≤ U128_MAX := by decide

/-- The limit of a swap the engine accepts. -/
def LimOk (s : State) (z : Bool) (lim : Nat) : Prop :=
  (z = true → MIN_SQRT_PRICE ≤ lim ∧ lim < s.pool.sqrtP) ∧ (z = false → s.pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE)

/-- The state of the loop before its first step (`engine::swap`). -/
def swapInit (pool : Pool) (ticks : Int → Tick) (z : Bool) (amt : Nat) : SwapSt :=
  { ticks := ticks, sqrtP := pool.sqrtP, tick := pool.cur, liq := pool.liq, fgIn := (if z then pool.fg0 else pool.fg1),
    remaining := amt, totalIn := 0, totalOut := 0, totalFee := 0, crossings := 0, steps := [], crossed := [] }

theorem LI_init {s : State} (hI : Inv s) {z : Bool} {lim amt : Nat} (hl : LimOk s z lim) :
    LI s z lim amt (swapInit s.pool s.ticks z amt) := by
  obtain ⟨c1, c2, c3, c4, c5, c6⟩ := hI.price
  unfold swapInit
  refine
    { ticks := fun t => ⟨rfl, rfl⟩
      band := ⟨c3, c4⟩
      tickr := ⟨by show MIN_TICK - 1 ≤ s.pool.cur; omega, c2⟩
      coh := ⟨c5, c6⟩
      liq := hI.liq
      dirz := fun hz => ⟨Nat.le_of_lt (hl.1 hz).2, Nat.le_refl _, Int.le_refl _⟩
      diru := fun hz => ⟨Nat.le_refl _, Nat.le_of_lt (hl.2 hz).1, Int.le_refl _⟩
      amt := by show 0 + 0 + amt = amt; omega
      cmem := fun t => ?_
      cord := ⟨fun _ => List.Pairwise.nil, fun _ => List.Pairwise.nil⟩
      clim := fun t ht => absurd ht (by simp)
      cnt := ⟨rfl, by show (0 : Nat) ≤ 16; decide⟩ }
  show t ∈ ([] : List Int) ↔ 0 < (s.ticks t).gross ∧ ((z = true ∧ s.pool.cur < t ∧ t ≤ s.pool.cur) ∨ (z = false ∧ s.pool.cur < t ∧ t ≤ s.pool.cur))
  constructor
  · intro ht; exact absurd ht (by simp)
  · rintro ⟨_, ⟨_, h1, h2⟩ | ⟨_, h1, h2⟩⟩ <;> omega


/-- What `swap_loop` does once the step is taken (the same code as in the model). -/
def swapRest (pool : Pool) (z : Bool) (lim : Nat) (win : List Int) (fuel : Nat) (nextTick : Int) (initialized : Bool) (targetSqrt stepStart : Nat)
    (st1 : SwapSt) : M SwapSt :=
  if st1.sqrtP = targetSqrt then do
    let st2 : SwapSt ←
      if initialized then do
        let start ← arrayFor win nextTick pool.spacing
        let t ← readTick pool.spacing st1.ticks start nextTick
        let (g0, g1) : Nat × Nat := if z then (st1.fgIn, pool.fg1) else (pool.fg0, st1.fgIn)
        let (t', net) := t.cross g0 g1
        let ticks' ← writeTick pool.spacing st1.ticks start nextTick t'
        let signed : Int ← if z then (if net = I128_MIN then throw Err.MathOverflow else pure (-net)) else pure net
        let liq' ← addLiqE st1.liq signed
        pure { st1 with ticks := ticks', liq := liq', crossings := st1.crossings + 1, crossed := st1.crossed ++ [nextTick] }
      else pure st1
    let st3 : SwapSt := { st2 with tick := if z then nextTick - 1 else nextTick }
    if st3.crossings ≥ MAX_CROSSINGS_PER_SWAP then pure st3 else swapLoop pool z lim win fuel st3
  else if st1.sqrtP ≠ stepStart then do
    let t ← tickAtSqrtE st1.sqrtP
    swapLoop pool z lim win fuel { st1 with tick := t }
  else swapLoop pool z lim win fuel st1

/-- What the loop does once the step is taken (the same code as `swapRest`, with the rest of the loop `k`). -/
def swapRestK (pool : Pool) (z : Bool) (win : List Int) (k : SwapSt → M SwapSt) (nextTick : Int) (initialized : Bool) (targetSqrt stepStart : Nat)
    (st1 : SwapSt) : M SwapSt :=
  if st1.sqrtP = targetSqrt then do
    let st2 : SwapSt ←
      if initialized then do
        let start ← arrayFor win nextTick pool.spacing
        let t ← readTick pool.spacing st1.ticks start nextTick
        let (g0, g1) : Nat × Nat := if z then (st1.fgIn, pool.fg1) else (pool.fg0, st1.fgIn)
        let (t', net) := t.cross g0 g1
        let ticks' ← writeTick pool.spacing st1.ticks start nextTick t'
        let signed : Int ← if z then (if net = I128_MIN then throw Err.MathOverflow else pure (-net)) else pure net
        let liq' ← addLiqE st1.liq signed
        pure { st1 with ticks := ticks', liq := liq', crossings := st1.crossings + 1, crossed := st1.crossed ++ [nextTick] }
      else pure st1
    let st3 : SwapSt := { st2 with tick := if z then nextTick - 1 else nextTick }
    if st3.crossings ≥ MAX_CROSSINGS_PER_SWAP then pure st3 else k st3
  else if st1.sqrtP ≠ stepStart then do
    let t ← tickAtSqrtE st1.sqrtP
    k { st1 with tick := t }
  else k st1

theorem ite_throw_pure {c : Prop} {inst : Decidable c} {e : Err} {a b : Int}
    (h : (@ite (M Int) c inst (throw e) (pure a)) = Except.ok b) : ¬ c ∧ a = b := by
  by_cases hc : c
  · rw [if_pos hc] at h; exact (throw_ne_ok h).elim
  · rw [if_neg hc] at h; exact ⟨hc, pure_ok h⟩

theorem sqrt_min_max : MIN_SQRT_PRICE ≤ MAX_SQRT_PRICE := by decide

theorem tail_li_z {s : State} {lim amt : Nat} {win : List Int} {k : SwapSt → M SwapSt} (hI : Inv s) (hl : LimOk s true lim)
    (IHL : ∀ st st' : SwapSt, LI s true lim amt st → st.crossings < 16 → k st = Except.ok st' →
      LI s true lim amt st')
    {st st1 : SwapSt} (hli : LI s true lim amt st) (hcr : st.crossings < 16) (hcont : lim < st.sqrtP)
    (hst1 : st1.ticks = st.ticks ∧ st1.tick = st.tick ∧ st1.liq = st.liq ∧ st1.crossed = st.crossed ∧ st1.crossings = st.crossings)
    (hamt1 : st1.totalIn + st1.totalFee + st1.remaining = amt)
    {nt : Int} {ini : Bool} {tg : Nat} (hns : NextSpec s.pool s.ticks win true lim st.tick nt ini)
    (htg : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg)
    (hrng : max tg lim ≤ st1.sqrtP ∧ st1.sqrtP ≤ st.sqrtP)
    {st' : SwapSt} (h : swapRestK s.pool true win k nt ini tg st.sqrtP st1 = Except.ok st') : LI s true lim amt st' := by
  obtain ⟨hst1t, hst1k, hst1l, hst1c, hst1n⟩ := hst1
  obtain ⟨lt, lband, ltickr, lcoh, lliq, ldirz, ldiru, lamt, lcmem, lcord, lclim, lcnt⟩ := hli
  obtain ⟨hn1, hn2⟩ := hns
  obtain ⟨hlim1, hlim2⟩ := hl.1 rfl
  obtain ⟨c1, c2, c3, c4, c5, c6⟩ := hI.price
  have hM : MAX_CROSSINGS_PER_SWAP = 16 := rfl
  have hmm := sqrt_min_max
  have hτ : MIN_TICK ≤ st.tick := by
    by_cases hh : MIN_TICK ≤ st.tick
    · exact hh
    · have heq : st.tick = MIN_TICK - 1 := by omega
      have := lcoh.2 (by omega)
      rw [heq, show MIN_TICK - 1 + 1 = MIN_TICK by omega, sqrtAt_min] at this
      omega
  have hnt : MIN_TICK ≤ nt ∧ nt ≤ MAX_TICK := by
    cases ini
    · have := (hn2 rfl).1
      rw [edge_true] at this
      omega
    · obtain ⟨g, _⟩ := hn1 rfl
      obtain ⟨a1, a2, a3, _⟩ := gross_pos_facts hI g
      omega
  have htg'' : sqrtAt nt = tg := by
    obtain ⟨_, _, e⟩ := sqrtAtTickE_ok htg
    rw [show max MIN_TICK (min MAX_TICK nt) = nt by omega] at e
    exact e
  have hnearAll : ∀ t, 0 < (s.ticks t).gross → t ≤ st.tick → (ini = true → t ≤ nt) ∧ (ini = false → sqrtAt t < lim) := by
    intro t ht hle
    cases ini
    · exact ⟨fun h => absurd h (by decide), fun _ => ((hn2 rfl).2 t ht).1 rfl hle⟩
    · exact ⟨fun _ => ((hn1 rfl).2.2.2.2 t ht).1 rfl hle, fun h => absurd h (by decide)⟩
  unfold swapRestK at h
  by_cases hT : st1.sqrtP = tg
  · rw [if_pos hT] at h
    cases ini
    · -- the target is the edge of the band
      obtain ⟨hedge, hbey⟩ := hn2 rfl
      rw [edge_true] at hedge
      subst hedge
      have htg' : tg = MIN_SQRT_PRICE := by
        obtain ⟨_, _, e⟩ := sqrtAtTickE_ok htg
        rw [show max MIN_TICK (min MAX_TICK MIN_TICK) = MIN_TICK by omega, sqrtAt_min] at e
        omega
      have hlimeq : lim = MIN_SQRT_PRICE := by omega
      have hnoI : ∀ t, 0 < (s.ticks t).gross → ¬ t ≤ st.tick := by
        intro t ht hle
        have := (hbey t ht).1 rfl hle
        obtain ⟨a1, a2, a3, a4⟩ := gross_pos_facts hI ht
        have := (sqrtAt_band ⟨Int.le_of_lt a2, Int.le_of_lt a3⟩).1
        omega
      have hL0 : Lsum s.positions st.tick = 0 := Lsum_zero_below hI hnoI
      have hL1 : Lsum s.positions (MIN_TICK - 1) = 0 :=
        Lsum_zero_below hI (fun t ht hle => by
          obtain ⟨a1, a2, a3, a4⟩ := gross_pos_facts hI ht
          omega)
      have hLI3 : LI s true lim amt { st1 with tick := MIN_TICK - 1 } := by
        refine
          { ticks := fun t => ?_
            band := ?_
            tickr := ?_
            coh := ?_
            liq := ?_
            dirz := fun _ => ?_
            diru := fun hz => absurd hz (by decide)
            amt := ?_
            cmem := fun t => ?_
            cord := ⟨fun _ => ?_, fun hz => absurd hz (by decide)⟩
            clim := fun t ht => ?_
            cnt := ?_ }
        · dsimp only; rw [hst1t]; exact lt t
        · dsimp only; omega
        · dsimp only; omega
        · dsimp only
          refine ⟨?_, fun _ => ?_⟩
          · rw [sqrtAt_of_out (by omega)]; exact Nat.zero_le _
          · rw [show MIN_TICK - 1 + 1 = MIN_TICK by omega, sqrtAt_min]; omega
        · dsimp only; rw [hst1l, lliq.1, hL0, hL1]; exact ⟨rfl, Nat.zero_le _⟩
        · dsimp only; omega
        · dsimp only; exact hamt1
        · dsimp only
          rw [hst1c, lcmem t]
          constructor
          · rintro ⟨a, ⟨_, b1, b2⟩ | ⟨hf, _⟩⟩
            · exact ⟨a, Or.inl ⟨rfl, by omega, b2⟩⟩
            · exact absurd hf (by decide)
          · rintro ⟨a, ⟨_, b1, b2⟩ | ⟨hf, _⟩⟩
            · refine ⟨a, Or.inl ⟨rfl, ?_, b2⟩⟩
              by_cases hh : st.tick < t
              · exact hh
              · exact absurd (by omega : t ≤ st.tick) (hnoI t a)
            · exact absurd hf (by decide)
        · dsimp only; rw [hst1c]; exact lcord.1 rfl
        · dsimp only at ht; rw [hst1c] at ht; exact lclim t ht
        · dsimp only; rw [hst1c, hst1n]; exact lcnt
      simp only [ite_false_eq] at h
      obtain ⟨st2, h2, h⟩ := bind_ok h
      have e2 := pure_ok h2
      subst e2
      try dsimp only at h
      split at h
      · have e := pure_ok h
        subst e
        exact hLI3
      · rename_i hc16
        exact IHL _ _ hLI3 (by dsimp only; rw [hst1n]; exact hcr) h
    · -- the target is an initialized tick: cross it
      obtain ⟨hg, hwk, _, hwin, hnear⟩ := hn1 rfl
      have hnn : nt ≤ st.tick := hwk rfl
      obtain ⟨g1', g2', g3', g4'⟩ := gross_pos_facts hI hg
      have htg' : sqrtAt nt = tg := by
        obtain ⟨_, _, e⟩ := sqrtAtTickE_ok htg
        rw [show max MIN_TICK (min MAX_TICK nt) = nt by omega] at e
        exact e
      have hnoI1 : ∀ t, 0 < (s.ticks t).gross → ¬ (nt < t ∧ t ≤ st.tick) := by
        intro t ht hh
        have := (hnear t ht).1 rfl hh.2
        omega
      have hL1 : Lsum s.positions st.tick = Lsum s.positions nt := Lsum_eq hI hnn hnoI1
      have hsh := Lsum_shift hI nt
      simp only [ite_true_eq] at h
      obtain ⟨start, hs1, h⟩ := bind_ok h
      obtain ⟨t, hs2, h⟩ := bind_ok h
      have ht : t = st1.ticks nt := readTick_ok hs2
      try dsimp only at h
      simp only [Tick.cross] at h
      obtain ⟨ticks', hs3, h⟩ := bind_ok h
      have htk := writeTick_ok hs3
      obtain ⟨signed, hs4, h⟩ := bind_ok h
      have hsg : -t.net = signed := (ite_throw_pure hs4).2
      obtain ⟨liq', hs5, h⟩ := bind_ok h
      have hal := addLiqE_ok hs5
      obtain ⟨st2, hs6, h⟩ := bind_ok h
      have e6 := pure_ok hs6
      subst e6
      try dsimp only at h
      have hnet : t.net = (s.ticks nt).net := by rw [ht, hst1t]; exact (lt nt).2
      have e1 : (st1.liq : Int) = Lsum s.positions nt := by rw [hst1l, lliq.1, hL1]
      have hliq' : liq' = Lsum s.positions (nt - 1) := by omega
      have hliqb : liq' ≤ U128_MAX := hal.2 (by rw [hst1l]; exact lliq.2)
      have hlimtg : lim ≤ tg := by omega
      have hLI3 : LI s true lim amt { { st1 with ticks := ticks', liq := liq', crossings := st1.crossings + 1, crossed := st1.crossed ++ [nt] } with tick := nt - 1 } := by
        refine
          { ticks := fun x => ?_
            band := ?_
            tickr := ?_
            coh := ?_
            liq := ?_
            dirz := fun _ => ?_
            diru := fun hz => absurd hz (by decide)
            amt := ?_
            cmem := fun x => ?_
            cord := ⟨fun _ => ?_, fun hz => absurd hz (by decide)⟩
            clim := fun x hx => ?_
            cnt := ?_ }
        · dsimp only
          rw [htk]
          dsimp only
          by_cases hx : x = nt
          · rw [if_pos hx]
            subst hx
            rw [ht, hst1t]
            exact lt x
          · rw [if_neg hx, hst1t]
            exact lt x
        · dsimp only
          have := sqrtAt_band ⟨Int.le_of_lt g2', Int.le_of_lt g3'⟩
          omega
        · dsimp only; omega
        · dsimp only
          refine ⟨?_, fun _ => ?_⟩
          · have := sqrtAt_strict (by omega : MIN_TICK ≤ nt - 1) (Int.le_of_lt g3') (by omega : nt - 1 < nt)
            omega
          · rw [show nt - 1 + 1 = nt by omega]; omega
        · dsimp only; rw [hliq']; exact ⟨rfl, by rw [← hliq']; exact hliqb⟩
        · dsimp only
          have := ldirz rfl
          omega
        · dsimp only; exact hamt1
        · dsimp only
          rw [List.mem_append, List.mem_singleton, hst1c, lcmem x]
          constructor
          · rintro (⟨a, ⟨_, b1, b2⟩ | ⟨hf, _⟩⟩ | rfl)
            · exact ⟨a, Or.inl ⟨rfl, by omega, b2⟩⟩
            · exact absurd hf (by decide)
            · exact ⟨hg, Or.inl ⟨rfl, by omega, by have := (ldirz rfl).2.2; omega⟩⟩
          · rintro ⟨a, ⟨_, b1, b2⟩ | ⟨hf, _⟩⟩
            · by_cases hh : st.tick < x
              · exact Or.inl ⟨a, Or.inl ⟨rfl, hh, b2⟩⟩
              · right
                have := (hnear x a).1 rfl (by omega)
                omega
            · exact absurd hf (by decide)
        · dsimp only
          rw [hst1c, List.pairwise_append]
          refine ⟨lcord.1 rfl, List.pairwise_singleton _ _, ?_⟩
          intro a ha b hb
          have hb' : b = nt := List.mem_singleton.mp hb
          subst hb'
          obtain ⟨_, ⟨_, c1', _⟩ | ⟨hf, _⟩⟩ := (lcmem a).mp ha
          · omega
          · exact absurd hf (by decide)
        · dsimp only at hx
          rw [List.mem_append, List.mem_singleton, hst1c] at hx
          refine ⟨fun _ => ?_, fun hz => absurd hz (by decide)⟩
          rcases hx with hx | rfl
          · exact (lclim x hx).1 rfl
          · rw [htg']; exact hlimtg
        · dsimp only
          rw [List.length_append, hst1c, hst1n]
          refine ⟨by have := lcnt.1; simp; omega, by have := lcnt.1; simp; omega⟩
      split at h
      · have e := pure_ok h
        subst e
        exact hLI3
      · rename_i hc16
        exact IHL _ _ hLI3 (by dsimp only; have := Nat.lt_of_not_le hc16; exact this) h
  · rw [if_neg hT] at h
    have hlt1 : tg < st1.sqrtP := by omega
    have hlim' : lim ≤ st1.sqrtP := by omega
    have hband1 : MIN_SQRT_PRICE ≤ st1.sqrtP ∧ st1.sqrtP ≤ MAX_SQRT_PRICE := ⟨by omega, by have := lband.2; omega⟩
    by_cases hmv : st1.sqrtP ≠ st.sqrtP
    · rw [if_pos hmv] at h
      obtain ⟨tk, hs1, h⟩ := bind_ok h
      obtain ⟨_, _, b3⟩ := tickAtSqrtE_ok hs1
      obtain ⟨d1, d2, d3, d4, d5, d6⟩ := tickAt_spec b3
      have hlt2 : st1.sqrtP < st.sqrtP := by omega
      have htk_le : tk ≤ st.tick := by
        by_cases hh : tk ≤ st.tick
        · exact hh
        · have hmax : st.tick < MAX_TICK := by omega
          have h1 := lcoh.2 hmax
          have h2 := sqrtAt_mono (by omega : MIN_TICK ≤ st.tick + 1) d2 (by omega : st.tick + 1 ≤ tk)
          omega
      have hmain : ∀ t, 0 < (s.ticks t).gross → t ≤ st.tick → t ≤ tk := by
        intro t ht hle
        obtain ⟨a1, a2, a3, _⟩ := gross_pos_facts hI ht
        obtain ⟨e1, e2⟩ := hnearAll t ht hle
        cases hi : ini
        · have := e2 hi
          exact d6 t (Int.le_of_lt a2) (Int.le_of_lt a3) (by
            have := (sqrtAt_band ⟨Int.le_of_lt a2, Int.le_of_lt a3⟩); omega)
        · have h1 := e1 hi
          have := d6 nt hnt.1 hnt.2 (by omega)
          omega
      have hL : Lsum s.positions st.tick = Lsum s.positions tk :=
        Lsum_eq hI htk_le (fun t ht hh => by have := hmain t ht hh.2; omega)
      have hLI' : LI s true lim amt { st1 with tick := tk } := by
        refine
          { ticks := fun t => ?_
            band := ?_
            tickr := ?_
            coh := ?_
            liq := ?_
            dirz := fun _ => ?_
            diru := fun hz => absurd hz (by decide)
            amt := ?_
            cmem := fun t => ?_
            cord := ⟨fun _ => ?_, fun hz => absurd hz (by decide)⟩
            clim := fun t ht => ?_
            cnt := ?_ }
        · dsimp only; rw [hst1t]; exact lt t
        · dsimp only; exact hband1
        · dsimp only; omega
        · dsimp only; exact ⟨d3, fun hh => Nat.le_of_lt (d4 hh)⟩
        · dsimp only; rw [hst1l, lliq.1, hL]; exact ⟨rfl, by rw [← hL, ← lliq.1, ← hst1l]; have := lliq.2; rw [hst1l]; exact this⟩
        · dsimp only
          have := ldirz rfl
          omega
        · dsimp only; exact hamt1
        · dsimp only
          rw [hst1c, lcmem t]
          constructor
          · rintro ⟨a, ⟨_, b1, b2⟩ | ⟨hf, _⟩⟩
            · exact ⟨a, Or.inl ⟨rfl, by omega, b2⟩⟩
            · exact absurd hf (by decide)
          · rintro ⟨a, ⟨_, b1, b2⟩ | ⟨hf, _⟩⟩
            · refine ⟨a, Or.inl ⟨rfl, ?_, b2⟩⟩
              by_cases hh : st.tick < t
              · exact hh
              · exact absurd (hmain t a (by omega)) (by omega)
            · exact absurd hf (by decide)
        · dsimp only; rw [hst1c]; exact lcord.1 rfl
        · dsimp only at ht; rw [hst1c] at ht; exact lclim t ht
        · dsimp only; rw [hst1c, hst1n]; exact lcnt
      exact IHL _ _ hLI' (by dsimp only; rw [hst1n]; exact hcr) h
    · rw [if_neg hmv] at h
      have hpp : st1.sqrtP = st.sqrtP := Decidable.not_not.mp hmv
      have hLI1 : LI s true lim amt st1 := by
        refine
          { ticks := fun t => ?_
            band := ?_
            tickr := ?_
            coh := ?_
            liq := ?_
            dirz := fun _ => ?_
            diru := fun hz => absurd hz (by decide)
            amt := hamt1
            cmem := fun t => ?_
            cord := ⟨fun _ => ?_, fun hz => absurd hz (by decide)⟩
            clim := fun t ht => ?_
            cnt := ?_ }
        · rw [hst1t]; exact lt t
        · rw [hpp]; exact lband
        · rw [hst1k]; exact ltickr
        · rw [hst1k, hpp]; exact lcoh
        · rw [hst1l, hst1k]; exact lliq
        · have := ldirz rfl; rw [hpp, hst1k]; exact this
        · rw [hst1c, hst1k]; exact lcmem t
        · rw [hst1c]; exact lcord.1 rfl
        · rw [hst1c] at ht; exact lclim t ht
        · rw [hst1c, hst1n]; exact lcnt
      exact IHL _ _ hLI1 (by rw [hst1n]; exact hcr) h


theorem tail_li_up {s : State} {lim amt : Nat} {win : List Int} {k : SwapSt → M SwapSt} (hI : Inv s) (hl : LimOk s false lim)
    (IHL : ∀ st st' : SwapSt, LI s false lim amt st → st.crossings < 16 → k st = Except.ok st' →
      LI s false lim amt st')
    {st st1 : SwapSt} (hli : LI s false lim amt st) (hcr : st.crossings < 16) (hcont : st.sqrtP < lim)
    (hst1 : st1.ticks = st.ticks ∧ st1.tick = st.tick ∧ st1.liq = st.liq ∧ st1.crossed = st.crossed ∧ st1.crossings = st.crossings)
    (hamt1 : st1.totalIn + st1.totalFee + st1.remaining = amt)
    {nt : Int} {ini : Bool} {tg : Nat} (hns : NextSpec s.pool s.ticks win false lim st.tick nt ini)
    (htg : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg)
    (hrng : st1.sqrtP ≤ min tg lim ∧ st.sqrtP ≤ st1.sqrtP)
    {st' : SwapSt} (h : swapRestK s.pool false win k nt ini tg st.sqrtP st1 = Except.ok st') : LI s false lim amt st' := by
  obtain ⟨hst1t, hst1k, hst1l, hst1c, hst1n⟩ := hst1
  obtain ⟨lt, lband, ltickr, lcoh, lliq, ldirz, ldiru, lamt, lcmem, lcord, lclim, lcnt⟩ := hli
  obtain ⟨hn1, hn2⟩ := hns
  obtain ⟨hlim1, hlim2⟩ := hl.2 rfl
  obtain ⟨c1, c2, c3, c4, c5, c6⟩ := hI.price
  have hM : MAX_CROSSINGS_PER_SWAP = 16 := rfl
  have hmm := sqrt_min_max
  have hτ : st.tick < MAX_TICK := by
    by_cases hh : st.tick < MAX_TICK
    · exact hh
    · have heq : st.tick = MAX_TICK := by omega
      have := lcoh.1
      rw [heq, sqrtAt_max] at this
      omega
  have hnt : MIN_TICK ≤ nt ∧ nt ≤ MAX_TICK := by
    cases ini
    · have := (hn2 rfl).1
      rw [edge_false] at this
      omega
    · obtain ⟨g, _⟩ := hn1 rfl
      obtain ⟨a1, a2, a3, _⟩ := gross_pos_facts hI g
      omega
  have htg'' : sqrtAt nt = tg := by
    obtain ⟨_, _, e⟩ := sqrtAtTickE_ok htg
    rw [show max MIN_TICK (min MAX_TICK nt) = nt by omega] at e
    exact e
  have hnearAll : ∀ t, 0 < (s.ticks t).gross → st.tick < t → (ini = true → nt ≤ t) ∧ (ini = false → lim < sqrtAt t) := by
    intro t ht hle
    cases ini
    · exact ⟨fun h => absurd h (by decide), fun _ => ((hn2 rfl).2 t ht).2 rfl hle⟩
    · exact ⟨fun _ => ((hn1 rfl).2.2.2.2 t ht).2 rfl hle, fun h => absurd h (by decide)⟩
  unfold swapRestK at h
  by_cases hT : st1.sqrtP = tg
  · rw [if_pos hT] at h
    cases ini
    · -- the target is the edge of the band
      obtain ⟨hedge, hbey⟩ := hn2 rfl
      rw [edge_false] at hedge
      subst hedge
      have htg' : tg = MAX_SQRT_PRICE := by
        obtain ⟨_, _, e⟩ := sqrtAtTickE_ok htg
        rw [show max MIN_TICK (min MAX_TICK MAX_TICK) = MAX_TICK by omega, sqrtAt_max] at e
        omega
      have hlimeq : lim = MAX_SQRT_PRICE := by omega
      have hnoI : ∀ t, 0 < (s.ticks t).gross → ¬ st.tick < t := by
        intro t ht hle
        have := ((hbey t ht).2 rfl hle)
        obtain ⟨a1, a2, a3, a4⟩ := gross_pos_facts hI ht
        have := (sqrtAt_band ⟨Int.le_of_lt a2, Int.le_of_lt a3⟩).2
        omega
      have hL0 : Lsum s.positions st.tick = 0 := Lsum_zero_above hI hnoI
      have hL1 : Lsum s.positions MAX_TICK = 0 :=
        Lsum_zero_above hI (fun t ht hle => by
          obtain ⟨a1, a2, a3, a4⟩ := gross_pos_facts hI ht
          omega)
      have hLI3 : LI s false lim amt { st1 with tick := MAX_TICK } := by
        refine
          { ticks := fun t => ?_
            band := ?_
            tickr := ?_
            coh := ?_
            liq := ?_
            dirz := fun hz => absurd hz (by decide)
            diru := fun _ => ?_
            amt := ?_
            cmem := fun t => ?_
            cord := ⟨fun hz => absurd hz (by decide), fun _ => ?_⟩
            clim := fun t ht => ?_
            cnt := ?_ }
        · dsimp only; rw [hst1t]; exact lt t
        · dsimp only; omega
        · dsimp only; omega
        · dsimp only
          refine ⟨?_, fun hh => absurd hh (by omega)⟩
          rw [sqrtAt_max]; omega
        · dsimp only; rw [hst1l, lliq.1, hL0, hL1]; exact ⟨rfl, Nat.zero_le _⟩
        · dsimp only
          have := ldiru rfl
          omega
        · dsimp only; exact hamt1
        · dsimp only
          rw [hst1c, lcmem t]
          constructor
          · rintro ⟨a, ⟨hf, _⟩ | ⟨_, b1, b2⟩⟩
            · exact absurd hf (by decide)
            · exact ⟨a, Or.inr ⟨rfl, b1, by omega⟩⟩
          · rintro ⟨a, ⟨hf, _⟩ | ⟨_, b1, b2⟩⟩
            · exact absurd hf (by decide)
            · refine ⟨a, Or.inr ⟨rfl, b1, ?_⟩⟩
              by_cases hh : st.tick < t
              · exact absurd hh (hnoI t a)
              · omega
        · dsimp only; rw [hst1c]; exact lcord.2 rfl
        · dsimp only at ht; rw [hst1c] at ht; exact lclim t ht
        · dsimp only; rw [hst1c, hst1n]; exact lcnt
      simp only [ite_false_eq] at h
      obtain ⟨st2, h2, h⟩ := bind_ok h
      have e2 := pure_ok h2
      subst e2
      try dsimp only at h
      split at h
      · have e := pure_ok h
        subst e
        exact hLI3
      · rename_i hc16
        exact IHL _ _ hLI3 (by dsimp only; rw [hst1n]; exact hcr) h
    · -- the target is an initialized tick: cross it
      obtain ⟨hg, _, hwk, hwin, hnear⟩ := hn1 rfl
      have hnn : st.tick < nt := hwk rfl
      obtain ⟨g1', g2', g3', g4'⟩ := gross_pos_facts hI hg
      have hnoI1 : ∀ t, 0 < (s.ticks t).gross → ¬ (st.tick < t ∧ t ≤ nt - 1) := by
        intro t ht hh
        have := (hnear t ht).2 rfl hh.1
        omega
      have hL1 : Lsum s.positions (nt - 1) = Lsum s.positions st.tick := Lsum_eq hI (by omega) hnoI1
      have hsh := Lsum_shift hI nt
      simp only [ite_false_eq] at h
      obtain ⟨start, hs1, h⟩ := bind_ok h
      obtain ⟨t, hs2, h⟩ := bind_ok h
      have ht : t = st1.ticks nt := readTick_ok hs2
      try dsimp only at h
      simp only [Tick.cross] at h
      obtain ⟨ticks', hs3, h⟩ := bind_ok h
      have htk := writeTick_ok hs3
      obtain ⟨signed, hs4, h⟩ := bind_ok h
      have hsg : t.net = signed := pure_ok hs4
      obtain ⟨liq', hs5, h⟩ := bind_ok h
      have hal := addLiqE_ok hs5
      obtain ⟨st2, hs6, h⟩ := bind_ok h
      have e6 := pure_ok hs6
      subst e6
      try dsimp only at h
      have hnet : t.net = (s.ticks nt).net := by rw [ht, hst1t]; exact (lt nt).2
      have e1 : (st1.liq : Int) = Lsum s.positions st.tick := by rw [hst1l, lliq.1]
      have hliq' : liq' = Lsum s.positions nt := by omega
      have hliqb : liq' ≤ U128_MAX := hal.2 (by rw [hst1l]; exact lliq.2)
      have hlimtg : tg ≤ lim := by omega
      have hLI3 : LI s false lim amt { { st1 with ticks := ticks', liq := liq', crossings := st1.crossings + 1, crossed := st1.crossed ++ [nt] } with tick := nt } := by
        refine
          { ticks := fun x => ?_
            band := ?_
            tickr := ?_
            coh := ?_
            liq := ?_
            dirz := fun hz => absurd hz (by decide)
            diru := fun _ => ?_
            amt := ?_
            cmem := fun x => ?_
            cord := ⟨fun hz => absurd hz (by decide), fun _ => ?_⟩
            clim := fun x hx => ?_
            cnt := ?_ }
        · dsimp only
          rw [htk]
          dsimp only
          by_cases hx : x = nt
          · rw [if_pos hx]
            subst hx
            rw [ht, hst1t]
            exact lt x
          · rw [if_neg hx, hst1t]
            exact lt x
        · dsimp only
          have := sqrtAt_band ⟨hnt.1, hnt.2⟩
          omega
        · dsimp only; omega
        · dsimp only
          refine ⟨by omega, fun hh => ?_⟩
          have := sqrtAt_strict hnt.1 (by omega : nt + 1 ≤ MAX_TICK) (by omega : nt < nt + 1)
          omega
        · dsimp only; rw [hliq']; exact ⟨rfl, by rw [← hliq']; exact hliqb⟩
        · dsimp only
          have := ldiru rfl
          omega
        · dsimp only; exact hamt1
        · dsimp only
          rw [List.mem_append, List.mem_singleton, hst1c, lcmem x]
          constructor
          · rintro (⟨a, ⟨hf, _⟩ | ⟨_, b1, b2⟩⟩ | rfl)
            · exact absurd hf (by decide)
            · exact ⟨a, Or.inr ⟨rfl, b1, by omega⟩⟩
            · exact ⟨hg, Or.inr ⟨rfl, by have := (ldiru rfl).2.2; omega, Int.le_refl _⟩⟩
          · rintro ⟨a, ⟨hf, _⟩ | ⟨_, b1, b2⟩⟩
            · exact absurd hf (by decide)
            · by_cases hh : x ≤ st.tick
              · exact Or.inl ⟨a, Or.inr ⟨rfl, b1, hh⟩⟩
              · right
                have := (hnear x a).2 rfl (by omega)
                omega
        · dsimp only
          rw [hst1c, List.pairwise_append]
          refine ⟨lcord.2 rfl, List.pairwise_singleton _ _, ?_⟩
          intro a ha b hb
          have hb' : b = nt := List.mem_singleton.mp hb
          subst hb'
          obtain ⟨_, ⟨hf, _⟩ | ⟨_, _, c2'⟩⟩ := (lcmem a).mp ha
          · exact absurd hf (by decide)
          · omega
        · dsimp only at hx
          rw [List.mem_append, List.mem_singleton, hst1c] at hx
          refine ⟨fun hz => absurd hz (by decide), fun _ => ?_⟩
          rcases hx with hx | rfl
          · exact (lclim x hx).2 rfl
          · rw [htg'']; exact hlimtg
        · dsimp only
          rw [List.length_append, hst1c, hst1n]
          refine ⟨by have := lcnt.1; simp; omega, by have := lcnt.1; simp; omega⟩
      split at h
      · have e := pure_ok h
        subst e
        exact hLI3
      · rename_i hc16
        exact IHL _ _ hLI3 (by dsimp only; have := Nat.lt_of_not_le hc16; exact this) h
  · rw [if_neg hT] at h
    have hlt1 : st1.sqrtP < tg := by omega
    have hlim' : st1.sqrtP ≤ lim := by omega
    have hband1 : MIN_SQRT_PRICE ≤ st1.sqrtP ∧ st1.sqrtP ≤ MAX_SQRT_PRICE := ⟨by have := lband.1; omega, by omega⟩
    by_cases hmv : st1.sqrtP ≠ st.sqrtP
    · rw [if_pos hmv] at h
      obtain ⟨tk, hs1, h⟩ := bind_ok h
      obtain ⟨_, _, b3⟩ := tickAtSqrtE_ok hs1
      obtain ⟨d1, d2, d3, d4, d5, d6⟩ := tickAt_spec b3
      have hlt2 : st.sqrtP < st1.sqrtP := by omega
      have htk_ge : st.tick ≤ tk := by
        by_cases hh : MIN_TICK ≤ st.tick
        · by_cases hh2 : st.tick ≤ tk
          · exact hh2
          · have h1 := lcoh.1
            have := d6 st.tick hh (by omega) (by omega)
            omega
        · omega
      have htk_lt : tk < nt := by
        by_cases hh : tk < nt
        · exact hh
        · have h2 := sqrtAt_mono hnt.1 d2 (by omega : nt ≤ tk)
          omega
      have hmain : ∀ t, 0 < (s.ticks t).gross → st.tick < t → tk < t := by
        intro t ht hlt
        obtain ⟨a1, a2, a3, _⟩ := gross_pos_facts hI ht
        obtain ⟨e1, e2⟩ := hnearAll t ht hlt
        cases hi : ini
        · have := e2 hi
          by_cases hh : t ≤ tk
          · have h2 := sqrtAt_mono (Int.le_of_lt a2) d2 hh
            omega
          · omega
        · have := e1 hi
          omega
      have hL : Lsum s.positions tk = Lsum s.positions st.tick :=
        Lsum_eq hI htk_ge (fun t ht hh => by have := hmain t ht hh.1; omega)
      have hLI' : LI s false lim amt { st1 with tick := tk } := by
        refine
          { ticks := fun t => ?_
            band := ?_
            tickr := ?_
            coh := ?_
            liq := ?_
            dirz := fun hz => absurd hz (by decide)
            diru := fun _ => ?_
            amt := ?_
            cmem := fun t => ?_
            cord := ⟨fun hz => absurd hz (by decide), fun _ => ?_⟩
            clim := fun t ht => ?_
            cnt := ?_ }
        · dsimp only; rw [hst1t]; exact lt t
        · dsimp only; exact hband1
        · dsimp only; omega
        · dsimp only; exact ⟨d3, fun hh => Nat.le_of_lt (d4 hh)⟩
        · dsimp only; rw [hst1l, lliq.1, ← hL]; exact ⟨rfl, by rw [hL, ← lliq.1]; exact lliq.2⟩
        · dsimp only
          have := ldiru rfl
          omega
        · dsimp only; exact hamt1
        · dsimp only
          rw [hst1c, lcmem t]
          constructor
          · rintro ⟨a, ⟨hf, _⟩ | ⟨_, b1, b2⟩⟩
            · exact absurd hf (by decide)
            · exact ⟨a, Or.inr ⟨rfl, b1, by omega⟩⟩
          · rintro ⟨a, ⟨hf, _⟩ | ⟨_, b1, b2⟩⟩
            · exact absurd hf (by decide)
            · refine ⟨a, Or.inr ⟨rfl, b1, ?_⟩⟩
              by_cases hh : st.tick < t
              · exact absurd (hmain t a hh) (by omega)
              · omega
        · dsimp only; rw [hst1c]; exact lcord.2 rfl
        · dsimp only at ht; rw [hst1c] at ht; exact lclim t ht
        · dsimp only; rw [hst1c, hst1n]; exact lcnt
      exact IHL _ _ hLI' (by dsimp only; rw [hst1n]; exact hcr) h
    · rw [if_neg hmv] at h
      have hpp : st1.sqrtP = st.sqrtP := Decidable.not_not.mp hmv
      have hLI1 : LI s false lim amt st1 := by
        refine
          { ticks := fun t => ?_
            band := ?_
            tickr := ?_
            coh := ?_
            liq := ?_
            dirz := fun hz => absurd hz (by decide)
            diru := fun _ => ?_
            amt := hamt1
            cmem := fun t => ?_
            cord := ⟨fun hz => absurd hz (by decide), fun _ => ?_⟩
            clim := fun t ht => ?_
            cnt := ?_ }
        · rw [hst1t]; exact lt t
        · rw [hpp]; exact lband
        · rw [hst1k]; exact ltickr
        · rw [hst1k, hpp]; exact lcoh
        · rw [hst1l, hst1k]; exact lliq
        · have := ldiru rfl; rw [hpp, hst1k]; exact this
        · rw [hst1c, hst1k]; exact lcmem t
        · rw [hst1c]; exact lcord.2 rfl
        · rw [hst1c] at ht; exact lclim t ht
        · rw [hst1c, hst1n]; exact lcnt
      exact IHL _ _ hLI1 (by rw [hst1n]; exact hcr) h


theorem cadd_some {a b x : Nat} (h : checked_add a b = some x) : x = a + b := by
  unfold checked_add at h
  split at h
  · exact (Option.some.inj h).symm
  · exact nomatch h

theorem csub_some {a b x : Nat} (h : checked_sub a b = some x) : b ≤ a ∧ x = a - b := by
  unfold checked_sub at h
  split at h
  · rename_i hb
    exact ⟨hb, (Option.some.inj h).symm⟩
  · exact nomatch h

theorem NextSpec_gross {pool : Pool} {t1 t2 : Int → Tick} {win : List Int} {z : Bool} {lim : Nat} {tick nt : Int} {fl : Bool}
    (hg : ∀ t, (t1 t).gross = (t2 t).gross) (h : NextSpec pool t1 win z lim tick nt fl) : NextSpec pool t2 win z lim tick nt fl := by
  unfold NextSpec at *
  simp only [hg] at h
  exact h

theorem NTH_of {s : State} (hI : Inv s) {t2 : Int → Tick} (hg : ∀ t, (t2 t).gross = (s.ticks t).gross) : NTH s.pool t2 where
  tier := hI.tier
  al := fun t ht => by
    obtain ⟨a1, a2, a3, _⟩ := gross_pos_facts hI (by rw [← hg t]; exact ht)
    exact ⟨a1, a2, a3⟩
  bm := fun a => by
    rw [hI.bitmap a]
    constructor
    · rintro ⟨t, h1, h2⟩; exact ⟨t, h1, by rw [hg t]; exact h2⟩
    · rintro ⟨t, h1, h2⟩; exact ⟨t, h1, by rw [← hg t]; exact h2⟩

theorem loop_li_z {s : State} {lim amt : Nat} {win : List Int} (hI : Inv s) (hl : LimOk s true lim) (hamt : amt ≤ U128_MAX) :
    ∀ (fuel : Nat) (st st' : SwapSt), LI s true lim amt st → st.crossings < 16 →
      swapLoop s.pool true lim win fuel st = Except.ok st' → LI s true lim amt st' := by
  intro fuel
  induction fuel with
  | zero =>
    intro st st' _ _ h
    unfold swapLoop at h
    exact (throw_ne_ok h).elim
  | succ fuel ih =>
    intro st st' hli hcr h
    unfold swapLoop at h
    by_cases hc : ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim)
    · rw [if_pos hc] at h
      have e := pure_ok h
      subst e
      exact hli
    · rw [if_neg hc] at h
      have hc' : 0 < st.remaining ∧ st.sqrtP ≠ lim := Decidable.not_not.mp hc
      have hcont : lim < st.sqrtP := Nat.lt_of_le_of_ne ((hli.dirz rfl).1) (Ne.symm hc'.2)
      obtain ⟨⟨nt, ini⟩, h1, h⟩ := bind_ok h
      obtain ⟨tg, h2, h⟩ := bind_ok h
      simp only [ite_true_eq] at h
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
      have hIHL : ∀ a b : SwapSt, LI s true lim amt a → a.crossings < 16 → swapLoop s.pool true lim win fuel a = Except.ok b → LI s true lim amt b :=
        ih
      by_cases hl0 : st.liq = 0
      · rw [if_pos hl0] at h
        obtain ⟨st1, h3, h⟩ := bind_ok h
        have e3 := pure_ok h3
        subst e3
        have h' : swapRestK s.pool true win (swapLoop s.pool true lim win fuel) nt ini tg st.sqrtP { st with sqrtP := max tg lim } = Except.ok st' := h
        exact tail_li_z (k := swapLoop s.pool true lim win fuel) (st1 := { st with sqrtP := max tg lim }) hI hl hIHL hli hcr hcont ⟨rfl, rfl, rfl, rfl, rfl⟩ hli.amt hNT' h2 ⟨Nat.le_refl _, by show max tg lim ≤ st.sqrtP; omega⟩ h'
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
          have h' : swapRestK s.pool true win (swapLoop s.pool true lim win fuel) nt ini tg st.sqrtP { st with remaining := rem, totalIn := tin, totalOut := tout, totalFee := tfee, fgIn := (st.fgIn + dg) % U128, sqrtP := stp.sqrt_price_next, steps := st.steps ++ [({ tick := st.tick, liq := st.liq, dg := dg, fee := stp.fee_amount } : Step)] } = Except.ok st' := h
          exact tail_li_z (k := swapLoop s.pool true lim win fuel) (st1 := { st with remaining := rem, totalIn := tin, totalOut := tout, totalFee := tfee, fgIn := (st.fgIn + dg) % U128, sqrtP := stp.sqrt_price_next, steps := st.steps ++ [({ tick := st.tick, liq := st.liq, dg := dg, fee := stp.fee_amount } : Step)] }) hI hl hIHL hli hcr hcont ⟨rfl, rfl, rfl, rfl, rfl⟩ hcons hNT' h2 hbet h'
        · rw [if_neg hf] at h
          have h' : swapRestK s.pool true win (swapLoop s.pool true lim win fuel) nt ini tg st.sqrtP { st with remaining := rem, totalIn := tin, totalOut := tout, totalFee := tfee, sqrtP := stp.sqrt_price_next } = Except.ok st' := h
          exact tail_li_z (k := swapLoop s.pool true lim win fuel) (st1 := { st with remaining := rem, totalIn := tin, totalOut := tout, totalFee := tfee, sqrtP := stp.sqrt_price_next }) hI hl hIHL hli hcr hcont ⟨rfl, rfl, rfl, rfl, rfl⟩ hcons hNT' h2 hbet h'


theorem loop_li_up {s : State} {lim amt : Nat} {win : List Int} (hI : Inv s) (hl : LimOk s false lim) (hamt : amt ≤ U128_MAX) :
    ∀ (fuel : Nat) (st st' : SwapSt), LI s false lim amt st → st.crossings < 16 →
      swapLoop s.pool false lim win fuel st = Except.ok st' → LI s false lim amt st' := by
  intro fuel
  induction fuel with
  | zero =>
    intro st st' _ _ h
    unfold swapLoop at h
    exact (throw_ne_ok h).elim
  | succ fuel ih =>
    intro st st' hli hcr h
    unfold swapLoop at h
    by_cases hc : ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim)
    · rw [if_pos hc] at h
      have e := pure_ok h
      subst e
      exact hli
    · rw [if_neg hc] at h
      have hc' : 0 < st.remaining ∧ st.sqrtP ≠ lim := Decidable.not_not.mp hc
      have hcont : st.sqrtP < lim := Nat.lt_of_le_of_ne ((hli.diru rfl).2.1) hc'.2
      obtain ⟨⟨nt, ini⟩, h1, h⟩ := bind_ok h
      obtain ⟨tg, h2, h⟩ := bind_ok h
      simp only [ite_false_eq] at h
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
      have hIHL : ∀ a b : SwapSt, LI s false lim amt a → a.crossings < 16 → swapLoop s.pool false lim win fuel a = Except.ok b → LI s false lim amt b :=
        ih
      by_cases hl0 : st.liq = 0
      · rw [if_pos hl0] at h
        obtain ⟨st1, h3, h⟩ := bind_ok h
        have e3 := pure_ok h3
        subst e3
        have h' : swapRestK s.pool false win (swapLoop s.pool false lim win fuel) nt ini tg st.sqrtP { st with sqrtP := min tg lim } = Except.ok st' := h
        exact tail_li_up (k := swapLoop s.pool false lim win fuel) (st1 := { st with sqrtP := min tg lim }) hI hl hIHL hli hcr hcont ⟨rfl, rfl, rfl, rfl, rfl⟩ hli.amt hNT' h2 ⟨Nat.le_refl _, by show st.sqrtP ≤ min tg lim; omega⟩ h'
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
          have h' : swapRestK s.pool false win (swapLoop s.pool false lim win fuel) nt ini tg st.sqrtP { st with remaining := rem, totalIn := tin, totalOut := tout, totalFee := tfee, fgIn := (st.fgIn + dg) % U128, sqrtP := stp.sqrt_price_next, steps := st.steps ++ [({ tick := st.tick, liq := st.liq, dg := dg, fee := stp.fee_amount } : Step)] } = Except.ok st' := h
          exact tail_li_up (k := swapLoop s.pool false lim win fuel) (st1 := { st with remaining := rem, totalIn := tin, totalOut := tout, totalFee := tfee, fgIn := (st.fgIn + dg) % U128, sqrtP := stp.sqrt_price_next, steps := st.steps ++ [({ tick := st.tick, liq := st.liq, dg := dg, fee := stp.fee_amount } : Step)] }) hI hl hIHL hli hcr hcont ⟨rfl, rfl, rfl, rfl, rfl⟩ hcons hNT' h2 ⟨hbet.2, hbet.1⟩ h'
        · rw [if_neg hf] at h
          have h' : swapRestK s.pool false win (swapLoop s.pool false lim win fuel) nt ini tg st.sqrtP { st with remaining := rem, totalIn := tin, totalOut := tout, totalFee := tfee, sqrtP := stp.sqrt_price_next } = Except.ok st' := h
          exact tail_li_up (k := swapLoop s.pool false lim win fuel) (st1 := { st with remaining := rem, totalIn := tin, totalOut := tout, totalFee := tfee, sqrtP := stp.sqrt_price_next }) hI hl hIHL hli hcr hcont ⟨rfl, rfl, rfl, rfl, rfl⟩ hcons hNT' h2 ⟨hbet.2, hbet.1⟩ h'


/-! The engine's swap and the handler. -/

theorem swapLoop_li {s : State} (hI : Inv s) {z : Bool} {lim amt : Nat} {win : List Int} (hl : LimOk s z lim) (hamt : amt ≤ U128_MAX)
    {fuel : Nat} {st st' : SwapSt} (hli : LI s z lim amt st) (hcr : st.crossings < 16)
    (h : swapLoop s.pool z lim win fuel st = Except.ok st') : LI s z lim amt st' := by
  cases z
  · exact loop_li_up hI hl hamt fuel st st' hli hcr h
  · exact loop_li_z hI hl hamt fuel st st' hli hcr h

theorem limOk_of {s : State} {z : Bool} {lim : Nat}
    (hv : ¬ (!(if z = true then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < s.pool.sqrtP) else decide (s.pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE))) = true) :
    LimOk s z lim := by
  constructor
  · intro hz
    rw [if_pos hz] at hv
    simpa using hv
  · intro hz
    have : ¬ z = true := by rw [hz]; decide
    rw [if_neg this] at hv
    simpa using hv

theorem swapEngine_ok {s : State} (hI : Inv s) {win : List Int} {z : Bool} {amt lim : Nat} {r : SwapRes} (hamt : amt ≤ U128_MAX)
    (h : swapEngine s.pool s.ticks win z amt lim = Except.ok r) :
    ∃ st : SwapSt, LimOk s z lim ∧ LI s z lim amt st ∧ r.amountIn = st.totalIn ∧ r.fee = st.totalFee ∧ r.amountOut = st.totalOut ∧
      r.sqrtP = st.sqrtP ∧ r.cur = max MIN_TICK (min MAX_TICK st.tick) ∧ r.liq = st.liq ∧ r.ticks = st.ticks ∧ r.steps = st.steps ∧
      r.crossed = st.crossed ∧ st.crossings ≤ 16 := by
  unfold swapEngine at h
  by_cases h0 : amt = 0
  · rw [if_pos h0] at h; exact (throw_bind h).elim
  rw [if_neg h0] at h
  dsimp only at h
  by_cases hv : (!(if z = true then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < s.pool.sqrtP) else decide (s.pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE))) = true
  · rw [if_pos hv] at h; exact (throw_bind h).elim
  rw [if_neg hv] at h
  have hl := limOk_of hv
  obtain ⟨st, h1, h⟩ := bind_ok h
  by_cases hc : st.totalIn > U64_MAX ∨ st.totalFee > U64_MAX ∨ st.totalOut > U64_MAX
  · rw [if_pos hc] at h; exact (throw_bind h).elim
  rw [if_neg hc] at h
  have e := pure_ok h
  subst e
  have hli := swapLoop_li hI hl hamt (LI_init hI hl) (by show 0 < 16; decide) h1
  exact ⟨st, hl, hli, rfl, rfl, rfl, rfl, rfl, rfl, rfl, rfl, rfl, hli.cnt.2⟩

end RomeDexClmmState.Proof
