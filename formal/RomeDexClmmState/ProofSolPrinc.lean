-- The proofs about the state machine, part twenty-two: the exact principal of a position as a function of the price (the price clamped to the position's range), how it relates to what `amountsForLiquidity` pays,
-- and how the sum over the positions moves when the price moves over an interval no position's bound lies inside of.
import RomeDexClmmState.ProofSolFr

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem min_sqrt_pos : 0 < MIN_SQRT_PRICE := by decide

/-- The bounds of a position: both prices positive, the lower below the upper. -/
structure PBnd (q : Position) : Prop where
  pos : 0 < sqrtAt q.lo
  lt : sqrtAt q.lo < sqrtAt q.hi

theorem pbnd_of {q : Position} (h1 : q.lo < q.hi) (h2 : MIN_TICK < q.lo) (h3 : q.hi < MAX_TICK) : PBnd q := by
  have hb := sqrtAt_band (t := q.lo) ⟨by omega, by omega⟩
  have hs := sqrtAt_strict (t1 := q.lo) (t2 := q.hi) (by omega) (by omega) h1
  have hm := min_sqrt_pos
  exact ⟨by omega, hs⟩

theorem pbnd_pos {s : State} (hI : Inv s) {q : Position} (hq : q ∈ s.positions) : PBnd q := by
  obtain ⟨a1, a2, a3, _⟩ := hI.posOk q hq
  exact pbnd_of a1 a2 a3

/-- The price a position is valued at when the pool's price is `p`: `p` clamped to the position's range. -/
def Cl (q : Position) (p : Nat) : Nat := min (max p (sqrtAt q.lo)) (sqrtAt q.hi)

/-- The exact principal of a position in token `x` when the price is `p` (as a fraction): `Pr` of `exactPrincipal`, with the price clamped. -/
def Pr : Tok → Position → Nat → Fr
  | Tok.t0, q, p => ⟨q.liq * 2 ^ 64 * (sqrtAt q.hi - Cl q p), Cl q p * sqrtAt q.hi⟩
  | Tok.t1, q, p => ⟨q.liq * (Cl q p - sqrtAt q.lo), 2 ^ 64⟩

/-- The exact principal of the positions `ps` in token `x` at the price `p`. -/
def PS (x : Tok) (ps : List Position) (p : Nat) : Fr := frSum (ps.map (fun q => Pr x q p))

theorem Cl_lo {q : Position} {p : Nat} (hb : PBnd q) : sqrtAt q.lo ≤ Cl q p := by
  have := hb.lt
  unfold Cl
  omega

theorem Cl_hi {q : Position} {p : Nat} : Cl q p ≤ sqrtAt q.hi := by
  unfold Cl
  omega

theorem Cl_of_le {q : Position} {p : Nat} (hb : PBnd q) (h : p ≤ sqrtAt q.lo) : Cl q p = sqrtAt q.lo := by
  have := hb.lt
  unfold Cl
  omega

theorem Cl_of_ge {q : Position} {p : Nat} (hb : PBnd q) (h : sqrtAt q.hi ≤ p) : Cl q p = sqrtAt q.hi := by
  have := hb.lt
  unfold Cl
  omega

theorem Cl_of_mid {q : Position} {p : Nat} (h1 : sqrtAt q.lo ≤ p) (h2 : p ≤ sqrtAt q.hi) : Cl q p = p := by
  unfold Cl
  omega

theorem Cl_upd (q : Position) (l p : Nat) : Cl { q with liq := l } p = Cl q p := rfl

theorem Pr_d_pos (x : Tok) {q : Position} (p : Nat) (hb : PBnd q) : 0 < (Pr x q p).d := by
  cases x
  · show 0 < Cl q p * sqrtAt q.hi
    have h1 := Cl_lo (p := p) hb
    have h2 := hb.pos
    have h3 := hb.lt
    exact Nat.mul_pos (by omega) (by omega)
  · show 0 < 2 ^ 64
    exact Nat.two_pow_pos 64

theorem PS_d_pos (x : Tok) {ps : List Position} (p : Nat) (hb : ∀ q ∈ ps, PBnd q) : 0 < (PS x ps p).d :=
  frSum_map_pos (fun q hq => Pr_d_pos x p (hb q hq))

/-- In a state that satisfies the invariant, the price a position is valued at in `exactPrincipal` is its range clamped price. -/
theorem valuePrice_eq {s : State} (hI : Inv s) {q : Position} (hq : q ∈ s.positions) : valuePrice s q = Cl q s.pool.sqrtP := by
  obtain ⟨a1, a2, a3, a4, a5, a6, a7⟩ := hI.posOk q hq
  have hb := pbnd_of a1 a2 a3
  obtain ⟨c1, c2, c3, c4, c5, c6⟩ := hI.price
  unfold valuePrice
  by_cases h1 : s.pool.cur < q.lo
  · rw [if_pos h1]
    have e1 := c6 (by omega)
    have e2 := sqrtAt_mono (t1 := s.pool.cur + 1) (t2 := q.lo) (by omega) (by omega) (by omega)
    rw [Cl_of_le hb (by omega)]
  · rw [if_neg h1]
    by_cases h2 : s.pool.cur < q.hi
    · rw [if_pos h2]
      have e1 := c6 (by omega)
      have e2 := sqrtAt_mono (t1 := s.pool.cur + 1) (t2 := q.hi) (by omega) (by omega) (by omega)
      have e3 := sqrtAt_mono (t1 := q.lo) (t2 := s.pool.cur) (by omega) (by omega) (by omega)
      rw [Cl_of_mid (by omega) (by omega)]
    · rw [if_neg h2]
      have e3 := sqrtAt_mono (t1 := q.hi) (t2 := s.pool.cur) (by omega) (by omega) (by omega)
      rw [Cl_of_ge hb (by omega)]

theorem exactPrincipal_eq {s : State} (hI : Inv s) {q : Position} (hq : q ∈ s.positions) (x : Tok) :
    exactPrincipal s q x = Pr x q s.pool.sqrtP := by
  cases x <;> simp only [exactPrincipal, Pr, valuePrice_eq hI hq]

/-! What `amountsForLiquidity` pays, against the exact principal of the same liquidity. -/

theorem amounts_exact {s : State} (hI : Inv s) {q : Position} (hq : q ∈ s.positions) {l : Nat} (hl : l ≤ U128_MAX) {up : Bool} {a0 a1 : Nat}
    (h : amountsForLiquidity s.pool.sqrtP s.pool.cur q.lo q.hi l up = Except.ok (a0, a1)) :
    (up = true → frLe (Pr Tok.t0 { q with liq := l } s.pool.sqrtP) (frNat a0) ∧ frLe (Pr Tok.t1 { q with liq := l } s.pool.sqrtP) (frNat a1)) ∧
    (up = false → frLe (frNat a0) (Pr Tok.t0 { q with liq := l } s.pool.sqrtP) ∧ frLe (frNat a1) (Pr Tok.t1 { q with liq := l } s.pool.sqrtP)) := by
  obtain ⟨a1', a2', a3', _⟩ := hI.posOk q hq
  have hb := pbnd_of a1' a2' a3'
  have hv := valuePrice_eq hI hq
  have hsp : s.pool.sqrtP ≤ U128_MAX := by
    have := hI.price.2.2.2.1
    have := sqrt_u128
    omega
  unfold amountsForLiquidity at h
  obtain ⟨sl, hsl, h⟩ := bind_ok h
  obtain ⟨su, hsu, h⟩ := bind_ok h
  obtain ⟨_, _, esl⟩ := sqrtAtTickE_ok hsl
  obtain ⟨_, _, esu⟩ := sqrtAtTickE_ok hsu
  have hsl_le := sqrtAtTickE_le hsl
  have hsu_le := sqrtAtTickE_le hsu
  have hlt := hb.lt
  have hlo := Cl_lo (p := s.pool.sqrtP) hb
  have hhi := Cl_hi (q := q) (p := s.pool.sqrtP)
  by_cases hc1 : s.pool.cur < q.lo
  · rw [if_pos hc1] at h
    obtain ⟨x, hx, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, e2⟩ := e
    have hcl : Cl q s.pool.sqrtP = sqrtAt q.lo := by
      rw [← hv]
      unfold valuePrice
      rw [if_pos hc1]
    have hmin : min sl su = sl := by omega
    have hmax : max sl su = su := by omega
    have hx' := amount0E_ok hx
    constructor
    · intro hu
      subst hu
      have t := RomeDexClmm.Proof.amount_0_delta_round_up hsl_le hsu_le hl hx'
      rw [hmin, hmax] at t
      refine ⟨?_, ?_⟩
      · simp only [frLe, frNat, Pr, Cl_upd, hcl]
        rw [← esl, ← esu] at t
        rw [← e1]
        simpa using t.1
      · simp only [frLe, frNat, Pr, Cl_upd, hcl, Nat.sub_self, Nat.mul_zero, Nat.zero_mul]
        omega
    · intro hd
      subst hd
      have t := RomeDexClmm.Proof.amount_0_delta_round_down hsl_le hsu_le hl hx'
      rw [hmin, hmax] at t
      refine ⟨?_, ?_⟩
      · simp only [frLe, frNat, Pr, Cl_upd, hcl]
        rw [← esl, ← esu] at t
        rw [← e1]
        simpa using t.1
      · simp only [frLe, frNat, Pr, Cl_upd, hcl, Nat.sub_self, Nat.mul_zero, Nat.zero_mul]
        omega
  · rw [if_neg hc1] at h
    by_cases hc2 : s.pool.cur < q.hi
    · rw [if_pos hc2] at h
      obtain ⟨x, hx, h⟩ := bind_ok h
      obtain ⟨y, hy, h⟩ := bind_ok h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      have hcl : Cl q s.pool.sqrtP = s.pool.sqrtP := by
        rw [← hv]
        unfold valuePrice
        rw [if_neg hc1, if_pos hc2]
      have hmin0 : min s.pool.sqrtP su = s.pool.sqrtP := by omega
      have hmax0 : max s.pool.sqrtP su = su := by omega
      have hmin1 : min sl s.pool.sqrtP = sl := by omega
      have hmax1 : max sl s.pool.sqrtP = s.pool.sqrtP := by omega
      have hx' := amount0E_ok hx
      have hy' := amount1E_ok hy
      constructor
      · intro hu
        subst hu
        have t0 := RomeDexClmm.Proof.amount_0_delta_round_up hsp hsu_le hl hx'
        have t1 := RomeDexClmm.Proof.amount_1_delta_round_up hsl_le hsp hl hy'
        rw [hmin0, hmax0] at t0
        rw [hmin1, hmax1] at t1
        rw [← esl] at t1
        rw [← esu] at t0
        refine ⟨?_, ?_⟩
        · simp only [frLe, frNat, Pr, Cl_upd, hcl]
          rw [← e1]
          simpa using t0.1
        · simp only [frLe, frNat, Pr, Cl_upd, hcl]
          rw [← e2]
          simpa using t1.1
      · intro hd
        subst hd
        have t0 := RomeDexClmm.Proof.amount_0_delta_round_down hsp hsu_le hl hx'
        have t1 := RomeDexClmm.Proof.amount_1_delta_round_down hsl_le hsp hl hy'
        rw [hmin0, hmax0] at t0
        rw [hmin1, hmax1] at t1
        rw [← esl] at t1
        rw [← esu] at t0
        refine ⟨?_, ?_⟩
        · simp only [frLe, frNat, Pr, Cl_upd, hcl]
          rw [← e1]
          simpa using t0.1
        · simp only [frLe, frNat, Pr, Cl_upd, hcl]
          rw [← e2]
          simpa using t1.1
    · rw [if_neg hc2] at h
      obtain ⟨y, hy, h⟩ := bind_ok h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      have hcl : Cl q s.pool.sqrtP = sqrtAt q.hi := by
        rw [← hv]
        unfold valuePrice
        rw [if_neg hc1, if_neg hc2]
      have hmin : min sl su = sl := by omega
      have hmax : max sl su = su := by omega
      have hy' := amount1E_ok hy
      constructor
      · intro hu
        subst hu
        have t := RomeDexClmm.Proof.amount_1_delta_round_up hsl_le hsu_le hl hy'
        rw [hmin, hmax] at t
        rw [← esl, ← esu] at t
        refine ⟨?_, ?_⟩
        · simp only [frLe, frNat, Pr, Cl_upd, hcl, Nat.sub_self, Nat.mul_zero, Nat.zero_mul]
          rw [← e1]
          simp
        · simp only [frLe, frNat, Pr, Cl_upd, hcl]
          rw [← e2]
          simpa using t.1
      · intro hd
        subst hd
        have t := RomeDexClmm.Proof.amount_1_delta_round_down hsl_le hsu_le hl hy'
        rw [hmin, hmax] at t
        rw [← esl, ← esu] at t
        refine ⟨?_, ?_⟩
        · simp only [frLe, frNat, Pr, Cl_upd, hcl, Nat.sub_self, Nat.mul_zero, Nat.zero_mul]
          rw [← e1]
          simp
        · simp only [frLe, frNat, Pr, Cl_upd, hcl]
          rw [← e2]
          simpa using t.1

/-! The principal is additive in the liquidity. -/

theorem Pr_add (x : Tok) (q : Position) (a b p : Nat) :
    frEqv (Pr x { q with liq := a + b } p) (Fr.add (Pr x { q with liq := a } p) (Pr x { q with liq := b } p)) := by
  cases x
  · show frEqv ⟨(a + b) * 2 ^ 64 * (sqrtAt q.hi - Cl q p), Cl q p * sqrtAt q.hi⟩
      (Fr.add ⟨a * 2 ^ 64 * (sqrtAt q.hi - Cl q p), Cl q p * sqrtAt q.hi⟩ ⟨b * 2 ^ 64 * (sqrtAt q.hi - Cl q p), Cl q p * sqrtAt q.hi⟩)
    generalize sqrtAt q.hi - Cl q p = t
    generalize Cl q p * sqrtAt q.hi = D
    unfold frEqv frLe Fr.add
    dsimp only
    constructor <;> grind
  · show frEqv ⟨(a + b) * (Cl q p - sqrtAt q.lo), 2 ^ 64⟩
      (Fr.add ⟨a * (Cl q p - sqrtAt q.lo), 2 ^ 64⟩ ⟨b * (Cl q p - sqrtAt q.lo), 2 ^ 64⟩)
    generalize Cl q p - sqrtAt q.lo = t
    generalize (2 : Nat) ^ 64 = D
    unfold frEqv frLe Fr.add
    dsimp only
    constructor <;> grind

/-! An interval of prices that no bound of a funded position lies inside of. -/

/-- The liquidity of the position if its range holds `tick`, else 0 (the summand of `Lsum`). -/
def lq (tick : Int) (q : Position) : Nat := if q.lo ≤ tick ∧ tick < q.hi then q.liq else 0

theorem Lsum_cons (q : Position) (rest : List Position) (x : Int) : Lsum (q :: rest) x = lq x q + Lsum rest x := by
  unfold Lsum
  rw [sumN_cons]
  rfl

theorem Lsum_nil (x : Int) : Lsum [] x = 0 := rfl

/-- What a position is, against the interval `[a, b]` of prices and the tick `tick` the interval is at: it has no liquidity, or its range holds the tick and the interval is inside its prices, or its range does not hold the
    tick and the whole interval is above its upper price or below its lower price. -/
def Cls (tick : Int) (a b : Nat) (q : Position) : Prop :=
  q.liq = 0 ∨ ((q.lo ≤ tick ∧ tick < q.hi) ∧ sqrtAt q.lo ≤ a ∧ b ≤ sqrtAt q.hi) ∨ (¬ (q.lo ≤ tick ∧ tick < q.hi) ∧ (sqrtAt q.hi ≤ a ∨ b ≤ sqrtAt q.lo))

theorem id0 (L T a b su : Nat) (h1 : a ≤ b) (h2 : b ≤ su) :
    L * T * (su - a) * (b * su * (a * b)) = (L * T * (su - b) * (a * b) + L * T * (b - a) * (b * su)) * (a * su) := by
  obtain ⟨k, hk⟩ := Nat.exists_eq_add_of_le h1
  obtain ⟨m, hm⟩ := Nat.exists_eq_add_of_le h2
  subst hk
  subst hm
  have e1 : a + k + m - a = k + m := by omega
  have e2 : a + k + m - (a + k) = m := by omega
  have e3 : a + k - a = k := by omega
  rw [e1, e2, e3]
  grind

theorem Pr0_step {tick : Int} {a b : Nat} {q : Position} (hb : PBnd q) (hab : a ≤ b) (hc : Cls tick a b q) :
    frEqv (Pr Tok.t0 q a) (Fr.add (Pr Tok.t0 q b) ⟨lq tick q * 2 ^ 64 * (b - a), a * b⟩) := by
  rcases hc with h0 | ⟨hR, h1, h2⟩ | ⟨hR, h3⟩
  · have hz : lq tick q = 0 := by
      unfold lq
      split <;> omega
    simp only [frEqv, frLe, Fr.add, Pr, h0, hz, Nat.zero_mul, Nat.mul_zero, Nat.add_zero, Nat.zero_add]
    exact ⟨Nat.le_refl _, Nat.le_refl _⟩
  · have hca : Cl q a = a := Cl_of_mid h1 (by omega)
    have hcb : Cl q b = b := Cl_of_mid (by omega) h2
    have hl : lq tick q = q.liq := by
      unfold lq
      rw [if_pos hR]
    simp only [frEqv, frLe, Fr.add, Pr, hca, hcb, hl]
    exact ⟨Nat.le_of_eq (id0 q.liq (2 ^ 64) a b (sqrtAt q.hi) hab h2), Nat.le_of_eq (id0 q.liq (2 ^ 64) a b (sqrtAt q.hi) hab h2).symm⟩
  · have hc : Cl q a = Cl q b := by
      rcases h3 with h3 | h3
      · rw [Cl_of_ge hb h3, Cl_of_ge hb (by omega)]
      · rw [Cl_of_le hb (by omega), Cl_of_le hb h3]
    have hz : lq tick q = 0 := by
      unfold lq
      rw [if_neg hR]
    simp only [frEqv, frLe, Fr.add, Pr, hc, hz, Nat.zero_mul, Nat.mul_zero, Nat.add_zero]
    constructor <;> grind

theorem Pr1_step {tick : Int} {a b : Nat} {q : Position} (hb : PBnd q) (hab : a ≤ b) (hc : Cls tick a b q) :
    q.liq * (Cl q b - sqrtAt q.lo) = q.liq * (Cl q a - sqrtAt q.lo) + lq tick q * (b - a) := by
  rcases hc with h0 | ⟨hR, h1, h2⟩ | ⟨hR, h3⟩
  · have hz : lq tick q = 0 := by
      unfold lq
      split <;> omega
    rw [hz, h0]
    simp
  · have hca : Cl q a = a := Cl_of_mid h1 (by omega)
    have hcb : Cl q b = b := Cl_of_mid (by omega) h2
    have hl : lq tick q = q.liq := by
      unfold lq
      rw [if_pos hR]
    rw [hca, hcb, hl]
    have e : b - sqrtAt q.lo = (a - sqrtAt q.lo) + (b - a) := by omega
    rw [e, Nat.mul_add]
  · have hc : Cl q a = Cl q b := by
      rcases h3 with h3 | h3
      · rw [Cl_of_ge hb h3, Cl_of_ge hb (by omega)]
      · rw [Cl_of_le hb (by omega), Cl_of_le hb h3]
    have hz : lq tick q = 0 := by
      unfold lq
      rw [if_neg hR]
    rw [hz, hc]
    simp

theorem PN1_interval {tick : Int} {a b : Nat} (hab : a ≤ b) :
    ∀ ps : List Position, (∀ q ∈ ps, PBnd q) → (∀ q ∈ ps, Cls tick a b q) →
      sumN ps (fun q => q.liq * (Cl q b - sqrtAt q.lo)) = sumN ps (fun q => q.liq * (Cl q a - sqrtAt q.lo)) + Lsum ps tick * (b - a) := by
  intro ps
  induction ps with
  | nil =>
    intro _ _
    simp only [sumN_nil, Lsum_nil, Nat.zero_mul, Nat.add_zero]
  | cons q rest ih =>
    intro hb hc
    have h1 := Pr1_step (hb q List.mem_cons_self) hab (hc q List.mem_cons_self)
    have h2 := ih (fun r hr => hb r (List.mem_cons_of_mem _ hr)) (fun r hr => hc r (List.mem_cons_of_mem _ hr))
    rw [sumN_cons, sumN_cons, Lsum_cons, Nat.add_mul]
    omega

theorem PS0_interval {tick : Int} {a b : Nat} (ha : 0 < a) (hab : a ≤ b) :
    ∀ ps : List Position, (∀ q ∈ ps, PBnd q) → (∀ q ∈ ps, Cls tick a b q) →
      frEqv (PS Tok.t0 ps a) (Fr.add (PS Tok.t0 ps b) ⟨Lsum ps tick * 2 ^ 64 * (b - a), a * b⟩) := by
  intro ps
  induction ps with
  | nil =>
    intro _ _
    simp only [PS, List.map_nil, frSum_nil, Lsum_nil, Nat.zero_mul]
    unfold frEqv frLe Fr.add
    dsimp only
    constructor <;> simp
  | cons q rest ih =>
    intro hb hc
    have hbq := hb q List.mem_cons_self
    have hbr : ∀ r ∈ rest, PBnd r := fun r hr => hb r (List.mem_cons_of_mem _ hr)
    have pw := Pr0_step hbq hab (hc q List.mem_cons_self)
    have IH := ih hbr (fun r hr => hc r (List.mem_cons_of_mem _ hr))
    have hab0 : 0 < a * b := Nat.mul_pos ha (by omega)
    have dB : 0 < (Pr Tok.t0 q b).d := Pr_d_pos Tok.t0 b hbq
    have dSB : 0 < (PS Tok.t0 rest b).d := PS_d_pos Tok.t0 b hbr
    have dSA : 0 < (PS Tok.t0 rest a).d := PS_d_pos Tok.t0 a hbr
    have dA : 0 < (Pr Tok.t0 q a).d := Pr_d_pos Tok.t0 a hbq
    have hsum : PS Tok.t0 (q :: rest) a = Fr.add (Pr Tok.t0 q a) (PS Tok.t0 rest a) := rfl
    have hsumb : PS Tok.t0 (q :: rest) b = Fr.add (Pr Tok.t0 q b) (PS Tok.t0 rest b) := rfl
    rw [hsum, hsumb, Lsum_cons]
    -- step 1: both parts rewritten
    have s1 : frEqv (Fr.add (Pr Tok.t0 q a) (PS Tok.t0 rest a))
        (Fr.add (Fr.add (Pr Tok.t0 q b) ⟨lq tick q * 2 ^ 64 * (b - a), a * b⟩) (Fr.add (PS Tok.t0 rest b) ⟨Lsum rest tick * 2 ^ 64 * (b - a), a * b⟩)) :=
      frAdd_eqv pw IH
    have s2 : Fr.add (Fr.add (Pr Tok.t0 q b) ⟨lq tick q * 2 ^ 64 * (b - a), a * b⟩) (Fr.add (PS Tok.t0 rest b) ⟨Lsum rest tick * 2 ^ 64 * (b - a), a * b⟩) =
        Fr.add (Fr.add (Pr Tok.t0 q b) (PS Tok.t0 rest b)) (Fr.add ⟨lq tick q * 2 ^ 64 * (b - a), a * b⟩ ⟨Lsum rest tick * 2 ^ 64 * (b - a), a * b⟩) :=
      fr_add_add_add_comm _ _ _ _
    have s3 : frEqv (Fr.add (⟨lq tick q * 2 ^ 64 * (b - a), a * b⟩ : Fr) ⟨Lsum rest tick * 2 ^ 64 * (b - a), a * b⟩) ⟨(lq tick q + Lsum rest tick) * 2 ^ 64 * (b - a), a * b⟩ := by
      unfold frEqv frLe Fr.add
      dsimp only
      constructor <;> grind
    have s4 : frEqv (Fr.add (Fr.add (Pr Tok.t0 q b) (PS Tok.t0 rest b)) (Fr.add ⟨lq tick q * 2 ^ 64 * (b - a), a * b⟩ ⟨Lsum rest tick * 2 ^ 64 * (b - a), a * b⟩))
        (Fr.add (Fr.add (Pr Tok.t0 q b) (PS Tok.t0 rest b)) ⟨(lq tick q + Lsum rest tick) * 2 ^ 64 * (b - a), a * b⟩) :=
      frAdd_eqv (frEqv_refl _) s3
    have dmid : 0 < (Fr.add (Fr.add (Pr Tok.t0 q b) ⟨lq tick q * 2 ^ 64 * (b - a), a * b⟩) (Fr.add (PS Tok.t0 rest b) ⟨Lsum rest tick * 2 ^ 64 * (b - a), a * b⟩)).d := by
      rw [fr_add_d, fr_add_d, fr_add_d]
      exact Nat.mul_pos (Nat.mul_pos dB hab0) (Nat.mul_pos dSB hab0)
    refine frEqv_trans dmid s1 ?_
    rw [s2]
    exact s4

theorem PS1_interval {tick : Int} {a b : Nat} (hab : a ≤ b) (ps : List Position) (hb : ∀ q ∈ ps, PBnd q) (hc : ∀ q ∈ ps, Cls tick a b q) :
    frEqv (PS Tok.t1 ps b) (Fr.add (PS Tok.t1 ps a) ⟨Lsum ps tick * (b - a), 2 ^ 64⟩) := by
  have hD : 0 < 2 ^ 64 := Nat.two_pow_pos 64
  have cb : frEqv (PS Tok.t1 ps b) ⟨sumN ps (fun q => q.liq * (Cl q b - sqrtAt q.lo)), 2 ^ 64⟩ :=
    frSum_const_den ps (fun q => q.liq * (Cl q b - sqrtAt q.lo)) (2 ^ 64) hD
  have ca : frEqv (PS Tok.t1 ps a) ⟨sumN ps (fun q => q.liq * (Cl q a - sqrtAt q.lo)), 2 ^ 64⟩ :=
    frSum_const_den ps (fun q => q.liq * (Cl q a - sqrtAt q.lo)) (2 ^ 64) hD
  have hn := PN1_interval hab ps hb hc
  have step1 : frEqv (Fr.add (PS Tok.t1 ps a) ⟨Lsum ps tick * (b - a), 2 ^ 64⟩)
      (Fr.add ⟨sumN ps (fun q => q.liq * (Cl q a - sqrtAt q.lo)), 2 ^ 64⟩ ⟨Lsum ps tick * (b - a), 2 ^ 64⟩) :=
    frAdd_eqv ca (frEqv_refl _)
  have step2 : frEqv ⟨sumN ps (fun q => q.liq * (Cl q b - sqrtAt q.lo)), 2 ^ 64⟩
      (Fr.add ⟨sumN ps (fun q => q.liq * (Cl q a - sqrtAt q.lo)), 2 ^ 64⟩ ⟨Lsum ps tick * (b - a), 2 ^ 64⟩) := by
    rw [hn]
    unfold frEqv frLe Fr.add
    dsimp only
    constructor <;> grind
  have dPS : 0 < (PS Tok.t1 ps b).d := PS_d_pos Tok.t1 b hb
  have dmid : 0 < (Fr.add ⟨sumN ps (fun q => q.liq * (Cl q a - sqrtAt q.lo)), 2 ^ 64⟩ ⟨Lsum ps tick * (b - a), 2 ^ 64⟩).d := by
    rw [fr_add_d]
    exact Nat.mul_pos hD hD
  have dsb : 0 < (⟨sumN ps (fun q => q.liq * (Cl q b - sqrtAt q.lo)), 2 ^ 64⟩ : Fr).d := hD
  exact frEqv_trans dsb cb (frEqv_trans dmid step2 (frEqv_symm step1))

end RomeDexClmmState.Proof
