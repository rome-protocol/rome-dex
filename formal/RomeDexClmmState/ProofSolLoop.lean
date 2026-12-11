-- The proofs about the state machine, part twenty-three: what one swap does to the exact principal of the positions. For the price the loop is at, the principal of the positions in the token the swap takes
-- grows by at most what the swap has taken in so far, and the principal in the token it pays out falls by at least what it has paid out so far; one iteration of the loop keeps this, and so does the whole swap.
import RomeDexClmmState.ProofSolPrinc

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- `X ≤ Y + n`, for fractions with positive denominators and a natural `n`, by cross-multiplication. -/
def FrLeN (X Y : Fr) (n : Nat) : Prop := X.n * Y.d ≤ (Y.n + n * Y.d) * X.d

/-- `X + n ≤ Y`. -/
def FrNLe (X : Fr) (n : Nat) (Y : Fr) : Prop := (X.n + n * X.d) * Y.d ≤ Y.n * X.d

theorem leN_step {X Y Z : Fr} {en ed t a : Nat} (hY : 0 < Y.d) (hed : 0 < ed)
    (hXY : frLe X (Fr.add Y ⟨en, ed⟩)) (hE : en ≤ a * ed) (h : FrLeN Y Z t) : FrLeN X Z (t + a) := by
  unfold frLe Fr.add at hXY
  dsimp only at hXY
  unfold FrLeN at *
  have m1 : en * Y.d ≤ a * ed * Y.d := Nat.mul_le_mul_right _ hE
  have key : X.n * Z.d * (ed * Y.d) ≤ (Z.n + (t + a) * Z.d) * X.d * (ed * Y.d) := by
    calc X.n * Z.d * (ed * Y.d) = X.n * (Y.d * ed) * Z.d := by grind
      _ ≤ (Y.n * ed + en * Y.d) * X.d * Z.d := Nat.mul_le_mul_right _ hXY
      _ ≤ (Y.n * ed + (a * ed) * Y.d) * X.d * Z.d :=
          Nat.mul_le_mul_right _ (Nat.mul_le_mul_right _ (Nat.add_le_add_left m1 _))
      _ = ed * X.d * (Y.n * Z.d + a * Y.d * Z.d) := by grind
      _ ≤ ed * X.d * ((Z.n + t * Z.d) * Y.d + a * Y.d * Z.d) :=
          Nat.mul_le_mul_left _ (Nat.add_le_add_right h _)
      _ = (Z.n + (t + a) * Z.d) * X.d * (ed * Y.d) := by grind
  exact Nat.le_of_mul_le_mul_right key (Nat.mul_pos hed hY)

theorem nle_step {X Y Z : Fr} {en ed t a : Nat} (hY : 0 < Y.d) (hed : 0 < ed)
    (hXY : frLe (Fr.add X ⟨en, ed⟩) Y) (hE : a * ed ≤ en) (h : FrNLe Y t Z) : FrNLe X (t + a) Z := by
  unfold frLe Fr.add at hXY
  dsimp only at hXY
  unfold FrNLe at *
  have m1 : a * ed * X.d ≤ en * X.d := Nat.mul_le_mul_right _ hE
  have key : (X.n + (t + a) * X.d) * Z.d * (ed * Y.d) ≤ Z.n * X.d * (ed * Y.d) := by
    calc (X.n + (t + a) * X.d) * Z.d * (ed * Y.d)
        = ((X.n * ed + (a * ed) * X.d) * Y.d) * Z.d + (t * X.d * ed * Y.d) * Z.d := by grind
      _ ≤ ((X.n * ed + en * X.d) * Y.d) * Z.d + (t * X.d * ed * Y.d) * Z.d := by
          apply Nat.add_le_add_right
          exact Nat.mul_le_mul_right _ (Nat.mul_le_mul_right _ (Nat.add_le_add_left m1 _))
      _ ≤ (Y.n * (X.d * ed)) * Z.d + (t * X.d * ed * Y.d) * Z.d := by
          apply Nat.add_le_add_right
          exact Nat.mul_le_mul_right _ hXY
      _ = X.d * ed * ((Y.n + t * Y.d) * Z.d) := by grind
      _ ≤ X.d * ed * (Z.n * Y.d) := Nat.mul_le_mul_left _ h
      _ = Z.n * X.d * (ed * Y.d) := by grind
  exact Nat.le_of_mul_le_mul_right key (Nat.mul_pos hed hY)

