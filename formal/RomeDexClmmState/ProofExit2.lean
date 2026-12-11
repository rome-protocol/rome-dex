-- The proofs about the state machine, part twenty-nine: the withdrawal of a position with liquidity (a decrease of all of it with minimums 0), the collect and the close are not refused, in a reachable state
-- whose position liquidity is below 2^127. The engine's work (the two tick updates, the fees, the sums, the clearing, the bitmap, the amounts) is built step by step out of the parts of `ProofExit1.lean`; what
-- the vaults hold comes from the solvency statements.
import RomeDexClmmState.ProofExit1

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-! The liquidity of a position against the sums. -/

theorem ex_sum_ind_le (ps : List Position) (P : Position → Prop) [DecidablePred P] :
    sumN ps (fun r => if P r then r.liq else 0) ≤ sumN ps (fun r => r.liq) := by
  apply sumN_mono
  intro r _
  show (if P r then r.liq else 0) ≤ r.liq
  by_cases h : P r
  · rw [if_pos h]
    exact Nat.le_refl _
  · rw [if_neg h]
    exact Nat.zero_le _

theorem ex_liq_le_posLiq {s : State} (hI : Inv s) {p : Position} (hp : p ∈ s.positions) : p.liq ≤ s.pool.posLiq := by
  have h1 : p.liq ≤ sumN s.positions (fun r => r.liq) := sumN_le_of_mem (f := fun r : Position => r.liq) hp
  rw [hI.posLiq.1]
  exact h1

theorem ex_net_bounds {s : State} (hI : Inv s) {p : Position} (hp : p ∈ s.positions) (hcap : s.pool.posLiq < 2 ^ 127) :
    I128_MIN ≤ (s.ticks p.lo).net - (p.liq : Int) ∧ (s.ticks p.lo).net - (p.liq : Int) ≤ I128_MAX ∧
    I128_MIN ≤ (s.ticks p.hi).net + (p.liq : Int) ∧ (s.ticks p.hi).net + (p.liq : Int) ≤ I128_MAX := by
  have hlt := (hI.posOk p hp).1
  have hpl : s.pool.posLiq = sumN s.positions (fun r => r.liq) := hI.posLiq.1
  have nlo := hI.net p.lo
  have nhi := hI.net p.hi
  have A1 : sumN s.positions (fun r => if r.lo = p.lo then r.liq else 0) ≤ sumN s.positions (fun r => r.liq) :=
    ex_sum_ind_le s.positions (fun r => r.lo = p.lo)
  have A2 : sumN s.positions (fun r => if r.lo = p.hi then r.liq else 0) ≤ sumN s.positions (fun r => r.liq) :=
    ex_sum_ind_le s.positions (fun r => r.lo = p.hi)
  have B2 : sumN s.positions (fun r => if r.hi = p.hi then r.liq else 0) ≤ sumN s.positions (fun r => r.liq) :=
    ex_sum_ind_le s.positions (fun r => r.hi = p.hi)
  have B2' : p.liq ≤ sumN s.positions (fun r => if r.hi = p.hi then r.liq else 0) := by
    have h := sumN_le_of_mem (f := fun r : Position => if r.hi = p.hi then r.liq else 0) hp
    have h' : (if p.hi = p.hi then p.liq else 0) ≤ sumN s.positions (fun r => if r.hi = p.hi then r.liq else 0) := h
    rw [if_pos rfl] at h'
    exact h'
  have e2 : ∀ r ∈ s.positions, (if r.hi = p.lo then r.liq else 0) + (if r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi then r.liq else 0) ≤ r.liq := by
    intro r _
    by_cases h1 : r.hi = p.lo
    · by_cases h2 : r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi
      · exfalso
        omega
      · rw [if_pos h1, if_neg h2]
        omega
    · rw [if_neg h1]
      by_cases h2 : r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi
      · rw [if_pos h2]
        omega
      · rw [if_neg h2]
        omega
  have e3 : sumN s.positions (fun r => (if r.hi = p.lo then r.liq else 0) + (if r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi then r.liq else 0)) ≤
      sumN s.positions (fun r => r.liq) := sumN_mono e2
  have e4 : sumN s.positions (fun r => (if r.hi = p.lo then r.liq else 0) + (if r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi then r.liq else 0)) =
      sumN s.positions (fun r => if r.hi = p.lo then r.liq else 0) +
        sumN s.positions (fun r => if r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi then r.liq else 0) := sumN_add _ _ _
  have e5 : p.liq ≤ sumN s.positions (fun r => if r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi then r.liq else 0) := by
    have h := sumN_le_of_mem (f := fun r : Position => if r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi then r.liq else 0) hp
    have h' : (if p.owner = p.owner ∧ p.lo = p.lo ∧ p.hi = p.hi then p.liq else 0) ≤
        sumN s.positions (fun r => if r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi then r.liq else 0) := h
    rw [if_pos ⟨rfl, rfl, rfl⟩] at h'
    exact h'
  unfold I128_MIN I128_MAX
  omega

