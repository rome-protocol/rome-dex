-- The proofs about the state machine, part twenty-eight: a step of the swap loop is never refused for an overflow. The exact amount a step pays out is at most the principal the positions hold in that token at the
-- price the loop is at, which is at most what the vault held when the swap began (less what the swap paid out so far), which a `u64` bounds; with that, `compute_swap_step` returns, and so do the additions after it.
import RomeDexClmmState.ProofSolLoop
import RomeDexClmmState.ProofSwStepZ
import RomeDexClmmState.ProofSwTotal
import RomeDexClmmState.ProofSwNext

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- A computation that returns (is not refused). -/
def TT {α : Type} (m : M α) : Prop := ∃ a, m = Except.ok a

theorem TT_pure {α : Type} (a : α) : TT (pure a : M α) := ⟨a, rfl⟩

theorem TT_bind {α β : Type} {m : M α} {f : α → M β} (hm : TT m) (hf : ∀ a, m = Except.ok a → TT (f a)) : TT (m >>= f) := by
  obtain ⟨a, ha⟩ := hm
  obtain ⟨b, hb⟩ := hf a ha
  refine ⟨b, ?_⟩
  rw [ha]
  exact hb

theorem TT_ite {α : Type} {c : Prop} [Decidable c] {a b : M α} (ha : TT a) (hb : TT b) : TT (if c then a else b) := by
  by_cases hc : c
  · rw [if_pos hc]; exact ha
  · rw [if_neg hc]; exact hb

theorem TT_orErr {α : Type} {e : Err} {o : Option α} {a : α} (h : o = some a) : TT (orErr e o) := ⟨a, by rw [h]; rfl⟩

theorem NE_of_TT {α : Type} {m : M α} (h : TT m) : NE m := by
  obtain ⟨a, ha⟩ := h
  exact NE_of_ok ha

theorem sw_bi_bound {X Z : Fr} {t V : Nat} (hX : 0 < X.d) (hZ : 0 < Z.d) (hbi : FrNLe X t Z) (hv : Z.n ≤ V * Z.d) :
    X.n ≤ V * X.d ∧ t ≤ V := by
  unfold FrNLe at hbi
  have h1 : (X.n + t * X.d) * Z.d ≤ (V * X.d) * Z.d := by
    calc (X.n + t * X.d) * Z.d ≤ Z.n * X.d := hbi
      _ ≤ (V * Z.d) * X.d := Nat.mul_le_mul_right _ hv
      _ = (V * X.d) * Z.d := by grind
  have h2 : X.n + t * X.d ≤ V * X.d := Nat.le_of_mul_le_mul_right h1 hZ
  refine ⟨by omega, ?_⟩
  have h3 : t * X.d ≤ V * X.d := by omega
  exact Nat.le_of_mul_le_mul_right h3 hX

/-! What the walk and the price say about the target, before the step. -/

theorem sw_pre_z {s : State} {lim amt : Nat} {win : List Int} (hI : Inv s) (hl : LimOk s true lim)
    {st : SwapSt} (hli : LI s true lim amt st) (hcont : lim < st.sqrtP)
    {nt : Int} {ini : Bool} (h1 : nextTarget s.pool st.ticks win st.tick true lim = Except.ok (nt, ini))
    {tg : Nat} (h2 : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg) :
    NextSpec s.pool s.ticks win true lim st.tick nt ini ∧ MIN_TICK ≤ nt ∧ nt ≤ MAX_TICK ∧ sqrtAt nt = tg ∧ MIN_SQRT_PRICE ≤ tg ∧ tg ≤ st.sqrtP := by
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
  have h5 : sqrtAt nt = tg := by
    rw [show max MIN_TICK (min MAX_TICK nt) = nt by have := hli.tickr.2; omega] at htgE
    exact htgE
  have htgc : tg ≤ st.sqrtP := by
    have h3 := sqrtAt_mono hnt_ge hli.tickr.2 hnt_le
    have h4 := hli.coh.1
    omega
  exact ⟨hNT', hnt_ge, by have := hli.tickr.2; omega, h5, htgband.1, htgc⟩