/-- What the loop keeps about the principal, relative to the state `s` the swap started from: `xin` is the token the swap takes, `xout` the one it pays. -/
structure BI (xin xout : Tok) (s : State) (st : SwapSt) : Prop where
  inn : FrLeN (PS xin s.positions st.sqrtP) (PS xin s.positions s.pool.sqrtP) st.totalIn
  out : FrNLe (PS xout s.positions st.sqrtP) st.totalOut (PS xout s.positions s.pool.sqrtP)

theorem BI_init (xin xout : Tok) (s : State) (z : Bool) (amt : Nat) : BI xin xout s (swapInit s.pool s.ticks z amt) := by
  constructor
  · show FrLeN (PS xin s.positions s.pool.sqrtP) (PS xin s.positions s.pool.sqrtP) 0
    unfold FrLeN
    simp
  · show FrNLe (PS xout s.positions s.pool.sqrtP) 0 (PS xout s.positions s.pool.sqrtP)
    unfold FrNLe
    simp

theorem BI_of_keep {xin xout : Tok} {s : State} {st1 st3 : SwapSt} (h1 : st3.sqrtP = st1.sqrtP) (h2 : st3.totalIn = st1.totalIn)
    (h3 : st3.totalOut = st1.totalOut) (h : BI xin xout s st1) : BI xin xout s st3 := by
  constructor
  · rw [h1, h2]; exact h.inn
  · rw [h1, h3]; exact h.out

/-! The facts one iteration needs about the target. -/

theorem nt_facts {s : State} (hI : Inv s) {z : Bool} {win : List Int} {lim : Nat} {tick nt : Int} {ini : Bool} {tg : Nat}
    (hns : NextSpec s.pool s.ticks win z lim tick nt ini) (htg : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg) :
    MIN_TICK ≤ nt ∧ nt ≤ MAX_TICK ∧ sqrtAt nt = tg := by
  have hb : MIN_TICK ≤ nt ∧ nt ≤ MAX_TICK := by
    cases ini
    · have := (hns.2 rfl).1
      cases z
      · rw [edge_false] at this
        have h2 : MIN_TICK ≤ MAX_TICK := by decide
        omega
      · rw [edge_true] at this
        have h2 : MIN_TICK ≤ MAX_TICK := by decide
        omega
    · obtain ⟨g, _⟩ := hns.1 rfl
      obtain ⟨a1, a2, a3, _⟩ := gross_pos_facts hI g
      omega
  refine ⟨hb.1, hb.2, ?_⟩
  obtain ⟨_, _, e⟩ := sqrtAtTickE_ok htg
  rw [show max MIN_TICK (min MAX_TICK nt) = nt by omega] at e
  exact e

