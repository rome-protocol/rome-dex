-- The proofs about the state machine, part twenty-six: a swap step toward a lower price the vault budget allows is never refused for an overflow. For the numbers of one `compute_swap_step` (the price, the target, the liquidity, the amount left, the fee), when the exact amount the step would pay out is below what a `u64` vault holds, the step returns: every 256-bit and 512-bit product fits, every quotient fits a `u128`, the input recomputed from the new price fits, and the amount left covers it.
import RomeDexClmm.ProofSwap
import RomeDexClmmState.ProofSwTot1
import RomeDexClmmState.ProofSwTot2
import RomeDexClmmState.ProofSwTot2d
import RomeDexClmmState.ProofSwTot3

set_option exponentiation.threshold 1000

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- A step toward a lower price (token 0 in) returns when the exact output for the whole move is below `2^128` (that is, below what a `u64` holds, in the token paid out) and the prices are in the band. -/
theorem sw_step_z {c t l r f : Nat} (hc : c ≤ U128_MAX) (ht1 : MIN_SQRT_PRICE ≤ t) (htc : t ≤ c) (hl : l ≤ U128_MAX) (hl0 : l ≠ 0)
    (hr : r < 2 ^ 64) (hf : f < FEE_DENOM) (hb : l * (c - t) ≤ (2 ^ 64 - 1) * 2 ^ 64) :
    ∃ s, compute_swap_step c t l r f = some s ∧ s.amount_out ≤ 2 ^ 64 - 1 := by
  have hbU : l * (c - t) ≤ U128_MAX := Nat.le_trans hb (by decide)
  have hFD : FEE_DENOM = 1000000 := rfl
  have hU : U128_MAX = 2 ^ 128 - 1 := rfl
  have hmin : 0 < MIN_SQRT_PRICE := by decide
  have hminsq : 2 ^ 64 ≤ MIN_SQRT_PRICE * MIN_SQRT_PRICE := by decide
  have ht0 : 0 < t := by omega
  have htU : t ≤ U128_MAX := by omega
  have hrU : r ≤ U128_MAX := by omega
  have hfd : FEE_DENOM - f ≤ U128_MAX := by omega
  have hfd0 : FEE_DENOM - f ≠ 0 := by omega
  have hfU : f ≤ U128_MAX := by omega
  have hFD0 : FEE_DENOM ≠ 0 := by omega
  have hlfle : r * (FEE_DENOM - f) / FEE_DENOM ≤ r := sw_floor_le_of (Nat.mul_le_mul_left r (Nat.sub_le _ _))
  obtain ⟨lf, hlf, hlfr⟩ : ∃ lf, mul_div_floor r (FEE_DENOM - f) FEE_DENOM = some lf ∧ lf ≤ r :=
    ⟨_, sw_mdf_total hrU hfd hFD0 (Nat.le_trans hlfle hrU), hlfle⟩
  have hD : 2 ^ 64 ≤ t * c := Nat.le_trans hminsq (Nat.mul_le_mul ht1 (Nat.le_trans ht1 htc))
  have hmn : min t c = t := Nat.min_eq_left htc
  have hmx : max t c = c := Nat.max_eq_right htc
  obtain ⟨at_, hat, hatU⟩ := sw_a0_total (a := t) (b := c) (l := l) (X := U128_MAX) htU hc hl (by rw [hmn]; omega)
    (Nat.le_refl _) true (by
      rw [hmn, hmx]
      calc l * 2 ^ 64 * (c - t) = l * (c - t) * 2 ^ 64 := Nat.mul_right_comm _ _ _
        _ ≤ U128_MAX * 2 ^ 64 := Nat.mul_le_mul_right _ hbU
        _ ≤ U128_MAX * (t * c) := Nat.mul_le_mul_left _ hD)
  have hrup := RomeDexClmm.Proof.amount_0_delta_round_up htU hc hl hat
  rw [hmn, hmx] at hrup
  have hf' : ¬ f ≥ FEE_DENOM := by omega
  by_cases hr1 : at_ ≤ lf
  · obtain ⟨aout, hao, haoU⟩ := sw_a1_total (a := t) (b := c) (l := l) (X := 2 ^ 64 - 1) htU hc hl (by decide) false (by
      rw [hmn, hmx]; exact hb)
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
    simp only [Bind.bind, Option.bind_eq_some_iff, ge_iff_le, htc, ite_true]
    refine ⟨lf, hlf, at_, hat, t, ?_, (at_, aout), ⟨at_, ?_, aout, hao, rfl⟩, _, ?_, rfl⟩
    · rw [if_pos hr1]
    · rw [if_pos hr1]
    · rw [hn]
      simp only [Bool.false_eq_true, ite_false]
      exact hfee
  · have hlt : lf < at_ := Nat.lt_of_not_le hr1
    obtain ⟨n, hn, hnc, hn1⟩ := sw_next0_total (p := c) (l := l) (a := lf) hl hl0 hc (by omega)
    have h3 : (lf + 1) * (t * c) ≤ at_ * (t * c) := Nat.mul_le_mul_right _ (Nat.succ_le_of_lt hlt)
    rw [Nat.add_mul, Nat.one_mul] at h3
    have hlt2 : lf * (t * c) < l * 2 ^ 64 * (c - t) := by omega
    have htn : t < n := RomeDexClmm.Proof.zb_gt htc hn1 hlt2
    have hnU : n ≤ U128_MAX := Nat.le_trans hnc hc
    have hnmn : min n c = n := Nat.min_eq_left hnc
    have hnmx : max n c = c := Nat.max_eq_right hnc
    have hat2 : l * 2 ^ 64 * (c - n) ≤ at_ * (n * c) := by
      calc l * 2 ^ 64 * (c - n) ≤ l * 2 ^ 64 * (c - t) := Nat.mul_le_mul_left _ (Nat.sub_le_sub_left (Nat.le_of_lt htn) c)
        _ ≤ at_ * (t * c) := hrup.1
        _ ≤ at_ * (n * c) := Nat.mul_le_mul_left _ (Nat.mul_le_mul_right _ (Nat.le_of_lt htn))
    obtain ⟨ain2, hain2, _⟩ := sw_a0_total (a := n) (b := c) (l := l) (X := at_) hnU hc hl (by rw [hnmn]; omega) hatU true
      (by rw [hnmn, hnmx]; exact hat2)
    have hr2 := RomeDexClmm.Proof.amount_0_delta_round_up hnU hc hl hain2
    rw [hnmn, hnmx] at hr2
    have hin_le : ain2 ≤ lf := RomeDexClmm.Proof.zb_in_le hnc hn1 hr2.2
    obtain ⟨aout2, hao2, haoU2⟩ := sw_a1_total (a := n) (b := c) (l := l) (X := 2 ^ 64 - 1) hnU hc hl (by decide) false (by
      rw [hnmn, hnmx]
      calc l * (c - n) ≤ l * (c - t) := Nat.mul_le_mul_left _ (Nat.sub_le_sub_left (Nat.le_of_lt htn) c)
        _ ≤ (2 ^ 64 - 1) * 2 ^ 64 := hb)
    have hfee : checked_sub r ain2 = some (r - ain2) := RomeDexClmm.Proof.cs_some (Nat.le_trans hin_le hlfr)
    have hn' : (!decide (at_ ≤ lf)) = true := by simp [hr1]
    refine ⟨⟨n, ain2, aout2, r - ain2⟩, ?_, haoU2⟩
    unfold compute_swap_step
    rw [if_neg hf']
    simp only [Bind.bind, Option.bind_eq_some_iff, ge_iff_le, htc, ite_true]
    refine ⟨lf, hlf, at_, hat, n, ?_, (ain2, aout2), ⟨ain2, ?_, aout2, ?_, rfl⟩, _, ?_, rfl⟩
    · rw [if_neg hr1]
      exact hn
    · rw [if_neg hr1]
      exact hain2
    · exact hao2
    · rw [hn']
      simp only [ite_true]
      exact hfee

end RomeDexClmmState.Proof
