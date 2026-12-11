-- The proofs about the state machine, part thirty: a valid swap is refused only for an array (a missing one, a repeated one, or more than three). The loop of the swap returns or reports a missing array, the engine's checks after
-- the loop pass, the transfers are not refused, and the dispatch accepts the arguments. With the arrays its walk reads, a valid swap returns.
import RomeDexClmmState.ProofSwLoop
import RomeDexClmmState.ProofSolPay
import RomeDexClmmState.ProofExit1

set_option exponentiation.threshold 1000

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem sw_ps_le_vault {s : State} (h : Reachable s) (x : Tok) :
    (PS x s.positions s.pool.sqrtP).n ≤ s.vault x * (PS x s.positions s.pool.sqrtP).d := by
  obtain ⟨outs, hI, hH, hP⟩ := reach_hp h
  have core := solv_core x (hH x) (hP x)
  have h2 : (PS x s.positions s.pool.sqrtP).n * 2 ^ 64 ≤ (s.vault x * (PS x s.positions s.pool.sqrtP).d) * 2 ^ 64 := by
    calc (PS x s.positions s.pool.sqrtP).n * 2 ^ 64
        ≤ (PS x s.positions s.pool.sqrtP).n * 2 ^ 64 + sumN s.positions (Ef s x) * (PS x s.positions s.pool.sqrtP).d := Nat.le_add_right _ _
      _ ≤ s.vault x * (PS x s.positions s.pool.sqrtP).d * 2 ^ 64 := core
  exact Nat.le_of_mul_le_mul_right h2 (Nat.two_pow_pos 64)

theorem sw_vault_le {s : State} (h : Reachable s) (x : Tok) : s.vault x ≤ 2 ^ 64 - 1 := by
  have := reach_tot h x
  unfold Tot at this
  have hU : U64_MAX = 2 ^ 64 - 1 := rfl
  omega


/-- No call changes the fee of the pool. -/
theorem sw_step_fee {s s' : State} (hI : Inv s) {op : Op} {o : Out} (h : step s op = Except.ok (s', o)) :
    s'.pool.fee_pips = s.pool.fee_pips := by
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
    rw [(doInitTickArray_ok h1).1]
  | openPos ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    rw [(doOpen_ok h1).1]
  | increase ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    obtain ⟨p, r, win, hf, hwin, hm, hpool, _⟩ := doModify_ok h
    have hpm : p ∈ s.positions := List.mem_of_find?_eq_some hf
    rw [hpool]
    exact (modifyPosition_ok (hI.posOk p hpm).1 hm).2.1.2.1
  | decrease ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    obtain ⟨p, r, win, hf, hwin, hm, hpool, _⟩ := doModify_ok h
    have hpm : p ∈ s.positions := List.mem_of_find?_eq_some hf
    rw [hpool]
    exact (modifyPosition_ok (hI.posOk p hpm).1 hm).2.1.2.1
  | collect ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨p, hf, hpool, _⟩ := doCollect_ok h
    rw [hpool]
  | close ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨p, hf, hp0, e⟩ := doClose_ok h
    rw [e]
  | setPrice p =>
    simp only [stepOp] at h
    obtain ⟨pool', h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    obtain ⟨_, _, _, t, _, hp⟩ := setPriceE_ok h1
    show pool'.fee_pips = s.pool.fee_pips
    rw [hp]
  | donate ow x a =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    rw [(toVault_frame h1).1]
  | swap ow z a m l arrs =>
    simp only [stepOp] at h
    obtain ⟨r, hr, _, _, _, _, hpool, _⟩ := doSwap_ok h
    rw [hpool]

theorem sw_run_fee {s0 s : State} {ops : List Op} {outs : List Out} (hr : Run s0 ops s outs) (hI : Inv s0) :
    s.pool.fee_pips = s0.pool.fee_pips := by
  induction hr with
  | nil => rfl
  | ok hrun hs ih =>
    rw [sw_step_fee (run_inv hrun hI) hs]
    exact ih
  | err _ _ ih => exact ih