theorem cls_z {s : State} (hI : Inv s) {lim amt : Nat} {st : SwapSt} (hli : LI s true lim amt st) {win : List Int} {nt : Int} {ini : Bool} {tg : Nat}
    (hns : NextSpec s.pool s.ticks win true lim st.tick nt ini) (hnt : MIN_TICK ≤ nt ∧ nt ≤ MAX_TICK) (htg : sqrtAt nt = tg)
    {n : Nat} (hrng : max tg lim ≤ n ∧ n ≤ st.sqrtP) : ∀ q ∈ s.positions, Cls st.tick n st.sqrtP q := by
  intro q hq
  by_cases h0 : q.liq = 0
  · exact Or.inl h0
  have hl : 0 < q.liq := Nat.pos_of_ne_zero h0
  obtain ⟨a1, a2, a3, _⟩ := hI.posOk q hq
  obtain ⟨gl, gh⟩ := bounds_init hI hq hl
  obtain ⟨hn1, hn2⟩ := hns
  have hco := hli.coh
  have htk := hli.tickr
  have low : ∀ t : Int, 0 < (s.ticks t).gross → t ≤ st.tick → MIN_TICK ≤ t → sqrtAt t ≤ n := by
    intro t gt hle hmin
    cases ini
    · have := ((hn2 rfl).2 t gt).1 rfl hle
      omega
    · have h1 := ((hn1 rfl).2.2.2.2 t gt).1 rfl hle
      have := sqrtAt_mono hmin hnt.2 h1
      omega
  have high : ∀ t : Int, st.tick < t → t ≤ MAX_TICK → st.sqrtP ≤ sqrtAt t := by
    intro t h1 h2
    have c6 := hco.2 (by omega)
    have := sqrtAt_mono (t1 := st.tick + 1) (t2 := t) (by omega) h2 (by omega)
    omega
  by_cases hR : q.lo ≤ st.tick ∧ st.tick < q.hi
  · exact Or.inr (Or.inl ⟨hR, low q.lo gl hR.1 (by omega), high q.hi hR.2 (by omega)⟩)
  · refine Or.inr (Or.inr ⟨hR, ?_⟩)
    by_cases h : q.hi ≤ st.tick
    · exact Or.inl (low q.hi gh h (by omega))
    · exact Or.inr (high q.lo (by omega) (by omega))

theorem cls_up {s : State} (hI : Inv s) {lim amt : Nat} {st : SwapSt} (hli : LI s false lim amt st) {win : List Int} {nt : Int} {ini : Bool} {tg : Nat}
    (hns : NextSpec s.pool s.ticks win false lim st.tick nt ini) (hnt : MIN_TICK ≤ nt ∧ nt ≤ MAX_TICK) (htg : sqrtAt nt = tg)
    {n : Nat} (hrng : n ≤ min tg lim ∧ st.sqrtP ≤ n) : ∀ q ∈ s.positions, Cls st.tick st.sqrtP n q := by
  intro q hq
  by_cases h0 : q.liq = 0
  · exact Or.inl h0
  have hl : 0 < q.liq := Nat.pos_of_ne_zero h0
  obtain ⟨a1, a2, a3, _⟩ := hI.posOk q hq
  obtain ⟨gl, gh⟩ := bounds_init hI hq hl
  obtain ⟨hn1, hn2⟩ := hns
  have hco := hli.coh
  have htk := hli.tickr
  have low : ∀ t : Int, t ≤ st.tick → MIN_TICK ≤ t → sqrtAt t ≤ st.sqrtP := by
    intro t hle hmin
    have := sqrtAt_mono hmin htk.2 hle
    have := hco.1
    omega
  have high : ∀ t : Int, 0 < (s.ticks t).gross → st.tick < t → t ≤ MAX_TICK → n ≤ sqrtAt t := by
    intro t gt hlt hmax
    cases ini
    · have := ((hn2 rfl).2 t gt).2 rfl hlt
      omega
    · have h1 := ((hn1 rfl).2.2.2.2 t gt).2 rfl hlt
      have := sqrtAt_mono hnt.1 hmax h1
      omega
  by_cases hR : q.lo ≤ st.tick ∧ st.tick < q.hi
  · exact Or.inr (Or.inl ⟨hR, low q.lo hR.1 (by omega), high q.hi gh hR.2 (by omega)⟩)
  · refine Or.inr (Or.inr ⟨hR, ?_⟩)
    by_cases h : q.hi ≤ st.tick
    · exact Or.inl (low q.hi h (by omega))
    · exact Or.inr (high q.lo gl (by omega) (by omega))

