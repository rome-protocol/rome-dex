-- The proofs about the state machine, part eighteen: what the swap loop does to the fee growth. The loop keeps, for each funded position, the growth inside its range as it was at the start of the swap plus the
-- growth of the steps that ran while the loop's tick was inside the range (modulo 2^128); every outside value, the global growth and every checkpoint is a residue below 2^128; every step took a fee whose
-- growth, times the step's liquidity, is at most that fee, scaled; the fee of the swap is the sum of the fees of its steps.
import RomeDexClmmState.ProofFeeArith
import RomeDexClmmState.ProofFeeSums
import RomeDexClmmState.ProofExp

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

def fgTok (pl : Pool) : Tok → Nat
  | .t0 => pl.fg0
  | .t1 => pl.fg1

def outTok (t : Tick) : Tok → Nat
  | .t0 => t.out0
  | .t1 => t.out1

/-- Every value that a growth is computed from is a residue: the global growths, the outside value of every tick, the checkpoint of every position. -/
structure InvF (s : State) : Prop where
  fg : ∀ x, fgTok s.pool x < 2 ^ 128
  out : ∀ t x, outTok (s.ticks t) x < 2 ^ 128
  last : ∀ q ∈ s.positions, ∀ x, q.last x < 2 ^ 128

theorem inside_eq (s : State) (p : Position) (x : Tok) :
    inside s p x = fee_growth_inside p.lo p.hi s.pool.cur (fgTok s.pool x) (outTok (s.ticks p.lo) x) (outTok (s.ticks p.hi) x) := by
  cases x <;> rfl

theorem inside_lt (s : State) (p : Position) (x : Tok) : inside s p x < 2 ^ 128 := by
  rw [inside_eq]
  exact fgi_lt _ _ _ _ _ _

/-- A funded position bounds two ticks that hold liquidity. -/
theorem funded_gross {s : State} (hI : Inv s) {p : Position} (hp : p ∈ s.positions) (hl : 0 < p.liq) :
    0 < (s.ticks p.lo).gross ∧ 0 < (s.ticks p.hi).gross := by
  constructor
  · have h1 : (if p.lo = p.lo ∨ p.hi = p.lo then p.liq else 0) ≤
        sumN s.positions (fun r => if r.lo = p.lo ∨ r.hi = p.lo then r.liq else 0) :=
      sumN_le_of_mem (f := fun r : Position => if r.lo = p.lo ∨ r.hi = p.lo then r.liq else 0) hp
    rw [if_pos (Or.inl rfl)] at h1
    rw [hI.gross p.lo]
    omega
  · have h1 : (if p.lo = p.hi ∨ p.hi = p.hi then p.liq else 0) ≤
        sumN s.positions (fun r => if r.lo = p.hi ∨ r.hi = p.hi then r.liq else 0) :=
      sumN_le_of_mem (f := fun r : Position => if r.lo = p.hi ∨ r.hi = p.hi then r.liq else 0) hp
    rw [if_pos (Or.inr rfl)] at h1
    rw [hI.gross p.hi]
    omega

/-- The global growth of token `x` as the loop holds it: the loop's own for the input token, the pool's for the other. -/
def glT (s : State) (z : Bool) (st : SwapSt) (x : Tok) : Nat := if x = tokIn z then st.fgIn else fgTok s.pool x

/-- The growth inside a funded position's range as the loop's state gives it. -/
def insL (s : State) (z : Bool) (st : SwapSt) (p : Position) (x : Tok) : Nat :=
  fee_growth_inside p.lo p.hi st.tick (glT s z st x) (outTok (st.ticks p.lo) x) (outTok (st.ticks p.hi) x)

/-- What the steps so far add to the growth inside a position's range: the sum of their growth over the steps whose tick is in the range, for the input token. -/
def addv (z : Bool) (st : SwapSt) (p : Position) (x : Tok) : Nat :=
  if x = tokIn z then sumSteps (st.steps.filter (fun k => decide (p.lo ≤ k.tick ∧ k.tick < p.hi))) else 0

structure FI (s : State) (z : Bool) (st : SwapSt) : Prop where
  ob : ∀ t x, outTok (st.ticks t) x < 2 ^ 128
  gb : st.fgIn < 2 ^ 128
  pb : ∀ x, fgTok s.pool x < 2 ^ 128
  ins : ∀ p ∈ s.positions, 0 < p.liq → ∀ x, insL s z st p x = (inside s p x + addv z st p x) % 2 ^ 128
  stp : ∀ k ∈ st.steps, 0 < k.liq ∧ k.liq = Lsum s.positions k.tick ∧ k.dg * k.liq ≤ k.fee * 2 ^ 64 ∧ fee_growth_delta k.fee k.liq = some k.dg
  tf : st.totalFee = sumK st.steps (fun k => k.fee)

