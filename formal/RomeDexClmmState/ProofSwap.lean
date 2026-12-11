-- The proofs about the state machine, part nine: the swap handler, and that a swap keeps the invariant.
import RomeDexClmmState.ProofLoop

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem vault_with (s : State) (x y : Tok) (v : Nat) : (s.withVault x v).vault y = if y = x then v else s.vault y := by
  cases x <;> cases y <;> simp [State.withVault, State.vault]

theorem toVault_vault {s s' : State} {u : Nat} {x : Tok} {amt : Nat} (h : toVault s u x amt = Except.ok s') :
    s'.vault x = s.vault x + amt ∧ ∀ y, y ≠ x → s'.vault y = s.vault y := by
  unfold toVault at h
  try dsimp only at h
  repeat' (first | (exact (throw_ne_ok h).elim) | (split at h))
  all_goals
    have e := pure_ok h
    subst e
    refine ⟨?_, fun y hy => ?_⟩
    · show (s.withVault x (s.vault x + amt)).vault x = _
      rw [vault_with]; simp
    · show (s.withVault x (s.vault x + amt)).vault y = _
      rw [vault_with]; simp [hy]

theorem fromVault_vault {s s' : State} {u : Nat} {x : Tok} {amt : Nat} (h : fromVault s u x amt = Except.ok s') :
    s'.vault x + amt = s.vault x ∧ ∀ y, y ≠ x → s'.vault y = s.vault y := by
  unfold fromVault at h
  try dsimp only at h
  repeat' (first | (exact (throw_ne_ok h).elim) | (split at h))
  all_goals
    have e := pure_ok h
    subst e
    refine ⟨?_, fun y hy => ?_⟩
    · show (s.withVault x (s.vault x - amt)).vault x + amt = _
      rw [vault_with]; simp; omega
    · show (s.withVault x (s.vault x - amt)).vault y = _
      rw [vault_with]; simp [hy]

theorem tok_ne (z : Bool) : tokIn z ≠ tokOut z := by cases z <;> decide

theorem vault_lit (s : State) (p : Pool) (t : Int → Tick) (x : Tok) :
    ({ s with pool := p, ticks := t } : State).vault x = s.vault x := by cases x <;> rfl

