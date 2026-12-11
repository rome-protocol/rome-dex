-- The proofs about the state machine, part twenty-four: the vaults cover the exact principal of the positions, over a whole history. For each token, the exact principal of all the positions at the pool's price plus the fees the swaps
-- of the run took in it is at most what the vault holds plus what the collects have paid out; each call keeps this.
import RomeDexClmmState.ProofSolLoop

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- The principal budget of a state reached by a run with the outputs `outs`, in token `x`: `principal + fees taken in ≤ vault + collected`, the principal a fraction (cross-multiplied). -/
def PB (s : State) (outs : List Out) (x : Tok) : Prop :=
  (PS x s.positions s.pool.sqrtP).n + feesIn outs x * (PS x s.positions s.pool.sqrtP).d ≤ (s.vault x + collected outs x) * (PS x s.positions s.pool.sqrtP).d

theorem pb_inc {S S' : Fr} {F f W a : Nat} (hS : 0 < S.d) (hle : FrLeN S' S a) (h : S.n + F * S.d ≤ W * S.d) :
    S'.n + (F + f) * S'.d ≤ (W + a + f) * S'.d := by
  unfold FrLeN at hle
  have m := Nat.mul_le_mul_right S'.d h
  have key : (S'.n + F * S'.d) * S.d ≤ (W + a) * S'.d * S.d := by grind
  have := Nat.le_of_mul_le_mul_right key hS
  grind

theorem pb_dec {S S' : Fr} {F W W' a : Nat} (hS : 0 < S.d) (hle : FrNLe S' a S) (h : S.n + F * S.d ≤ W * S.d) (hW : W' + a = W) :
    S'.n + F * S'.d ≤ W' * S'.d := by
  unfold FrNLe at hle
  have m := Nat.mul_le_mul_right S'.d h
  have key : (S'.n + F * S'.d) * S.d ≤ W' * S'.d * S.d := by
    subst hW
    grind
  exact Nat.le_of_mul_le_mul_right key hS

theorem leN0_of_frLe {X Y : Fr} (h : frLe X Y) : FrLeN X Y 0 := by
  unfold frLe at h
  unfold FrLeN
  simpa using h

theorem leN_of_frLe_add {X Y : Fr} {a : Nat} (h : frLe X (Fr.add Y (frNat a))) : FrLeN X Y a := by
  unfold frLe Fr.add frNat at h
  dsimp only at h
  unfold FrLeN
  simpa [Nat.mul_one] using h

theorem nle_of_frLe_add {X Y : Fr} {a : Nat} (h : frLe (Fr.add X (frNat a)) Y) : FrNLe X a Y := by
  unfold frLe Fr.add frNat at h
  dsimp only at h
  unfold FrNLe
  simpa [Nat.mul_one] using h