theorem sw_fee_lt {s : State} (h : Reachable s) : s.pool.fee_pips < FEE_DENOM := by
  obtain ⟨w, p, s0, ops, outs, hw, hinit, hrun⟩ := h
  rw [sw_run_fee hrun (inv_init hinit)]
  unfold initPool at hinit
  obtain ⟨_, h1, hr⟩ := bind_ok hinit
  obtain ⟨cur, h2, hr⟩ := bind_ok hr
  have e := pure_ok hr
  subst e
  unfold checkPoolParams at h1
  by_cases c : (!(POOL_TIERS.contains (w.fee_pips, w.spacing))) = true
  · rw [if_pos c] at h1
    exact (throw_ne_ok h1).elim
  · have hc : POOL_TIERS.contains (w.fee_pips, w.spacing) = true := by simpa using c
    unfold POOL_TIERS at hc
    simp at hc
    have hF : FEE_DENOM = 1000000 := rfl
    show w.fee_pips < FEE_DENOM
    omega

theorem sw_budget_any {s : State} (hI : Inv s) {z : Bool} {lim amt : Nat} (hl : LimOk s z lim) (hamt : amt ≤ U128_MAX) {st st1 : SwapSt}
    (hli : LI s z lim amt st) {win : List Int} {nt : Int} {ini : Bool} {tg : Nat}
    (hns : NextSpec s.pool s.ticks win z lim st.tick nt ini) (htg : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg)
    (hrng : if z = true then (max tg lim ≤ st1.sqrtP ∧ st1.sqrtP ≤ st.sqrtP) else (st1.sqrtP ≤ min tg lim ∧ st.sqrtP ≤ st1.sqrtP))
    (h : stComp s.pool st (clampTo z tg lim) = Except.ok st1) (hbi : BI (tokIn z) (tokOut z) s st) : BI (tokIn z) (tokOut z) s st1 := by
  cases z
  · simp only [Bool.false_eq_true, if_false] at hrng
    exact step_budget_up hI hl hamt hli hns htg hrng h hbi
  · simp only [if_true] at hrng
    exact step_budget_z hI hl hamt hli hns htg hrng h hbi

theorem sw_SRpre_keep {pool : Pool} {z : Bool} {arr : M Int} {nt : Int} {ini : Bool} {tg ss : Nat} {st1 st3 : SwapSt} {chk : Bool}
    (h : SRpre pool z arr nt ini tg ss st1 = Except.ok (st3, chk)) :
    st3.sqrtP = st1.sqrtP ∧ st3.totalIn = st1.totalIn ∧ st3.totalOut = st1.totalOut := by
  cases z
  · exact SRpre_keep_false h
  · exact SRpre_keep_true h

theorem sw_loop_term (pool : Pool) (z : Bool) (lim : Nat) (win : List Int) {f : Nat} (hf : 1 ≤ f) (st : SwapSt)
    (h : ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim)) : swapLoop pool z lim win f st = pure st := by
  obtain ⟨g, rfl⟩ : ∃ g, f = g + 1 := ⟨f - 1, by omega⟩
  rw [swapLoop_succ_S]
  unfold swapIterS
  rw [if_pos h]