theorem sw_pre_up {s : State} {lim amt : Nat} {win : List Int} (hI : Inv s) (hl : LimOk s false lim)
    {st : SwapSt} (hli : LI s false lim amt st) (hcont : st.sqrtP < lim)
    {nt : Int} {ini : Bool} (h1 : nextTarget s.pool st.ticks win st.tick false lim = Except.ok (nt, ini))
    {tg : Nat} (h2 : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg) :
    NextSpec s.pool s.ticks win false lim st.tick nt ini ∧ MIN_TICK ≤ nt ∧ nt ≤ MAX_TICK ∧ sqrtAt nt = tg ∧ tg ≤ MAX_SQRT_PRICE ∧ st.sqrtP ≤ tg := by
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
  have h5 : sqrtAt nt = tg := by
    rw [show max MIN_TICK (min MAX_TICK nt) = nt by have := hli.tickr.1; omega] at htgE
    exact htgE
  have htgc : st.sqrtP ≤ tg := by
    have h3 := sqrtAt_mono (by omega : MIN_TICK ≤ st.tick + 1) hnt_le (by omega : st.tick + 1 ≤ nt)
    have h4 := hli.coh.2 hτ
    omega
  exact ⟨hNT', by have := hli.tickr.1; omega, hnt_le, h5, htgband.2, htgc⟩

/-! The budget: the principal at the current price covers the exact output of the step. -/

theorem sw_bud_z {s : State} (hI : Inv s) {lim amt : Nat} {st : SwapSt} (hli : LI s true lim amt st) (hbi : BI Tok.t0 Tok.t1 s st) {V : Nat}
    (hv : (PS Tok.t1 s.positions s.pool.sqrtP).n ≤ V * (PS Tok.t1 s.positions s.pool.sqrtP).d)
    {win : List Int} {nt : Int} {ini : Bool} {tg : Nat}
    (hns : NextSpec s.pool s.ticks win true lim st.tick nt ini) (hnt : MIN_TICK ≤ nt ∧ nt ≤ MAX_TICK) (htg : sqrtAt nt = tg)
    (hc : max tg lim ≤ st.sqrtP) :
    st.liq * (st.sqrtP - max tg lim) ≤ V * 2 ^ 64 ∧ st.totalOut ≤ V := by
  have hb : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
  have hcls := cls_z hI hli hns hnt htg (n := max tg lim) ⟨Nat.le_refl _, hc⟩
  have I1 := PS1_interval (tick := st.tick) hc s.positions hb hcls
  rw [← hli.liq.1] at I1
  have dX : 0 < (PS Tok.t1 s.positions st.sqrtP).d := PS_d_pos Tok.t1 _ hb
  have dZ : 0 < (PS Tok.t1 s.positions s.pool.sqrtP).d := PS_d_pos Tok.t1 _ hb
  have dP : 0 < (PS Tok.t1 s.positions (max tg lim)).d := PS_d_pos Tok.t1 _ hb
  obtain ⟨hB1, hB2⟩ := sw_bi_bound dX dZ hbi.out hv
  have h2 := I1.2
  unfold frLe Fr.add at h2
  dsimp only at h2
  have h3 : (st.liq * (st.sqrtP - max tg lim)) * (PS Tok.t1 s.positions (max tg lim)).d * (PS Tok.t1 s.positions st.sqrtP).d ≤
      ((PS Tok.t1 s.positions st.sqrtP).n * 2 ^ 64) * (PS Tok.t1 s.positions (max tg lim)).d := by
    calc (st.liq * (st.sqrtP - max tg lim)) * (PS Tok.t1 s.positions (max tg lim)).d * (PS Tok.t1 s.positions st.sqrtP).d
        ≤ ((PS Tok.t1 s.positions (max tg lim)).n * 2 ^ 64 + (st.liq * (st.sqrtP - max tg lim)) * (PS Tok.t1 s.positions (max tg lim)).d) *
            (PS Tok.t1 s.positions st.sqrtP).d := Nat.mul_le_mul_right _ (Nat.le_add_left _ _)
      _ ≤ (PS Tok.t1 s.positions st.sqrtP).n * ((PS Tok.t1 s.positions (max tg lim)).d * 2 ^ 64) := h2
      _ = ((PS Tok.t1 s.positions st.sqrtP).n * 2 ^ 64) * (PS Tok.t1 s.positions (max tg lim)).d := by grind
  have h4 : (st.liq * (st.sqrtP - max tg lim)) * (PS Tok.t1 s.positions st.sqrtP).d ≤ (PS Tok.t1 s.positions st.sqrtP).n * 2 ^ 64 := by
    have h3' : ((st.liq * (st.sqrtP - max tg lim)) * (PS Tok.t1 s.positions st.sqrtP).d) * (PS Tok.t1 s.positions (max tg lim)).d ≤
        ((PS Tok.t1 s.positions st.sqrtP).n * 2 ^ 64) * (PS Tok.t1 s.positions (max tg lim)).d := by
      calc ((st.liq * (st.sqrtP - max tg lim)) * (PS Tok.t1 s.positions st.sqrtP).d) * (PS Tok.t1 s.positions (max tg lim)).d
          = (st.liq * (st.sqrtP - max tg lim)) * (PS Tok.t1 s.positions (max tg lim)).d * (PS Tok.t1 s.positions st.sqrtP).d := by grind
        _ ≤ _ := h3
    exact Nat.le_of_mul_le_mul_right h3' dP
  refine ⟨?_, hB2⟩
  have h5 : (st.liq * (st.sqrtP - max tg lim)) * (PS Tok.t1 s.positions st.sqrtP).d ≤ (V * 2 ^ 64) * (PS Tok.t1 s.positions st.sqrtP).d := by
    calc (st.liq * (st.sqrtP - max tg lim)) * (PS Tok.t1 s.positions st.sqrtP).d ≤ (PS Tok.t1 s.positions st.sqrtP).n * 2 ^ 64 := h4
      _ ≤ (V * (PS Tok.t1 s.positions st.sqrtP).d) * 2 ^ 64 := Nat.mul_le_mul_right _ hB1
      _ = (V * 2 ^ 64) * (PS Tok.t1 s.positions st.sqrtP).d := by grind
  exact Nat.le_of_mul_le_mul_right h5 dX