/-! The two tick arrays of a position and the engine. -/

/-- The `do` notation of the handlers pushes the rest of the block into each branch of a `let x ← if ...`; this puts the branch back inside the bind. -/
theorem ex_ite_bind {α β : Type} (c : Prop) [Decidable c] (A B : M α) (f : α → M β) :
    (if c then A >>= f else B >>= f) = ((if c then A else B) >>= f) := by
  by_cases h : c
  · rw [if_pos h, if_pos h]
  · rw [if_neg h, if_neg h]

def exWin (la ua : Int) : List Int := if (la == ua) = true then [la] else [la, ua]

theorem ex_win_mem (la ua : Int) : la ∈ exWin la ua ∧ ua ∈ exWin la ua := by
  unfold exWin
  by_cases h : (la == ua) = true
  · rw [if_pos h]
    have e := beq_iff_eq.mp h
    subst e
    simp
  · rw [if_neg h]
    simp

theorem ex_modifyPosition_dec_ok {s : State} (hI : Inv s) (hcap : s.pool.posLiq < 2 ^ 127) {p : Position} (hp : p ∈ s.positions) (hl : 0 < p.liq)
    {win : List Int} (hwl : tickArrayStartIndex p.lo s.pool.spacing ∈ win) (hwu : tickArrayStartIndex p.hi s.pool.spacing ∈ win)
    (hfee0 : p.owed0 + p.liq * wrapping_sub (inside s p Tok.t0) p.last0 / 2 ^ 64 ≤ U64_MAX)
    (hfee1 : p.owed1 + p.liq * wrapping_sub (inside s p Tok.t1) p.last1 / 2 ^ 64 ≤ U64_MAX)
    {a0 a1 : Nat} (hA : amountsForLiquidity s.pool.sqrtP s.pool.cur p.lo p.hi p.liq false = Except.ok (a0, a1)) :
    ∃ r : ModRes, modifyPosition s.pool s.ticks p win (-(p.liq : Int)) = Except.ok r ∧ r.a0 = a0 ∧ r.a1 = a1 := by
  obtain ⟨hlt, hlo1, hhi1, hal1, hal2, hlq, hmem⟩ := hI.posOk p hp
  have hsp := hI.tier
  obtain ⟨hgl, hgh⟩ := funded_gross hI hp hl
  have hgrossLo : p.liq ≤ (s.ticks p.lo).gross := by
    rw [hI.gross p.lo]
    have h1 : (if p.lo = p.lo ∨ p.hi = p.lo then p.liq else 0) ≤
        sumN s.positions (fun r => if r.lo = p.lo ∨ r.hi = p.lo then r.liq else 0) :=
      sumN_le_of_mem (f := fun r : Position => if r.lo = p.lo ∨ r.hi = p.lo then r.liq else 0) hp
    rw [if_pos (Or.inl rfl)] at h1
    exact h1
  have hgrossHi : p.liq ≤ (s.ticks p.hi).gross := by
    rw [hI.gross p.hi]
    have h1 : (if p.lo = p.hi ∨ p.hi = p.hi then p.liq else 0) ≤
        sumN s.positions (fun r => if r.lo = p.hi ∨ r.hi = p.hi then r.liq else 0) :=
      sumN_le_of_mem (f := fun r : Position => if r.lo = p.hi ∨ r.hi = p.hi then r.liq else 0) hp
    rw [if_pos (Or.inr rfl)] at h1
    exact h1
  have hnb := ex_net_bounds hI hp hcap
  have hposLiq : p.liq ≤ s.pool.posLiq := ex_liq_le_posLiq hI hp
  have hne : p.hi ≠ p.lo := by omega
  have hl2 : p.lo ≤ MAX_TICK := by omega
  have hh2 : MIN_TICK ≤ p.hi := by omega
  have hlo1' : MIN_TICK ≤ p.lo := by omega
  have hhi1' : p.hi ≤ MAX_TICK := by omega
  have hiniL : arrayInitialized s.pool (tickArrayStartIndex p.lo s.pool.spacing) = true :=
    (hI.bitmap _).mpr ⟨p.lo, rfl, hgl⟩
  have hiniU : arrayInitialized s.pool (tickArrayStartIndex p.hi s.pool.spacing) = true :=
    (hI.bitmap _).mpr ⟨p.hi, rfl, hgh⟩
  -- the update of the lower tick
  obtain ⟨tL, flL, hUL, oL0, oL1⟩ := ex_updTick_dec (pool := s.pool) (win := win) (tk := s.ticks) (tick := p.lo) (isUpper := false) (l := p.liq)
    hsp hwl hlo1' hl2 hal1 hl hgrossLo hgl (X := (s.ticks p.lo).net - (p.liq : Int))
    (by first | simp [Int.sub_eq_add_neg] | rfl) hnb.1 hnb.2.1
  generalize hT1 : (fun x => if x = p.lo then tL else s.ticks x) = tk1 at hUL
  have e1 : tk1 p.hi = s.ticks p.hi := by
    rw [← hT1]
    simp [hne]
  -- the update of the upper tick
  obtain ⟨tU, flU, hUU, oU0, oU1⟩ := ex_updTick_dec (pool := s.pool) (win := win) (tk := tk1) (tick := p.hi) (isUpper := true) (l := p.liq)
    hsp hwu hh2 hhi1' hal2 hl (by rw [e1]; exact hgrossHi) (by rw [e1]; exact hgh) (X := (s.ticks p.hi).net + (p.liq : Int))
    (by rw [e1]; simp) hnb.2.2.1 hnb.2.2.2
  generalize hT2 : (fun x => if x = p.hi then tU else tk1 x) = tk2 at hUU
  -- the fee growth inside the range
  rcases hF : feeGrowthInsideFromTicks tL tU p.lo p.hi s.pool.cur s.pool.fg0 s.pool.fg1 with ⟨in0, in1⟩
  have hin : in0 = inside s p Tok.t0 ∧ in1 = inside s p Tok.t1 := by
    unfold feeGrowthInsideFromTicks at hF
    simp only [Prod.mk.injEq] at hF
    obtain ⟨f0, f1⟩ := hF
    have o0 : tU.out0 = (s.ticks p.hi).out0 := by rw [oU0, e1]
    have o1 : tU.out1 = (s.ticks p.hi).out1 := by rw [oU1, e1]
    constructor
    · rw [← f0, oL0, o0]
      try rfl
    · rw [← f1, oL1, o1]
      try rfl
  obtain ⟨p1, hp1, hp1l⟩ := ex_updateFees_total (p := p) (in0 := in0) (in1 := in1) hlq (by rw [hin.1]; exact hfee0) (by rw [hin.2]; exact hfee1)
  -- the in-range liquidity
  have hlqex : ∃ lq, (if p.lo ≤ s.pool.cur ∧ s.pool.cur < p.hi then addLiqE s.pool.liq (-(p.liq : Int)) else pure s.pool.liq) = (Except.ok lq : M Nat) := by
    by_cases hin2 : p.lo ≤ s.pool.cur ∧ s.pool.cur < p.hi
    · rw [if_pos hin2]
      have hle : p.liq ≤ s.pool.liq := by
        rw [hI.liq.1]
        have h2 : (if p.lo ≤ s.pool.cur ∧ s.pool.cur < p.hi then p.liq else 0) ≤
            sumN s.positions (fun r => if r.lo ≤ s.pool.cur ∧ s.pool.cur < r.hi then r.liq else 0) :=
          sumN_le_of_mem (f := fun r : Position => if r.lo ≤ s.pool.cur ∧ s.pool.cur < r.hi then r.liq else 0) hp
        rw [if_pos hin2] at h2
        exact h2
      exact ⟨_, ex_addLiqE_dec hle hl⟩
    · rw [if_neg hin2]
      exact ⟨_, rfl⟩
  obtain ⟨lq, hlq'⟩ := hlqex
  -- clearing and marking
  obtain ⟨tk3, hc3⟩ := ex_clearTick_total (pool := s.pool) (win := win) (tk := tk2) (tick := p.lo) (fl := flL) (t := tL) hsp hwl hlo1' hl2 hal1
  obtain ⟨tk4, hc4⟩ := ex_clearTick_total (pool := s.pool) (win := win) (tk := tk3) (tick := p.hi) (fl := flU) (t := tU) hsp hwu hh2 hhi1' hal2
  obtain ⟨pl2, hm2⟩ := ex_markArray_total (pool := s.pool) (pl := ({ s.pool with posLiq := s.pool.posLiq - p.liq, liq := lq } : Pool))
    (win := win) (tk := tk4) (tick := p.lo) (fl := flL) rfl hwl hiniL
  have hsp2a : pl2.spacing = ({ s.pool with posLiq := s.pool.posLiq - p.liq, liq := lq } : Pool).spacing := ex_markArray_spacing hm2
  have hsp2 : pl2.spacing = s.pool.spacing := hsp2a
  obtain ⟨pl3, hm3⟩ := ex_markArray_total (pool := s.pool) (pl := pl2) (win := win) (tk := tk4) (tick := p.hi) (fl := flU) hsp2 hwu hiniU
  -- the amounts
  have e1' : (-(p.liq : Int)).natAbs = p.liq := by
    first | simp | omega
  have e2' : decide (0 ≤ -(p.liq : Int)) = false := decide_eq_false (by omega)
  have hA' : amountsForLiquidity s.pool.sqrtP s.pool.cur p.lo p.hi (-(p.liq : Int)).natAbs (decide (0 ≤ -(p.liq : Int))) = Except.ok (a0, a1) := by
    rw [e1', e2']
    exact hA
  refine ⟨{ pool := pl3, pos := { p1 with liq := p.liq - p.liq }, ticks := tk4, a0 := a0, a1 := a1 }, ?_, rfl, rfl⟩
  unfold modifyPosition
  refine bind_ok_of (ex_addLiqE_dec (Nat.le_refl _) hl) ?_
  try dsimp only
  refine bind_ok_of hUL ?_
  try dsimp only
  refine bind_ok_of hUU ?_
  try dsimp only
  rw [hF]
  try dsimp only
  refine bind_ok_of hp1 ?_
  try dsimp only
  refine bind_ok_of (ex_addLiqE_dec hposLiq hl) ?_
  try dsimp only
  simp only [ex_ite_bind]
  refine bind_ok_of hlq' ?_
  try dsimp only
  refine bind_ok_of hc3 ?_
  try dsimp only
  refine bind_ok_of hc4 ?_
  try dsimp only
  refine bind_ok_of hm2 ?_
  try dsimp only
  refine bind_ok_of hm3 ?_
  try dsimp only
  refine bind_ok_of hA' ?_
  try dsimp only
  rfl