/-- A call that takes `a` more of token `x` into the vault, and `f` of it as a fee, and whose positions have at most `a` more principal. -/
theorem PB_inc {s s' : State} {outs : List Out} {o : Out} {x : Tok} {a : Nat} (hb : ∀ q ∈ s.positions, PBnd q)
    (hle : FrLeN (PS x s'.positions s'.pool.sqrtP) (PS x s.positions s.pool.sqrtP) a)
    (hW : s'.vault x + o.collectedOf x = s.vault x + a + o.feeIn x) (h : PB s outs x) : PB s' (outs ++ [o]) x := by
  unfold PB at *
  rw [feesIn_append, collected_append]
  have := pb_inc (S := PS x s.positions s.pool.sqrtP) (S' := PS x s'.positions s'.pool.sqrtP) (F := feesIn outs x) (f := o.feeIn x)
    (W := s.vault x + collected outs x) (a := a) (PS_d_pos x _ hb) hle h
  have e : s.vault x + collected outs x + a + o.feeIn x = s'.vault x + (collected outs x + o.collectedOf x) := by omega
  rw [e] at this
  exact this

theorem PB_dec {s s' : State} {outs : List Out} {o : Out} {x : Tok} {a : Nat} (hb : ∀ q ∈ s.positions, PBnd q)
    (hle : FrNLe (PS x s'.positions s'.pool.sqrtP) a (PS x s.positions s.pool.sqrtP))
    (hW : s'.vault x + o.collectedOf x + a = s.vault x) (hf : o.feeIn x = 0) (h : PB s outs x) : PB s' (outs ++ [o]) x := by
  unfold PB at *
  rw [feesIn_append, collected_append, hf, Nat.add_zero]
  exact pb_dec (S := PS x s.positions s.pool.sqrtP) (S' := PS x s'.positions s'.pool.sqrtP) (F := feesIn outs x)
    (W := s.vault x + collected outs x) (W' := s'.vault x + (collected outs x + o.collectedOf x)) (a := a) (PS_d_pos x _ hb) hle h (by omega)

/-- A call that leaves the positions and the price as they are and does not take the vault down. -/
theorem PB_frame {s s' : State} {outs : List Out} {o : Out} {x : Tok} (hq : s'.positions = s.positions) (hp : s'.pool.sqrtP = s.pool.sqrtP)
    (hv : s.vault x ≤ s'.vault x) (hfe : o.feeIn x = 0) (hco : o.collectedOf x = 0) (h : PB s outs x) : PB s' (outs ++ [o]) x := by
  unfold PB at *
  rw [hq, hp, feesIn_append, collected_append, hfe, hco, Nat.add_zero, Nat.add_zero]
  exact Nat.le_trans h (Nat.mul_le_mul_right _ (by omega))

/-! The lists. -/

theorem Pr_congr (x : Tok) {q r : Position} (p : Nat) (h1 : q.lo = r.lo) (h2 : q.hi = r.hi) (h3 : q.liq = r.liq) : Pr x q p = Pr x r p := by
  cases x <;> simp [Pr, Cl, h1, h2, h3]

theorem frSum_replace_inc {ps : List Position} {p q : Position} {f g : Position → Fr} {c : Fr} (hnd : ps.Pairwise (fun a b => ¬ SameKey a b)) (hp : p ∈ ps)
    (hk : q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi)
    (h1 : ∀ r ∈ ps, ¬ (r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi) → frLe (f r) (g r)) (h2 : frLe (f q) (Fr.add (g p) c)) :
    frLe (frSum ((replacePos ps p q).map f)) (Fr.add (frSum (ps.map g)) c) := by
  induction ps with
  | nil => exact absurd hp (by simp)
  | cons a rest ih =>
    rw [List.pairwise_cons] at hnd
    rw [replacePos_cons]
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
      rw [hid]
      have hF : frLe (frSum (rest.map f)) (frSum (rest.map g)) :=
        frSum_map_le (fun r hr => h1 r (List.mem_cons_of_mem _ hr) (fun hs => hnd.1 r hr ⟨hs.1.symm, hs.2.1.symm, hs.2.2.symm⟩))
      simp only [List.map_cons, frSum_cons]
      have := frAdd_le h2 hF
      rw [fr_add_right_comm] at this
      exact this
    · rw [if_neg hc]
      have hp' : p ∈ rest := by
        rcases List.mem_cons.mp hp with h | h
        · subst h
          exact absurd ⟨rfl, rfl, rfl⟩ hc
        · exact h
      have h3 := ih hnd.2 hp' (fun r hr hne => h1 r (List.mem_cons_of_mem _ hr) hne)
      have h4 := h1 a List.mem_cons_self hc
      simp only [List.map_cons, frSum_cons]
      have := frAdd_le h4 h3
      rw [← fr_add_assoc] at this
      exact this

theorem frSum_replace_dec {ps : List Position} {p q : Position} {f g : Position → Fr} {c : Fr} (hnd : ps.Pairwise (fun a b => ¬ SameKey a b)) (hp : p ∈ ps)
    (hk : q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi)
    (h1 : ∀ r ∈ ps, ¬ (r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi) → frLe (f r) (g r)) (h2 : frLe (Fr.add (f q) c) (g p)) :
    frLe (Fr.add (frSum ((replacePos ps p q).map f)) c) (frSum (ps.map g)) := by
  induction ps with
  | nil => exact absurd hp (by simp)
  | cons a rest ih =>
    rw [List.pairwise_cons] at hnd
    rw [replacePos_cons]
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
      rw [hid]
      have hF : frLe (frSum (rest.map f)) (frSum (rest.map g)) :=
        frSum_map_le (fun r hr => h1 r (List.mem_cons_of_mem _ hr) (fun hs => hnd.1 r hr ⟨hs.1.symm, hs.2.1.symm, hs.2.2.symm⟩))
      simp only [List.map_cons, frSum_cons]
      have := frAdd_le h2 hF
      rw [← fr_add_right_comm] at this
      exact this
    · rw [if_neg hc]
      have hp' : p ∈ rest := by
        rcases List.mem_cons.mp hp with h | h
        · subst h
          exact absurd ⟨rfl, rfl, rfl⟩ hc
        · exact h
      have h3 := ih hnd.2 hp' (fun r hr hne => h1 r (List.mem_cons_of_mem _ hr) hne)
      have h4 := h1 a List.mem_cons_self hc
      simp only [List.map_cons, frSum_cons]
      have := frAdd_le h4 h3
      rw [fr_add_assoc]
      exact this

theorem frSum_filter_le {ps : List Position} {p : Position} {f : Position → Fr} (hnd : ps.Pairwise (fun a b => ¬ SameKey a b)) (hp : p ∈ ps) (hz : (f p).n = 0) :
    frLe (frSum ((ps.filter (fun r => decide (¬ (r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi)))).map f)) (frSum (ps.map f)) := by
  induction ps with
  | nil => exact absurd hp (by simp)
  | cons a rest ih =>
    rw [List.pairwise_cons] at hnd
    rcases List.mem_cons.mp hp with he | hm
    · have he' : a = p := he.symm
      subst he'
      have hall : rest.filter (fun r => decide (¬ (r.owner = a.owner ∧ r.lo = a.lo ∧ r.hi = a.hi))) = rest := by
        apply List.filter_eq_self.mpr
        intro r hr
        have := hnd.1 r hr
        simp only [decide_eq_true_eq]
        intro hs
        exact this ⟨hs.1.symm, hs.2.1.symm, hs.2.2.symm⟩
      rw [List.filter_cons_of_neg (by simp), hall]
      simp only [List.map_cons, frSum_cons]
      unfold frLe Fr.add
      dsimp only
      rw [hz]
      grind
    · have hne : ¬ (a.owner = p.owner ∧ a.lo = p.lo ∧ a.hi = p.hi) := fun hs => hnd.1 p hm hs
      rw [List.filter_cons_of_pos (by simp only [decide_eq_true_eq]; exact hne)]
      simp only [List.map_cons, frSum_cons]
      exact frAdd_le (frLe_refl _) (ih hnd.2 hm)

theorem Pr_n_zero (x : Tok) {q : Position} (p : Nat) (h : q.liq = 0) : (Pr x q p).n = 0 := by
  cases x <;> simp [Pr, h]

theorem frSum_zero_num {ps : List Position} (x : Tok) (p : Nat) (h : ∀ q ∈ ps, q.liq = 0) : (PS x ps p).n = 0 := by
  induction ps with
  | nil => rfl
  | cons a rest ih =>
    unfold PS at *
    simp only [List.map_cons, frSum_cons]
    unfold Fr.add
    dsimp only
    have h1 := Pr_n_zero x p (h a List.mem_cons_self)
    have h2 := ih (fun q hq => h q (List.mem_cons_of_mem _ hq))
    rw [h1, h2]
    simp

/-! Principal of a modified position. -/

theorem pbnd_upd {q : Position} (l : Nat) (h : PBnd q) : PBnd ({ q with liq := l } : Position) := ⟨h.pos, h.lt⟩

theorem pr_inc {x : Tok} {p p' : Position} {pr d a : Nat} (hb : PBnd p) (hlo : p'.lo = p.lo) (hhi : p'.hi = p.hi) (hl : p'.liq = p.liq + d)
    (ha : frLe (Pr x { p with liq := d } pr) (frNat a)) : frLe (Pr x p' pr) (Fr.add (Pr x p pr) (frNat a)) := by
  have e1 : Pr x p' pr = Pr x { p with liq := p.liq + d } pr := Pr_congr x pr hlo hhi hl
  have e2 : Pr x p pr = Pr x { p with liq := p.liq } pr := rfl
  have add := (Pr_add x p p.liq d pr).1
  rw [e1]
  have hpos : 0 < (Fr.add (Pr x { p with liq := p.liq } pr) (Pr x { p with liq := d } pr)).d := by
    rw [fr_add_d]
    exact Nat.mul_pos (Pr_d_pos x pr (pbnd_upd _ hb)) (Pr_d_pos x pr (pbnd_upd _ hb))
  have step : frLe (Fr.add (Pr x { p with liq := p.liq } pr) (Pr x { p with liq := d } pr)) (Fr.add (Pr x p pr) (frNat a)) := by
    rw [e2]
    exact frAdd_le (frLe_refl _) ha
  exact frLe_trans hpos add step

theorem pr_dec {x : Tok} {p p' : Position} {pr d a : Nat} (hb : PBnd p) (hlo : p'.lo = p.lo) (hhi : p'.hi = p.hi) (hl : p.liq = p'.liq + d)
    (ha : frLe (frNat a) (Pr x { p with liq := d } pr)) : frLe (Fr.add (Pr x p' pr) (frNat a)) (Pr x p pr) := by
  have e1 : Pr x p pr = Pr x { p with liq := p'.liq + d } pr := Pr_congr x pr rfl rfl hl
  have e2 : Pr x p' pr = Pr x { p with liq := p'.liq } pr := Pr_congr x pr hlo hhi rfl
  have add := (Pr_add x p p'.liq d pr).2
  rw [e1, e2]
  have hpos : 0 < (Fr.add (Pr x { p with liq := p'.liq } pr) (Pr x { p with liq := d } pr)).d := by
    rw [fr_add_d]
    exact Nat.mul_pos (Pr_d_pos x pr (pbnd_upd _ hb)) (Pr_d_pos x pr (pbnd_upd _ hb))
  have step : frLe (Fr.add (Pr x { p with liq := p'.liq } pr) (frNat a)) (Fr.add (Pr x { p with liq := p'.liq } pr) (Pr x { p with liq := d } pr)) :=
    frAdd_le (frLe_refl _) ha
  exact frLe_trans hpos step add

/-! The calls. -/

theorem leg_collect {s1 s2 : State} {u : Nat} {x : Tok} {a : Nat}
    (h : (if a > 0 then fromVault s1 u x a else pure s1 : M State) = Except.ok s2) :
    s2.vault x + a = s1.vault x ∧ ∀ y, y ≠ x → s2.vault y = s1.vault y := by
  by_cases ha : a > 0
  · rw [if_pos ha] at h
    exact fromVault_vault h
  · rw [if_neg ha] at h
    have e := pure_ok h
    subst e
    exact ⟨by omega, fun y _ => rfl⟩

theorem doCollect_vault {s s' : State} {o : Nat} {lo hi : Int} {out : Out} (h : doCollect s o lo hi = Except.ok (s', out)) :
    ∃ p, s.find (o, lo, hi) = some p ∧ s'.vault Tok.t0 + p.owed0 = s.vault Tok.t0 ∧ s'.vault Tok.t1 + p.owed1 = s.vault Tok.t1 := by
  unfold doCollect at h
  obtain ⟨p, h1, h⟩ := bind_ok h
  have hf := orErr_ok h1
  refine ⟨p, hf, ?_⟩
  try dsimp only at h
  split at h
  · obtain ⟨s2, h2, h⟩ := bind_ok h
    obtain ⟨a, b⟩ := fromVault_vault h2
    have b1 := b Tok.t1 (by decide)
    split at h
    · obtain ⟨s3, h3, h⟩ := bind_ok h
      obtain ⟨c, d⟩ := fromVault_vault h3
      have d0 := d Tok.t0 (by decide)
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, _⟩ := e
      subst e1
      simp only [State.vault] at a b1 c d0 ⊢
      exact ⟨by omega, by omega⟩
    · obtain ⟨s3, h3, h⟩ := bind_ok h
      have e3 := pure_ok h3
      subst e3
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, _⟩ := e
      subst e1
      simp only [State.vault] at a b1 ⊢
      exact ⟨by omega, by omega⟩
  · obtain ⟨s2, h2, h⟩ := bind_ok h
    have e2 := pure_ok h2
    subst e2
    split at h
    · obtain ⟨s3, h3, h⟩ := bind_ok h
      obtain ⟨c, d⟩ := fromVault_vault h3
      have d0 := d Tok.t0 (by decide)
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, _⟩ := e
      subst e1
      simp only [State.vault] at c d0 ⊢
      exact ⟨by omega, by omega⟩
    · obtain ⟨s3, h3, h⟩ := bind_ok h
      have e3 := pure_ok h3
      subst e3
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, _⟩ := e
      subst e1
      simp only [State.vault]
      exact ⟨by omega, by omega⟩

/-- The amount of token `x` among a pair of amounts. -/
def aTok (a0 a1 : Nat) : Tok → Nat
  | Tok.t0 => a0
  | Tok.t1 => a1

theorem pb_modify {s s' : State} (hI : Inv s) (hI' : Inv s') (hF : InvF s) {o : Nat} {lo hi : Int} {delta : Int} {b0 b1 : Nat} {la ua : Int} {out : Out}
    {outs : List Out} (hd : doModify s o lo hi delta b0 b1 la ua = Except.ok (s', out)) (hPB : ∀ x, PB s outs x) :
    ∀ x, PB s' (outs ++ [out]) x := by
  obtain ⟨_, p, p', a0, a1, hf, hf', hout, hliq, _, _, hcur, hsq, _, _, hamt, hvu, hvd, _, _, _, _, _, _, hpos, hk1, hk2, hk3⟩ := modify_core hI hI' hF hd
  subst hout
  have hpm : p ∈ s.positions := (find_some_of hf).1
  have hp'm : p' ∈ s'.positions := (find_some_of hf').1
  obtain ⟨_, _, _, _, _, hpl, _⟩ := hI.posOk p hpm
  obtain ⟨_, _, _, _, _, hpl', _⟩ := hI'.posOk p' hp'm
  have hb : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
  have hbp := hb p hpm
  have hplo := (find_some_of hf).2.2.1
  have hphi := (find_some_of hf).2.2.2
  have hsq' : s'.pool.sqrtP = s.pool.sqrtP := hsq
  have hrep : ∀ x, PS x s'.positions s'.pool.sqrtP = PS x (replacePos s.positions p p') s.pool.sqrtP := by
    intro x
    rw [hpos, hsq']
  have hnd := hI.nodup
  intro x
  by_cases hdn : 0 ≤ delta
  · -- the liquidity goes up (or stays)
    have hnat : (delta.natAbs : Int) = delta := Int.natAbs_of_nonneg hdn
    have hl : p'.liq = p.liq + delta.natAbs := by omega
    have hamt' : amountsForLiquidity s.pool.sqrtP s.pool.cur p.lo p.hi delta.natAbs true = Except.ok (a0, a1) := by
      rw [hplo, hphi]
      have := hamt
      simpa [hdn] using this
    have hdl : delta.natAbs ≤ U128_MAX := by omega
    have ex := (amounts_exact hI hpm hdl hamt').1 rfl
    have hvu' := hvu hdn
    have hle : ∀ y : Tok, frLe (Pr y p' s.pool.sqrtP) (Fr.add (Pr y p s.pool.sqrtP) (frNat (aTok a0 a1 y))) := by
      intro y
      cases y
      · exact pr_inc hbp hk2 hk3 hl ex.1
      · exact pr_inc hbp hk2 hk3 hl ex.2
    have hS : frLe (PS x s'.positions s'.pool.sqrtP) (Fr.add (PS x s.positions s.pool.sqrtP) (frNat (aTok a0 a1 x))) := by
      rw [hrep]
      unfold PS
      exact frSum_replace_inc (f := fun r => Pr x r s.pool.sqrtP) (g := fun r => Pr x r s.pool.sqrtP) hnd hpm ⟨hk1, hk2, hk3⟩
        (fun r _ _ => frLe_refl _) (hle x)
    apply PB_inc (a := aTok a0 a1 x) hb (leN_of_frLe_add hS) _ (hPB x)
    cases x
    · show s'.vault Tok.t0 + 0 = s.vault Tok.t0 + a0 + 0
      have := hvu'.1
      simp only [State.vault]
      omega
    · show s'.vault Tok.t1 + 0 = s.vault Tok.t1 + a1 + 0
      have := hvu'.2
      simp only [State.vault]
      omega
  · -- the liquidity goes down
    have hneg : delta < 0 := by omega
    have hnat : (delta.natAbs : Int) = -delta := Int.ofNat_natAbs_of_nonpos (by omega)
    have hl : p.liq = p'.liq + delta.natAbs := by omega
    have hamt' : amountsForLiquidity s.pool.sqrtP s.pool.cur p.lo p.hi delta.natAbs false = Except.ok (a0, a1) := by
      rw [hplo, hphi]
      have := hamt
      simpa [hdn] using this
    have hdl : delta.natAbs ≤ U128_MAX := by omega
    have ex := (amounts_exact hI hpm hdl hamt').2 rfl
    have hvd' := hvd hdn
    have hle : ∀ y : Tok, frLe (Fr.add (Pr y p' s.pool.sqrtP) (frNat (aTok a0 a1 y))) (Pr y p s.pool.sqrtP) := by
      intro y
      cases y
      · exact pr_dec hbp hk2 hk3 hl ex.1
      · exact pr_dec hbp hk2 hk3 hl ex.2
    have hS : frLe (Fr.add (PS x s'.positions s'.pool.sqrtP) (frNat (aTok a0 a1 x))) (PS x s.positions s.pool.sqrtP) := by
      rw [hrep]
      unfold PS
      exact frSum_replace_dec (f := fun r => Pr x r s.pool.sqrtP) (g := fun r => Pr x r s.pool.sqrtP) hnd hpm ⟨hk1, hk2, hk3⟩
        (fun r _ _ => frLe_refl _) (hle x)
    apply PB_dec (a := aTok a0 a1 x) hb (nle_of_frLe_add hS) _ rfl (hPB x)
    cases x
    · show s'.vault Tok.t0 + 0 + a0 = s.vault Tok.t0
      have := hvd'.1
      simp only [State.vault]
      omega
    · show s'.vault Tok.t1 + 0 + a1 = s.vault Tok.t1
      have := hvd'.2
      simp only [State.vault]
      omega

theorem pb_swap {s s' : State} (hI : Inv s) {o : Nat} {z : Bool} {amt mo lim : Nat} {arrs : List Int} {ain fee aout : Nat} {ks : List Step} {crossed : List Int}
    {outs : List Out} (h : step s (Op.swap o z amt mo lim arrs) = Except.ok (s', Out.swap z ain fee aout ks crossed)) (hPB : ∀ x, PB s outs x) :
    ∀ x, PB s' (outs ++ [Out.swap z ain fee aout ks crossed]) x := by
  obtain ⟨hpos, hin, hout, hv1, hv2⟩ := swap_budget hI h
  have hb : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
  intro x
  have hS : PS x s'.positions s'.pool.sqrtP = PS x s.positions s'.pool.sqrtP := by rw [hpos]
  by_cases hx : x = tokIn z
  · subst hx
    apply PB_inc (a := ain) hb (by rw [hS]; exact hin) _ (hPB _)
    show s'.vault (tokIn z) + 0 = s.vault (tokIn z) + ain + (if tokIn z = tokIn z then fee else 0)
    rw [if_pos rfl]
    omega
  · have hx' := tok_cases z x hx
    subst hx'
    apply PB_dec (a := aout) hb (by rw [hS]; exact hout) _ _ (hPB _)
    · show s'.vault (tokOut z) + 0 + aout = s.vault (tokOut z)
      omega
    · show (if tokIn z = tokOut z then fee else 0) = 0
      rw [if_neg (tok_ne z)]

theorem pb_step {s s' : State} {op : Op} {o : Out} {outs : List Out} (hI : Inv s) (hF : InvF s) (hPB : ∀ x, PB s outs x)
    (h : step s op = Except.ok (s', o)) : ∀ x, PB s' (outs ++ [o]) x := by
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
    exact fun x => PB_frame rfl rfl (Nat.le_refl _) rfl rfl (hPB x)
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
    intro x
    have hb : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
    have hz : (frSum (List.map (fun q => Pr x q s.pool.sqrtP) [({ owner := ow, lo := lo, hi := hi } : Position)])).n = 0 := by
      simp only [List.map_cons, List.map_nil, frSum_cons, frSum_nil]
      unfold Fr.add
      dsimp only
      rw [Pr_n_zero x _ (rfl : ({ owner := ow, lo := lo, hi := hi } : Position).liq = 0)]
      simp
    have hle : frLe (PS x (s.positions ++ [({ owner := ow, lo := lo, hi := hi } : Position)]) s.pool.sqrtP) (PS x s.positions s.pool.sqrtP) := by
      unfold PS
      rw [List.map_append, frSum_append]
      unfold frLe Fr.add
      dsimp only
      rw [hz]
      grind
    have hS : PS x ({ s with positions := s.positions ++ [({ owner := ow, lo := lo, hi := hi } : Position)] } : State).positions
        ({ s with positions := s.positions ++ [({ owner := ow, lo := lo, hi := hi } : Position)] } : State).pool.sqrtP =
        PS x (s.positions ++ [({ owner := ow, lo := lo, hi := hi } : Position)]) s.pool.sqrtP := rfl
    apply PB_inc (a := 0) hb (by rw [hS]; exact leN0_of_frLe hle) _ (hPB x)
    show s.vault x + 0 = s.vault x + 0 + 0
    omega
  | increase ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    exact pb_modify hI hI' hF h hPB
  | decrease ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    exact pb_modify hI hI' hF h hPB
  | collect ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨p, hf, hpool, hticks, harr, hpos, hout⟩ := doCollect_ok2 h
    subst hout
    obtain ⟨p2, hf2, hv0, hv1⟩ := doCollect_vault h
    have hpp : p = p2 := by
      rw [hf] at hf2
      exact Option.some.inj hf2
    subst hpp
    have hpm := (find_some_of hf).1
    have hb : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
    intro x
    have hsq : s'.pool.sqrtP = s.pool.sqrtP := by rw [hpool]
    have hS : frLe (PS x s'.positions s'.pool.sqrtP) (Fr.add (PS x s.positions s.pool.sqrtP) (frNat 0)) := by
      rw [hpos, hsq]
      unfold PS
      refine frSum_replace_inc (f := fun r => Pr x r s.pool.sqrtP) (g := fun r => Pr x r s.pool.sqrtP) hI.nodup hpm ⟨rfl, rfl, rfl⟩
        (fun r _ _ => frLe_refl _) ?_
      exact frLe_of_eq (by
        have : Pr x ({ p with owed0 := 0, owed1 := 0 } : Position) s.pool.sqrtP = Pr x p s.pool.sqrtP := by cases x <;> rfl
        rw [this]
        exact (fr_add_zero _).symm)
    apply PB_inc (a := 0) hb (leN_of_frLe_add hS) _ (hPB x)
    cases x
    · show s'.vault Tok.t0 + p.owed0 = s.vault Tok.t0 + 0 + 0
      omega
    · show s'.vault Tok.t1 + p.owed1 = s.vault Tok.t1 + 0 + 0
      omega
  | close ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨p, hf, hp0, e, hout⟩ := doClose_ok2 h
    subst e
    subst hout
    have hpm := (find_some_of hf).1
    intro x
    have hb : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
    have hle : frLe (PS x (s.positions.filter (fun q => decide (¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi)))) s.pool.sqrtP) (PS x s.positions s.pool.sqrtP) := by
      unfold PS
      exact frSum_filter_le (f := fun r => Pr x r s.pool.sqrtP) hI.nodup hpm (Pr_n_zero x _ hp0)
    have hS : PS x ({ s with positions := s.positions.filter (fun q => decide (¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi))) } : State).positions
        ({ s with positions := s.positions.filter (fun q => decide (¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi))) } : State).pool.sqrtP =
        PS x (s.positions.filter (fun q => decide (¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi)))) s.pool.sqrtP := rfl
    apply PB_inc (a := 0) hb (by rw [hS]; exact leN0_of_frLe hle) _ (hPB x)
    show s.vault x + 0 = s.vault x + 0 + 0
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
    have hzs : ∀ q ∈ s.positions, q.liq = 0 := by
      have : sumN s.positions (fun r => r.liq) = 0 := by rw [← hI.posLiq.1]; exact hz0
      exact sumN_zero_of this
    intro x
    have hb : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
    have hv : s'.vault x = s.vault x := by rw [← e1]; cases x <;> rfl
    unfold PB at *
    have hh := hPB x
    rw [hq, feesIn_append, collected_append]
    have hn := frSum_zero_num (ps := s.positions) x s'.pool.sqrtP hzs
    have hnS : (PS x s.positions s.pool.sqrtP).n * 1 + 0 ≥ 0 := Nat.zero_le _
    have hdS := PS_d_pos x (ps := s.positions) s.pool.sqrtP hb
    have hdS' := PS_d_pos x (ps := s.positions) s'.pool.sqrtP hb
    have hF : feesIn outs x ≤ s.vault x + collected outs x := by
      have h2 : feesIn outs x * (PS x s.positions s.pool.sqrtP).d ≤ (s.vault x + collected outs x) * (PS x s.positions s.pool.sqrtP).d := by omega
      exact Nat.le_of_mul_le_mul_right h2 hdS
    have hF' := Nat.mul_le_mul_right (PS x s.positions s'.pool.sqrtP).d hF
    have hc1 : (Out.nothing).feeIn x = 0 := rfl
    have hc2 : (Out.nothing).collectedOf x = 0 := rfl
    rw [hc1, hc2, hv, hn]
    simpa using hF'
  | donate ow x a =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, e2⟩ := e
    subst e1
    subst e2
    have f := toVault_frame h1
    obtain ⟨v1, v2⟩ := toVault_vault h1
    intro y
    refine PB_frame f.2.2.1 (by rw [f.1]) ?_ rfl rfl (hPB y)
    by_cases hy : y = x
    · subst hy; omega
    · rw [v2 y hy]; exact Nat.le_refl _
  | swap ow z a m l arrs =>
    simp only [stepOp] at h
    obtain ⟨hamt, hdo⟩ := step_swap_ok h0
    obtain ⟨r, hr, _, _, _, _, hpool, hticks, hpos, harr, hout, _, _⟩ := doSwap_ok hdo
    subst hout
    exact pb_swap hI h0 hPB

theorem pb_init {w : World} {p : Nat} {s : State} (h : initPool w p = Except.ok s) (x : Tok) : PB s [] x := by
  obtain ⟨a, _, _, _⟩ := init_facts h
  unfold PB
  rw [a]
  have c : collected [] x = 0 := rfl
  have f : feesIn [] x = 0 := rfl
  rw [c, f]
  show 0 + 0 * 1 ≤ (s.vault x + 0) * 1
  omega

theorem run_pb {s0 s : State} {ops : List Op} {outs : List Out} (hr : Run s0 ops s outs) :
    Inv s0 → InvF s0 → (∀ x, Hist s0 [] x) → (∀ x, PB s0 [] x) → ∀ x, PB s outs x := by
  induction hr with
  | nil =>
    intro _ _ _ hP
    exact hP
  | ok hr' hs ih =>
    intro hI hF hH hP
    obtain ⟨i1, i2, i3⟩ := run_hist hr' hI hF hH
    exact pb_step i1 i2 (ih hI hF hH hP) hs
  | err _ _ ih =>
    intro hI hF hH hP
    exact ih hI hF hH hP

end RomeDexClmmState.Proof
