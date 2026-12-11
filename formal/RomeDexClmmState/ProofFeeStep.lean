-- The proofs about the state machine, part twenty: the fees owed over a whole history. For every position, the fees it has collected, owes at its checkpoint and has accrued since (before the rounding down),
-- scaled by 2^64, added up over the positions and with what has been collected, never exceed what swaps have paid; each call keeps this and the residues of part eighteen.
import RomeDexClmmState.ProofFeeModify

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem inside_congr {s s' : State} (hp : s'.pool = s.pool) (ht : s'.ticks = s.ticks) (q : Position) (x : Tok) : inside s' q x = inside s q x := by
  rw [inside_eq, inside_eq, hp, ht]

theorem InvF.congr {s s' : State} (hp : s'.pool = s.pool) (ht : s'.ticks = s.ticks) (hq : s'.positions = s.positions) (h : InvF s) : InvF s' where
  fg := fun x => by rw [hp]; exact h.fg x
  out := fun t y => by rw [ht]; exact h.out t y
  last := fun q hq' y => by rw [hq] at hq'; exact h.last q hq' y

/-- What a position is credited, scaled by 2^64, at the checkpoint and since: the fees owed times 2^64 plus its liquidity times the growth inside since its checkpoint. -/
def Ef (s : State) (x : Tok) (q : Position) : Nat := q.owed x * 2 ^ 64 + q.liq * wrapping_sub (inside s q x) (q.last x)

theorem Ef_zero (s s' : State) (x : Tok) (r : Position) (hl : r.liq = 0) : Ef s' x r = Ef s x r := by
  unfold Ef
  rw [hl, Nat.zero_mul, Nat.zero_mul]

theorem Ef_of_zero (s : State) (x : Tok) (q : Position) (h1 : q.liq = 0) (h2 : q.owed x = 0) : Ef s x q = 0 := by
  unfold Ef
  rw [h1, h2, Nat.zero_mul, Nat.zero_mul, Nat.add_zero]

def Hist (s : State) (outs : List Out) (x : Tok) : Prop :=
  sumN s.positions (Ef s x) + 2 ^ 64 * collected outs x ≤ 2 ^ 64 * feesIn outs x

theorem feesIn_append (outs : List Out) (o : Out) (x : Tok) : feesIn (outs ++ [o]) x = feesIn outs x + o.feeIn x := by
  unfold feesIn
  simp [List.foldl_append]

theorem collected_append (outs : List Out) (o : Out) (x : Tok) : collected (outs ++ [o]) x = collected outs x + o.collectedOf x := by
  unfold collected
  simp [List.foldl_append]

theorem hist_of_step {s s' : State} {outs : List Out} {o : Out} {x : Tok} (hH : Hist s outs x)
    (h : sumN s'.positions (Ef s' x) + 2 ^ 64 * o.collectedOf x ≤ sumN s.positions (Ef s x) + 2 ^ 64 * o.feeIn x) : Hist s' (outs ++ [o]) x := by
  unfold Hist at *
  rw [feesIn_append, collected_append]
  omega

theorem inside_upd_pos (s : State) (ps : List Position) (q : Position) (x : Tok) : inside ({ s with positions := ps }) q x = inside s q x := by
  cases x <;> rfl

theorem hist_frame {s s' : State} {outs : List Out} {o : Out} {x : Tok} (hp : s'.pool = s.pool) (ht : s'.ticks = s.ticks)
    (hq : s'.positions = s.positions) (h1 : o.feeIn x = 0) (h2 : o.collectedOf x = 0) (hH : Hist s outs x) : Hist s' (outs ++ [o]) x := by
  apply hist_of_step hH
  rw [h1, h2, hq]
  have : sumN s.positions (Ef s' x) = sumN s.positions (Ef s x) :=
    sumN_congr (fun q _ => by unfold Ef; rw [inside_congr hp ht])
  omega

/-- A replacement of one position keeps a bound on a sum: the others are bounded one by one, and the new one by the old one. -/
theorem sumN_replace_le {ps : List Position} {p q : Position} {f g : Position → Nat} (hnd : ps.Pairwise (fun a b => ¬ SameKey a b)) (hp : p ∈ ps)
    (hk : q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi)
    (h1 : ∀ r ∈ ps, ¬ (r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi) → f r ≤ g r) (h2 : f q ≤ g p) :
    sumN (replacePos ps p q) f ≤ sumN ps g := by
  induction ps with
  | nil => exact absurd hp (by simp)
  | cons a rest ih =>
    rw [List.pairwise_cons] at hnd
    rw [replacePos_cons, sumN_cons]
    by_cases hc : a.owner = p.owner ∧ a.lo = p.lo ∧ a.hi = p.hi
    · rw [if_pos hc]
      have hpa : p = a := by
        rcases List.mem_cons.mp hp with h | h
        · exact h
        · exfalso
          exact hnd.1 p h hc
      subst hpa
      have hid : replacePos rest p q = rest := replacePos_id (fun r hr => fun hs => hnd.1 r hr (by
        obtain ⟨s1, s2, s3⟩ := hs
        exact ⟨s1.symm, s2.symm, s3.symm⟩))
      rw [hid, sumN_cons]
      have h3 : sumN rest f ≤ sumN rest g := sumN_mono (fun r hr => h1 r (List.mem_cons_of_mem _ hr) (fun hs => hnd.1 r hr ⟨hs.1.symm, hs.2.1.symm, hs.2.2.symm⟩))
      omega
    · rw [if_neg hc]
      have hp' : p ∈ rest := by
        rcases List.mem_cons.mp hp with h | h
        · subst h
          exact absurd ⟨rfl, rfl, rfl⟩ hc
        · exact h
      have h3 := ih hnd.2 hp' (fun r hr => h1 r (List.mem_cons_of_mem _ hr))
      have h4 := h1 a List.mem_cons_self hc
      rw [sumN_cons]
      omega

/-! The calls. -/

theorem doCollect_ok2 {s s' : State} {o : Nat} {lo hi : Int} {out : Out} (h : doCollect s o lo hi = Except.ok (s', out)) :
    ∃ p, s.find (o, lo, hi) = some p ∧ s'.pool = s.pool ∧ s'.ticks = s.ticks ∧ s'.arrays = s.arrays ∧
      s'.positions = replacePos s.positions p { p with owed0 := 0, owed1 := 0 } ∧ out = Out.collect p.owed0 p.owed1 := by
  unfold doCollect at h
  obtain ⟨p, h1, h⟩ := bind_ok h
  have hf := orErr_ok h1
  refine ⟨p, hf, ?_⟩
  try dsimp only at h
  split at h
  all_goals
    obtain ⟨s2, h2, h⟩ := bind_ok h
    have f2 : Frame { s with positions := replacePos s.positions p { p with owed0 := 0, owed1 := 0 } } s2 := by
      first
        | exact fromVault_frame h2
        | (have e := pure_ok h2; subst e; exact Frame.refl _)
    split at h
    all_goals
      obtain ⟨s3, h3, h⟩ := bind_ok h
      have f3 : Frame s2 s3 := by
        first
          | exact fromVault_frame h3
          | (have e := pure_ok h3; subst e; exact Frame.refl _)
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      have f := f2.trans f3
      exact ⟨f.1, f.2.1, f.2.2.2, f.2.2.1, e2.symm⟩

theorem step_kinds {s s' : State} {op : Op} {o : Out}
    (hne : ∀ (ow : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int), op ≠ Op.swap ow z amt mo lim arrs)
    (h : step s op = Except.ok (s', o)) :
    (s'.pool = s.pool ∧ s'.ticks = s.ticks) ∨ s.pool.posLiq = 0 ∨
    (∃ (ow : Nat) (lo hi : Int) (delta : Int) (b0 b1 : Nat) (la ua : Int), doModify s ow lo hi delta b0 b1 la ua = Except.ok (s', o)) := by
  unfold step at h
  obtain ⟨u, hd, h⟩ := bind_ok h
  cases op with
  | initPool p =>
    simp only [stepOp] at h
    obtain ⟨_, _, h⟩ := bind_ok h
    exact (throw_ne_ok h).elim
  | initTickArray st =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    obtain ⟨e3, _⟩ := doInitTickArray_ok h1
    subst e3
    exact Or.inl ⟨rfl, rfl⟩
  | openPos ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    obtain ⟨e3, _⟩ := doOpen_ok h1
    subst e3
    exact Or.inl ⟨rfl, rfl⟩
  | increase ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    exact Or.inr (Or.inr ⟨ow, lo, hi, _, m0, m1, la, ua, h⟩)
  | decrease ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    exact Or.inr (Or.inr ⟨ow, lo, hi, _, m0, m1, la, ua, h⟩)
  | collect ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨p, hf, hpool, hticks, _, _, _⟩ := doCollect_ok2 h
    exact Or.inl ⟨hpool, hticks⟩
  | close ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨p, hf, hp0, e⟩ := doClose_ok h
    subst e
    exact Or.inl ⟨rfl, rfl⟩
  | setPrice p =>
    simp only [stepOp] at h
    obtain ⟨pool', h1, h⟩ := bind_ok h
    exact Or.inr (Or.inl (setPriceE_ok h1).1)
  | donate ow x a =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    exact Or.inl ⟨(toVault_frame h1).1, (toVault_frame h1).2.1⟩
  | swap ow z a m l arrs =>
    exact (hne ow z a m l arrs rfl).elim

/-! The swap. -/

theorem swap_inside_core {s s' : State} (hI : Inv s) (hF : InvF s) {o : Nat} {z : Bool} {amt mo lim : Nat} {arrs : List Int} {ain fee aout : Nat}
    {ks : List Step} {crossed : List Int}
    (h : step s (Op.swap o z amt mo lim arrs) = Except.ok (s', Out.swap z ain fee aout ks crossed))
    {p : Position} (hp : p ∈ s.positions) (hl : 0 < p.liq) :
    wrapping_sub (inside s' p (tokIn z)) (inside s p (tokIn z)) = sumSteps (ks.filter (fun k => decide (p.lo ≤ k.tick ∧ k.tick < p.hi))) % U128 ∧
    inside s' p (tokOut z) = inside s p (tokOut z) := by
  obtain ⟨st, hli, hfi, hfee, hks, hticks, hcur, hfg, hpos, harr⟩ := swap_fee_facts hI hF h
  obtain ⟨hlh, hmin, hmax, _⟩ := hI.posOk p hp
  have hfin : ∀ x, inside s' p x = insL s z st p x := by
    intro x
    rw [inside_eq]
    unfold insL
    rw [hfg x, hticks, hcur]
    have := hli.tickr
    apply fgi_range
    · omega
    · omega
  have hins := hfi.ins p hp hl
  have h1 := hins (tokIn z)
  have h2 := hins (tokOut z)
  have ne : tokOut z ≠ tokIn z := fun e => tok_ne z e.symm
  have a1 : addv z st p (tokIn z) = sumSteps (st.steps.filter (fun k => decide (p.lo ≤ k.tick ∧ k.tick < p.hi))) := by
    unfold addv
    rw [if_pos rfl]
  have a2 : addv z st p (tokOut z) = 0 := by
    unfold addv
    rw [if_neg ne]
  constructor
  · rw [hfin (tokIn z), h1, a1, hks]
    exact wsub_after _ _ (inside_lt s p _)
  · rw [hfin (tokOut z), h2, a2, Nat.add_zero]
    exact Nat.mod_eq_of_lt (inside_lt s p _)

theorem swap_credit_core {s s' : State} (hI : Inv s) (hF : InvF s) {o : Nat} {z : Bool} {amt mo lim : Nat} {arrs : List Int} {ain fee aout : Nat}
    {ks : List Step} {crossed : List Int}
    (h : step s (Op.swap o z amt mo lim arrs) = Except.ok (s', Out.swap z ain fee aout ks crossed)) :
    sumN s.positions (fun p => p.liq * wrapping_sub (inside s' p (tokIn z)) (inside s p (tokIn z))) ≤ fee * 2 ^ 64 := by
  obtain ⟨st, hli, hfi, hfee, hks, hticks, hcur, hfg, hpos, harr⟩ := swap_fee_facts hI hF h
  have h1 : sumN s.positions (fun p => p.liq * wrapping_sub (inside s' p (tokIn z)) (inside s p (tokIn z))) ≤
      sumN s.positions (fun p => p.liq * sumSteps (ks.filter (fun k => decide (p.lo ≤ k.tick ∧ k.tick < p.hi)))) := by
    apply sumN_mono
    intro p hp
    by_cases hl : p.liq = 0
    · simp [hl]
    · have hc := swap_inside_core hI hF h hp (Nat.pos_of_ne_zero hl)
      show p.liq * wrapping_sub (inside s' p (tokIn z)) (inside s p (tokIn z)) ≤ p.liq * sumSteps (ks.filter (fun k => decide (p.lo ≤ k.tick ∧ k.tick < p.hi)))
      rw [hc.1]
      exact Nat.mul_le_mul_left _ (Nat.mod_le _ _)
  rw [steps_interchange] at h1
  have h4 : sumK ks (fun k => k.dg * Lsum s.positions k.tick) ≤ sumK ks (fun k => k.fee * 2 ^ 64) := by
    apply sumK_le
    intro k hk
    rw [hks] at hk
    obtain ⟨_, e, b, _⟩ := hfi.stp k hk
    show k.dg * Lsum s.positions k.tick ≤ k.fee * 2 ^ 64
    rw [← e]
    exact b
  have h5 : sumK ks (fun k => k.fee * 2 ^ 64) = fee * 2 ^ 64 := by
    rw [sumK_mul, hks, ← hfi.tf, hfee]
  exact Nat.le_trans h1 (Nat.le_trans h4 (Nat.le_of_eq h5))

theorem tok_cases (z : Bool) (x : Tok) (hx : ¬ x = tokIn z) : x = tokOut z := by
  cases z <;> cases x <;> first | rfl | (exfalso; simp [tokIn] at hx)

theorem hist_swap {s s' : State} {outs : List Out} (hI : Inv s) (hF : InvF s) (hH : ∀ x, Hist s outs x) {o : Nat} {z : Bool} {amt mo lim : Nat}
    {arrs : List Int} {ain fee aout : Nat} {ks : List Step} {crossed : List Int}
    (h : step s (Op.swap o z amt mo lim arrs) = Except.ok (s', Out.swap z ain fee aout ks crossed)) (x : Tok) :
    Hist s' (outs ++ [Out.swap z ain fee aout ks crossed]) x := by
  obtain ⟨st, hli, hfi, hfee, hks, hticks, hcur, hfg, hpos, harr⟩ := swap_fee_facts hI hF h
  apply hist_of_step (hH x)
  rw [hpos]
  have hcol : (Out.swap z ain fee aout ks crossed).collectedOf x = 0 := rfl
  have hfeeIn : (Out.swap z ain fee aout ks crossed).feeIn x = if tokIn z = x then fee else 0 := rfl
  rw [hcol]
  by_cases hx : x = tokIn z
  · rw [hfeeIn, if_pos hx.symm]
    have hcr := swap_credit_core hI hF h
    have hmono : sumN s.positions (Ef s' x) ≤ sumN s.positions (fun q => Ef s x q + q.liq * wrapping_sub (inside s' q (tokIn z)) (inside s q (tokIn z))) := by
      apply sumN_mono
      intro q hq
      show Ef s' x q ≤ Ef s x q + q.liq * wrapping_sub (inside s' q (tokIn z)) (inside s q (tokIn z))
      by_cases hl : q.liq = 0
      · exact Nat.le_trans (Nat.le_of_eq (Ef_zero s s' x q hl)) (Nat.le_add_right _ _)
      · subst hx
        have hw := wsub_add (inside s q (tokIn z)) (inside s' q (tokIn z)) (q.last (tokIn z)) (inside_lt s q _) (inside_lt s' q _) (hF.last q hq _)
        have hm := Nat.mul_le_mul_left q.liq hw
        rw [Nat.mul_add] at hm
        unfold Ef
        omega
    rw [sumN_add] at hmono
    omega
  · have hx' := tok_cases z x hx
    rw [hfeeIn, if_neg (fun e => hx e.symm)]
    have heq : sumN s.positions (Ef s' x) = sumN s.positions (Ef s x) := by
      apply sumN_congr
      intro q hq
      by_cases hl : q.liq = 0
      · exact Ef_zero s s' x q hl
      · have hc := (swap_inside_core hI hF h hq (Nat.pos_of_ne_zero hl)).2
        unfold Ef
        rw [hx', hc]
    omega

/-! The step. -/

theorem init_facts {w : World} {p : Nat} {s : State} (h : initPool w p = Except.ok s) :
    s.positions = [] ∧ s.pool.fg0 = 0 ∧ s.pool.fg1 = 0 ∧ ∀ t, s.ticks t = ({} : Tick) := by
  unfold initPool at h
  obtain ⟨_, h1, h⟩ := bind_ok h
  obtain ⟨cur, h2, h⟩ := bind_ok h
  have e := pure_ok h
  subst e
  exact ⟨rfl, rfl, rfl, fun _ => rfl⟩

theorem invF_init {w : World} {p : Nat} {s : State} (h : initPool w p = Except.ok s) : InvF s := by
  obtain ⟨a, b, c, d⟩ := init_facts h
  refine ⟨?_, ?_, ?_⟩
  · intro x
    cases x
    · show s.pool.fg0 < 2 ^ 128
      rw [b]; decide
    · show s.pool.fg1 < 2 ^ 128
      rw [c]; decide
  · intro t y
    rw [d t]
    cases y <;> decide
  · intro q hq
    rw [a] at hq
    exact absurd hq (by simp)

theorem hist_init {w : World} {p : Nat} {s : State} (h : initPool w p = Except.ok s) (x : Tok) : Hist s [] x := by
  obtain ⟨a, _, _, _⟩ := init_facts h
  unfold Hist
  have c : collected [] x = 0 := rfl
  have f : feesIn [] x = 0 := rfl
  rw [a, sumN_nil, c, f, Nat.mul_zero]
  try exact Nat.le_refl _

theorem modify_sum_le {s s' : State} (hI : Inv s) {p p' : Position} {a0 a1 : Nat} (x : Tok)
    (hf : p ∈ s.positions) (hpos : s'.positions = replacePos s.positions p p') (hk : p'.owner = p.owner ∧ p'.lo = p.lo ∧ p'.hi = p.hi)
    (hE : ∀ y, p'.owed y * 2 ^ 64 + p'.liq * wrapping_sub (inside s' p' y) (p'.last y) ≤ p.owed y * 2 ^ 64 + p.liq * wrapping_sub (inside s p y) (p.last y))
    (hoth : ∀ q ∈ s.positions, ¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi) → q ∈ s'.positions)
    (hins : ∀ q ∈ s.positions, q ∈ s'.positions → 0 < q.liq → ∀ y, inside s' q y = inside s q y) :
    sumN s'.positions (Ef s' x) + 2 ^ 64 * (Out.modify a0 a1).collectedOf x ≤ sumN s.positions (Ef s x) + 2 ^ 64 * (Out.modify a0 a1).feeIn x := by
  have hcol : (Out.modify a0 a1).collectedOf x = 0 := rfl
  have hfe : (Out.modify a0 a1).feeIn x = 0 := rfl
  rw [hcol, hfe, hpos]
  have := sumN_replace_le (f := Ef s' x) (g := Ef s x) hI.nodup hf hk (fun r hr hne => by
    by_cases hl : r.liq = 0
    · exact Nat.le_of_eq (Ef_zero s s' x r hl)
    · have h1 := hins r hr (hoth r hr hne) (Nat.pos_of_ne_zero hl) x
      unfold Ef
      rw [h1]
      exact Nat.le_refl _) (hE x)
  omega

theorem doClose_ok2 {s s' : State} {o : Nat} {lo hi : Int} {out : Out} (h : doClose s o lo hi = Except.ok (s', out)) :
    ∃ p, s.find (o, lo, hi) = some p ∧ p.liq = 0 ∧
      s' = { s with positions := s.positions.filter (fun q => decide (¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi))) } ∧ out = Out.nothing := by
  unfold doClose at h
  obtain ⟨p, h1, h⟩ := bind_ok h
  have hf := orErr_ok h1
  repeat' (first | (exact (throw_bind h).elim) | (split at h))
  all_goals
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, e2⟩ := e
    subst e1
    refine ⟨p, hf, by omega, rfl, e2.symm⟩

theorem step_all {s s' : State} {op : Op} {o : Out} {outs : List Out} (hI : Inv s) (hF : InvF s) (hH : ∀ x, Hist s outs x)
    (h : step s op = Except.ok (s', o)) : InvF s' ∧ ∀ x, Hist s' (outs ++ [o]) x := by
  have hI' := step_inv hI h
  have h0 := h
  unfold step at h
  obtain ⟨u, hd, h⟩ := bind_ok h
  cases op with
  | initPool p =>
    simp only [stepOp] at h
    obtain ⟨_, _, h⟩ := bind_ok h
    exact (throw_ne_ok h).elim
  | initTickArray st =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, e2⟩ := e
    subst e1
    subst e2
    obtain ⟨e3, _⟩ := doInitTickArray_ok h1
    subst e3
    exact ⟨InvF.congr (s := s) rfl rfl rfl hF, fun x => hist_frame rfl rfl rfl rfl rfl (hH x)⟩
  | openPos ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, e2⟩ := e
    subst e1
    subst e2
    obtain ⟨e3, _⟩ := doOpen_ok h1
    subst e3
    refine ⟨⟨hF.fg, hF.out, ?_⟩, fun x => ?_⟩
    · intro q hq y
      rcases List.mem_append.mp hq with hq | hq
      · exact hF.last q hq y
      · have := List.mem_singleton.mp hq
        subst this
        cases y <;> exact Nat.two_pow_pos 128
    · apply hist_of_step (hH x)
      have hcol : Out.nothing.collectedOf x = 0 := rfl
      have hfeeIn : Out.nothing.feeIn x = 0 := rfl
      rw [hcol, hfeeIn]
      show sumN (s.positions ++ [({ owner := ow, lo := lo, hi := hi } : Position)]) (Ef _ x) + 2 ^ 64 * 0 ≤ sumN s.positions (Ef s x) + 2 ^ 64 * 0
      rw [sumN_append, sumN_cons, sumN_nil]
      have hnew : Ef ({ s with positions := s.positions ++ [({ owner := ow, lo := lo, hi := hi } : Position)] }) x ({ owner := ow, lo := lo, hi := hi } : Position) = 0 := by
        exact Ef_of_zero _ x _ rfl (by cases x <;> rfl)
      have heq : sumN s.positions (Ef ({ s with positions := s.positions ++ [({ owner := ow, lo := lo, hi := hi } : Position)] }) x) = sumN s.positions (Ef s x) :=
        sumN_congr (fun q _ => by unfold Ef; rw [inside_upd_pos])
      omega
  | increase ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    obtain ⟨hinvF, p, p', a0, a1, hf, hf', hout, _, _, _, _, _, _, _, _, _, _, _, _, _, hE, hoth, hins, hpos, hk1, hk2, hk3⟩ := modify_core hI hI' hF h
    subst hout
    exact ⟨hinvF, fun x => hist_of_step (hH x) (modify_sum_le hI x (List.mem_of_find?_eq_some hf) hpos ⟨hk1, hk2, hk3⟩ hE hoth hins)⟩
  | decrease ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    obtain ⟨hinvF, p, p', a0, a1, hf, hf', hout, _, _, _, _, _, _, _, _, _, _, _, _, _, hE, hoth, hins, hpos, hk1, hk2, hk3⟩ := modify_core hI hI' hF h
    subst hout
    exact ⟨hinvF, fun x => hist_of_step (hH x) (modify_sum_le hI x (List.mem_of_find?_eq_some hf) hpos ⟨hk1, hk2, hk3⟩ hE hoth hins)⟩
  | collect ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨p, hf, hpool, hticks, harr, hpos, hout⟩ := doCollect_ok2 h
    subst hout
    have hpm := (find_some_of hf).1
    have hq0 : ({ p with owed0 := 0, owed1 := 0 } : Position).owner = p.owner ∧ ({ p with owed0 := 0, owed1 := 0 } : Position).lo = p.lo ∧
        ({ p with owed0 := 0, owed1 := 0 } : Position).hi = p.hi := ⟨rfl, rfl, rfl⟩
    refine ⟨⟨fun x => by rw [hpool]; exact hF.fg x, fun t y => by rw [hticks]; exact hF.out t y, ?_⟩, fun x => ?_⟩
    · intro q hq y
      rw [hpos] at hq
      rcases mem_replace_cases hq with e | e
      · subst e
        cases y
        · exact hF.last p hpm Tok.t0
        · exact hF.last p hpm Tok.t1
      · exact hF.last q e y
    · apply hist_of_step (hH x)
      have hcol : (Out.collect p.owed0 p.owed1).collectedOf x = p.owed x := by cases x <;> rfl
      have hfe : (Out.collect p.owed0 p.owed1).feeIn x = 0 := rfl
      rw [hcol, hfe, hpos]
      have key := sumN_replace hI.nodup hpm hq0 (Ef s' x)
      have hc1 : sumN s.positions (Ef s' x) = sumN s.positions (Ef s x) :=
        sumN_congr (fun q _ => by unfold Ef; rw [inside_congr hpool hticks])
      have hc2 : Ef s' x p = Ef s x p := by
        unfold Ef
        rw [inside_congr hpool hticks]
      have hc3 : Ef s' x ({ p with owed0 := 0, owed1 := 0 } : Position) + p.owed x * 2 ^ 64 = Ef s x p := by
        cases x
        · show 0 * 2 ^ 64 + p.liq * wrapping_sub (inside s' p Tok.t0) p.last0 + p.owed0 * 2 ^ 64 =
            p.owed0 * 2 ^ 64 + p.liq * wrapping_sub (inside s p Tok.t0) p.last0
          rw [inside_congr hpool hticks]
          omega
        · show 0 * 2 ^ 64 + p.liq * wrapping_sub (inside s' p Tok.t1) p.last1 + p.owed1 * 2 ^ 64 =
            p.owed1 * 2 ^ 64 + p.liq * wrapping_sub (inside s p Tok.t1) p.last1
          rw [inside_congr hpool hticks]
          omega
      omega
  | close ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨p, hf, hp0, e, hout⟩ := doClose_ok2 h
    subst e
    subst hout
    have hpm := (find_some_of hf).1
    refine ⟨⟨hF.fg, hF.out, ?_⟩, fun x => ?_⟩
    · intro q hq y
      exact hF.last q (List.mem_filter.mp hq).1 y
    · apply hist_of_step (hH x)
      have hcol : Out.nothing.collectedOf x = 0 := rfl
      have hfe : Out.nothing.feeIn x = 0 := rfl
      rw [hcol, hfe]
      show sumN (s.positions.filter (fun q => decide (¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi)))) (Ef _ x) + 2 ^ 64 * 0 ≤ sumN s.positions (Ef s x) + 2 ^ 64 * 0
      have h1 := sumN_remove hI.nodup hpm (Ef s x)
      have h2 : sumN (s.positions.filter (fun q => decide (¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi)))) (Ef ({ s with positions := s.positions.filter (fun q => decide (¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi))) }) x) =
          sumN (s.positions.filter (fun q => decide (¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi)))) (Ef s x) :=
        sumN_congr (fun q _ => by unfold Ef; rw [inside_upd_pos])
      omega
  | setPrice p =>
    simp only [stepOp] at h
    obtain ⟨pool', h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, e2⟩ := e
    subst e2
    obtain ⟨hz0, _, _, t, _, hpl⟩ := setPriceE_ok h1
    have hq : s'.positions = s.positions := by rw [← e1]
    have ht : s'.ticks = s.ticks := by rw [← e1]
    have hfg : s'.pool.fg0 = s.pool.fg0 ∧ s'.pool.fg1 = s.pool.fg1 := by
      rw [← e1, hpl]
      exact ⟨rfl, rfl⟩
    have hzs : ∀ q ∈ s.positions, q.liq = 0 := by
      have : sumN s.positions (fun r => r.liq) = 0 := by rw [← hI.posLiq.1]; exact hz0
      exact sumN_zero_of this
    refine ⟨⟨fun x => ?_, fun t' y => by rw [ht]; exact hF.out t' y, fun q hq' y => by rw [hq] at hq'; exact hF.last q hq' y⟩, fun x => ?_⟩
    · cases x
      · show s'.pool.fg0 < 2 ^ 128
        rw [hfg.1]; exact hF.fg Tok.t0
      · show s'.pool.fg1 < 2 ^ 128
        rw [hfg.2]; exact hF.fg Tok.t1
    · apply hist_of_step (hH x)
      have hcol : Out.nothing.collectedOf x = 0 := rfl
      have hfe : Out.nothing.feeIn x = 0 := rfl
      rw [hcol, hfe, hq]
      have heq : sumN s.positions (Ef s' x) = sumN s.positions (Ef s x) :=
        sumN_congr (fun q hq' => Ef_zero s s' x q (hzs q hq'))
      omega
  | donate ow x a =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, e2⟩ := e
    subst e1
    subst e2
    have f := toVault_frame h1
    exact ⟨hF.congr f.1 f.2.1 f.2.2.1, fun y => hist_frame f.1 f.2.1 f.2.2.1 rfl rfl (hH y)⟩
  | swap ow z a m l arrs =>
    simp only [stepOp] at h
    obtain ⟨hamt, hdo⟩ := step_swap_ok h0
    obtain ⟨r, hr, _, _, _, _, hpool, hticks, hpos, harr, hout, _, _⟩ := doSwap_ok hdo
    subst hout
    obtain ⟨st, hli, hfi, hfee, hks, hticks', hcur, hfg, hpos', harr'⟩ := swap_fee_facts hI hF h0
    refine ⟨⟨fun x => ?_, fun t y => ?_, fun q hq y => ?_⟩, fun x => hist_swap hI hF hH h0 x⟩
    · rw [hfg x]
      unfold glT
      split
      · exact hfi.gb
      · exact hfi.pb x
    · rw [hticks']
      exact hfi.ob t y
    · rw [hpos'] at hq
      exact hF.last q hq y

theorem run_hist {s0 s : State} {ops : List Op} {outs : List Out} (hr : Run s0 ops s outs) :
    Inv s0 → InvF s0 → (∀ x, Hist s0 [] x) → Inv s ∧ InvF s ∧ ∀ x, Hist s outs x := by
  induction hr with
  | nil =>
    intro hI hF hH
    exact ⟨hI, hF, hH⟩
  | ok hr' hs ih =>
    intro hI hF hH
    obtain ⟨i1, i2, i3⟩ := ih hI hF hH
    have := step_all i1 i2 i3 hs
    exact ⟨step_inv i1 hs, this.1, this.2⟩
  | err _ _ ih =>
    intro hI hF hH
    exact ih hI hF hH

theorem reachable_invF {s : State} (h : Reachable s) : InvF s := by
  obtain ⟨w, p, s0, ops, outs, _, hinit, hrun⟩ := h
  exact (run_hist hrun (inv_init hinit) (invF_init hinit) (hist_init hinit)).2.1

theorem reachable_step {s s' : State} {op : Op} {o : Out} (h : Reachable s) (hs : step s op = Except.ok (s', o)) : Reachable s' := by
  obtain ⟨w, p, s0, ops, outs, hw, hinit, hrun⟩ := h
  exact ⟨w, p, s0, ops ++ [op], outs ++ [o], hw, hinit, Run.ok hrun hs⟩

end RomeDexClmmState.Proof