/-! The vault's side. -/

def exS1m (s : State) (p : Position) (r : ModRes) : State :=
  { s with pool := r.pool, ticks := r.ticks, positions := replacePos s.positions p r.pos }

def exS1c (s : State) (p : Position) : State :=
  { s with positions := replacePos s.positions p { p with owed0 := 0, owed1 := 0 } }

theorem exS1m_tot (s : State) (p : Position) (r : ModRes) (y : Tok) : Tot (exS1m s p r) y = Tot s y := by
  cases y <;> rfl

theorem exS1c_tot (s : State) (p : Position) (y : Tok) : Tot (exS1c s p) y = Tot s y := by
  cases y <;> rfl

theorem ex_xfer_itemd {s1 : State} (u : Nat) (x : Tok) {a : Nat} (c cd : Prop) [Decidable c] [Decidable cd] (hc : c ↔ a = 0) (hcd : ¬ cd)
    (ht : ∀ y, Tot s1 y ≤ U64_MAX) (ha : a ≤ s1.vault x) :
    ∃ s2, (if c then pure s1 else (if cd then toVault s1 u x a else fromVault s1 u x a)) = Except.ok s2 ∧
      (∀ y, Tot s2 y ≤ U64_MAX) ∧ (∀ y, y ≠ x → s2.vault y = s1.vault y) := by
  by_cases hcc : c
  · rw [if_pos hcc]
    exact ⟨s1, rfl, ht, fun y _ => rfl⟩
  · rw [if_neg hcc, if_neg hcd]
    exact ex_xfer_ok u x ht ha

