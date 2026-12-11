-- The proofs about the state machine, part twenty-seven: every position's withdrawal can be computed and paid out of the vault. Every call keeps the sum of the balances of a token and its vault from rising (so no vault holds more
-- than a `u64`), the exact principal of a position is then below 2^128, the amounts the program computes for it round down from it, and together with the owed and accrued fees they fit the vault.
import RomeDexClmmState.ProofSolTot

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-! The calls keep the sum of the balances and the vault. -/

theorem vault_tail_tot (s1 s' : State) (o : Nat) (delta : Int) (a0 a1 : Nat) (out : Out)
    (h : @Eq (M (State × Out)) (do
      let s2 ← if a0 = 0 then pure s1 else if 0 ≤ delta then toVault s1 o .t0 a0 else fromVault s1 o .t0 a0
      let s3 ← if a1 = 0 then pure s2 else if 0 ≤ delta then toVault s2 o .t1 a1 else fromVault s2 o .t1 a1
      pure (s3, Out.modify a0 a1)) (Except.ok (s', out))) : ∀ y, Tot s' y ≤ Tot s1 y := by
  repeat' split at h
  all_goals
    obtain ⟨s2, h2, h⟩ := bind_ok h
    have f2 : ∀ y, Tot s2 y ≤ Tot s1 y := by
      first
        | (have g := toVault_tot h2; exact g)
        | (have g := fromVault_tot h2; exact g)
        | (have e := pure_ok h2; subst e; exact fun y => Nat.le_refl _)
    repeat' split at h
    all_goals
      obtain ⟨s3, h3, h⟩ := bind_ok h
      have f3 : ∀ y, Tot s3 y ≤ Tot s2 y := by
        first
          | (have g := toVault_tot h3; exact g)
          | (have g := fromVault_tot h3; exact g)
          | (have e := pure_ok h3; subst e; exact fun y => Nat.le_refl _)
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, _⟩ := e
      subst e1
      exact fun y => Nat.le_trans (f3 y) (f2 y)

theorem doModify_tot {s s' : State} {o : Nat} {lo hi : Int} {delta : Int} {b0 b1 : Nat} {la ua : Int} {out : Out}
    (h : doModify s o lo hi delta b0 b1 la ua = Except.ok (s', out)) : ∀ y, Tot s' y ≤ Tot s y := by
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
  have g := vault_tail_tot _ _ _ _ _ _ _ h
  exact g

theorem doCollect_tot {s s' : State} {o : Nat} {lo hi : Int} {out : Out} (h : doCollect s o lo hi = Except.ok (s', out)) :
    ∀ y, Tot s' y ≤ Tot s y := by
  unfold doCollect at h
  obtain ⟨p, h1, h⟩ := bind_ok h
  try dsimp only at h
  split at h
  all_goals
    obtain ⟨s2, h2, h⟩ := bind_ok h
    have f2 : ∀ y, Tot s2 y ≤ Tot s y := by
      first
        | (have g := fromVault_tot h2; exact g)
        | (have e := pure_ok h2; subst e; exact fun y => Nat.le_refl _)
    split at h
    all_goals
      obtain ⟨s3, h3, h⟩ := bind_ok h
      have f3 : ∀ y, Tot s3 y ≤ Tot s2 y := by
        first
          | (have g := fromVault_tot h3; exact g)
          | (have e := pure_ok h3; subst e; exact fun y => Nat.le_refl _)
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, _⟩ := e
      subst e1
      exact fun y => Nat.le_trans (f3 y) (f2 y)

theorem doSwap_tot {s s' : State} {o : Nat} {z : Bool} {amt mo la : Nat} {arrs : List Int} {out : Out}
    (h : doSwap s o z amt mo la arrs = Except.ok (s', out)) : ∀ y, Tot s' y ≤ Tot s y := by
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
    have f2 : ∀ y, Tot s2 y ≤ Tot s y := by
      first
        | (have g := toVault_tot h2; exact g)
        | (have e := pure_ok h2; subst e; exact fun y => Nat.le_refl _)
    split at h
    all_goals
      obtain ⟨s3, h3, h⟩ := bind_ok h
      have f3 : ∀ y, Tot s3 y ≤ Tot s2 y := by
        first
          | (have g := fromVault_tot h3; exact g)
          | (have e := pure_ok h3; subst e; exact fun y => Nat.le_refl _)
      have e := pure_ok h
      simp only [Prod.mk.injEq] at e
      obtain ⟨e1, _⟩ := e
      subst e1
      exact fun y => Nat.le_trans (f3 y) (f2 y)

theorem step_tot {s s' : State} {op : Op} {o : Out} (h : step s op = Except.ok (s', o)) : ∀ y, Tot s' y ≤ Tot s y := by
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
    exact fun y => Nat.le_refl _
  | openPos ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    obtain ⟨e3, _⟩ := doOpen_ok h1
    subst e3
    exact fun y => Nat.le_refl _
  | increase ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    exact doModify_tot h
  | decrease ow lo hi d m0 m1 la ua =>
    simp only [stepOp] at h
    exact doModify_tot h
  | collect ow lo hi =>
    simp only [stepOp] at h
    exact doCollect_tot h
  | close ow lo hi =>
    simp only [stepOp] at h
    obtain ⟨p, hf, hp0, e, hout⟩ := doClose_ok2 h
    subst e
    exact fun y => Nat.le_refl _
  | setPrice p =>
    simp only [stepOp] at h
    obtain ⟨pool', h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    exact fun y => Nat.le_refl _
  | donate ow x a =>
    simp only [stepOp] at h
    obtain ⟨s1, h1, h⟩ := bind_ok h
    have e := pure_ok h
    simp only [Prod.mk.injEq] at e
    obtain ⟨e1, _⟩ := e
    subst e1
    exact toVault_tot h1
  | swap ow z a m l arrs =>
    simp only [stepOp] at h
    exact doSwap_tot h

theorem run_tot {s0 s : State} {ops : List Op} {outs : List Out} (hr : Run s0 ops s outs) : ∀ y, Tot s y ≤ Tot s0 y := by
  induction hr with
  | nil => exact fun y => Nat.le_refl _
  | ok hr' hs ih => exact fun y => Nat.le_trans (step_tot hs y) (ih y)
  | err _ _ ih => exact ih

theorem reach_tot {s : State} (h : Reachable s) (x : Tok) : Tot s x ≤ U64_MAX := by
  obtain ⟨w, p, s0, ops, outs, hw, hinit, hrun⟩ := h
  have h1 := run_tot hrun x
  have h2 : Tot s0 x ≤ U64_MAX := by
    unfold initPool at hinit
    obtain ⟨_, _, hinit⟩ := bind_ok hinit
    obtain ⟨cur, _, hinit⟩ := bind_ok hinit
    have e := pure_ok hinit
    subst e
    obtain ⟨f0, f1⟩ := hw
    cases x
    · exact f0
    · exact f1
  omega

theorem vault_le {s : State} (h : Reachable s) (x : Tok) : s.vault x ≤ U64_MAX := by
  have := reach_tot h x
  unfold Tot at this
  omega

/-! The amounts. -/

theorem bind_ok_of {α β : Type} {m : M α} {f : α → M β} {a : α} {b : β} (h1 : m = Except.ok a) (h2 : f a = Except.ok b) : (m >>= f) = Except.ok b := by
  rw [h1]
  exact h2

theorem div_fit {n d B : Nat} (hd : 0 < d) (h : n ≤ B * d) : n / d ≤ B := by
  have h2 : n / d ≤ B * d / d := Nat.div_le_div_right h
  rwa [Nat.mul_div_cancel _ hd] at h2

theorem amount0E_total {a b l : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX) (hab : a ≤ b) (hpos : 0 < a)
    (hfit : l * 2 ^ 64 * (b - a) / (a * b) ≤ U128_MAX) : ∃ x, amount0E a b l false = Except.ok x := by
  have e := RomeDexClmm.Proof.amount_0_delta_eq ha hb hl false
  have hmin : min a b = a := by omega
  have hmax : max a b = b := by omega
  rw [hmin, hmax] at e
  have hne : ¬ (a = 0) := by omega
  unfold amount0E
  rw [hmin, if_neg hne]
  unfold orErr
  rw [e, if_neg hne]
  by_cases hz : l = 0 ∨ a = b
  · rw [if_pos hz]
    exact ⟨0, rfl⟩
  · rw [if_neg hz]
    have : u128_try_from (div_round false (l * 2 ^ 64 * (b - a)) (a * b)) = some (l * 2 ^ 64 * (b - a) / (a * b)) := by
      unfold u128_try_from div_round
      simp only [Bool.false_eq_true, if_false]
      rw [if_pos hfit]
    rw [this]
    exact ⟨_, rfl⟩

theorem amount1E_total {a b l : Nat} (ha : a ≤ U128_MAX) (hb : b ≤ U128_MAX) (hl : l ≤ U128_MAX) (hab : a ≤ b)
    (hfit : l * (b - a) / 2 ^ 64 ≤ U128_MAX) : ∃ x, amount1E a b l false = Except.ok x := by
  have e := RomeDexClmm.Proof.amount_1_delta_eq ha hb hl false
  have hmin : min a b = a := by omega
  have hmax : max a b = b := by omega
  rw [hmin, hmax] at e
  unfold amount1E
  unfold orErr
  rw [e]
  by_cases hz : l = 0 ∨ a = b
  · rw [if_pos hz]
    exact ⟨0, rfl⟩
  · rw [if_neg hz]
    have : u128_try_from (div_round false (l * (b - a)) (2 ^ 64)) = some (l * (b - a) / 2 ^ 64) := by
      unfold u128_try_from div_round
      simp only [Bool.false_eq_true, if_false]
      rw [if_pos hfit]
    rw [this]
    exact ⟨_, rfl⟩

/-- A position whose exact principal in each token is at most `B`, below 2^128, can be paid out: the computation of its amounts is not refused. -/
theorem amounts_total {s : State} (hI : Inv s) {q : Position} (hq : q ∈ s.positions) {B : Nat} (hB : B ≤ U128_MAX)
    (h0 : (Pr Tok.t0 q s.pool.sqrtP).n ≤ B * (Pr Tok.t0 q s.pool.sqrtP).d) (h1 : (Pr Tok.t1 q s.pool.sqrtP).n ≤ B * (Pr Tok.t1 q s.pool.sqrtP).d) :
    ∃ a0 a1, amountsForLiquidity s.pool.sqrtP s.pool.cur q.lo q.hi q.liq false = Except.ok (a0, a1) := by
  obtain ⟨a1', a2', a3', a4', a5', hl, _⟩ := hI.posOk q hq
  have hb := pbnd_of a1' a2' a3'
  have hv := valuePrice_eq hI hq
  have hsp : s.pool.sqrtP ≤ U128_MAX := by
    have := hI.price.2.2.2.1
    have := sqrt_u128
    omega
  have hsl := sqrtAtTickE_of_band (t := q.lo) ⟨by omega, by omega⟩
  have hsu := sqrtAtTickE_of_band (t := q.hi) ⟨by omega, by omega⟩
  have hsl_le := sqrtAtTickE_le hsl
  have hsu_le := sqrtAtTickE_le hsu
  have hlt := hb.lt
  have hlo := Cl_lo (p := s.pool.sqrtP) hb
  have hhi := Cl_hi (q := q) (p := s.pool.sqrtP)
  have hpos0 := hb.pos
  by_cases hc1 : s.pool.cur < q.lo
  · have hcl : Cl q s.pool.sqrtP = sqrtAt q.lo := by
      rw [← hv]
      unfold valuePrice
      rw [if_pos hc1]
    simp only [Pr, hcl] at h0
    obtain ⟨x, hx⟩ := amount0E_total hsl_le hsu_le hl (Nat.le_of_lt hlt) hpos0
      (Nat.le_trans (div_fit (Nat.mul_pos hpos0 (by omega)) h0) hB)
    refine ⟨x, 0, ?_⟩
    unfold amountsForLiquidity
    refine bind_ok_of hsl (bind_ok_of hsu ?_)
    rw [if_pos hc1, hx]
    rfl
  · by_cases hc2 : s.pool.cur < q.hi
    · have hcl : Cl q s.pool.sqrtP = s.pool.sqrtP := by
        rw [← hv]
        unfold valuePrice
        rw [if_neg hc1, if_pos hc2]
      simp only [Pr, hcl] at h0 h1
      have hspl : sqrtAt q.lo ≤ s.pool.sqrtP := by omega
      have hspu : s.pool.sqrtP ≤ sqrtAt q.hi := by omega
      obtain ⟨x, hx⟩ := amount0E_total hsp hsu_le hl hspu (by omega)
        (Nat.le_trans (div_fit (Nat.mul_pos (by omega) (by omega)) h0) hB)
      obtain ⟨y, hy⟩ := amount1E_total hsl_le hsp hl hspl
        (Nat.le_trans (div_fit (Nat.two_pow_pos 64) h1) hB)
      refine ⟨x, y, ?_⟩
      unfold amountsForLiquidity
      refine bind_ok_of hsl (bind_ok_of hsu ?_)
      rw [if_neg hc1, if_pos hc2, hx, hy]
      rfl
    · have hcl : Cl q s.pool.sqrtP = sqrtAt q.hi := by
        rw [← hv]
        unfold valuePrice
        rw [if_neg hc1, if_neg hc2]
      simp only [Pr, hcl] at h1
      obtain ⟨y, hy⟩ := amount1E_total hsl_le hsu_le hl (Nat.le_of_lt hlt)
        (Nat.le_trans (div_fit (Nat.two_pow_pos 64) h1) hB)
      refine ⟨0, y, ?_⟩
      unfold amountsForLiquidity
      refine bind_ok_of hsl (bind_ok_of hsu ?_)
      rw [if_neg hc1, if_neg hc2, hy]
      rfl

/-- In a reachable state the exact principal of every position, in each token, is at most the vault. -/
theorem principal_le_vault {s : State} (h : Reachable s) (y : Tok) :
    ∀ q ∈ s.positions, (Pr y q s.pool.sqrtP).n ≤ s.vault y * (Pr y q s.pool.sqrtP).d := by
  obtain ⟨outs, hI, hH, hP⟩ := reach_hp h
  have hb : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
  have core := solv_core y (hH y) (hP y)
  have dS : 0 < (PS y s.positions s.pool.sqrtP).d := PS_d_pos y _ hb
  have hS : (PS y s.positions s.pool.sqrtP).n ≤ s.vault y * (PS y s.positions s.pool.sqrtP).d := by
    have : (PS y s.positions s.pool.sqrtP).n * 2 ^ 64 ≤ s.vault y * (PS y s.positions s.pool.sqrtP).d * 2 ^ 64 :=
      Nat.le_trans (Nat.le_add_right _ _) core
    exact Nat.le_of_mul_le_mul_right this (Nat.two_pow_pos 64)
  intro q hq
  have hm : frLe (Pr y q s.pool.sqrtP) (PS y s.positions s.pool.sqrtP) :=
    frSum_mem_le (f := fun r => Pr y r s.pool.sqrtP) (fun r hr => Pr_d_pos y _ (hb r hr)) hq
  unfold frLe at hm
  have dq : 0 < (Pr y q s.pool.sqrtP).d := Pr_d_pos y _ (hb q hq)
  have key : (Pr y q s.pool.sqrtP).n * (PS y s.positions s.pool.sqrtP).d ≤
      s.vault y * (Pr y q s.pool.sqrtP).d * (PS y s.positions s.pool.sqrtP).d := by
    have := Nat.mul_le_mul_right (Pr y q s.pool.sqrtP).d hS
    grind
  exact Nat.le_of_mul_le_mul_right key dS

theorem payouts_ok {s : State} (h : Reachable s) :
    ∀ q ∈ s.positions, ∃ a0 a1, amountsForLiquidity s.pool.sqrtP s.pool.cur q.lo q.hi q.liq false = Except.ok (a0, a1) := by
  obtain ⟨outs, hI, hH, hP⟩ := reach_hp h
  intro q hq
  have hu : U64_MAX ≤ U128_MAX := by decide
  refine amounts_total hI hq hu ?_ ?_
  · have := principal_le_vault h Tok.t0 q hq
    have hv := vault_le h Tok.t0
    exact Nat.le_trans this (Nat.mul_le_mul_right _ hv)
  · have := principal_le_vault h Tok.t1 q hq
    have hv := vault_le h Tok.t1
    exact Nat.le_trans this (Nat.mul_le_mul_right _ hv)

theorem sum_arith (A B D T S E V : Nat) (hD : 0 < D) (hT : 0 < T) (h1 : A * D ≤ S) (h2 : B * T ≤ E) (core : S * T + E * D ≤ V * D * T) :
    A + B ≤ V := by
  have m1 := Nat.mul_le_mul_right T h1
  have m2 := Nat.mul_le_mul_right D h2
  have key : (A + B) * (D * T) ≤ V * (D * T) := by grind
  exact Nat.le_of_mul_le_mul_right key (Nat.mul_pos hD hT)

theorem payout_le_exact {s : State} (h : Reachable s) (x : Tok) :
    ∀ q ∈ s.positions, frLe (frNat (payOut s q x)) (Pr x q s.pool.sqrtP) := by
  obtain ⟨outs, hI, hH, hP⟩ := reach_hp h
  intro q hq
  obtain ⟨a0, a1, hok⟩ := payouts_ok h q hq
  obtain ⟨_, _, _, _, _, hl, _⟩ := hI.posOk q hq
  have ex := (amounts_exact hI hq hl hok).2 rfl
  unfold payOut
  rw [hok]
  cases x
  · exact ex.1
  · exact ex.2

theorem owed_aux (O X T : Nat) : (O + X / T) * T ≤ O * T + X := by
  rw [Nat.add_mul]
  exact Nat.add_le_add_left (Nat.div_mul_le_self X T) _

theorem owed_pending_le {s : State} (x : Tok) :
    sumN s.positions (fun q => q.owed x + pending s q x) * 2 ^ 64 ≤ sumN s.positions (Ef s x) := by
  have h2 : sumN s.positions (fun q => (q.owed x + pending s q x) * 2 ^ 64) ≤ sumN s.positions (Ef s x) := by
    apply sumN_mono
    intro q _
    unfold Ef pending
    exact owed_aux _ _ _
  have h3 : sumN s.positions (fun q => (q.owed x + pending s q x) * 2 ^ 64) =
      sumN s.positions (fun q => q.owed x + pending s q x) * 2 ^ 64 := by
    have := sumN_mul_const s.positions (2 ^ 64) (fun q => q.owed x + pending s q x)
    calc sumN s.positions (fun q => (q.owed x + pending s q x) * 2 ^ 64)
        = sumN s.positions (fun q => 2 ^ 64 * (q.owed x + pending s q x)) := sumN_congr (fun q _ => Nat.mul_comm _ _)
      _ = 2 ^ 64 * sumN s.positions (fun q => q.owed x + pending s q x) := this
      _ = sumN s.positions (fun q => q.owed x + pending s q x) * 2 ^ 64 := Nat.mul_comm _ _
  rw [h3] at h2
  exact h2

theorem pay_split {s : State} (x : Tok) :
    sumN s.positions (fun q => payOut s q x + q.owed x + pending s q x) =
      sumN s.positions (fun q => payOut s q x) + sumN s.positions (fun q => q.owed x + pending s q x) := by
  rw [← sumN_add]
  apply sumN_congr
  intro q _
  omega

theorem pay_sum_le {s : State} (h : Reachable s) (x : Tok) :
    sumN s.positions (fun q => payOut s q x) * (PS x s.positions s.pool.sqrtP).d ≤ (PS x s.positions s.pool.sqrtP).n := by
  have h1 : frLe (frSum (s.positions.map (fun q => frNat (payOut s q x)))) (PS x s.positions s.pool.sqrtP) := by
    unfold PS
    exact frSum_map_le (payout_le_exact h x)
  rw [frSum_nat] at h1
  unfold frLe frNat at h1
  simpa using h1

theorem vault_covers_payouts (s : State) (h : Reachable s) (x : Tok) :
    (∀ q ∈ s.positions, ∃ a0 a1, amountsForLiquidity s.pool.sqrtP s.pool.cur q.lo q.hi q.liq false = Except.ok (a0, a1)) ∧
    sumN s.positions (fun q => payOut s q x + q.owed x + pending s q x) ≤ s.vault x := by
  refine ⟨payouts_ok h, ?_⟩
  obtain ⟨outs, hI, hH, hP⟩ := reach_hp h
  have hb : ∀ q ∈ s.positions, PBnd q := fun q hq => pbnd_pos hI hq
  have core := solv_core x (hH x) (hP x)
  have dS : 0 < (PS x s.positions s.pool.sqrtP).d := PS_d_pos x _ hb
  rw [pay_split]
  exact sum_arith _ _ _ (2 ^ 64) _ _ _ dS (Nat.two_pow_pos 64) (pay_sum_le h x) (owed_pending_le x) core

end RomeDexClmmState.Proof
