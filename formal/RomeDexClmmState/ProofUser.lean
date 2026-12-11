-- The proofs about the state machine, part twenty-eight: the user side. What a collect pays, that no call creates or destroys a token (what leaves a vault arrives at a user and the other way round), that a call leaves the positions it does
-- not name as they were, that the steps of a swap credit the fee it took at the liquidity the positions hold, and that a returned increase or decrease respected the bounds it was given. The statements are the ones pinned in Challenge.lean.
import RomeDexClmmState.ProofFeeFinal
import RomeDexClmmState.ProofSolTot
import RomeDexClmmState.ProofWitness
import RomeDexClmmState.Instances

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState
open RomeDexClmmState.Witness

/-! The balances of the users. -/

/-- What a call that moves the tokens of user `u` leaves: the list of accounts keeps its length, no other user's balance changes, and, when `u` has an account, `u`'s balance of a token plus the vault of that token is what it was. -/
structure Cons (u : Nat) (s s' : State) : Prop where
  len : s'.bal.length = s.bal.length
  others : ∀ v, v ≠ u → balOf s'.bal v = balOf s.bal v
  mine : u < s.bal.length → ∀ x, balTok (balOf s'.bal u) x + s'.vault x = balTok (balOf s.bal u) x + s.vault x

theorem Cons.refl (u : Nat) (s : State) : Cons u s s := ⟨rfl, fun _ _ => rfl, fun _ _ => rfl⟩

theorem Cons.trans {u : Nat} {s1 s2 s3 : State} (h1 : Cons u s1 s2) (h2 : Cons u s2 s3) : Cons u s1 s3 := by
  refine ⟨?_, ?_, ?_⟩
  · rw [h2.len, h1.len]
  · intro v hv
    rw [h2.others v hv, h1.others v hv]
  · intro hu x
    have hu2 : u < s2.bal.length := by rw [h1.len]; exact hu
    have e1 := h1.mine hu x
    have e2 := h2.mine hu2 x
    omega

theorem Cons.of_eq {u : Nat} {s s' : State} (h1 : s'.bal = s.bal) (h2 : s'.vault0 = s.vault0) (h3 : s'.vault1 = s.vault1) : Cons u s s' := by
  have hv : ∀ x, s'.vault x = s.vault x := by
    intro x
    cases x
    · exact h2
    · exact h3
  refine ⟨?_, ?_, ?_⟩
  · rw [h1]
  · intro v _
    rw [h1]
  · intro _ x
    rw [h1, hv x]

theorem getD_set_ne (b : Nat × Nat) : ∀ (l : List (Nat × Nat)) (u v : Nat), v ≠ u → (l.set u b).getD v (0, 0) = l.getD v (0, 0)
  | [], u, v, _ => by simp
  | a :: rest, 0, 0, h => absurd rfl h
  | a :: rest, 0, v + 1, _ => by simp
  | a :: rest, u + 1, 0, _ => by simp
  | a :: rest, u + 1, v + 1, h => by
    simp only [List.set_cons_succ, List.getD_cons_succ]
    exact getD_set_ne b rest u v (fun e => h (by omega))

theorem getD_set_self (b : Nat × Nat) : ∀ (l : List (Nat × Nat)) (u : Nat), u < l.length → (l.set u b).getD u (0, 0) = b
  | [], u, h => absurd h (by simp)
  | a :: rest, 0, _ => by simp
  | a :: rest, u + 1, h => by
    simp only [List.set_cons_succ, List.getD_cons_succ]
    exact getD_set_self b rest u (Nat.lt_of_succ_lt_succ h)

theorem cons_update (s : State) (u : Nat) (B : Nat × Nat) (x : Tok) (v : Nat)
    (hc : ∀ y, balTok B y + (if y = x then v else s.vault y) = balTok (balOf s.bal u) y + s.vault y) :
    Cons u s ({ s.withVault x v with bal := s.bal.set u B } : State) := by
  have hv : ∀ y, ({ s.withVault x v with bal := s.bal.set u B } : State).vault y = if y = x then v else s.vault y := by
    intro y
    have h1 : ({ s.withVault x v with bal := s.bal.set u B } : State).vault y = (s.withVault x v).vault y := by
      cases y <;> rfl
    rw [h1]
    exact vault_with s x y v
  refine ⟨?_, ?_, ?_⟩
  · exact List.length_set ..
  · intro w hw
    exact getD_set_ne B s.bal u w hw
  · intro hu y
    have e1 : balOf ({ s.withVault x v with bal := s.bal.set u B } : State).bal u = B := getD_set_self B s.bal u hu
    rw [e1, hv y]
    exact hc y

theorem toVault_cons {s s' : State} {u : Nat} {x : Tok} {amt : Nat} (h : toVault s u x amt = Except.ok s') : Cons u s s' := by
  unfold toVault at h
  try dsimp only at h
  by_cases c1 : balTok (balOf s.bal u) x < amt
  · rw [if_pos c1] at h; exact (throw_ne_ok h).elim
  rw [if_neg c1] at h
  by_cases c2 : s.vault x + amt > U64_MAX
  · rw [if_pos c2] at h; exact (throw_ne_ok h).elim
  rw [if_neg c2] at h
  have e := pure_ok h
  subst e
  apply cons_update s u (balWith (balOf s.bal u) x (balTok (balOf s.bal u) x - amt)) x (s.vault x + amt)
  intro y
  by_cases hy : y = x
  · subst hy
    rw [if_pos rfl, balTok_with_self]
    omega
  · rw [if_neg hy, balTok_with_ne _ _ hy]

theorem fromVault_cons {s s' : State} {u : Nat} {x : Tok} {amt : Nat} (h : fromVault s u x amt = Except.ok s') : Cons u s s' := by
  unfold fromVault at h
  try dsimp only at h
  by_cases c1 : s.vault x < amt
  · rw [if_pos c1] at h; exact (throw_ne_ok h).elim
  rw [if_neg c1] at h
  by_cases c2 : balTok (balOf s.bal u) x + amt > U64_MAX
  · rw [if_pos c2] at h; exact (throw_ne_ok h).elim
  rw [if_neg c2] at h
  have e := pure_ok h
  subst e
  apply cons_update s u (balWith (balOf s.bal u) x (balTok (balOf s.bal u) x + amt)) x (s.vault x - amt)
  intro y
  by_cases hy : y = x
  · subst hy
    rw [if_pos rfl, balTok_with_self]
    omega
  · rw [if_neg hy, balTok_with_ne _ _ hy]

theorem Cons.of_pure {u : Nat} {s1 s2 : State} (h : (pure s1 : M State) = Except.ok s2) : Cons u s1 s2 := by
  have e := pure_ok h
  subst e
  exact Cons.refl _ _

/-- One transfer out of the vault of the model's handlers (a transfer made only for an amount above 0, so a transfer of nothing is a `pure`), with what it does to the vault of its token and to the other vault. -/
structure LegOut (o : Nat) (x : Tok) (a : Nat) (s1 s2 : State) : Prop where
  amount : s2.vault x + a = s1.vault x
  other : ∀ y, y ≠ x → s2.vault y = s1.vault y
  cons : Cons o s1 s2

theorem LegOut.of_from {s1 s2 : State} {o : Nat} {x : Tok} {a : Nat} (h : fromVault s1 o x a = Except.ok s2) : LegOut o x a s1 s2 :=
  ⟨(fromVault_vault h).1, (fromVault_vault h).2, fromVault_cons h⟩

theorem LegOut.of_pure {s1 s2 : State} {o : Nat} {x : Tok} {a : Nat} (h : (pure s1 : M State) = Except.ok s2) (ha : a = 0) : LegOut o x a s1 s2 := by
  have e := pure_ok h
  subst e
  exact ⟨by omega, fun _ _ => rfl, Cons.refl _ _⟩

theorem vault_tail_cons (s1 s' : State) (o : Nat) (delta : Int) (a0 a1 : Nat) (out : Out)
    (h : @Eq (M (State × Out)) (do
      let s2 ← if a0 = 0 then pure s1 else if 0 ≤ delta then toVault s1 o .t0 a0 else fromVault s1 o .t0 a0
      let s3 ← if a1 = 0 then pure s2 else if 0 ≤ delta then toVault s2 o .t1 a1 else fromVault s2 o .t1 a1
      pure (s3, Out.modify a0 a1)) (Except.ok (s', out))) : Cons o s1 s' := by
  repeat' split at h
  all_goals
    obtain ⟨s2, h2, h⟩ := bind_ok h
    have f2 : Cons o s1 s2 := by
      first
        | exact toVault_cons h2
        | exact fromVault_cons h2
        | exact Cons.of_pure h2
    repeat' split at h
    all_goals
      obtain ⟨s3, h3, h⟩ := bind_ok h
      have f3 : Cons o s2 s3 := by
        first
          | exact toVault_cons h3
          | exact fromVault_cons h3
          | exact Cons.of_pure h3
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, _⟩ := e
      subst e1
      exact f2.trans f3

theorem doModify_cons {s s' : State} {o : Nat} {lo hi : Int} {delta : Int} {b0 b1 : Nat} {la ua : Int} {out : Out}
    (h : doModify s o lo hi delta b0 b1 la ua = Except.ok (s', out)) : Cons o s s' := by
  unfold doModify at h
  obtain ⟨p, h1, h⟩ := bind_ok h
  try dsimp only at h
  by_cases c1 : (!s.arrays.contains la) = true
  · rw [if_pos c1] at h; exact (throw_bind h).elim
  rw [if_neg c1] at h
  by_cases c2 : (!(la == ua) && !s.arrays.contains ua) = true
  · rw [if_pos c2] at h; exact (throw_bind h).elim
  rw [if_neg c2] at h
  obtain ⟨r, h2, h⟩ := bind_ok h
  by_cases c3 : r.a0 > U64_MAX ∨ r.a1 > U64_MAX
  · rw [if_pos c3] at h; exact (throw_bind h).elim
  rw [if_neg c3] at h
  by_cases c4 : (!if 0 ≤ delta then decide (r.a0 ≤ b0 ∧ r.a1 ≤ b1) else decide (b0 ≤ r.a0 ∧ b1 ≤ r.a1)) = true
  · rw [if_pos c4] at h; exact (throw_bind h).elim
  rw [if_neg c4] at h
  have g := vault_tail_cons _ _ _ _ _ _ _ h
  refine Cons.trans (s2 := _) ?_ g
  exact Cons.of_eq rfl rfl rfl

theorem doCollect_amounts {s s' : State} {o : Nat} {lo hi : Int} {out : Out} (h : doCollect s o lo hi = Except.ok (s', out)) :
    ∃ p, s.find (o, lo, hi) = some p ∧ out = Out.collect p.owed0 p.owed1 ∧
      s'.vault Tok.t0 + p.owed0 = s.vault Tok.t0 ∧ s'.vault Tok.t1 + p.owed1 = s.vault Tok.t1 ∧ Cons o s s' := by
  unfold doCollect at h
  obtain ⟨p, h1, h⟩ := bind_ok h
  have hf := orErr_ok h1
  try dsimp only at h
  split at h
  all_goals
    obtain ⟨s2, h2, h⟩ := bind_ok h
    first
      | (have f2 := LegOut.of_from h2)
      | (have f2 := LegOut.of_pure (o := o) (x := Tok.t0) (a := p.owed0) h2 (by omega))
    split at h
    all_goals
      obtain ⟨s3, h3, h⟩ := bind_ok h
      first
        | (have f3 := LegOut.of_from h3)
        | (have f3 := LegOut.of_pure (o := o) (x := Tok.t1) (a := p.owed1) h3 (by omega))
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      have a1 : s2.vault Tok.t0 + p.owed0 = s.vault Tok.t0 := f2.amount
      have a2 : s2.vault Tok.t1 = s.vault Tok.t1 := f2.other Tok.t1 (by decide)
      have b1 : s3.vault Tok.t1 + p.owed1 = s2.vault Tok.t1 := f3.amount
      have b2 : s3.vault Tok.t0 = s2.vault Tok.t0 := f3.other Tok.t0 (by decide)
      refine ⟨p, hf, e2.symm, by omega, by omega, ?_⟩
      refine Cons.trans (s2 := _) ?_ (f2.cons.trans f3.cons)
      exact Cons.of_eq rfl rfl rfl

theorem doSwap_cons {s s' : State} {o : Nat} {z : Bool} {amt mo la : Nat} {arrs : List Int} {out : Out}
    (h : doSwap s o z amt mo la arrs = Except.ok (s', out)) : Cons o s s' := by
  unfold doSwap at h
  try dsimp only at h
  by_cases c1 : arrs.length > MAX_SWAP_ARRAYS
  · rw [if_pos c1] at h; exact (throw_bind h).elim
  rw [if_neg c1] at h
  by_cases c2 : hasDup arrs = true
  · rw [if_pos c2] at h; exact (throw_bind h).elim
  rw [if_neg c2] at h
  by_cases c3 : arrs.any (fun a => !(s.arrays.contains a)) = true
  · rw [if_pos c3] at h; exact (throw_bind h).elim
  rw [if_neg c3] at h
  obtain ⟨r, h1, h⟩ := bind_ok h
  by_cases c4 : r.amountOut < mo
  · rw [if_pos c4] at h; exact (throw_bind h).elim
  rw [if_neg c4] at h
  by_cases c5 : r.amountIn + r.fee > U64_MAX
  · rw [if_pos c5] at h; exact (throw_bind h).elim
  rw [if_neg c5] at h
  split at h
  all_goals
    obtain ⟨s2, h2, h⟩ := bind_ok h
    first
      | (have f2 := toVault_cons h2)
      | (have f2 := Cons.of_pure (u := o) h2)
    split at h
    all_goals
      obtain ⟨s3, h3, h⟩ := bind_ok h
      first
        | (have f3 := fromVault_cons h3)
        | (have f3 := Cons.of_pure (u := o) h3)
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, _⟩ := e
      subst e1
      refine Cons.trans (s2 := _) ?_ (f2.trans f3)
      exact Cons.of_eq rfl rfl rfl

/-- What every call that returned does to the balances: a call that moves the tokens of a user leaves `Cons` for that user, and a call that moves no tokens leaves the balances and both vaults as they were. -/
theorem cons_of_step {s s' : State} {op : Op} {out : Out} (h : step s op = Except.ok (s', out)) :
    (∀ u, op.holder = some u → Cons u s s') ∧ (op.holder = none → s'.bal = s.bal ∧ s'.vault0 = s.vault0 ∧ s'.vault1 = s.vault1) := by
  unfold step at h
  obtain ⟨u0, hd, h⟩ := bind_ok h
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
    exact ⟨fun u hu => absurd hu (by simp [Op.holder]), fun _ => ⟨rfl, rfl, rfl⟩⟩
  | openPos ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    obtain ⟨e3, _⟩ := doOpen_ok h1
    subst e3
    exact ⟨fun u hu => absurd hu (by simp [Op.holder]), fun _ => ⟨rfl, rfl, rfl⟩⟩
  | increase ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    refine ⟨fun u hu => ?_, fun hn => absurd hn (by simp [Op.holder])⟩
    simp only [Op.holder, Option.some.injEq] at hu
    subst hu
    exact doModify_cons h
  | decrease ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    refine ⟨fun u hu => ?_, fun hn => absurd hn (by simp [Op.holder])⟩
    simp only [Op.holder, Option.some.injEq] at hu
    subst hu
    exact doModify_cons h
  | collect ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨p, _, _, _, _, hc⟩ := doCollect_amounts h
    refine ⟨fun u hu => ?_, fun hn => absurd hn (by simp [Op.holder])⟩
    simp only [Op.holder, Option.some.injEq] at hu
    subst hu
    exact hc
  | close ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨p, hf, hp0, e⟩ := doClose_ok h
    subst e
    exact ⟨fun u hu => absurd hu (by simp [Op.holder]), fun _ => ⟨rfl, rfl, rfl⟩⟩
  | swap ow z a m l arrs =>
    simp only [stepOp] at h
    refine ⟨fun u hu => ?_, fun hn => absurd hn (by simp [Op.holder])⟩
    simp only [Op.holder, Option.some.injEq] at hu
    subst hu
    exact doSwap_cons h
  | setPrice p =>
    simp only [stepOp] at h
    obtain ⟨pool', h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    exact ⟨fun u hu => absurd hu (by simp [Op.holder]), fun _ => ⟨rfl, rfl, rfl⟩⟩
  | donate ow x a =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    refine ⟨fun u hu => ?_, fun hn => absurd hn (by simp [Op.holder])⟩
    simp only [Op.holder, Option.some.injEq] at hu
    subst hu
    exact toVault_cons h1

theorem tokens_conserved (s s' : State) (h : Reachable s) (op : Op) (out : Out)
    (hs : step s op = Except.ok (s', out)) :
    (∀ u, op.holder ≠ some u → balOf s'.bal u = balOf s.bal u) ∧
    (∀ u, op.holder = some u → u < s.bal.length → ∀ x, balTok (balOf s'.bal u) x + s'.vault x = balTok (balOf s.bal u) x + s.vault x) ∧
    (op.holder = none → s'.vault0 = s.vault0 ∧ s'.vault1 = s.vault1) := by
  obtain ⟨c1, c2⟩ := cons_of_step hs
  refine ⟨fun u hu => ?_, fun u hu hl x => (c1 u hu).mine hl x, fun hn => (c2 hn).2⟩
  cases hc : op.holder with
  | none =>
    rw [(c2 hc).1]
  | some v =>
    have hv : v ≠ u := fun e => hu (by rw [hc, e])
    exact (c1 v hc).others u (Ne.symm hv)

/-! The collect. -/

theorem collect_pays_owed (s s' : State) (h : Reachable s) (w : Nat) (lo hi : Int) (a0 a1 : Nat)
    (hs : step s (Op.collect w lo hi) = Except.ok (s', Out.collect a0 a1))
    (p : Position) (hp : s.find (w, lo, hi) = some p) :
    a0 = p.owed0 ∧ a1 = p.owed1 ∧ s'.vault0 + a0 = s.vault0 ∧ s'.vault1 + a1 = s.vault1 ∧
    s'.find (w, lo, hi) = some ({ p with owed0 := 0, owed1 := 0 } : Position) ∧
    (w < s.bal.length → balTok (balOf s'.bal w) Tok.t0 = balTok (balOf s.bal w) Tok.t0 + a0 ∧
      balTok (balOf s'.bal w) Tok.t1 = balTok (balOf s.bal w) Tok.t1 + a1) := by
  have hI := reachable_inv h
  have hd : doCollect s w lo hi = Except.ok (s', Out.collect a0 a1) := by
    unfold step at hs
    obtain ⟨u0, hd0, hs⟩ := bind_ok hs
    simp only [stepOp] at hs
    exact hs
  obtain ⟨p0, hf, hout, v0, v1, hc⟩ := doCollect_amounts hd
  have hpp : p0 = p := Option.some.inj (hf.symm.trans hp)
  rw [hpp] at hout v0 v1
  simp only [Out.collect.injEq] at hout
  obtain ⟨ha0, ha1⟩ := hout
  obtain ⟨p1, hf1, hpool, hticks, harr, hpos⟩ := doCollect_ok hd
  have hpp1 : p1 = p := Option.some.inj (hf1.symm.trans hp)
  rw [hpp1] at hpos
  have v0' : s'.vault0 + p.owed0 = s.vault0 := v0
  have v1' : s'.vault1 + p.owed1 = s.vault1 := v1
  refine ⟨ha0, ha1, ?_, ?_, ?_, ?_⟩
  · omega
  · omega
  · have hnd := hI.nodup
    have hpm : p ∈ s.positions := (find_some_of hp).1
    have k1 : p.owner = w := (find_some_of hp).2.1
    have k2 : p.lo = lo := (find_some_of hp).2.2.1
    have k3 : p.hi = hi := (find_some_of hp).2.2.2
    have hfr := find_replace (p := p) (q := ({ p with owed0 := 0, owed1 := 0 } : Position)) hnd hpm ⟨rfl, rfl, rfl⟩
    unfold State.find
    rw [hpos]
    show List.find? (fun q : Position => decide (q.owner = w ∧ q.lo = lo ∧ q.hi = hi)) (replacePos s.positions p { p with owed0 := 0, owed1 := 0 }) = some { p with owed0 := 0, owed1 := 0 }
    rw [← k1, ← k2, ← k3]
    exact hfr
  · intro hw
    have c0 : balTok (balOf s'.bal w) Tok.t0 + s'.vault0 = balTok (balOf s.bal w) Tok.t0 + s.vault0 := hc.mine hw Tok.t0
    have c1 : balTok (balOf s'.bal w) Tok.t1 + s'.vault1 = balTok (balOf s.bal w) Tok.t1 + s.vault1 := hc.mine hw Tok.t1
    exact ⟨by omega, by omega⟩

/-! The positions a call does not name. -/

theorem step_positions {s s' : State} {op : Op} {out : Out} (h : step s op = Except.ok (s', out))
    (q : Position) (hq : q ∈ s.positions) (hne : op.posKey ≠ some q.key) : q ∈ s'.positions := by
  unfold step at h
  obtain ⟨u0, hd, h⟩ := bind_ok h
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
    exact hq
  | openPos ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    obtain ⟨e3, _⟩ := doOpen_ok h1
    subst e3
    exact List.mem_append_left _ hq
  | increase ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    obtain ⟨p, r, win, hf, hwin, hm, hpool, hticks, harr, hpos⟩ := doModify_ok h
    rw [hpos]
    apply mem_replace_other hq
    rintro ⟨a1, a2, a3⟩
    have k1 : p.owner = ow := (find_some_of hf).2.1
    have k2 : p.lo = lo := (find_some_of hf).2.2.1
    have k3 : p.hi = hi := (find_some_of hf).2.2.2
    have hkq : q.key = (ow, lo, hi) := by
      show (q.owner, q.lo, q.hi) = (ow, lo, hi)
      rw [a1, a2, a3, k1, k2, k3]
    exact hne (by simp only [Op.posKey, hkq])
  | decrease ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    obtain ⟨p, r, win, hf, hwin, hm, hpool, hticks, harr, hpos⟩ := doModify_ok h
    rw [hpos]
    apply mem_replace_other hq
    rintro ⟨a1, a2, a3⟩
    have k1 : p.owner = ow := (find_some_of hf).2.1
    have k2 : p.lo = lo := (find_some_of hf).2.2.1
    have k3 : p.hi = hi := (find_some_of hf).2.2.2
    have hkq : q.key = (ow, lo, hi) := by
      show (q.owner, q.lo, q.hi) = (ow, lo, hi)
      rw [a1, a2, a3, k1, k2, k3]
    exact hne (by simp only [Op.posKey, hkq])
  | collect ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨p, hf, hpool, hticks, harr, hpos⟩ := doCollect_ok h
    rw [hpos]
    apply mem_replace_other hq
    rintro ⟨a1, a2, a3⟩
    have k1 : p.owner = ow := (find_some_of hf).2.1
    have k2 : p.lo = lo := (find_some_of hf).2.2.1
    have k3 : p.hi = hi := (find_some_of hf).2.2.2
    have hkq : q.key = (ow, lo, hi) := by
      show (q.owner, q.lo, q.hi) = (ow, lo, hi)
      rw [a1, a2, a3, k1, k2, k3]
    exact hne (by simp only [Op.posKey, hkq])
  | close ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨p, hf, hp0, e⟩ := doClose_ok h
    subst e
    refine List.mem_filter.mpr ⟨hq, ?_⟩
    simp only [decide_eq_true_eq]
    rintro ⟨a1, a2, a3⟩
    have k1 : p.owner = ow := (find_some_of hf).2.1
    have k2 : p.lo = lo := (find_some_of hf).2.2.1
    have k3 : p.hi = hi := (find_some_of hf).2.2.2
    have hkq : q.key = (ow, lo, hi) := by
      show (q.owner, q.lo, q.hi) = (ow, lo, hi)
      rw [a1, a2, a3, k1, k2, k3]
    exact hne (by simp only [Op.posKey, hkq])
  | swap ow z a m l arrs =>
    simp only [stepOp] at h
    obtain ⟨r, hr, _, _, _, hmo, hpool, hticks, hpos, harr, hout, hv1, hv2⟩ := doSwap_ok h
    rw [hpos]
    exact hq
  | setPrice p =>
    simp only [stepOp] at h
    obtain ⟨pool', h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    exact hq
  | donate ow x a =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    rw [(toVault_frame h1).2.2.1]
    exact hq

theorem others_untouched (s s' : State) (h : Reachable s) (op : Op) (out : Out)
    (hs : step s op = Except.ok (s', out))
    (q : Position) (hq : q ∈ s.positions) (hne : op.posKey ≠ some q.key) :
    q ∈ s'.positions :=
  step_positions hs q hq hne

/-! The fee of a swap. -/

theorem sumLiq_filter_Lsum (ps : List Position) (x : Int) :
    sumLiq (ps.filter (fun p => decide (p.lo ≤ x ∧ x < p.hi))) = Lsum ps x := by
  rw [sumLiq_eq, sumN_filter]
  unfold Lsum
  apply sumN_congr
  intro r _
  simp

theorem swap_steps_credit_fee (s s' : State) (h : Reachable s)
    (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int) (ain fee aout : Nat) (ks : List Step) (crossed : List Int)
    (hs : step s (.swap o z amt mo lim arrs) = Except.ok (s', .swap z ain fee aout ks crossed)) :
    sumFees ks = fee ∧
    ∀ k ∈ ks, 0 < k.liq ∧ fee_growth_delta k.fee k.liq = some k.dg ∧
      k.liq = sumLiq (s.positions.filter (fun p => decide (p.lo ≤ k.tick ∧ k.tick < p.hi))) := by
  obtain ⟨st, hli, hfi, hfee, hks, _⟩ := swap_fee_facts (reachable_inv h) (reachable_invF h) hs
  subst hks
  refine ⟨?_, ?_⟩
  · have e : sumFees st.steps = sumK st.steps (fun k => k.fee) := rfl
    rw [e, ← hfi.tf]
    exact hfee.symm
  · intro k hk
    obtain ⟨hpos, e, _, hd⟩ := hfi.stp k hk
    refine ⟨hpos, hd, ?_⟩
    rw [sumLiq_filter_Lsum]
    exact e

/-! The bounds of a liquidity change. -/

theorem doModify_within {s s' : State} {o : Nat} {lo hi : Int} {delta : Int} {b0 b1 : Nat} {la ua : Int} {out : Out}
    (h : doModify s o lo hi delta b0 b1 la ua = Except.ok (s', out)) :
    ∃ a0 a1, out = Out.modify a0 a1 ∧ (0 ≤ delta → a0 ≤ b0 ∧ a1 ≤ b1) ∧ (¬ 0 ≤ delta → b0 ≤ a0 ∧ b1 ≤ a1) := by
  unfold doModify at h
  obtain ⟨p, h1, h⟩ := bind_ok h
  try dsimp only at h
  by_cases c1 : (!s.arrays.contains la) = true
  · rw [if_pos c1] at h; exact (throw_bind h).elim
  rw [if_neg c1] at h
  by_cases c2 : (!(la == ua) && !s.arrays.contains ua) = true
  · rw [if_pos c2] at h; exact (throw_bind h).elim
  rw [if_neg c2] at h
  obtain ⟨r, h2, h⟩ := bind_ok h
  by_cases c3 : r.a0 > U64_MAX ∨ r.a1 > U64_MAX
  · rw [if_pos c3] at h; exact (throw_bind h).elim
  rw [if_neg c3] at h
  by_cases c4 : (!if 0 ≤ delta then decide (r.a0 ≤ b0 ∧ r.a1 ≤ b1) else decide (b0 ≤ r.a0 ∧ b1 ≤ r.a1)) = true
  · rw [if_pos c4] at h; exact (throw_bind h).elim
  rw [if_neg c4] at h
  have am := vault_tail_amounts _ _ _ _ _ _ _ h
  refine ⟨r.a0, r.a1, am.1, ?_, ?_⟩
  · intro hd
    have c5 : ¬ ((!if 0 ≤ delta then decide (r.a0 ≤ b0 ∧ r.a1 ≤ b1) else decide (b0 ≤ r.a0 ∧ b1 ≤ r.a1)) = true) := c4
    rw [if_pos hd] at c5
    simpa using c5
  · intro hd
    have c5 : ¬ ((!if 0 ≤ delta then decide (r.a0 ≤ b0 ∧ r.a1 ≤ b1) else decide (b0 ≤ r.a0 ∧ b1 ≤ r.a1)) = true) := c4
    rw [if_neg hd] at c5
    simpa using c5

theorem modify_respects_bounds (s s' : State) (h : Reachable s) (op : Op) (a0 a1 : Nat)
    (w : Nat) (lo hi : Int) (d b0 b1 : Nat) (la ua : Int) (up : Bool)
    (hop : op = if up then Op.increase w lo hi d b0 b1 la ua else Op.decrease w lo hi d b0 b1 la ua)
    (hs : step s op = Except.ok (s', Out.modify a0 a1)) :
    (0 ≤ liqDelta up d → a0 ≤ b0 ∧ a1 ≤ b1) ∧ (liqDelta up d < 0 → b0 ≤ a0 ∧ b1 ≤ a1) := by
  have hd : doModify s w lo hi (liqDelta up d) b0 b1 la ua = Except.ok (s', Out.modify a0 a1) := by
    cases up
    · have hop2 : op = Op.decrease w lo hi d b0 b1 la ua := hop
      subst hop2
      unfold step at hs
      obtain ⟨u, hd, hs⟩ := bind_ok hs
      simp only [stepOp] at hs
      exact hs
    · have hop2 : op = Op.increase w lo hi d b0 b1 la ua := hop
      subst hop2
      unfold step at hs
      obtain ⟨u, hd, hs⟩ := bind_ok hs
      simp only [stepOp] at hs
      exact hs
  obtain ⟨x0, x1, hout, c1, c2⟩ := doModify_within hd
  simp only [Out.modify.injEq] at hout
  obtain ⟨e0, e1⟩ := hout
  subst e0
  subst e1
  exact ⟨c1, fun hlt => c2 (by omega)⟩

/-! The witness of `swap_steps_credit_fee`, stated here with the default instance search, as in `Challenge.lean`. -/

theorem witness_swap_steps :
    Reachable w_state ∧
    (step w_state w_swap).toOption.map (fun r => (r.2, r.2.creditsFee w_state.positions)) =
      some (Out.swap true 12840403456 38637123 12758491366
              [({ tick := 0, liq := 2000000000000, dg := 356364550639346, fee := 38637122 } : Step),
               ({ tick := -129, liq := 1000000000000, dg := 18446744, fee := 1 } : Step)] [-128], true) := by
  refine ⟨w_reachable, ?_⟩
  decide +kernel

end RomeDexClmmState.Proof