theorem sw_bud_up {s : State} (hI : Inv s) {lim amt : Nat} {st : SwapSt} (hli : LI s false lim amt st) (hbi : BI Tok.t1 Tok.t0 s st) {V : Nat}
    (hv : (PS Tok.t0 s.positions s.pool.sqrtP).n ≤ V * (PS Tok.t0 s.positions s.pool.sqrtP).d)
    {win : List Int} {nt : Int} {ini : Bool} {tg : Nat}
    (hns : NextSpec s.pool s.ticks win false lim st.tick nt ini) (hnt : MIN_TICK ≤ nt ∧ nt ≤ MAX_TICK) (htg : sqrtAt nt = tg)
    (hc : st.sqrtP ≤ min tg lim) :
    st.liq * 2 ^ 64 * (min tg lim - st.sqrtP) ≤ V * (st.sqrtP * min tg lim) ∧ st.totalOut ≤ V := by
  have hb : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
  have hcls := cls_up hI hli hns hnt htg (n := min tg lim) ⟨Nat.le_refl _, hc⟩
  have hmin := min_sqrt_pos
  have ha : 0 < st.sqrtP := by have := hli.band.1; omega
  have I0 := PS0_interval (tick := st.tick) ha hc s.positions hb hcls
  rw [← hli.liq.1] at I0
  have dX : 0 < (PS Tok.t0 s.positions st.sqrtP).d := PS_d_pos Tok.t0 _ hb
  have dZ : 0 < (PS Tok.t0 s.positions s.pool.sqrtP).d := PS_d_pos Tok.t0 _ hb
  have dP : 0 < (PS Tok.t0 s.positions (min tg lim)).d := PS_d_pos Tok.t0 _ hb
  obtain ⟨hB1, hB2⟩ := sw_bi_bound dX dZ hbi.out hv
  have h2 := I0.2
  unfold frLe Fr.add at h2
  dsimp only at h2
  have h3 : (st.liq * 2 ^ 64 * (min tg lim - st.sqrtP)) * (PS Tok.t0 s.positions (min tg lim)).d * (PS Tok.t0 s.positions st.sqrtP).d ≤
      ((PS Tok.t0 s.positions st.sqrtP).n * (st.sqrtP * min tg lim)) * (PS Tok.t0 s.positions (min tg lim)).d := by
    calc (st.liq * 2 ^ 64 * (min tg lim - st.sqrtP)) * (PS Tok.t0 s.positions (min tg lim)).d * (PS Tok.t0 s.positions st.sqrtP).d
        ≤ ((PS Tok.t0 s.positions (min tg lim)).n * (st.sqrtP * min tg lim) + (st.liq * 2 ^ 64 * (min tg lim - st.sqrtP)) * (PS Tok.t0 s.positions (min tg lim)).d) *
            (PS Tok.t0 s.positions st.sqrtP).d := Nat.mul_le_mul_right _ (Nat.le_add_left _ _)
      _ ≤ (PS Tok.t0 s.positions st.sqrtP).n * ((PS Tok.t0 s.positions (min tg lim)).d * (st.sqrtP * min tg lim)) := h2
      _ = ((PS Tok.t0 s.positions st.sqrtP).n * (st.sqrtP * min tg lim)) * (PS Tok.t0 s.positions (min tg lim)).d := by grind
  have h4 : (st.liq * 2 ^ 64 * (min tg lim - st.sqrtP)) * (PS Tok.t0 s.positions st.sqrtP).d ≤
      (PS Tok.t0 s.positions st.sqrtP).n * (st.sqrtP * min tg lim) := by
    have h3' : ((st.liq * 2 ^ 64 * (min tg lim - st.sqrtP)) * (PS Tok.t0 s.positions st.sqrtP).d) * (PS Tok.t0 s.positions (min tg lim)).d ≤
        ((PS Tok.t0 s.positions st.sqrtP).n * (st.sqrtP * min tg lim)) * (PS Tok.t0 s.positions (min tg lim)).d := by
      calc ((st.liq * 2 ^ 64 * (min tg lim - st.sqrtP)) * (PS Tok.t0 s.positions st.sqrtP).d) * (PS Tok.t0 s.positions (min tg lim)).d
          = (st.liq * 2 ^ 64 * (min tg lim - st.sqrtP)) * (PS Tok.t0 s.positions (min tg lim)).d * (PS Tok.t0 s.positions st.sqrtP).d := by grind
        _ ≤ _ := h3
    exact Nat.le_of_mul_le_mul_right h3' dP
  refine ⟨?_, hB2⟩
  have h5 : (st.liq * 2 ^ 64 * (min tg lim - st.sqrtP)) * (PS Tok.t0 s.positions st.sqrtP).d ≤
      (V * (st.sqrtP * min tg lim)) * (PS Tok.t0 s.positions st.sqrtP).d := by
    calc (st.liq * 2 ^ 64 * (min tg lim - st.sqrtP)) * (PS Tok.t0 s.positions st.sqrtP).d
        ≤ (PS Tok.t0 s.positions st.sqrtP).n * (st.sqrtP * min tg lim) := h4
      _ ≤ (V * (PS Tok.t0 s.positions st.sqrtP).d) * (st.sqrtP * min tg lim) := Nat.mul_le_mul_right _ hB1
      _ = (V * (st.sqrtP * min tg lim)) * (PS Tok.t0 s.positions st.sqrtP).d := by grind
  exact Nat.le_of_mul_le_mul_right h5 dX