theorem ex_xfer_pair {s1 : State} (u : Nat) {a0 a1 : Nat} (c0 c1 : Prop) [Decidable c0] [Decidable c1] (hc0 : c0 ↔ a0 ≠ 0) (hc1 : c1 ↔ a1 ≠ 0)
    (ht : ∀ y, Tot s1 y ≤ U64_MAX) (h0 : a0 ≤ s1.vault Tok.t0) (h1 : a1 ≤ s1.vault Tok.t1) :
    ∃ s2 s3, (if c0 then fromVault s1 u Tok.t0 a0 else pure s1) = Except.ok s2 ∧ (if c1 then fromVault s2 u Tok.t1 a1 else pure s2) = Except.ok s3 := by
  obtain ⟨s2, e2, t2, v2⟩ := ex_xfer_ite u Tok.t0 c0 hc0 ht h0
  have h1' : a1 ≤ s2.vault Tok.t1 := by
    rw [v2 Tok.t1 (by decide)]
    exact h1
  obtain ⟨s3, e3, _, _⟩ := ex_xfer_ite u Tok.t1 c1 hc1 t2 h1'
  exact ⟨s2, s3, e2, e3⟩

theorem ex_xfer_pairm {s1 : State} (u : Nat) {a0 a1 : Nat} (c0 c1 cd : Prop) [Decidable c0] [Decidable c1] [Decidable cd] (hc0 : c0 ↔ a0 = 0) (hc1 : c1 ↔ a1 = 0)
    (hcd : ¬ cd) (ht : ∀ y, Tot s1 y ≤ U64_MAX) (h0 : a0 ≤ s1.vault Tok.t0) (h1 : a1 ≤ s1.vault Tok.t1) :
    ∃ s2 s3, (if c0 then pure s1 else (if cd then toVault s1 u Tok.t0 a0 else fromVault s1 u Tok.t0 a0)) = Except.ok s2 ∧
      (if c1 then pure s2 else (if cd then toVault s2 u Tok.t1 a1 else fromVault s2 u Tok.t1 a1)) = Except.ok s3 := by
  obtain ⟨s2, e2, t2, v2⟩ := ex_xfer_itemd u Tok.t0 c0 cd hc0 hcd ht h0
  have h1' : a1 ≤ s2.vault Tok.t1 := by
    rw [v2 Tok.t1 (by decide)]
    exact h1
  obtain ⟨s3, e3, _, _⟩ := ex_xfer_itemd u Tok.t1 c1 cd hc1 hcd t2 h1'
  exact ⟨s2, s3, e2, e3⟩