/-- What one step of the loop does to the price and the totals. -/
theorem stComp_amounts {pool : Pool} {st st1 : SwapSt} {cl : Nat} (h : stComp pool st cl = Except.ok st1) :
    (st.liq = 0 ∧ st1.sqrtP = cl ∧ st1.totalIn = st.totalIn ∧ st1.totalOut = st.totalOut) ∨
    (st.liq ≠ 0 ∧ ∃ stp : SwapStep, compute_swap_step st.sqrtP cl st.liq st.remaining pool.fee_pips = some stp ∧ st1.sqrtP = stp.sqrt_price_next ∧
      st1.totalIn = st.totalIn + stp.amount_in ∧ st1.totalOut = st.totalOut + stp.amount_out) := by
  unfold stComp at h
  by_cases hl0 : st.liq = 0
  · rw [if_pos hl0] at h
    have e3 := pure_ok h
    subst e3
    exact Or.inl ⟨hl0, rfl, rfl, rfl⟩
  · rw [if_neg hl0] at h
    obtain ⟨stp, h3, h⟩ := bind_ok h
    obtain ⟨used, h4, h⟩ := bind_ok h
    obtain ⟨rem, h5, h⟩ := bind_ok h
    obtain ⟨tin, h6, h⟩ := bind_ok h
    obtain ⟨tout, h7, h⟩ := bind_ok h
    obtain ⟨tfee, h8, h⟩ := bind_ok h
    have htin := cadd_le (orErr_ok h6)
    have htout := cadd_le (orErr_ok h7)
    refine Or.inr ⟨hl0, stp, orErr_ok h3, ?_⟩
    by_cases hf : stp.fee_amount > 0
    · rw [if_pos hf] at h
      obtain ⟨dg, h9, h⟩ := bind_ok h
      have e := pure_ok h
      subst e
      exact ⟨rfl, htin.1, htout.1⟩
    · rw [if_neg hf] at h
      have e := pure_ok h
      subst e
      exact ⟨rfl, htin.1, htout.1⟩

theorem SRpre_keep_true {pool : Pool} {arr : M Int} {nt : Int} {ini : Bool} {tg ss : Nat} {st1 st3 : SwapSt} {chk : Bool}
    (h : SRpre pool true arr nt ini tg ss st1 = Except.ok (st3, chk)) :
    st3.sqrtP = st1.sqrtP ∧ st3.totalIn = st1.totalIn ∧ st3.totalOut = st1.totalOut := by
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
      exact ⟨rfl, rfl, rfl⟩
    · simp only [ite_true_eq] at h
      obtain ⟨start, hs1, h⟩ := bind_ok h
      obtain ⟨t, hs2, h⟩ := bind_ok h
      try dsimp only at h
      simp only [Tick.cross] at h
      obtain ⟨ticks', hs3, h⟩ := bind_ok h
      obtain ⟨signed, hs4, h⟩ := bind_ok h
      obtain ⟨liq', hs5, h⟩ := bind_ok h
      obtain ⟨st2, hs6, h⟩ := bind_ok h
      have e6 := pure_ok hs6
      subst e6
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact ⟨rfl, rfl, rfl⟩
  · rw [if_neg hT] at h
    by_cases hmv : st1.sqrtP ≠ ss
    · rw [if_pos hmv] at h
      obtain ⟨tk, hs1, h⟩ := bind_ok h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact ⟨rfl, rfl, rfl⟩
    · rw [if_neg hmv] at h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact ⟨rfl, rfl, rfl⟩

theorem SRpre_keep_false {pool : Pool} {arr : M Int} {nt : Int} {ini : Bool} {tg ss : Nat} {st1 st3 : SwapSt} {chk : Bool}
    (h : SRpre pool false arr nt ini tg ss st1 = Except.ok (st3, chk)) :
    st3.sqrtP = st1.sqrtP ∧ st3.totalIn = st1.totalIn ∧ st3.totalOut = st1.totalOut := by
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
      exact ⟨rfl, rfl, rfl⟩
    · simp only [ite_false_eq, ite_true_eq] at h
      obtain ⟨start, hs1, h⟩ := bind_ok h
      obtain ⟨t, hs2, h⟩ := bind_ok h
      try dsimp only at h
      simp only [Tick.cross] at h
      obtain ⟨ticks', hs3, h⟩ := bind_ok h
      obtain ⟨signed, hs4, h⟩ := bind_ok h
      obtain ⟨liq', hs5, h⟩ := bind_ok h
      obtain ⟨st2, hs6, h⟩ := bind_ok h
      have e6 := pure_ok hs6
      subst e6
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact ⟨rfl, rfl, rfl⟩
  · rw [if_neg hT] at h
    by_cases hmv : st1.sqrtP ≠ ss
    · rw [if_pos hmv] at h
      obtain ⟨tk, hs1, h⟩ := bind_ok h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact ⟨rfl, rfl, rfl⟩
    · rw [if_neg hmv] at h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact ⟨rfl, rfl, rfl⟩