theorem FI_init {s : State} (hF : InvF s) (z : Bool) (amt : Nat) : FI s z (swapInit s.pool s.ticks z amt) where
  ob := fun t x => hF.out t x
  gb := by
    cases z
    · exact hF.fg Tok.t1
    · exact hF.fg Tok.t0
  pb := hF.fg
  ins := by
    intro p hp hl x
    have hg : glT s z (swapInit s.pool s.ticks z amt) x = fgTok s.pool x := by
      unfold glT
      by_cases hx : x = tokIn z
      · rw [if_pos hx]
        subst hx
        cases z <;> rfl
      · rw [if_neg hx]
    have e1 : insL s z (swapInit s.pool s.ticks z amt) p x = inside s p x := by
      rw [inside_eq]
      unfold insL
      rw [hg]
      try rfl
    have e2 : addv z (swapInit s.pool s.ticks z amt) p x = 0 := by
      unfold addv
      split
      · rfl
      · rfl
    rw [e1, e2, Nat.add_zero]
    exact (Nat.mod_eq_of_lt (inside_lt s p x)).symm
  stp := by
    intro k hk
    exact absurd hk (by simp [swapInit])
  tf := rfl

theorem cadd_le {a b x : Nat} (h : checked_add a b = some x) : x = a + b ∧ x ≤ U128_MAX := by
  unfold checked_add at h
  split at h
  · rename_i hh
    have := Option.some.inj h
    subst this
    exact ⟨rfl, hh⟩
  · exact nomatch h

/-- What one step of the swap does to the loop's state: the ticks, the tick and the crossings stay, and either nothing is recorded or one step is, with its growth added to the loop's global growth. -/
theorem stComp_shape {pool : Pool} {st st1 : SwapSt} {cl : Nat} (h : stComp pool st cl = Except.ok st1) :
    (st1.ticks = st.ticks ∧ st1.tick = st.tick ∧ st1.liq = st.liq ∧ st1.crossed = st.crossed ∧ st1.crossings = st.crossings) ∧
    ((st1.fgIn = st.fgIn ∧ st1.steps = st.steps ∧ st1.totalFee = st.totalFee) ∨
     (∃ dg fee : Nat, 0 < fee ∧ fee ≤ U128_MAX ∧ fee_growth_delta fee st.liq = some dg ∧ st1.fgIn = (st.fgIn + dg) % U128 ∧
        st1.steps = st.steps ++ [({ tick := st.tick, liq := st.liq, dg := dg, fee := fee } : Step)] ∧ st1.totalFee = st.totalFee + fee)) := by
  unfold stComp at h
  by_cases hl0 : st.liq = 0
  · rw [if_pos hl0] at h
    have e3 := pure_ok h
    subst e3
    exact ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, Or.inl ⟨rfl, rfl, rfl⟩⟩
  · rw [if_neg hl0] at h
    obtain ⟨stp, h3, h⟩ := bind_ok h
    obtain ⟨used, h4, h⟩ := bind_ok h
    obtain ⟨rem, h5, h⟩ := bind_ok h
    obtain ⟨tin, h6, h⟩ := bind_ok h
    obtain ⟨tout, h7, h⟩ := bind_ok h
    obtain ⟨tfee, h8, h⟩ := bind_ok h
    have htfee := cadd_le (orErr_ok h8)
    by_cases hf : stp.fee_amount > 0
    · rw [if_pos hf] at h
      obtain ⟨dg, h9, h⟩ := bind_ok h
      have e := pure_ok h
      subst e
      refine ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, Or.inr ⟨dg, stp.fee_amount, hf, by omega, orErr_ok h9, rfl, rfl, htfee.1⟩⟩
    · rw [if_neg hf] at h
      have e := pure_ok h
      subst e
      refine ⟨⟨rfl, rfl, rfl, rfl, rfl⟩, Or.inl ⟨rfl, rfl, ?_⟩⟩
      have h0 : stp.fee_amount = 0 := by omega
      have h1 := htfee.1
      show tfee = st.totalFee
      omega