/-! The dispatch and the arguments. -/

theorem ex_dispatch_dec {o : Nat} {lo hi : Int} {d b0 b1 : Nat} {la ua : Int} (h : argsOk (Op.decrease o lo hi d b0 b1 la ua) = true) (hd : d < 2 ^ 127) :
    dispatchCheck (Op.decrease o lo hi d b0 b1 la ua) = Except.ok () := by
  unfold dispatchCheck
  have c : ¬ ((!argsOk (Op.decrease o lo hi d b0 b1 la ua)) = true) := by simp [h]
  have c2 : ¬ (2 ^ 127 ≤ d) := by omega
  rw [if_neg c]
  try dsimp only
  simp only [if_neg c2]
  try rfl

theorem ex_dispatch_collect {o : Nat} {lo hi : Int} (h : argsOk (Op.collect o lo hi) = true) : dispatchCheck (Op.collect o lo hi) = Except.ok () := by
  unfold dispatchCheck
  have c : ¬ ((!argsOk (Op.collect o lo hi)) = true) := by simp [h]
  rw [if_neg c]
  try dsimp only
  try rfl

theorem ex_dispatch_close {o : Nat} {lo hi : Int} (h : argsOk (Op.close o lo hi) = true) : dispatchCheck (Op.close o lo hi) = Except.ok () := by
  unfold dispatchCheck
  have c : ¬ ((!argsOk (Op.close o lo hi)) = true) := by simp [h]
  rw [if_neg c]
  try dsimp only
  try rfl

/-! The withdrawal. -/