/-! The additions after a step that returned. -/

theorem sw_ca_val {a b x : Nat} (h : checked_add a b = some x) : x = a + b := (RomeDexClmm.Proof.ca_eq h).1

theorem sw_stComp_post {pool : Pool} {st : SwapSt} {cl : Nat} {stp : SwapStep} (hl0 : st.liq ≠ 0)
    (hstp : compute_swap_step st.sqrtP cl st.liq st.remaining pool.fee_pips = some stp)
    (hfund : stp.amount_in + stp.fee_amount ≤ st.remaining) (hrem : st.remaining < 2 ^ 64)
    (htin : st.totalIn + stp.amount_in < 2 ^ 64) (htfee : st.totalFee + stp.fee_amount < 2 ^ 64)
    (htout : st.totalOut + stp.amount_out ≤ U128_MAX) : TT (stComp pool st cl) := by
  have hU : U128_MAX = 2 ^ 128 - 1 := rfl
  unfold stComp
  rw [if_neg hl0]
  refine TT_bind (TT_orErr hstp) (fun stp' h1 => ?_)
  have e1 : stp' = stp := by
    have := orErr_ok h1
    rw [hstp] at this
    exact (Option.some.inj this).symm
  rw [e1]
  refine TT_bind (TT_orErr (RomeDexClmm.Proof.ca_some (a := stp.amount_in) (b := stp.fee_amount) (by omega))) (fun used h2 => ?_)
  have e2 : used = stp.amount_in + stp.fee_amount := sw_ca_val (orErr_ok h2)
  rw [e2]
  refine TT_bind (TT_orErr (RomeDexClmm.Proof.cs_some hfund)) (fun rem h3 => ?_)
  refine TT_bind (TT_orErr (RomeDexClmm.Proof.ca_some (a := st.totalIn) (b := stp.amount_in) (by omega))) (fun tin h4 => ?_)
  refine TT_bind (TT_orErr (RomeDexClmm.Proof.ca_some (a := st.totalOut) (b := stp.amount_out) htout)) (fun tout h5 => ?_)
  refine TT_bind (TT_orErr (RomeDexClmm.Proof.ca_some (a := st.totalFee) (b := stp.fee_amount) (by omega))) (fun tfee h6 => ?_)
  by_cases hf : stp.fee_amount > 0
  · rw [if_pos hf]
    have hfU : stp.fee_amount ≤ U128_MAX := by omega
    have hq : stp.fee_amount * 2 ^ 64 / st.liq ≤ U128_MAX := by
      refine Nat.le_trans (Nat.div_le_self _ _) (Nat.le_trans (Nat.mul_le_mul_right _ (show stp.fee_amount ≤ 2 ^ 64 - 1 by omega)) ?_)
      decide
    have hdg : fee_growth_delta stp.fee_amount st.liq = some (stp.fee_amount * 2 ^ 64 / st.liq) := by
      rw [RomeDexClmm.Proof.fee_growth_delta_eq hfU, if_neg hl0, if_pos hq]
    exact TT_bind (TT_orErr hdg) (fun dg _ => TT_pure _)
  · rw [if_neg hf]
    exact TT_pure _

/-- A step toward a lower price returns. -/
theorem sw_stComp_total_z {s : State} (hI : Inv s) {lim amt : Nat} (hl : LimOk s true lim) (hamt : amt < 2 ^ 64)
    (hfee : s.pool.fee_pips < FEE_DENOM) {V : Nat} (hV : V ≤ 2 ^ 64 - 1)
    (hv : (PS Tok.t1 s.positions s.pool.sqrtP).n ≤ V * (PS Tok.t1 s.positions s.pool.sqrtP).d)
    {st : SwapSt} (hli : LI s true lim amt st) (hbi : BI Tok.t0 Tok.t1 s st) (hcont : lim < st.sqrtP) {win : List Int}
    {nt : Int} {ini : Bool} (h1 : nextTarget s.pool st.ticks win st.tick true lim = Except.ok (nt, ini)) {tg : Nat}
    (h2 : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg) :
    TT (stComp s.pool st (max tg lim)) := by
  have hU : U128_MAX = 2 ^ 128 - 1 := rfl
  obtain ⟨hns, hnt1, hnt2, htg', hgmin, htgc⟩ := sw_pre_z hI hl hli hcont h1 h2
  have hbp : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
  have hto := (sw_bi_bound (PS_d_pos _ _ hbp) (PS_d_pos _ _ hbp) hbi.out hv).2
  by_cases hl0 : st.liq = 0
  · unfold stComp
    rw [if_pos hl0]
    exact TT_pure _
  · have hlimMin := (hl.1 rfl).1
    have hdirz := hli.dirz rfl
    have hc : max tg lim ≤ st.sqrtP := by omega
    obtain ⟨hbud, _⟩ := sw_bud_z hI hli hbi hv hns ⟨hnt1, hnt2⟩ htg' hc
    have hband := hli.band
    have hamtle : st.remaining ≤ amt := by have := hli.amt; omega
    have hstu : st.sqrtP ≤ U128_MAX := by have := sqrt_u128; omega
    have hbU : st.liq * (st.sqrtP - max tg lim) ≤ (2 ^ 64 - 1) * 2 ^ 64 := Nat.le_trans hbud (Nat.mul_le_mul_right _ hV)
    obtain ⟨stp, hstp, haout⟩ := sw_step_z (c := st.sqrtP) (t := max tg lim) (l := st.liq) (r := st.remaining) (f := s.pool.fee_pips)
      hstu (by omega) hc hli.liq.2 hl0 (by omega) hfee hbU
    have hu1 : max tg lim ≤ U128_MAX := by have := sqrt_u128; omega
    have hfund := RomeDexClmm.Proof.swap_step_funds_input hstu hu1 hli.liq.2 (by omega) hstp
    have hamt1 := hli.amt
    exact sw_stComp_post hl0 hstp hfund (by omega) (by omega) (by omega) (by omega)

/-- A step toward a higher price returns. -/
theorem sw_stComp_total_up {s : State} (hI : Inv s) {lim amt : Nat} (hl : LimOk s false lim) (hamt : amt < 2 ^ 64)
    (hfee : s.pool.fee_pips < FEE_DENOM) {V : Nat} (hV : V ≤ 2 ^ 64 - 1)
    (hv : (PS Tok.t0 s.positions s.pool.sqrtP).n ≤ V * (PS Tok.t0 s.positions s.pool.sqrtP).d)
    {st : SwapSt} (hli : LI s false lim amt st) (hbi : BI Tok.t1 Tok.t0 s st) (hcont : st.sqrtP < lim) {win : List Int}
    {nt : Int} {ini : Bool} (h1 : nextTarget s.pool st.ticks win st.tick false lim = Except.ok (nt, ini)) {tg : Nat}
    (h2 : sqrtAtTickE (max MIN_TICK (min MAX_TICK nt)) = Except.ok tg) :
    TT (stComp s.pool st (min tg lim)) := by
  have hU : U128_MAX = 2 ^ 128 - 1 := rfl
  obtain ⟨hns, hnt1, hnt2, htg', hgmax, htgc⟩ := sw_pre_up hI hl hli hcont h1 h2
  have hbp : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
  have hto := (sw_bi_bound (PS_d_pos _ _ hbp) (PS_d_pos _ _ hbp) hbi.out hv).2
  by_cases hl0 : st.liq = 0
  · unfold stComp
    rw [if_pos hl0]
    exact TT_pure _
  · have hlimMax := (hl.2 rfl).2
    have hdiru := hli.diru rfl
    have hge : st.sqrtP ≤ min tg lim := by omega
    have hband := hli.band
    have hamtle : st.remaining ≤ amt := by have := hli.amt; omega
    have hstu : st.sqrtP ≤ U128_MAX := by have := sqrt_u128; omega
    have hu1 : min tg lim ≤ U128_MAX := by have := sqrt_u128; omega
    have hamt1 := hli.amt
    by_cases hct : st.sqrtP < min tg lim
    · obtain ⟨hbud, _⟩ := sw_bud_up hI hli hbi hv hns ⟨hnt1, hnt2⟩ htg' hge
      have hb' : st.liq * 2 ^ 64 * (min tg lim - st.sqrtP) ≤ (2 ^ 64 - 1) * (st.sqrtP * min tg lim) :=
        Nat.le_trans hbud (Nat.mul_le_mul_right _ hV)
      obtain ⟨stp, hstp, haout⟩ := sw_step_up (c := st.sqrtP) (t := min tg lim) (l := st.liq) (r := st.remaining) (f := s.pool.fee_pips)
        (by omega) hct (by omega) hli.liq.2 hl0 (by omega) hfee hb'
      have hfund := RomeDexClmm.Proof.swap_step_funds_input hstu hu1 hli.liq.2 (by omega) hstp
      exact sw_stComp_post hl0 hstp hfund (by omega) (by omega) (by omega) (by omega)
    · have hEq : min tg lim = st.sqrtP := by omega
      rw [hEq]
      obtain ⟨stp, hstp, haout⟩ := sw_step_z (c := st.sqrtP) (t := st.sqrtP) (l := st.liq) (r := st.remaining) (f := s.pool.fee_pips)
        hstu (by omega) (Nat.le_refl _) hli.liq.2 hl0 (by omega) hfee (by rw [Nat.sub_self, Nat.mul_zero]; exact Nat.zero_le _)
      have hfund := RomeDexClmm.Proof.swap_step_funds_input hstu hstu hli.liq.2 (by omega) hstp
      exact sw_stComp_post hl0 hstp hfund (by omega) (by omega) (by omega) (by omega)

end RomeDexClmmState.Proof