/-- The loop returns, or the walk reports a missing array. -/
theorem sw_loop_ne {s : State} {z : Bool} {lim amt : Nat} {win : List Int} (hI : Inv s) (hl : LimOk s z lim) (hcap : s.pool.posLiq < 2 ^ 127)
    (hamt : amt < 2 ^ 64) (hfee : s.pool.fee_pips < FEE_DENOM) {V : Nat} (hV : V ≤ 2 ^ 64 - 1)
    (hv : (PS (tokOut z) s.positions s.pool.sqrtP).n ≤ V * (PS (tokOut z) s.positions s.pool.sqrtP).d) :
    ∀ (f : Nat) (st : SwapSt), LI s z lim amt st → BI (tokIn z) (tokOut z) s st → st.crossings < 16 → 18 ≤ st.crossings + f →
      NE (swapLoop s.pool z lim win f st) := by
  have hamt' : amt ≤ U128_MAX := by
    have : amt < 2 ^ 128 := by omega
    unfold U128_MAX
    omega
  intro f
  induction f with
  | zero =>
    intro st _ _ hcr h18
    omega
  | succ f ih =>
    intro st hli hbi hcr h18
    rw [swapLoop_succ_S]
    unfold swapIterS
    by_cases hc : ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim)
    · rw [if_pos hc]
      exact NE_pure _
    · rw [if_neg hc]
      have hc' : 0 < st.remaining ∧ st.sqrtP ≠ lim := Decidable.not_not.mp hc
      have hcont := contLim hli hc'
      refine NE_bind (sw_nt_ne hI.tier hli.tickr.1 hli.tickr.2 z lim) (fun p hp => ?_)
      obtain ⟨nt, ini⟩ := p
      dsimp only
      obtain ⟨tg0, htg0⟩ := sw_sqrtAtTickE_clamp nt
      refine NE_bind (NE_of_ok htg0) (fun tg htg => ?_)
      have hstT : TT (stComp s.pool st (clampTo z tg lim)) := by
        cases z
        · exact sw_stComp_total_up hI hl hamt hfee hV hv hli hbi hcont hp htg
        · exact sw_stComp_total_z hI hl hamt hfee hV hv hli hbi hcont hp htg
      obtain ⟨st1x, hst1x⟩ := hstT
      refine NE_bind (NE_of_ok hst1x) (fun st1 hst1 => ?_)
      obtain ⟨hns, hshape, hamt1, hrng⟩ := prelude_any z hI hl hamt' hli hcont hp htg hst1
      rw [swapRestK_eq]
      unfold bindK
      obtain ⟨r, hr⟩ := sw_SRpre_total hI hl hcap hli hshape hns hrng
      refine NE_bind (NE_of_ok hr) (fun r' hr' => ?_)
      obtain ⟨st3, chk⟩ := r'
      by_cases hchk : chk = true
      · simp only [hchk, if_true]
        exact NE_pure _
      · have hchk' : chk = false := by simpa using hchk
        subst hchk'
        obtain ⟨hli3, hcr3⟩ := tail_expose_any z hI hl hli hcr hcont hshape hamt1 hns htg hrng hr'
        simp only [Bool.false_eq_true, if_false]
        have hbi1 := sw_budget_any hI hl hamt' hli hns htg hrng hst1 hbi
        obtain ⟨k1, k2, k3⟩ := sw_SRpre_keep hr'
        have hbi3 : BI (tokIn z) (tokOut z) s st3 := BI_of_keep k1 k2 k3 hbi1
        have htg' : sqrtAt nt = tg := (nt_facts hI hns htg).2.2
        rcases sw_iter_term hl hamt' hli hshape hns htg' hrng hst1 hr' with hx | hx | hx
        · exact ih st3 hli3 hbi3 (hcr3 rfl) (by omega)
        · rw [sw_loop_term s.pool z lim win (by omega) st3 (fun hh => by omega)]
          exact NE_pure _
        · rw [sw_loop_term s.pool z lim win (by omega) st3 (fun hh => hh.2 hx)]
          exact NE_pure _

/-- The engine returns, or the walk reports a missing array. -/
theorem sw_engine_ne {s : State} (hI : Inv s) (hcap : s.pool.posLiq < 2 ^ 127) {win : List Int} {z : Bool} {amt lim : Nat}
    (hamt : 0 < amt ∧ amt ≤ U64_MAX) (hlim : validLimit s z lim) (hfee : s.pool.fee_pips < FEE_DENOM) {V : Nat} (hV : V ≤ 2 ^ 64 - 1)
    (hv : (PS (tokOut z) s.positions s.pool.sqrtP).n ≤ V * (PS (tokOut z) s.positions s.pool.sqrtP).d) :
    NE (swapEngine s.pool s.ticks win z amt lim) := by
  have hU64 : U64_MAX = 2 ^ 64 - 1 := rfl
  have hamt64 : amt < 2 ^ 64 := by omega
  have hamt' : amt ≤ U128_MAX := by
    unfold U128_MAX
    omega
  have hl : LimOk s z lim := by
    cases z
    · refine ⟨fun h => absurd h (by decide), fun _ => ?_⟩
      simpa [validLimit] using hlim
    · refine ⟨fun _ => ?_, fun h => absurd h (by decide)⟩
      simpa [validLimit] using hlim
  have hvf : (!(if z = true then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < s.pool.sqrtP) else decide (s.pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE))) = false := by
    cases z
    · have := hl.2 rfl
      simp [this]
    · have := hl.1 rfl
      simp [this]
  unfold swapEngine
  rw [if_neg (by omega : ¬ amt = 0)]
  dsimp only
  by_cases hv0 : (!(if z = true then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < s.pool.sqrtP) else decide (s.pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE))) = true
  · rw [hvf] at hv0
    exact absurd hv0 (by decide)
  rw [if_neg hv0]
  refine NE_bind (sw_loop_ne hI hl hcap hamt64 hfee hV hv 40 _ (LI_init hI hl) (BI_init (tokIn z) (tokOut z) s z amt)
    (by show 0 < 16; decide) (by show 18 ≤ 0 + 40; decide)) (fun st hst => ?_)
  have hli := swapLoop_li hI hl hamt' (LI_init hI hl) (by show 0 < 16; decide) hst
  have hbi := swapLoop_bi hI hl hamt' (LI_init hI hl) (BI_init (tokIn z) (tokOut z) s z amt) (by show 0 < 16; decide) hst
  have hb : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
  have dX : 0 < (PS (tokOut z) s.positions st.sqrtP).d := PS_d_pos _ _ hb
  have dZ : 0 < (PS (tokOut z) s.positions s.pool.sqrtP).d := PS_d_pos _ _ hb
  have hbd := sw_bi_bound dX dZ hbi.out hv
  have hamt1 := hli.amt
  rw [if_neg (by omega)]
  exact NE_pure _