theorem ex_doModify_dec_ok {s : State} (h : Reachable s) (hcap : s.pool.posLiq < 2 ^ 127) {p : Position} (hp : p ∈ s.positions)
    (hfind : s.find (p.owner, p.lo, p.hi) = some p) (hl : 0 < p.liq) :
    ∃ s' a0 a1, doModify s p.owner p.lo p.hi (-(p.liq : Int)) 0 0 (tickArrayStartIndex p.lo s.pool.spacing) (tickArrayStartIndex p.hi s.pool.spacing) =
      Except.ok (s', Out.modify a0 a1) := by
  have hI := reachable_inv h
  obtain ⟨hlt, hlo1, hhi1, hal1, hal2, hlq, hmem⟩ := hI.posOk p hp
  obtain ⟨hmL, hmU⟩ := hmem hl
  obtain ⟨_, hsum0⟩ := vault_covers_payouts s h Tok.t0
  obtain ⟨_, hsum1⟩ := vault_covers_payouts s h Tok.t1
  have hb0 : payOut s p Tok.t0 + p.owed Tok.t0 + pending s p Tok.t0 ≤ s.vault Tok.t0 :=
    Nat.le_trans (sumN_le_of_mem (f := fun q => payOut s q Tok.t0 + q.owed Tok.t0 + pending s q Tok.t0) hp) hsum0
  have hb1 : payOut s p Tok.t1 + p.owed Tok.t1 + pending s p Tok.t1 ≤ s.vault Tok.t1 :=
    Nat.le_trans (sumN_le_of_mem (f := fun q => payOut s q Tok.t1 + q.owed Tok.t1 + pending s q Tok.t1) hp) hsum1
  have hv0 := vault_le h Tok.t0
  have hv1 := vault_le h Tok.t1
  have hf0 : p.owed0 + p.liq * wrapping_sub (inside s p Tok.t0) p.last0 / 2 ^ 64 ≤ U64_MAX := by
    have h2 : p.owed Tok.t0 + pending s p Tok.t0 ≤ U64_MAX := by omega
    exact h2
  have hf1 : p.owed1 + p.liq * wrapping_sub (inside s p Tok.t1) p.last1 / 2 ^ 64 ≤ U64_MAX := by
    have h2 : p.owed Tok.t1 + pending s p Tok.t1 ≤ U64_MAX := by omega
    exact h2
  obtain ⟨a0, a1, hok⟩ := payouts_ok h p hp
  have e0 : payOut s p Tok.t0 = a0 := by simp [payOut, hok]
  have e1 : payOut s p Tok.t1 = a1 := by simp [payOut, hok]
  have ba0 : a0 ≤ s.vault Tok.t0 := by omega
  have ba1 : a1 ≤ s.vault Tok.t1 := by omega
  have hwl := (ex_win_mem (tickArrayStartIndex p.lo s.pool.spacing) (tickArrayStartIndex p.hi s.pool.spacing)).1
  have hwu := (ex_win_mem (tickArrayStartIndex p.lo s.pool.spacing) (tickArrayStartIndex p.hi s.pool.spacing)).2
  obtain ⟨r, hr, hra0, hra1⟩ := ex_modifyPosition_dec_ok hI hcap hp hl hwl hwu hf0 hf1 hok
  have hneg : ¬ (0 ≤ -(p.liq : Int)) := by omega
  have hT : ∀ y, Tot (exS1m s p r) y ≤ U64_MAX := fun y => by
    rw [exS1m_tot]
    exact reach_tot h y
  have hr0 : r.a0 ≤ (exS1m s p r).vault Tok.t0 := by
    have e : (exS1m s p r).vault Tok.t0 = s.vault Tok.t0 := rfl
    rw [e, hra0]
    exact ba0
  have hr1 : r.a1 ≤ (exS1m s p r).vault Tok.t1 := by
    have e : (exS1m s p r).vault Tok.t1 = s.vault Tok.t1 := rfl
    rw [e, hra1]
    exact ba1
  obtain ⟨s2, s3, hs2, hs3⟩ := ex_xfer_pairm (s1 := exS1m s p r) p.owner (r.a0 = 0) (r.a1 = 0) (0 ≤ -(p.liq : Int)) Iff.rfl Iff.rfl hneg hT hr0 hr1
  refine ⟨s3, r.a0, r.a1, ?_⟩
  have hca : s.arrays.contains (tickArrayStartIndex p.lo s.pool.spacing) = true := contains_iff.mpr hmL
  have hcb : s.arrays.contains (tickArrayStartIndex p.hi s.pool.spacing) = true := contains_iff.mpr hmU
  have c1 : ¬ ((!s.arrays.contains (tickArrayStartIndex p.lo s.pool.spacing)) = true) := fun hh => by
    rw [hca] at hh
    exact absurd hh (by decide)
  have c2 : ¬ ((!(tickArrayStartIndex p.lo s.pool.spacing == tickArrayStartIndex p.hi s.pool.spacing) &&
      !s.arrays.contains (tickArrayStartIndex p.hi s.pool.spacing)) = true) := fun hh => by
    rw [hcb] at hh
    simp at hh
  have c3 : ¬ (r.a0 > U64_MAX ∨ r.a1 > U64_MAX) := by omega
  have hw : (if 0 ≤ -(p.liq : Int) then decide (r.a0 ≤ 0 ∧ r.a1 ≤ 0) else decide (0 ≤ r.a0 ∧ 0 ≤ r.a1)) = true := by
    rw [if_neg hneg]
    exact decide_eq_true ⟨Nat.zero_le _, Nat.zero_le _⟩
  unfold doModify
  refine bind_ok_of (a := p) (by rw [hfind]; try rfl) ?_
  try dsimp only
  rw [if_neg c1]
  try dsimp only
  rw [if_neg c2]
  try dsimp only
  refine bind_ok_of hr ?_
  try dsimp only
  rw [if_neg c3]
  try dsimp only
  rw [hw]
  have c4 : ¬ ((!true) = true) := by decide
  rw [if_neg c4]
  try dsimp only
  simp only [ex_ite_bind]
  refine bind_ok_of hs2 ?_
  try dsimp only
  refine bind_ok_of hs3 ?_
  rfl

theorem ex_argsOk_dec {s : State} (hI : Inv s) {p : Position} (hp : p ∈ s.positions) (hcap : s.pool.posLiq < 2 ^ 127) :
    argsOk (Op.decrease p.owner p.lo p.hi p.liq 0 0 (tickArrayStartIndex p.lo s.pool.spacing) (tickArrayStartIndex p.hi s.pool.spacing)) = true := by
  obtain ⟨hlt, hlo1, hhi1, _⟩ := hI.posOk p hp
  have hpl := ex_liq_le_posLiq hI hp
  have f1 : fitsI32 p.lo = true := ex_fitsI32_band (by omega) (by omega)
  have f2 : fitsI32 p.hi = true := ex_fitsI32_band (by omega) (by omega)
  have f3 : fitsU128 p.liq = true := by
    unfold fitsU128 U128
    simp only [decide_eq_true_eq]
    omega
  have f4 : fitsU64 0 = true := by decide
  have f5 := ex_fitsI32_start p.lo s.pool.spacing
  have f6 := ex_fitsI32_start p.hi s.pool.spacing
  simp [argsOk, f1, f2, f3, f4, f5, f6]

theorem ex_decrease_ok {s : State} (h : Reachable s) (hcap : s.pool.posLiq < 2 ^ 127) {p : Position} (hp : p ∈ s.positions)
    (hfind : s.find (p.owner, p.lo, p.hi) = some p) (hl : 0 < p.liq) :
    ∃ s' a0 a1, step s (Op.decrease p.owner p.lo p.hi p.liq 0 0 (tickArrayStartIndex p.lo s.pool.spacing) (tickArrayStartIndex p.hi s.pool.spacing)) =
      Except.ok (s', Out.modify a0 a1) := by
  have hI := reachable_inv h
  obtain ⟨s', a0, a1, hd⟩ := ex_doModify_dec_ok h hcap hp hfind hl
  have hA := ex_argsOk_dec hI hp hcap
  have hpl := ex_liq_le_posLiq hI hp
  refine ⟨s', a0, a1, ?_⟩
  unfold step
  refine bind_ok_of (ex_dispatch_dec hA (by omega)) ?_
  try dsimp only
  exact hd

/-! Collect and close. -/

theorem ex_doCollect_ok {s : State} (h : Reachable s) {p : Position} (hp : p ∈ s.positions) {o : Nat} {lo hi : Int}
    (hfind : s.find (o, lo, hi) = some p) :
    ∃ s', doCollect s o lo hi = Except.ok (s', Out.collect p.owed0 p.owed1) := by
  obtain ⟨_, hsum0⟩ := vault_covers_payouts s h Tok.t0
  obtain ⟨_, hsum1⟩ := vault_covers_payouts s h Tok.t1
  have hb0 : payOut s p Tok.t0 + p.owed Tok.t0 + pending s p Tok.t0 ≤ s.vault Tok.t0 :=
    Nat.le_trans (sumN_le_of_mem (f := fun q => payOut s q Tok.t0 + q.owed Tok.t0 + pending s q Tok.t0) hp) hsum0
  have hb1 : payOut s p Tok.t1 + p.owed Tok.t1 + pending s p Tok.t1 ≤ s.vault Tok.t1 :=
    Nat.le_trans (sumN_le_of_mem (f := fun q => payOut s q Tok.t1 + q.owed Tok.t1 + pending s q Tok.t1) hp) hsum1
  have hT : ∀ y, Tot (exS1c s p) y ≤ U64_MAX := fun y => by
    rw [exS1c_tot]
    exact reach_tot h y
  have hv0 : p.owed0 ≤ (exS1c s p).vault Tok.t0 := by
    have e : (exS1c s p).vault Tok.t0 = s.vault Tok.t0 := rfl
    rw [e]
    have : p.owed Tok.t0 = p.owed0 := rfl
    omega
  have hv1 : p.owed1 ≤ (exS1c s p).vault Tok.t1 := by
    have e : (exS1c s p).vault Tok.t1 = s.vault Tok.t1 := rfl
    rw [e]
    have : p.owed Tok.t1 = p.owed1 := rfl
    omega
  obtain ⟨s2, s3, hs2, hs3⟩ := ex_xfer_pair (s1 := exS1c s p) o (p.owed0 > 0) (p.owed1 > 0) (by omega) (by omega) hT hv0 hv1
  refine ⟨s3, ?_⟩
  unfold doCollect
  refine bind_ok_of (a := p) (by rw [hfind]; try rfl) ?_
  try dsimp only
  simp only [ex_ite_bind]
  refine bind_ok_of hs2 ?_
  try dsimp only
  refine bind_ok_of hs3 ?_
  rfl

theorem ex_collect_ok {s : State} (h : Reachable s) {p : Position} (hp : p ∈ s.positions) {o : Nat} {lo hi : Int}
    (hfind : s.find (o, lo, hi) = some p) :
    ∃ s', step s (Op.collect o lo hi) = Except.ok (s', Out.collect p.owed0 p.owed1) := by
  have hI := reachable_inv h
  obtain ⟨_, e1, e2, e3⟩ := ex_find_spec hfind
  have e2' : p.lo = lo := e2
  have e3' : p.hi = hi := e3
  obtain ⟨hlt, hlo1, hhi1, _⟩ := hI.posOk p hp
  have f1 : fitsI32 lo = true := ex_fitsI32_band (by omega) (by omega)
  have f2 : fitsI32 hi = true := ex_fitsI32_band (by omega) (by omega)
  have hA : argsOk (Op.collect o lo hi) = true := by simp [argsOk, f1, f2]
  obtain ⟨s', hd⟩ := ex_doCollect_ok h hp hfind
  refine ⟨s', ?_⟩
  unfold step
  refine bind_ok_of (ex_dispatch_collect hA) ?_
  try dsimp only
  exact hd