theorem doSwap_ok {s s' : State} {o : Nat} {z : Bool} {amt mo la : Nat} {arrs : List Int} {out : Out}
    (h : doSwap s o z amt mo la arrs = Except.ok (s', out)) :
    ∃ r : SwapRes, swapEngine s.pool s.ticks arrs z amt (defaultLimit z la) = Except.ok r ∧ arrs.length ≤ 3 ∧ hasDup arrs = false ∧
      (∀ a ∈ arrs, a ∈ s.arrays) ∧ mo ≤ r.amountOut ∧
      s'.pool = { s.pool with sqrtP := r.sqrtP, cur := r.cur, liq := r.liq, fg0 := if z then r.fgIn else s.pool.fg0, fg1 := if z then s.pool.fg1 else r.fgIn } ∧
      s'.ticks = r.ticks ∧ s'.positions = s.positions ∧ s'.arrays = s.arrays ∧
      out = Out.swap z r.amountIn r.fee r.amountOut r.steps r.crossed ∧
      s'.vault (tokIn z) = s.vault (tokIn z) + (r.amountIn + r.fee) ∧ s'.vault (tokOut z) + r.amountOut = s.vault (tokOut z) := by
  unfold doSwap at h
  try dsimp only at h
  have hne := tok_ne z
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
  have hM : MAX_SWAP_ARRAYS = 3 := rfl
  have hl3 : arrs.length ≤ 3 := by omega
  have hd : hasDup arrs = false := by simpa using c2
  have hall : ∀ a ∈ arrs, a ∈ s.arrays := by
    intro a ha
    have : ¬ (arrs.any (fun a => !(s.arrays.contains a)) = true) := c3
    simp at this
    exact this a ha
  have hl1 : ∀ x, ({ s with pool := { s.pool with sqrtP := r.sqrtP, cur := r.cur, liq := r.liq, fg0 := if z then r.fgIn else s.pool.fg0, fg1 := if z then s.pool.fg1 else r.fgIn }, ticks := r.ticks } : State).vault x = s.vault x :=
    fun x => vault_lit s _ _ x
  by_cases p : r.amountIn + r.fee > 0
  · rw [if_pos p] at h
    obtain ⟨s2, h2, h⟩ := bind_ok h
    obtain ⟨va, vb⟩ := toVault_vault h2
    have f2 := toVault_frame h2
    by_cases q : r.amountOut > 0
    · rw [if_pos q] at h
      obtain ⟨s3, h3, h⟩ := bind_ok h
      obtain ⟨wa, wb⟩ := fromVault_vault h3
      have f3 := fromVault_frame h3
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      have f := f2.trans f3
      have vb' := vb (tokOut z) (Ne.symm hne)
      have wb' := wb (tokIn z) hne
      simp only [vault_lit] at va vb'
      exact ⟨r, h1, hl3, hd, hall, by omega, f.1, f.2.1, f.2.2.1, f.2.2.2, e2.symm, by omega, by omega⟩
    · rw [if_neg q] at h
      obtain ⟨s3, h3, h⟩ := bind_ok h
      have e3 := pure_ok h3
      subst e3
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      have vb' := vb (tokOut z) (Ne.symm hne)
      simp only [vault_lit] at va vb'
      exact ⟨r, h1, hl3, hd, hall, by omega, f2.1, f2.2.1, (f2.2.2).1, (f2.2.2).2, e2.symm, by omega, by omega⟩
  · rw [if_neg p] at h
    obtain ⟨s2, h2, h⟩ := bind_ok h
    have e2' := pure_ok h2
    subst e2'
    by_cases q : r.amountOut > 0
    · rw [if_pos q] at h
      obtain ⟨s3, h3, h⟩ := bind_ok h
      obtain ⟨wa, wb⟩ := fromVault_vault h3
      have f3 := fromVault_frame h3
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      have wb' := wb (tokIn z) hne
      simp only [vault_lit] at wa wb'
      exact ⟨r, h1, hl3, hd, hall, by omega, f3.1, f3.2.1, (f3.2.2).1, (f3.2.2).2, e2.symm, by omega, by omega⟩
    · rw [if_neg q] at h
      obtain ⟨s3, h3, h⟩ := bind_ok h
      have e3 := pure_ok h3
      subst e3
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, e2⟩ := e
      subst e1
      exact ⟨r, h1, hl3, hd, hall, by omega, rfl, rfl, rfl, rfl, e2.symm, by simp only [vault_lit]; omega, by simp only [vault_lit]; omega⟩


theorem Lsum_le_min {pool : Pool} {ticks : Int → Tick} {ps : List Position} {arrays : List Int} (h : InvP pool ticks ps arrays) {x : Int}
    (hx : x ≤ MIN_TICK) : Lsum ps x = 0 := by
  unfold Lsum
  have : sumN ps (fun r => if r.lo ≤ x ∧ x < r.hi then r.liq else 0) = sumN ps (fun _ => 0) := by
    apply sumN_congr
    intro q hq
    obtain ⟨p1, p2, _⟩ := h.posOk q hq
    show (if q.lo ≤ x ∧ x < q.hi then q.liq else 0) = 0
    split <;> omega
  rw [this]
  exact sumN_zero_fn ps

theorem inv_swap_core {s s' : State} (hI : Inv s) {z : Bool} {lim amt : Nat} {st : SwapSt} (hli : LI s z lim amt st)
    {p1 : Nat} {c1 : Int} {l1 : Nat} {a b : Nat} (hp1 : p1 = st.sqrtP) (hc1 : c1 = max MIN_TICK (min MAX_TICK st.tick)) (hl1 : l1 = st.liq)
    (hpool : s'.pool = { s.pool with sqrtP := p1, cur := c1, liq := l1, fg0 := a, fg1 := b })
    (ht : ∀ t, (s'.ticks t).gross = (s.ticks t).gross ∧ (s'.ticks t).net = (s.ticks t).net)
    (hq : s'.positions = s.positions) (ha : s'.arrays = s.arrays) : Inv s' := by
  obtain ⟨lt, lband, ltickr, lcoh, lliq, ldirz, ldiru, lamt, lcmem, lcord, lclim, lcnt⟩ := hli
  obtain ⟨c1', c2', c3', c4', c5', c6'⟩ := hI.price
  unfold Inv
  rw [hq, ha]
  have hspa : s'.pool.spacing = s.pool.spacing := by rw [hpool]
  have hbm : ∀ x, arrayInitialized s'.pool x = arrayInitialized s.pool x := by intro x; rw [hpool]; rfl
  have hcur : s'.pool.cur = c1 := by rw [hpool]
  have hsq : s'.pool.sqrtP = p1 := by rw [hpool]
  have hli' : s'.pool.liq = l1 := by rw [hpool]
  have hpl : s'.pool.posLiq = s.pool.posLiq := by rw [hpool]
  refine
    { tier := by rw [hspa]; exact hI.tier
      nodup := hI.nodup
      posOk := fun q hq' => by rw [hspa]; exact hI.posOk q hq'
      gross := fun t => by rw [(ht t).1]; exact hI.gross t
      net := fun t => by rw [(ht t).2]; exact hI.net t
      bitmap := fun x => by
        rw [hbm x, hspa, hI.bitmap x]
        constructor
        · rintro ⟨t, h1, h2⟩; exact ⟨t, h1, by rw [(ht t).1]; exact h2⟩
        · rintro ⟨t, h1, h2⟩; exact ⟨t, h1, by rw [(ht t).1] at h2; exact h2⟩
      liq := ?_
      posLiq := by rw [hpl]; exact hI.posLiq
      price := ?_
      arrs := by rw [hspa]; exact hI.arrs }
  · rw [hli', hcur, hl1]
    by_cases hh : MIN_TICK ≤ st.tick
    · have : c1 = st.tick := by rw [hc1]; have := ltickr.2; omega
      rw [this, lliq.1]
      exact ⟨rfl, by rw [← lliq.1]; exact lliq.2⟩
    · have hc : c1 = MIN_TICK := by rw [hc1]; have := ltickr.1; have := ltickr.2; omega
      have heq : st.tick = MIN_TICK - 1 := by have := ltickr.1; omega
      have z1 : Lsum s.positions st.tick = 0 := Lsum_le_min hI (by omega)
      have z2 : Lsum s.positions c1 = 0 := Lsum_le_min hI (by omega)
      show st.liq = Lsum s.positions c1 ∧ st.liq ≤ U128_MAX
      rw [z2, ← z1, ← lliq.1]
      exact ⟨rfl, lliq.2⟩
  · rw [hcur, hsq, hp1]
    by_cases hh : MIN_TICK ≤ st.tick
    · have : c1 = st.tick := by rw [hc1]; have := ltickr.2; omega
      rw [this]
      exact ⟨hh, ltickr.2, lband.1, lband.2, lcoh.1, lcoh.2⟩
    · have hc : c1 = MIN_TICK := by rw [hc1]; have := ltickr.1; have := ltickr.2; omega
      have heq : st.tick = MIN_TICK - 1 := by have := ltickr.1; omega
      rw [hc]
      refine ⟨Int.le_refl _, by omega, lband.1, lband.2, ?_, fun hlt => ?_⟩
      · rw [sqrtAt_min]; exact lband.1
      · have h1 := lcoh.2 (by omega)
        rw [heq, show MIN_TICK - 1 + 1 = MIN_TICK by omega, sqrtAt_min] at h1
        have h2 := sqrtAt_strict (Int.le_refl MIN_TICK) (by omega : MIN_TICK + 1 ≤ MAX_TICK) (by omega : MIN_TICK < MIN_TICK + 1)
        rw [sqrtAt_min] at h2
        omega


theorem dispatch_swap {o : Nat} {z : Bool} {a m l : Nat} {arrs : List Int} {u : Unit}
    (h : dispatchCheck (Op.swap o z a m l arrs) = Except.ok u) : a ≤ U64_MAX := by
  unfold dispatchCheck at h
  by_cases c : (!argsOk (Op.swap o z a m l arrs)) = true
  · rw [if_pos c] at h; exact (throw_bind h).elim
  have hc : argsOk (Op.swap o z a m l arrs) = true := by simpa using c
  unfold argsOk at hc
  simp only [Bool.and_eq_true] at hc
  have := hc.1.1.1
  unfold fitsU64 at this
  simpa using this

theorem step_inv {s s' : State} (hI : Inv s) {op : Op} {o : Out} (h : step s op = Except.ok (s', o)) : Inv s' := by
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
    exact inv_initTickArray hI h1
  | openPos ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    exact inv_open hI h1
  | increase ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    exact inv_modify hI h
  | decrease ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    exact inv_modify hI h
  | collect ow lo hi =>
    simp only [stepOp] at h
    exact inv_collect hI h
  | close ow lo hi =>
    simp only [stepOp] at h
    exact inv_close hI h
  | setPrice p =>
    simp only [stepOp] at h
    obtain ⟨pool', h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    exact inv_setPrice hI (s' := { s with pool := pool' }) h1 rfl rfl rfl
  | donate ow x a =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    exact Inv.congr (toVault_frame h1).1 (toVault_frame h1).2.1 (toVault_frame h1).2.2.1 (toVault_frame h1).2.2.2 hI
  | swap ow z a m l arrs =>
    simp only [stepOp] at h
    have hamt : a ≤ U128_MAX := by
      have := dispatch_swap hd
      have h2 : U64_MAX ≤ U128_MAX := by decide
      omega
    obtain ⟨r, hr, _, _, _, _, hpool, hticks, hpos, harr, _, _, _⟩ := doSwap_ok h
    obtain ⟨st, hl, hli, e1, e2, e3, e4, e5, e6, e7, e8, e9, e10⟩ := swapEngine_ok hI hamt hr
    refine inv_swap_core hI hli (p1 := r.sqrtP) (c1 := r.cur) (l1 := r.liq) e4 e5 e6 hpool ?_ hpos harr
    intro t
    rw [hticks, e7]
    exact hli.ticks t

theorem run_inv {s s' : State} {ops : List Op} {outs : List Out} (hr : Run s ops s' outs) (hI : Inv s) : Inv s' := by
  induction hr with
  | nil => exact hI
  | ok _ hs ih => exact step_inv ih hs
  | err _ _ ih => exact ih

theorem reachable_inv {s : State} (h : Reachable s) : Inv s := by
  obtain ⟨w, p, s0, ops, outs, _, hinit, hrun⟩ := h
  exact run_inv hrun (inv_init hinit)

end RomeDexClmmState.Proof