theorem sw_toVault_TT {s1 : State} (u : Nat) (x : Tok) {a : Nat} (ht : ∀ y, Tot s1 y ≤ U64_MAX) (hbal : a ≤ balTok (balOf s1.bal u) x) :
    TT (toVault s1 u x a) := by
  have htx := ht x
  unfold Tot at htx
  have hb := ex_balTok_le_sumF s1.bal u x
  unfold toVault
  dsimp only
  rw [if_neg (by omega), if_neg (by omega)]
  exact TT_pure _

theorem sw_vault_lit_tot (s : State) (p : Pool) (t : Int → Tick) (y : Tok) :
    Tot ({ s with pool := p, ticks := t } : State) y = Tot s y := by
  cases y <;> rfl

theorem sw_throw_bind {α β : Type} (e : Err) (f : α → M β) : ((throw e : M α) >>= f) = (throw e : M β) := rfl

theorem sw_leaf {s2 : State} (o : Nat) (z : Bool) {a : Nat} (hall : ∀ y, Tot s2 y ≤ U64_MAX) (ha : a ≤ s2.vault (tokOut z))
    {γ : Type} (k : State → M γ) (hk : ∀ s3, NE (k s3)) :
    NE (if a > 0 then (fromVault s2 o (tokOut z) a >>= k) else (pure s2 >>= k)) := by
  by_cases q : a > 0
  · rw [if_pos q]
    obtain ⟨s3, hs3, _⟩ := ex_xfer_ok o (tokOut z) hall ha
    exact NE_bind (NE_of_ok hs3) (fun s3' _ => hk s3')
  · rw [if_neg q]
    exact NE_bind (NE_pure _) (fun s3 _ => hk s3)