theorem ex_close_ok {s : State} {p : Position} {o : Nat} {lo hi : Int} (hfind : s.find (o, lo, hi) = some p)
    (h0 : p.liq = 0) (o0 : p.owed0 = 0) (o1 : p.owed1 = 0) (hI : Inv s) :
    step s (Op.close o lo hi) = Except.ok
      ({ s with positions := s.positions.filter (fun q => decide (¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi))) }, Out.nothing) := by
  obtain ⟨hp, e1, e2, e3⟩ := ex_find_spec hfind
  have e2' : p.lo = lo := e2
  have e3' : p.hi = hi := e3
  obtain ⟨hlt, hlo1, hhi1, _⟩ := hI.posOk p hp
  have f1 : fitsI32 lo = true := ex_fitsI32_band (by omega) (by omega)
  have f2 : fitsI32 hi = true := ex_fitsI32_band (by omega) (by omega)
  have hA : argsOk (Op.close o lo hi) = true := by simp [argsOk, f1, f2]
  have c : ¬ (p.liq ≠ 0 ∨ p.owed0 ≠ 0 ∨ p.owed1 ≠ 0) := by omega
  unfold step
  refine bind_ok_of (ex_dispatch_close hA) ?_
  try dsimp only
  show doClose s o lo hi = _
  unfold doClose
  refine bind_ok_of (a := p) (by rw [hfind]; try rfl) ?_
  try dsimp only
  rw [if_neg c]
  try dsimp only
  rfl

end RomeDexClmmState.Proof