/-! One step of the loop. -/

theorem step_budget_z {s : State} (hI : Inv s) {lim amt : Nat} (hl : LimOk s true lim) (hamt : amt ≤ U128_MAX) {st st1 : SwapSt}
    (hli : LI s true lim amt st) {win : List Int} {nt : Int} {ini : Bool} {tg : Nat}
    (hns : NextSpec s.pool s.ticks win true lim st.tick nt ini)
    (htg : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg) (hrng : max tg lim ≤ st1.sqrtP ∧ st1.sqrtP ≤ st.sqrtP)
    (h : stComp s.pool st (max tg lim) = Except.ok st1) (hbi : BI Tok.t0 Tok.t1 s st) : BI Tok.t0 Tok.t1 s st1 := by
  obtain ⟨hnt1, hnt2, htg'⟩ := nt_facts hI hns htg
  have hcls := cls_z hI hli hns ⟨hnt1, hnt2⟩ htg' hrng
  have hb : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
  have hlim := (hl.1 rfl).1
  have hmin := min_sqrt_pos
  have ha : 0 < st1.sqrtP := by omega
  have I0 := PS0_interval (tick := st.tick) ha hrng.2 s.positions hb hcls
  have I1 := PS1_interval (tick := st.tick) hrng.2 s.positions hb hcls
  rw [← hli.liq.1] at I0 I1
  have hab : 0 < st1.sqrtP * st.sqrtP := Nat.mul_pos ha (by omega)
  have d2 : 0 < 2 ^ 64 := Nat.two_pow_pos 64
  have key : ∃ ain aout : Nat, st1.totalIn = st.totalIn + ain ∧ st1.totalOut = st.totalOut + aout ∧
      st.liq * 2 ^ 64 * (st.sqrtP - st1.sqrtP) ≤ ain * (st1.sqrtP * st.sqrtP) ∧ aout * 2 ^ 64 ≤ st.liq * (st.sqrtP - st1.sqrtP) := by
    rcases stComp_amounts h with ⟨h0, e1, e2, e3⟩ | ⟨h0, stp, hstp, e1, e2, e3⟩
    · refine ⟨0, 0, by omega, by omega, ?_, ?_⟩
      · rw [h0]; simp
      · rw [h0]; simp
    · have hstu : st.sqrtP ≤ U128_MAX := by have := sqrt_u128; have := hli.band.2; omega
      have hu1 : max tg lim ≤ U128_MAX := by
        have := sqrt_u128
        have := hli.band.2
        omega
      have hr : st.remaining ≤ U128_MAX := by have := hli.amt; omega
      have t5 := RomeDexClmm.Proof.swap_step_rounds_for_pool_token0_in hstu hu1 hli.liq.2 hr (by omega) hstp
      rw [← e1] at t5
      exact ⟨stp.amount_in, stp.amount_out, e2, e3, t5.1, t5.2⟩
  obtain ⟨ain, aout, ht1, ht2, hA, hB⟩ := key
  have dY0 : 0 < (PS Tok.t0 s.positions st.sqrtP).d := PS_d_pos Tok.t0 _ hb
  have dY1 : 0 < (PS Tok.t1 s.positions st.sqrtP).d := PS_d_pos Tok.t1 _ hb
  constructor
  · rw [ht1]
    exact leN_step dY0 hab I0.1 hA hbi.inn
  · rw [ht2]
    exact nle_step dY1 d2 I1.2 hB hbi.out