/-- The swap handler returns, or reports a missing array (or a repeated one, or more than three). -/
theorem sw_doSwap_ne {s : State} (h : Reachable s) (hcap : s.pool.posLiq < 2 ^ 127) {o : Nat} {z : Bool} {amt lim : Nat} {arrs : List Int}
    (hamt : 0 < amt ∧ amt ≤ U64_MAX) (hlim : validLimit s z (defaultLimit z lim)) (hex : ∀ a ∈ arrs, a ∈ s.arrays)
    (hfund : amt ≤ balTok (balOf s.bal o) (tokIn z)) :
    NE (doSwap s o z amt 0 lim arrs) := by
  have hI := reachable_inv h
  have hfee : s.pool.fee_pips < FEE_DENOM := sw_fee_lt h
  have hU64 : U64_MAX = 2 ^ 64 - 1 := rfl
  have hamt' : amt ≤ U128_MAX := by
    unfold U128_MAX
    omega
  have hVb := sw_vault_le h (tokOut z)
  have hvv := sw_ps_le_vault h (tokOut z)
  have hc3 : ¬ (arrs.any (fun a => !(s.arrays.contains a))) = true := by
    intro hc
    obtain ⟨a, ha, hp⟩ := List.any_eq_true.mp hc
    have hc2 : s.arrays.contains a = true := contains_iff.mpr (hex a ha)
    have hin := hex a ha
    simp [hc2] at hp
    exact hp hin
  have hT0 : ∀ y, Tot s y ≤ U64_MAX := reach_tot h
  have hne := tok_ne z
  unfold doSwap
  try dsimp only
  by_cases c1 : arrs.length > MAX_SWAP_ARRAYS
  · rw [if_pos c1, sw_throw_bind]
    exact NE_throw_seq
  rw [if_neg c1]
  by_cases c2 : hasDup arrs = true
  · rw [if_pos c2, sw_throw_bind]
    exact NE_throw_seq
  rw [if_neg c2, if_neg hc3]
  refine NE_bind (sw_engine_ne hI hcap hamt hlim hfee hVb hvv) (fun r hr => ?_)
  rw [if_neg (Nat.not_lt_zero _)]
  obtain ⟨stA, hlA, hliA, e1, e2, e3, _⟩ := swapEngine_ok hI hamt' hr
  obtain ⟨stB, hbiB, f1, f3, _⟩ := swapEngine_bi hI hamt' hr
  have hb : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
  have dX : 0 < (PS (tokOut z) s.positions stB.sqrtP).d := PS_d_pos _ _ hb
  have dZ : 0 < (PS (tokOut z) s.positions s.pool.sqrtP).d := PS_d_pos _ _ hb
  have hbd := sw_bi_bound dX dZ hbiB.out hvv
  have hamtA := hliA.amt
  have hpay : r.amountIn + r.fee ≤ amt := by omega
  have hout : r.amountOut ≤ s.vault (tokOut z) := by omega
  rw [if_neg (by omega : ¬ (r.amountIn + r.fee > U64_MAX))]
  by_cases p : r.amountIn + r.fee > 0
  · rw [if_pos p]
    refine NE_bind (NE_of_TT (sw_toVault_TT o (tokIn z) ?ht ?hb)) (fun s2 hs2 => ?main)
    case ht => exact fun y => by rw [sw_vault_lit_tot]; exact hT0 y
    case hb => exact Nat.le_trans hpay hfund
    case main =>
      have ht := toVault_tot hs2
      have hv2 := (toVault_vault hs2).2 (tokOut z) (Ne.symm hne)
      exact sw_leaf o z (fun y => Nat.le_trans (ht y) (by rw [sw_vault_lit_tot]; exact hT0 y))
        (by rw [hv2, vault_lit]; exact hout) _ (fun s3 => NE_pure _)
  · rw [if_neg p]
    refine NE_bind (NE_pure _) (fun s2 hs2 => ?_)
    have e := pure_ok hs2
    subst e
    exact sw_leaf o z (fun y => by rw [sw_vault_lit_tot]; exact hT0 y) (by rw [vault_lit]; exact hout) _ (fun s3 => NE_pure _)

/-- A swap call with arguments of their Rust types is refused only for an array. -/
theorem sw_step_ne {s : State} (h : Reachable s) (hcap : s.pool.posLiq < 2 ^ 127) {o : Nat} {z : Bool} {amt lim : Nat} {arrs : List Int}
    (hamt : 0 < amt ∧ amt ≤ U64_MAX) (hlimT : lim < 2 ^ 128) (hlim : validLimit s z (defaultLimit z lim)) (hex : ∀ a ∈ arrs, a ∈ s.arrays)
    (hfund : amt ≤ balTok (balOf s.bal o) (tokIn z)) :
    NE (step s (Op.swap o z amt 0 lim arrs)) := by
  have hI := reachable_inv h
  have hI1 := reachable_inv1 h
  have hspan : spanOf s.pool.spacing ≤ 11264 := by
    rcases hI.tier with h | h | h <;> simp only [h, spanOf_8, spanOf_64, spanOf_128] <;> omega
  have hargs : argsOk (Op.swap o z amt 0 lim arrs) = true := by
    unfold argsOk
    rw [Bool.and_eq_true, Bool.and_eq_true, Bool.and_eq_true]
    refine ⟨⟨⟨decide_eq_true hamt.2, decide_eq_true (Nat.zero_le _)⟩, decide_eq_true hlimT⟩, ?_⟩
    rw [List.all_eq_true]
    intro a ha
    obtain ⟨_, ha1, ha2⟩ := hI1.1 a (hex a ha)
    have hm1 : MIN_TICK = -443636 := rfl
    have hm2 : MAX_TICK = 443636 := rfl
    have hI32a : I32_MIN = -2147483648 := rfl
    have hI32b : I32_MAX = 2147483647 := rfl
    exact decide_eq_true ⟨by omega, by omega⟩
  have hdis : dispatchCheck (Op.swap o z amt 0 lim arrs) = Except.ok () := by
    unfold dispatchCheck
    rw [if_neg (by rw [hargs]; decide)]
    try rfl
  unfold step
  rw [hdis]
  show NE (doSwap s o z amt 0 lim arrs)
  exact sw_doSwap_ne h hcap hamt hlim hex hfund

end RomeDexClmmState.Proof
