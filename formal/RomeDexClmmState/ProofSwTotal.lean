-- The proofs about the state machine, part twenty-six: a swap step toward a higher price the vault budget allows is never refused for an overflow. For the numbers of one `compute_swap_step` (the price, the target, the liquidity, the amount left, the fee), when the exact amount the step would pay out is below what a `u64` vault holds, the step returns: every 256-bit and 512-bit product fits, every quotient fits a `u128`, the input recomputed from the new price fits, and the amount left covers it.
import RomeDexClmm.ProofSwap
import RomeDexClmmState.ProofSwTot1
import RomeDexClmmState.ProofSwTot2
import RomeDexClmmState.ProofSwTot2d
import RomeDexClmmState.ProofSwTot3

set_option exponentiation.threshold 1000

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- A step toward a higher price (token 1 in), strictly above the price, returns when the exact output of token 0 for the whole move is at most `2^64 - 1` and the prices are in the band. -/
theorem sw_step_up {c t l r f : Nat} (hc1 : MIN_SQRT_PRICE ≤ c) (hct : c < t) (ht : t ≤ MAX_SQRT_PRICE) (hl : l ≤ U128_MAX) (hl0 : l ≠ 0)
    (hr : r < 2 ^ 64) (hf : f < FEE_DENOM) (hb : l * 2 ^ 64 * (t - c) ≤ (2 ^ 64 - 1) * (c * t)) :
    ∃ s, compute_swap_step c t l r f = some s ∧ s.amount_out ≤ 2 ^ 64 - 1 := by
  have hFD : FEE_DENOM = 1000000 := rfl
  have hU : U128_MAX = 2 ^ 128 - 1 := rfl
  have hmin : 0 < MIN_SQRT_PRICE := by decide
  have hmaxU : MAX_SQRT_PRICE ≤ U128_MAX := by decide
  have hmaxsq : MAX_SQRT_PRICE * MAX_SQRT_PRICE ≤ U128_MAX * 2 ^ 64 := by decide
  have hc0 : 0 < c := by omega
  have htU : t ≤ U128_MAX := by omega
  have hcU : c ≤ U128_MAX := by omega
  have hrU : r ≤ U128_MAX := by omega
  have hfd : FEE_DENOM - f ≤ U128_MAX := by omega
  have hfd0 : FEE_DENOM - f ≠ 0 := by omega
  have hfU : f ≤ U128_MAX := by omega
  have hFD0 : FEE_DENOM ≠ 0 := by omega
  have hlfle : r * (FEE_DENOM - f) / FEE_DENOM ≤ r := sw_floor_le_of (Nat.mul_le_mul_left r (Nat.sub_le _ _))
  obtain ⟨lf, hlf, hlfr⟩ : ∃ lf, mul_div_floor r (FEE_DENOM - f) FEE_DENOM = some lf ∧ lf ≤ r :=
    ⟨_, sw_mdf_total hrU hfd hFD0 (Nat.le_trans hlfle hrU), hlfle⟩
  have hctp : 0 < c * t := Nat.mul_pos hc0 (by omega)
  have hmn : min c t = c := Nat.min_eq_left (Nat.le_of_lt hct)
  have hmx : max c t = t := Nat.max_eq_right (Nat.le_of_lt hct)
  have hAle : l * (t - c) ≤ c * t := by
    have h1 : l * (t - c) * 2 ^ 64 ≤ c * t * 2 ^ 64 := by
      calc l * (t - c) * 2 ^ 64 = l * 2 ^ 64 * (t - c) := Nat.mul_right_comm _ _ _
        _ ≤ (2 ^ 64 - 1) * (c * t) := hb
        _ ≤ 2 ^ 64 * (c * t) := Nat.mul_le_mul_right _ (Nat.sub_le _ _)
        _ = c * t * 2 ^ 64 := Nat.mul_comm _ _
    exact Nat.le_of_mul_le_mul_right h1 (Nat.two_pow_pos 64)
  have hcM : c ≤ MAX_SQRT_PRICE := by omega
  have hAU : l * (t - c) ≤ U128_MAX * 2 ^ 64 :=
    Nat.le_trans hAle (Nat.le_trans (Nat.mul_le_mul hcM ht) hmaxsq)
  obtain ⟨at_, hat, hatU⟩ := sw_a1_total (a := c) (b := t) (l := l) (X := U128_MAX) hcU htU hl (Nat.le_refl _) true (by
    rw [hmn, hmx]; exact hAU)
  have hrup := RomeDexClmm.Proof.amount_1_delta_round_up hcU htU hl hat
  rw [hmn, hmx] at hrup
  have hf' : ¬ f ≥ FEE_DENOM := by omega
  have hct' : ¬ t ≤ c := by omega
  by_cases hr1 : at_ ≤ lf
  · obtain ⟨aout, hao, haoU⟩ := sw_a0_total (a := c) (b := t) (l := l) (X := 2 ^ 64 - 1) hcU htU hl (by rw [hmn]; omega)
      (by omega) false (by rw [hmn, hmx]; exact hb)
    have hatr : at_ ≤ r := Nat.le_trans hr1 hlfr
    have hq : (at_ * f + (FEE_DENOM - f - 1)) / (FEE_DENOM - f) ≤ U128_MAX := by
      refine Nat.le_trans (Nat.div_le_self _ _) ?_
      have h1 : at_ * f ≤ r * FEE_DENOM := Nat.mul_le_mul hatr (Nat.le_of_lt hf)
      have h2 : r * FEE_DENOM ≤ 2 ^ 64 * FEE_DENOM := Nat.mul_le_mul_right _ (Nat.le_of_lt hr)
      omega
    have hfee := sw_mdc_total hatU hfU hfd hfd0 hq
    have hn : (!decide (at_ ≤ lf)) = false := by simp [hr1]
    refine ⟨⟨t, at_, aout, (at_ * f + (FEE_DENOM - f - 1)) / (FEE_DENOM - f)⟩, ?_, haoU⟩
    unfold compute_swap_step
    rw [if_neg hf']
    simp only [Bind.bind, Option.bind_eq_some_iff, ge_iff_le, hct', ite_false]
    refine ⟨lf, hlf, at_, hat, t, ?_, (at_, aout), ⟨at_, ?_, aout, hao, rfl⟩, _, ?_, rfl⟩
    · rw [if_pos hr1]
    · rw [if_pos hr1]
    · rw [hn]
      simp only [Bool.false_eq_true, ite_false]
      exact hfee
  · have hlt : lf < at_ := Nat.lt_of_not_le hr1
    have hlfU : lf ≤ U128_MAX := by omega
    have h128 : (2 ^ 64 - 1) * 2 ^ 64 ≤ U128_MAX := by decide
    have hlf64 : lf * 2 ^ 64 ≤ (2 ^ 64 - 1) * 2 ^ 64 := Nat.mul_le_mul_right _ (by omega)
    have hq : lf * 2 ^ 64 / l ≤ U128_MAX := Nat.le_trans (Nat.div_le_self _ _) (Nat.le_trans hlf64 h128)
    have h3 : (lf + 1) * 2 ^ 64 ≤ at_ * 2 ^ 64 := Nat.mul_le_mul_right _ (Nat.succ_le_of_lt hlt)
    rw [Nat.add_mul, Nat.one_mul] at h3
    have hlt2 : lf * 2 ^ 64 < l * (t - c) := by omega
    have hqt : lf * 2 ^ 64 / l < t - c := Nat.div_lt_of_lt_mul hlt2
    have hs : c + lf * 2 ^ 64 / l ≤ U128_MAX := by omega
    have hn := sw_next1_total (p := c) (l := l) (a := lf) hl0 hlfU hq hs
    have hnU : c + lf * 2 ^ 64 / l ≤ U128_MAX := hs
    have hnn : min c (c + lf * 2 ^ 64 / l) = c := Nat.min_eq_left (Nat.le_add_right _ _)
    have hnx : max c (c + lf * 2 ^ 64 / l) = c + lf * 2 ^ 64 / l := Nat.max_eq_right (Nat.le_add_right _ _)
    have hsub : c + lf * 2 ^ 64 / l - c = lf * 2 ^ 64 / l := Nat.add_sub_cancel_left _ _
    have hlq : l * (lf * 2 ^ 64 / l) ≤ lf * 2 ^ 64 := Nat.mul_div_le _ _
    obtain ⟨ain2, hain2, hain2le⟩ := sw_a1_total (a := c) (b := c + lf * 2 ^ 64 / l) (l := l) (X := lf) hcU hnU hl hlfU true
      (by rw [hnn, hnx, hsub]; exact hlq)
    obtain ⟨aout2, hao2, haoU2⟩ := sw_a0_total (a := c) (b := c + lf * 2 ^ 64 / l) (l := l) (X := 2 ^ 64 - 1) hcU hnU hl (by rw [hnn]; omega)
      (by omega) false (by
        rw [hnn, hnx, hsub]
        exact sw_frac_mono (A := l * 2 ^ 64) (c := c) (n := c + lf * 2 ^ 64 / l) (t := t) (p := lf * 2 ^ 64 / l) (u := t - c) (K := 2 ^ 64 - 1)
          (Nat.le_of_lt hqt) rfl (by omega) hb hctp)
    have hfee : checked_sub r ain2 = some (r - ain2) := RomeDexClmm.Proof.cs_some (Nat.le_trans hain2le hlfr)
    have hn' : (!decide (at_ ≤ lf)) = true := by simp [hr1]
    refine ⟨⟨c + lf * 2 ^ 64 / l, ain2, aout2, r - ain2⟩, ?_, haoU2⟩
    unfold compute_swap_step
    rw [if_neg hf']
    simp only [Bind.bind, Option.bind_eq_some_iff, ge_iff_le, hct', ite_false]
    refine ⟨lf, hlf, at_, hat, c + lf * 2 ^ 64 / l, ?_, (ain2, aout2), ⟨ain2, ?_, aout2, ?_, rfl⟩, _, ?_, rfl⟩
    · rw [if_neg hr1]
      exact hn
    · rw [if_neg hr1]
      exact hain2
    · exact hao2
    · rw [hn']
      simp only [ite_true]
      exact hfee

end RomeDexClmmState.Proof