theorem step_budget_up {s : State} (hI : Inv s) {lim amt : Nat} (hl : LimOk s false lim) (hamt : amt ≤ U128_MAX) {st st1 : SwapSt}
    (hli : LI s false lim amt st) {win : List Int} {nt : Int} {ini : Bool} {tg : Nat}
    (hns : NextSpec s.pool s.ticks win false lim st.tick nt ini)
    (htg : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg) (hrng : st1.sqrtP ≤ min tg lim ∧ st.sqrtP ≤ st1.sqrtP)
    (h : stComp s.pool st (min tg lim) = Except.ok st1) (hbi : BI Tok.t1 Tok.t0 s st) : BI Tok.t1 Tok.t0 s st1 := by
  obtain ⟨hnt1, hnt2, htg'⟩ := nt_facts hI hns htg
  have hcls := cls_up hI hli hns ⟨hnt1, hnt2⟩ htg' hrng
  have hb : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
  have hmin := min_sqrt_pos
  have ha : 0 < st.sqrtP := by have := hli.band.1; omega
  have I0 := PS0_interval (tick := st.tick) ha hrng.2 s.positions hb hcls
  have I1 := PS1_interval (tick := st.tick) hrng.2 s.positions hb hcls
  rw [← hli.liq.1] at I0 I1
  have hab : 0 < st.sqrtP * st1.sqrtP := Nat.mul_pos ha (by omega)
  have d2 : 0 < 2 ^ 64 := Nat.two_pow_pos 64
  have key : ∃ ain aout : Nat, st1.totalIn = st.totalIn + ain ∧ st1.totalOut = st.totalOut + aout ∧
      st.liq * (st1.sqrtP - st.sqrtP) ≤ ain * 2 ^ 64 ∧ aout * (st.sqrtP * st1.sqrtP) ≤ st.liq * 2 ^ 64 * (st1.sqrtP - st.sqrtP) := by
    rcases stComp_amounts h with ⟨h0, e1, e2, e3⟩ | ⟨h0, stp, hstp, e1, e2, e3⟩
    · refine ⟨0, 0, by omega, by omega, ?_, ?_⟩
      · rw [h0]; simp
      · rw [h0]; simp
    · have hstu : st.sqrtP ≤ U128_MAX := by have := sqrt_u128; have := hli.band.2; omega
      have hu1 : min tg lim ≤ U128_MAX := by
        have hb2 := (sqrtAt_band (t := nt) ⟨hnt1, hnt2⟩).2
        rw [htg'] at hb2
        have := sqrt_u128
        omega
      have hr : st.remaining ≤ U128_MAX := by have := hli.amt; omega
      by_cases hct : min tg lim ≤ st.sqrtP
      · have t5 := RomeDexClmm.Proof.swap_step_rounds_for_pool_token0_in hstu hu1 hli.liq.2 hr hct hstp
        have hbe : st1.sqrtP = st.sqrtP := by omega
        rw [← e1, hbe, Nat.sub_self, Nat.mul_zero] at t5
        have ha0 : stp.amount_out = 0 := by omega
        refine ⟨stp.amount_in, stp.amount_out, e2, e3, ?_, ?_⟩
        · simp [hbe]
        · simp [ha0, hbe]
      · have t5 := RomeDexClmm.Proof.swap_step_rounds_for_pool_token1_in hstu hu1 hli.liq.2 hr hct hstp
        rw [← e1] at t5
        exact ⟨stp.amount_in, stp.amount_out, e2, e3, t5.1, t5.2⟩
  obtain ⟨ain, aout, ht1, ht2, hA, hB⟩ := key
  have dY0 : 0 < (PS Tok.t0 s.positions st.sqrtP).d := PS_d_pos Tok.t0 _ hb
  have dY1 : 0 < (PS Tok.t1 s.positions st.sqrtP).d := PS_d_pos Tok.t1 _ hb
  constructor
  · rw [ht1]
    exact leN_step dY1 d2 I1.1 hA hbi.inn
  · rw [ht2]
    exact nle_step dY0 hab I0.2 hB hbi.out

/-! The loop. -/

theorem loop_bi_z {s : State} {lim amt : Nat} {win : List Int} (hI : Inv s) (hl : LimOk s true lim) (hamt : amt ≤ U128_MAX) :
    ∀ (fuel : Nat) (st st' : SwapSt), LI s true lim amt st → BI Tok.t0 Tok.t1 s st → st.crossings < 16 →
      swapLoop s.pool true lim win fuel st = Except.ok st' → BI Tok.t0 Tok.t1 s st' := by
  intro fuel
  induction fuel with
  | zero =>
    intro st st' _ _ _ h
    unfold swapLoop at h
    exact (throw_ne_ok h).elim
  | succ fuel ih =>
    intro st st' hli hbi hcr h
    rw [swapLoop_succ_S] at h
    unfold swapIterS at h
    by_cases hc : ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim)
    · rw [if_pos hc] at h
      have e := pure_ok h
      subst e
      exact hbi
    · rw [if_neg hc] at h
      have hc' : 0 < st.remaining ∧ st.sqrtP ≠ lim := Decidable.not_not.mp hc
      have hcont : lim < st.sqrtP := Nat.lt_of_le_of_ne ((hli.dirz rfl).1) (Ne.symm hc'.2)
      obtain ⟨⟨nt, ini⟩, h1, h⟩ := bind_ok h
      obtain ⟨tg, h2, h⟩ := bind_ok h
      simp only [ite_true_eq] at h
      obtain ⟨st1, h3, h⟩ := bind_ok h
      obtain ⟨hns, hst1, hamt1, hrng⟩ := prelude_z hI hl hamt hli hcont h1 h2 h3
      have hbi1 := step_budget_z hI hl hamt hli hns h2 hrng h3 hbi
      rw [swapRestK_eq] at h
      unfold bindK at h
      obtain ⟨⟨st3, chk⟩, hsr, h⟩ := bind_ok h
      try dsimp only at h
      obtain ⟨hli3, hchk⟩ := tail_expose_z hI hl hli hcr hcont hst1 hamt1 hns h2 hrng hsr
      obtain ⟨k1, k2, k3⟩ := SRpre_keep_true hsr
      have hbi3 := BI_of_keep k1 k2 k3 hbi1
      by_cases hch : chk = true
      · rw [if_pos hch] at h
        have e := pure_ok h
        subst e
        exact hbi3
      · rw [if_neg hch] at h
        have hch' : chk = false := by simpa using hch
        exact ih st3 st' hli3 hbi3 (hchk hch') h

theorem loop_bi_up {s : State} {lim amt : Nat} {win : List Int} (hI : Inv s) (hl : LimOk s false lim) (hamt : amt ≤ U128_MAX) :
    ∀ (fuel : Nat) (st st' : SwapSt), LI s false lim amt st → BI Tok.t1 Tok.t0 s st → st.crossings < 16 →
      swapLoop s.pool false lim win fuel st = Except.ok st' → BI Tok.t1 Tok.t0 s st' := by
  intro fuel
  induction fuel with
  | zero =>
    intro st st' _ _ _ h
    unfold swapLoop at h
    exact (throw_ne_ok h).elim
  | succ fuel ih =>
    intro st st' hli hbi hcr h
    rw [swapLoop_succ_S] at h
    unfold swapIterS at h
    by_cases hc : ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim)
    · rw [if_pos hc] at h
      have e := pure_ok h
      subst e
      exact hbi
    · rw [if_neg hc] at h
      have hc' : 0 < st.remaining ∧ st.sqrtP ≠ lim := Decidable.not_not.mp hc
      have hcont : st.sqrtP < lim := Nat.lt_of_le_of_ne ((hli.diru rfl).2.1) hc'.2
      obtain ⟨⟨nt, ini⟩, h1, h⟩ := bind_ok h
      obtain ⟨tg, h2, h⟩ := bind_ok h
      simp only [ite_false_eq] at h
      obtain ⟨st1, h3, h⟩ := bind_ok h
      obtain ⟨hns, hst1, hamt1, hrng⟩ := prelude_up hI hl hamt hli hcont h1 h2 h3
      have hbi1 := step_budget_up hI hl hamt hli hns h2 hrng h3 hbi
      rw [swapRestK_eq] at h
      unfold bindK at h
      obtain ⟨⟨st3, chk⟩, hsr, h⟩ := bind_ok h
      try dsimp only at h
      obtain ⟨hli3, hchk⟩ := tail_expose_up hI hl hli hcr hcont hst1 hamt1 hns h2 hrng hsr
      obtain ⟨k1, k2, k3⟩ := SRpre_keep_false hsr
      have hbi3 := BI_of_keep k1 k2 k3 hbi1
      by_cases hch : chk = true
      · rw [if_pos hch] at h
        have e := pure_ok h
        subst e
        exact hbi3
      · rw [if_neg hch] at h
        have hch' : chk = false := by simpa using hch
        exact ih st3 st' hli3 hbi3 (hchk hch') h