theorem FI_comp {s : State} {z : Bool} {lim amt : Nat} {pool : Pool} (hI : Inv s) {st st1 : SwapSt} {cl : Nat}
    (hli : LI s z lim amt st) (hfi : FI s z st) (h : stComp pool st cl = Except.ok st1) : FI s z st1 := by
  obtain ⟨⟨e1, e2, e3, e4, e5⟩, hc⟩ := stComp_shape h
  rcases hc with ⟨f1, f2, f3⟩ | ⟨dg, fee, hf0, hfle, hfd, f1, f2, f3⟩
  · refine ⟨fun t x => ?_, ?_, hfi.pb, ?_, ?_, ?_⟩
    · rw [e1]; exact hfi.ob t x
    · rw [f1]; exact hfi.gb
    · intro p hp hl x
      have g1 : insL s z st1 p x = insL s z st p x := by
        unfold insL glT
        rw [e1, e2, f1]
      have g2 : addv z st1 p x = addv z st p x := by
        unfold addv
        rw [f2]
      rw [g1, g2]
      exact hfi.ins p hp hl x
    · intro k hk
      rw [f2] at hk
      exact hfi.stp k hk
    · rw [f2, f3]
      exact hfi.tf
  · have hdgp := RomeDexClmm.Proof.fee_growth_delta_floor hfle hfd
    have hlq := hli.liq.1
    refine ⟨fun t x => ?_, ?_, hfi.pb, ?_, ?_, ?_⟩
    · rw [e1]; exact hfi.ob t x
    · rw [f1]; exact mod_self_lt _
    · intro p hp hl x
      obtain ⟨hlh, _⟩ := hI.posOk p hp
      have hth := hfi.ins p hp hl x
      by_cases hx : x = tokIn z
      · have hg1 : glT s z st1 x = (st.fgIn + dg) % U128 := by
          unfold glT
          rw [if_pos hx, f1]
        have hg0 : glT s z st x = st.fgIn := by
          unfold glT
          rw [if_pos hx]
        have g1 : insL s z st1 p x = (insL s z st p x + (if p.lo ≤ st.tick ∧ st.tick < p.hi then dg else 0)) % 2 ^ 128 := by
          unfold insL
          rw [hg1, hg0, e1, e2]
          exact fgi_growth hlh (hfi.ob _ x) (hfi.ob _ x)
        have g2 : addv z st1 p x = addv z st p x + (if p.lo ≤ st.tick ∧ st.tick < p.hi then dg else 0) := by
          simp only [addv, if_pos hx, f2]
          exact sumSteps_filter_snoc st.steps ({ tick := st.tick, liq := st.liq, dg := dg, fee := fee } : Step) (p.lo ≤ st.tick ∧ st.tick < p.hi)
            (fun k => decide (p.lo ≤ k.tick ∧ k.tick < p.hi)) rfl
        rw [g1, g2, hth]
        exact mod_add_mod _ _ _
      · have hg : glT s z st1 x = glT s z st x := by
          unfold glT
          rw [if_neg hx, if_neg hx]
        have g1 : insL s z st1 p x = insL s z st p x := by
          unfold insL
          rw [hg, e1, e2]
        have g2 : addv z st1 p x = addv z st p x := by
          unfold addv
          rw [if_neg hx, if_neg hx]
        rw [g1, g2]
        exact hth
    · intro k hk
      rw [f2] at hk
      rcases List.mem_append.mp hk with hk | hk
      · exact hfi.stp k hk
      · have := List.mem_singleton.mp hk
        subst this
        exact ⟨Nat.pos_of_ne_zero hdgp.1, hlq, hdgp.2.1, hfd⟩
    · have h1 := hfi.tf
      rw [f2, f3]
      simp only [sumK_append, sumK_cons, sumK_nil]
      omega

/-! What the loop's tail does, read off the crossed ticks. -/

theorem cmem_true {s : State} {lim amt : Nat} {st : SwapSt} (hli : LI s true lim amt st) (t : Int) :
    t ∈ st.crossed ↔ (0 < (s.ticks t).gross ∧ st.tick < t ∧ t ≤ s.pool.cur) := by
  rw [hli.cmem t]
  constructor
  · rintro ⟨a, ⟨_, b1, b2⟩ | ⟨hf, _⟩⟩
    · exact ⟨a, b1, b2⟩
    · exact absurd hf (by decide)
  · rintro ⟨a, b1, b2⟩
    exact ⟨a, Or.inl ⟨rfl, b1, b2⟩⟩

theorem cmem_false {s : State} {lim amt : Nat} {st : SwapSt} (hli : LI s false lim amt st) (t : Int) :
    t ∈ st.crossed ↔ (0 < (s.ticks t).gross ∧ s.pool.cur < t ∧ t ≤ st.tick) := by
  rw [hli.cmem t]
  constructor
  · rintro ⟨a, ⟨hf, _⟩ | ⟨_, b1, b2⟩⟩
    · exact absurd hf (by decide)
    · exact ⟨a, b1, b2⟩
  · rintro ⟨a, b1, b2⟩
    exact ⟨a, Or.inr ⟨rfl, b1, b2⟩⟩