theorem swapLoop_bi {s : State} (hI : Inv s) {z : Bool} {lim amt : Nat} {win : List Int} (hl : LimOk s z lim) (hamt : amt ≤ U128_MAX)
    {fuel : Nat} {st st' : SwapSt} (hli : LI s z lim amt st) (hbi : BI (tokIn z) (tokOut z) s st) (hcr : st.crossings < 16)
    (h : swapLoop s.pool z lim win fuel st = Except.ok st') : BI (tokIn z) (tokOut z) s st' := by
  cases z
  · exact loop_bi_up hI hl hamt fuel st st' hli hbi hcr h
  · exact loop_bi_z hI hl hamt fuel st st' hli hbi hcr h

theorem swapEngine_bi {s : State} (hI : Inv s) {win : List Int} {z : Bool} {amt lim : Nat} {r : SwapRes} (hamt : amt ≤ U128_MAX)
    (h : swapEngine s.pool s.ticks win z amt lim = Except.ok r) :
    ∃ st : SwapSt, BI (tokIn z) (tokOut z) s st ∧ r.amountIn = st.totalIn ∧ r.amountOut = st.totalOut ∧ r.sqrtP = st.sqrtP := by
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
  have hbi := swapLoop_bi hI hl hamt (LI_init hI hl) (BI_init (tokIn z) (tokOut z) s z amt) (by show 0 < 16; decide) h1
  exact ⟨st, hbi, rfl, rfl, rfl⟩

/-- A swap that returned: the positions are as they were, the principal at the new price in the token taken in is at most what it was plus the input and fee... the input (without its fee), and the principal in the token paid out
    plus what was paid out is at most what it was. -/
theorem swap_budget {s s' : State} (hI : Inv s) {o : Nat} {z : Bool} {amt mo lim : Nat} {arrs : List Int} {ain fee aout : Nat}
    {ks : List Step} {crossed : List Int}
    (h : step s (Op.swap o z amt mo lim arrs) = Except.ok (s', Out.swap z ain fee aout ks crossed)) :
    s'.positions = s.positions ∧ FrLeN (PS (tokIn z) s.positions s'.pool.sqrtP) (PS (tokIn z) s.positions s.pool.sqrtP) ain ∧
      FrNLe (PS (tokOut z) s.positions s'.pool.sqrtP) aout (PS (tokOut z) s.positions s.pool.sqrtP) ∧
      s'.vault (tokIn z) = s.vault (tokIn z) + (ain + fee) ∧ s'.vault (tokOut z) + aout = s.vault (tokOut z) := by
  obtain ⟨hamt, hd⟩ := step_swap_ok h
  obtain ⟨r, hr, _, _, _, hmo, hpool, hticks, hpos, harr, hout, hv1, hv2⟩ := doSwap_ok hd
  simp only [Out.swap.injEq] at hout
  obtain ⟨_, h1, h2, h3, h4, h5⟩ := hout
  obtain ⟨st, hbi, e1, e3, e4⟩ := swapEngine_bi hI hamt hr
  have hsq : s'.pool.sqrtP = st.sqrtP := by rw [hpool]; exact e4
  refine ⟨hpos, ?_, ?_, ?_, ?_⟩
  · rw [hsq, h1, e1]; exact hbi.inn
  · rw [hsq, h3, e3]; exact hbi.out
  · rw [h1, h2]; exact hv1
  · rw [h3]; exact hv2

end RomeDexClmmState.Proof