theorem stab_true {s : State} {lim amt : Nat} {st st' : SwapSt} (hli : LI s true lim amt st) (hli' : LI s true lim amt st') {t0 : Int}
    (hg : 0 < (s.ticks t0).gross) (h : t0 ∈ st.crossed ↔ t0 ∈ st'.crossed) : (t0 ≤ st.tick ↔ t0 ≤ st'.tick) := by
  have c1 := cmem_true hli t0
  have c2 := cmem_true hli' t0
  have d1 := (hli.dirz rfl).2.2
  have d2 := (hli'.dirz rfl).2.2
  by_cases hc : t0 ≤ s.pool.cur
  · have e1 : t0 ∈ st.crossed ↔ st.tick < t0 := ⟨fun hh => (c1.mp hh).2.1, fun hh => c1.mpr ⟨hg, hh, hc⟩⟩
    have e2 : t0 ∈ st'.crossed ↔ st'.tick < t0 := ⟨fun hh => (c2.mp hh).2.1, fun hh => c2.mpr ⟨hg, hh, hc⟩⟩
    have k : st.tick < t0 ↔ st'.tick < t0 := e1.symm.trans (h.trans e2)
    constructor <;> intro hh <;> omega
  · constructor <;> intro hh <;> omega

theorem stab_false {s : State} {lim amt : Nat} {st st' : SwapSt} (hli : LI s false lim amt st) (hli' : LI s false lim amt st') {t0 : Int}
    (hg : 0 < (s.ticks t0).gross) (h : t0 ∈ st.crossed ↔ t0 ∈ st'.crossed) : (t0 ≤ st.tick ↔ t0 ≤ st'.tick) := by
  have c1 := cmem_false hli t0
  have c2 := cmem_false hli' t0
  have d1 := (hli.diru rfl).2.2
  have d2 := (hli'.diru rfl).2.2
  by_cases hc : s.pool.cur < t0
  · have e1 : t0 ∈ st.crossed ↔ t0 ≤ st.tick := ⟨fun hh => (c1.mp hh).2.2, fun hh => c1.mpr ⟨hg, hc, hh⟩⟩
    have e2 : t0 ∈ st'.crossed ↔ t0 ≤ st'.tick := ⟨fun hh => (c2.mp hh).2.2, fun hh => c2.mpr ⟨hg, hc, hh⟩⟩
    exact e1.symm.trans (h.trans e2)
  · constructor <;> intro hh <;> omega

theorem stab_tick {s : State} {z : Bool} {lim amt : Nat} {st st' : SwapSt} (hli : LI s z lim amt st) (hli' : LI s z lim amt st') {t0 : Int}
    (hg : 0 < (s.ticks t0).gross) (h : t0 ∈ st.crossed ↔ t0 ∈ st'.crossed) : (t0 ≤ st.tick ↔ t0 ≤ st'.tick) := by
  cases z
  · exact stab_false hli hli' hg h
  · exact stab_true hli hli' hg h

theorem not_mem_new_true {s : State} {lim amt : Nat} {st st' : SwapSt} (hli' : LI s true lim amt st') {nt : Int}
    (hc : st'.crossed = st.crossed ++ [nt]) : nt ∉ st.crossed := by
  intro hh
  have h1 := hli'.cord.1 rfl
  rw [hc, List.pairwise_append] at h1
  exact absurd (h1.2.2 nt hh nt (List.mem_singleton.mpr rfl)) (Int.lt_irrefl _)

theorem not_mem_new_false {s : State} {lim amt : Nat} {st st' : SwapSt} (hli' : LI s false lim amt st') {nt : Int}
    (hc : st'.crossed = st.crossed ++ [nt]) : nt ∉ st.crossed := by
  intro hh
  have h1 := hli'.cord.2 rfl
  rw [hc, List.pairwise_append] at h1
  exact absurd (h1.2.2 nt hh nt (List.mem_singleton.mpr rfl)) (Int.lt_irrefl _)

theorem flip_tick {s : State} {z : Bool} {lim amt : Nat} {st st' : SwapSt} (hli : LI s z lim amt st) (hli' : LI s z lim amt st') {nt : Int}
    (hc : st'.crossed = st.crossed ++ [nt]) :
    0 < (s.ticks nt).gross ∧ ((nt ≤ st.tick ∧ ¬ nt ≤ st'.tick) ∨ (¬ nt ≤ st.tick ∧ nt ≤ st'.tick)) := by
  have hm : nt ∈ st'.crossed := by
    rw [hc]
    exact List.mem_append.mpr (Or.inr (List.mem_singleton.mpr rfl))
  cases z
  · have hn := not_mem_new_false hli' hc
    have c2 := (cmem_false hli' nt).mp hm
    have h3 : ¬ nt ≤ st.tick := fun hle => hn ((cmem_false hli nt).mpr ⟨c2.1, c2.2.1, hle⟩)
    exact ⟨c2.1, Or.inr ⟨h3, c2.2.2⟩⟩
  · have hn := not_mem_new_true hli' hc
    have c2 := (cmem_true hli' nt).mp hm
    have h3 : ¬ st.tick < nt := fun hlt => hn ((cmem_true hli nt).mpr ⟨c2.1, hlt, c2.2.2⟩)
    exact ⟨c2.1, Or.inl ⟨by omega, by omega⟩⟩

/-- A tail that crosses nothing keeps the ticks, the global growth, the steps and the crossed list. -/
def NCshape (st1 st3 : SwapSt) : Prop :=
  st3.ticks = st1.ticks ∧ st3.fgIn = st1.fgIn ∧ st3.steps = st1.steps ∧ st3.totalFee = st1.totalFee ∧ st3.crossed = st1.crossed

/-- A tail that crosses the tick `nt` flips its outside values to the loop's global growth less what they were, and keeps the rest. -/
def Cshape (pool : Pool) (z : Bool) (st1 st3 : SwapSt) (nt : Int) : Prop :=
  (∀ t x, outTok (st3.ticks t) x =
      if t = nt then wrapping_sub (if x = tokIn z then st1.fgIn else fgTok pool x) (outTok (st1.ticks nt) x) else outTok (st1.ticks t) x) ∧
  st3.fgIn = st1.fgIn ∧ st3.steps = st1.steps ∧ st3.totalFee = st1.totalFee ∧ st3.crossed = st1.crossed ++ [nt] ∧
  st3.tick = (if z then nt - 1 else nt)

theorem SRpre_shape_true {pool : Pool} {arr : M Int} {nt : Int} {ini : Bool} {tg ss : Nat} {st1 st3 : SwapSt} {chk : Bool}
    (h : SRpre pool true arr nt ini tg ss st1 = Except.ok (st3, chk)) : NCshape st1 st3 ∨ Cshape pool true st1 st3 nt := by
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
      exact Or.inl ⟨rfl, rfl, rfl, rfl, rfl⟩
    · simp only [ite_true_eq] at h
      obtain ⟨start, hs1, h⟩ := bind_ok h
      obtain ⟨t, hs2, h⟩ := bind_ok h
      have ht : t = st1.ticks nt := readTick_ok hs2
      try dsimp only at h
      simp only [Tick.cross] at h
      obtain ⟨ticks', hs3, h⟩ := bind_ok h
      have htk := writeTick_ok hs3
      obtain ⟨signed, hs4, h⟩ := bind_ok h
      obtain ⟨liq', hs5, h⟩ := bind_ok h
      obtain ⟨st2, hs6, h⟩ := bind_ok h
      have e6 := pure_ok hs6
      subst e6
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      refine Or.inr ⟨?_, rfl, rfl, rfl, rfl, rfl⟩
      intro tt x
      show outTok (ticks' tt) x = _
      rw [htk]
      try dsimp only
      by_cases hx : tt = nt
      · subst hx
        rw [if_pos rfl, if_pos rfl, ht]
        cases x <;> first | rfl | simp [tokIn, fgTok, outTok]
      · rw [if_neg hx, if_neg hx]
  · rw [if_neg hT] at h
    by_cases hmv : st1.sqrtP ≠ ss
    · rw [if_pos hmv] at h
      obtain ⟨tk, hs1, h⟩ := bind_ok h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact Or.inl ⟨rfl, rfl, rfl, rfl, rfl⟩
    · rw [if_neg hmv] at h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact Or.inl ⟨rfl, rfl, rfl, rfl, rfl⟩

theorem SRpre_shape_false {pool : Pool} {arr : M Int} {nt : Int} {ini : Bool} {tg ss : Nat} {st1 st3 : SwapSt} {chk : Bool}
    (h : SRpre pool false arr nt ini tg ss st1 = Except.ok (st3, chk)) : NCshape st1 st3 ∨ Cshape pool false st1 st3 nt := by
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
      exact Or.inl ⟨rfl, rfl, rfl, rfl, rfl⟩
    · simp only [ite_false_eq, ite_true_eq] at h
      obtain ⟨start, hs1, h⟩ := bind_ok h
      obtain ⟨t, hs2, h⟩ := bind_ok h
      have ht : t = st1.ticks nt := readTick_ok hs2
      try dsimp only at h
      simp only [Tick.cross] at h
      obtain ⟨ticks', hs3, h⟩ := bind_ok h
      have htk := writeTick_ok hs3
      obtain ⟨signed, hs4, h⟩ := bind_ok h
      obtain ⟨liq', hs5, h⟩ := bind_ok h
      obtain ⟨st2, hs6, h⟩ := bind_ok h
      have e6 := pure_ok hs6
      subst e6
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      refine Or.inr ⟨?_, rfl, rfl, rfl, rfl, rfl⟩
      intro tt x
      show outTok (ticks' tt) x = _
      rw [htk]
      try dsimp only
      by_cases hx : tt = nt
      · subst hx
        rw [if_pos rfl, if_pos rfl, ht]
        cases x <;> first | rfl | simp [tokIn, fgTok, outTok]
      · rw [if_neg hx, if_neg hx]
  · rw [if_neg hT] at h
    by_cases hmv : st1.sqrtP ≠ ss
    · rw [if_pos hmv] at h
      obtain ⟨tk, hs1, h⟩ := bind_ok h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact Or.inl ⟨rfl, rfl, rfl, rfl, rfl⟩
    · rw [if_neg hmv] at h
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact Or.inl ⟨rfl, rfl, rfl, rfl, rfl⟩

/-- The tail of an iteration keeps the invariant. -/
theorem FI_tail {s : State} {z : Bool} {lim amt : Nat} (hI : Inv s) {st st1 st3 : SwapSt} {nt : Int}
    (hli : LI s z lim amt st) (hli3 : LI s z lim amt st3)
    (hst1 : st1.ticks = st.ticks ∧ st1.tick = st.tick ∧ st1.crossed = st.crossed)
    (hf1 : FI s z st1) (hsh : NCshape st1 st3 ∨ Cshape s.pool z st1 st3 nt) : FI s z st3 := by
  obtain ⟨hs1t, hs1k, hs1c⟩ := hst1
  rcases hsh with ⟨n1, n2, n3, n4, n5⟩ | ⟨c1, c2, c3, c4, c5, c6⟩
  · refine ⟨fun t x => ?_, ?_, hf1.pb, ?_, ?_, ?_⟩
    · rw [n1]; exact hf1.ob t x
    · rw [n2]; exact hf1.gb
    · intro p hp hl x
      obtain ⟨hg1, hg2⟩ := funded_gross hI hp hl
      have hcr : st3.crossed = st.crossed := by rw [n5, hs1c]
      have sl := stab_tick hli hli3 hg1 (by rw [hcr])
      have sh := stab_tick hli hli3 hg2 (by rw [hcr])
      have e1 : insL s z st3 p x = insL s z st1 p x := by
        unfold insL glT
        rw [n1, n2]
        apply fgi_range
        · rw [hs1k]; exact sl
        · rw [hs1k]; omega
      rw [e1, hf1.ins p hp hl x]
      unfold addv
      rw [n3]
    · intro k hk
      rw [n3] at hk
      exact hf1.stp k hk
    · rw [n3, n4]
      exact hf1.tf
  · refine ⟨fun t x => ?_, ?_, hf1.pb, ?_, ?_, ?_⟩
    · rw [c1 t x]
      split
      · exact wsub_lt _ _
      · exact hf1.ob t x
    · rw [c2]; exact hf1.gb
    · intro p hp hl x
      obtain ⟨hg1, hg2⟩ := funded_gross hI hp hl
      obtain ⟨hlh, _⟩ := hI.posOk p hp
      obtain ⟨hgnt, hfl⟩ := flip_tick (nt := nt) hli hli3 (by rw [c5, hs1c])
      have hcr' : ∀ t0 : Int, t0 ≠ nt → (t0 ∈ st.crossed ↔ t0 ∈ st3.crossed) := by
        intro t0 hne
        rw [c5, hs1c]
        constructor
        · intro hh
          exact List.mem_append.mpr (Or.inl hh)
        · intro hh
          rcases List.mem_append.mp hh with hh | hh
          · exact hh
          · exact absurd (List.mem_singleton.mp hh) hne
      have hgl : glT s z st1 x < 2 ^ 128 := by
        unfold glT
        split
        · exact hf1.gb
        · exact hf1.pb x
      have hgl3 : glT s z st3 x = glT s z st1 x := by
        unfold glT
        rw [c2]
      have ha := hf1.ob p.lo x
      have hb := hf1.ob p.hi x
      have eins : insL s z st3 p x = insL s z st1 p x := by
        unfold insL
        rw [hgl3]
        by_cases hlo : p.lo = nt
        · have hhi : p.hi ≠ nt := by omega
          have o1 := c1 p.lo x
          have o2 := c1 p.hi x
          rw [if_pos hlo] at o1
          rw [if_neg hhi] at o2
          have sh := stab_tick hli hli3 hg2 (hcr' p.hi hhi)
          subst hlo
          have o1' : outTok (st3.ticks p.lo) x = wrapping_sub (glT s z st1 x) (outTok (st1.ticks p.lo) x) := o1
          rw [o1', o2]
          apply fgi_cross_lo hlh hgl ha hb
          · rw [hs1k]; exact hfl
          · rw [hs1k]; omega
        · by_cases hhi : p.hi = nt
          · have sl := stab_tick hli hli3 hg1 (hcr' p.lo hlo)
            have o1 := c1 p.lo x
            have o2 := c1 p.hi x
            rw [if_neg hlo] at o1
            rw [if_pos hhi] at o2
            subst hhi
            have o2' : outTok (st3.ticks p.hi) x = wrapping_sub (glT s z st1 x) (outTok (st1.ticks p.hi) x) := o2
            rw [o1, o2']
            apply fgi_cross_hi hlh hgl ha hb
            · rw [hs1k]; exact sl
            · rw [hs1k]; omega
          · have sl := stab_tick hli hli3 hg1 (hcr' p.lo hlo)
            have sh := stab_tick hli hli3 hg2 (hcr' p.hi hhi)
            have o1 := c1 p.lo x
            have o2 := c1 p.hi x
            rw [if_neg hlo] at o1
            rw [if_neg hhi] at o2
            rw [o1, o2]
            apply fgi_range
            · rw [hs1k]; exact sl
            · rw [hs1k]; omega
      rw [eins, hf1.ins p hp hl x]
      unfold addv
      rw [c3]
    · intro k hk
      rw [c3] at hk
      exact hf1.stp k hk
    · rw [c3, c4]
      exact hf1.tf

theorem loop_fi_z {s : State} {lim amt : Nat} {win : List Int} (hI : Inv s) (hl : LimOk s true lim) (hamt : amt ≤ U128_MAX) :
    ∀ (fuel : Nat) (st st' : SwapSt), LI s true lim amt st → FI s true st → st.crossings < 16 →
      swapLoop s.pool true lim win fuel st = Except.ok st' → FI s true st' := by
  intro fuel
  induction fuel with
  | zero =>
    intro st st' _ _ _ h
    unfold swapLoop at h
    exact (throw_ne_ok h).elim
  | succ fuel ih =>
    intro st st' hli hfi hcr h
    rw [swapLoop_succ_S] at h
    unfold swapIterS at h
    by_cases hc : ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim)
    · rw [if_pos hc] at h
      have e := pure_ok h
      subst e
      exact hfi
    · rw [if_neg hc] at h
      have hc' : 0 < st.remaining ∧ st.sqrtP ≠ lim := Decidable.not_not.mp hc
      have hcont : lim < st.sqrtP := Nat.lt_of_le_of_ne ((hli.dirz rfl).1) (Ne.symm hc'.2)
      obtain ⟨⟨nt, ini⟩, h1, h⟩ := bind_ok h
      obtain ⟨tg, h2, h⟩ := bind_ok h
      simp only [ite_true_eq] at h
      obtain ⟨st1, h3, h⟩ := bind_ok h
      obtain ⟨hns, hst1, hamt1, hrng⟩ := prelude_z hI hl hamt hli hcont h1 h2 h3
      rw [swapRestK_eq] at h
      unfold bindK at h
      obtain ⟨⟨st3, chk⟩, hsr, h⟩ := bind_ok h
      try dsimp only at h
      obtain ⟨hli3, hchk⟩ := tail_expose_z hI hl hli hcr hcont hst1 hamt1 hns h2 hrng hsr
      have hfi1 := FI_comp hI hli hfi h3
      have hsh := SRpre_shape_true hsr
      have hfi3 := FI_tail hI hli hli3 ⟨hst1.1, hst1.2.1, hst1.2.2.2.1⟩ hfi1 hsh
      by_cases hch : chk = true
      · rw [if_pos hch] at h
        have e := pure_ok h
        subst e
        exact hfi3
      · rw [if_neg hch] at h
        have hch' : chk = false := by simpa using hch
        exact ih st3 st' hli3 hfi3 (hchk hch') h

theorem loop_fi_up {s : State} {lim amt : Nat} {win : List Int} (hI : Inv s) (hl : LimOk s false lim) (hamt : amt ≤ U128_MAX) :
    ∀ (fuel : Nat) (st st' : SwapSt), LI s false lim amt st → FI s false st → st.crossings < 16 →
      swapLoop s.pool false lim win fuel st = Except.ok st' → FI s false st' := by
  intro fuel
  induction fuel with
  | zero =>
    intro st st' _ _ _ h
    unfold swapLoop at h
    exact (throw_ne_ok h).elim
  | succ fuel ih =>
    intro st st' hli hfi hcr h
    rw [swapLoop_succ_S] at h
    unfold swapIterS at h
    by_cases hc : ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim)
    · rw [if_pos hc] at h
      have e := pure_ok h
      subst e
      exact hfi
    · rw [if_neg hc] at h
      have hc' : 0 < st.remaining ∧ st.sqrtP ≠ lim := Decidable.not_not.mp hc
      have hcont : st.sqrtP < lim := Nat.lt_of_le_of_ne ((hli.diru rfl).2.1) hc'.2
      obtain ⟨⟨nt, ini⟩, h1, h⟩ := bind_ok h
      obtain ⟨tg, h2, h⟩ := bind_ok h
      simp only [ite_false_eq] at h
      obtain ⟨st1, h3, h⟩ := bind_ok h
      obtain ⟨hns, hst1, hamt1, hrng⟩ := prelude_up hI hl hamt hli hcont h1 h2 h3
      rw [swapRestK_eq] at h
      unfold bindK at h
      obtain ⟨⟨st3, chk⟩, hsr, h⟩ := bind_ok h
      try dsimp only at h
      obtain ⟨hli3, hchk⟩ := tail_expose_up hI hl hli hcr hcont hst1 hamt1 hns h2 hrng hsr
      have hfi1 := FI_comp hI hli hfi h3
      have hsh := SRpre_shape_false hsr
      have hfi3 := FI_tail hI hli hli3 ⟨hst1.1, hst1.2.1, hst1.2.2.2.1⟩ hfi1 hsh
      by_cases hch : chk = true
      · rw [if_pos hch] at h
        have e := pure_ok h
        subst e
        exact hfi3
      · rw [if_neg hch] at h
        have hch' : chk = false := by simpa using hch
        exact ih st3 st' hli3 hfi3 (hchk hch') h

theorem swapLoop_fi {s : State} (hI : Inv s) {z : Bool} {lim amt : Nat} {win : List Int} (hl : LimOk s z lim) (hamt : amt ≤ U128_MAX)
    {fuel : Nat} {st st' : SwapSt} (hli : LI s z lim amt st) (hfi : FI s z st) (hcr : st.crossings < 16)
    (h : swapLoop s.pool z lim win fuel st = Except.ok st') : FI s z st' := by
  cases z
  · exact loop_fi_up hI hl hamt fuel st st' hli hfi hcr h
  · exact loop_fi_z hI hl hamt fuel st st' hli hfi hcr h

theorem swapEngine_fi {s : State} (hI : Inv s) (hF : InvF s) {win : List Int} {z : Bool} {amt lim : Nat} {r : SwapRes} (hamt : amt ≤ U128_MAX)
    (h : swapEngine s.pool s.ticks win z amt lim = Except.ok r) :
    ∃ st : SwapSt, LimOk s z lim ∧ LI s z lim amt st ∧ FI s z st ∧ r.amountIn = st.totalIn ∧ r.fee = st.totalFee ∧ r.amountOut = st.totalOut ∧
      r.sqrtP = st.sqrtP ∧ r.cur = max MIN_TICK (min MAX_TICK st.tick) ∧ r.liq = st.liq ∧ r.ticks = st.ticks ∧ r.steps = st.steps ∧
      r.fgIn = st.fgIn ∧ r.crossed = st.crossed ∧ st.crossings ≤ 16 := by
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
  have hfi := swapLoop_fi hI hl hamt (LI_init hI hl) (FI_init hF z amt) (by show 0 < 16; decide) h1
  exact ⟨st, hl, hli, hfi, rfl, rfl, rfl, rfl, rfl, rfl, rfl, rfl, rfl, rfl, hli.cnt.2⟩

/-- Everything a returned swap says about the fee growth. -/
theorem swap_fee_facts {s s' : State} (hI : Inv s) (hF : InvF s) {o : Nat} {z : Bool} {amt mo lim : Nat} {arrs : List Int} {ain fee aout : Nat}
    {ks : List Step} {crossed : List Int}
    (h : step s (Op.swap o z amt mo lim arrs) = Except.ok (s', Out.swap z ain fee aout ks crossed)) :
    ∃ st : SwapSt, LI s z (defaultLimit z lim) amt st ∧ FI s z st ∧ fee = st.totalFee ∧ ks = st.steps ∧ s'.ticks = st.ticks ∧
      s'.pool.cur = max MIN_TICK (min MAX_TICK st.tick) ∧ (∀ x, fgTok s'.pool x = glT s z st x) ∧ s'.positions = s.positions ∧ s'.arrays = s.arrays := by
  obtain ⟨hamt, hd⟩ := step_swap_ok h
  obtain ⟨r, hr, _, _, _, hmo, hpool, hticks, hpos, harr, hout, hv1, hv2⟩ := doSwap_ok hd
  simp only [Out.swap.injEq] at hout
  obtain ⟨_, h1, h2, h3, h4, h5⟩ := hout
  obtain ⟨st, hl, hli, hfi, e1, e2, e3, e4, e5, e6, e7, e8, e9, e10, e11⟩ := swapEngine_fi hI hF hamt hr
  refine ⟨st, hli, hfi, by rw [h2, e2], by rw [h4, e8], by rw [hticks, e7], ?_, ?_, hpos, harr⟩
  · rw [hpool]
    exact e5
  · intro x
    rw [hpool]
    cases z <;> cases x <;> simp [fgTok, glT, tokIn, e9]

end RomeDexClmmState.Proof
