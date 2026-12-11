-- The kernel-checked witness of Challenge.lean for the swap statements.
import RomeDexClmmState.ProofWitness
import RomeDexClmmState.Instances

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState
open RomeDexClmmState.Witness

theorem wh_reachable : Reachable wh_state := by
  obtain ⟨outs, hr⟩ := run_foldl w_start wh_ops
  exact ⟨w_world, w_price, w_start, wh_ops, outs, by unfold World.Fits; decide +kernel, w_init, hr⟩

theorem witness_swap_succeeds :
    Reachable wh_state ∧ wh_state.pool.posLiq < 2 ^ 127 ∧
    (0 < 1000000 ∧ 1000000 ≤ U64_MAX) ∧ (0 : Nat) < 2 ^ 128 ∧ validLimit wh_state true (default_limit true 0) ∧
    [(0 : Int), -5632].Nodup ∧ [(0 : Int), -5632].length ≤ 3 ∧ (∀ a ∈ [(0 : Int), -5632], a ∈ wh_state.arrays) ∧
    1000000 ≤ balTok (balOf wh_state.bal 0) (tokIn true) ∧
    (needed wh_state true (default_limit true 0)).length = 4 ∧
    refusedWith Err.InvalidTickArraySequence (step wh_state wh_swap) = false ∧
    (step wh_state wh_swap).toOption.isSome = true ∧
    (step wh_state wh_swap).toOption.map (fun r => r.1.pool.liq) = some 2000000000000 ∧
    refusedWith Err.InvalidTickArraySequence (step wh_state (Op.swap 0 true 1000000 0 0 [0])) = true := by
  refine ⟨wh_reachable, ?_⟩
  and_intros <;> first | (unfold validLimit; decide +kernel) | decide +kernel

theorem witness_swap_succeeds_needed :
    Reachable wc_state ∧ wc_state.pool.posLiq < 2 ^ 127 ∧
    (0 < 100000000000 ∧ 100000000000 ≤ U64_MAX) ∧ wc_lim < 2 ^ 128 ∧ validLimit wc_state true (default_limit true wc_lim) ∧
    [(0 : Int), -5632].Nodup ∧ [(0 : Int), -5632].length ≤ 3 ∧ (∀ a ∈ [(0 : Int), -5632], a ∈ wc_state.arrays) ∧
    100000000000 ≤ balTok (balOf wc_state.bal 0) (tokIn true) ∧
    needed wc_state true (default_limit true wc_lim) = [0, -5632] ∧
    (∀ a ∈ needed wc_state true (default_limit true wc_lim), a ∈ [(0 : Int), -5632]) ∧
    refusedWith Err.InvalidTickArraySequence (step wc_state wc_swap) = false ∧
    (step wc_state wc_swap).toOption.map (fun r => (r.2, r.1.pool.sqrtP, r.1.pool.cur, r.1.pool.liq, r.1.vault0, r.1.vault1)) =
      some (Out.swap true 38936055117 117159645 37871114094
              [({ tick := 0, liq := 2000000000000, dg := 356364550639346, fee := 38637122 } : Step),
               ({ tick := -129, liq := 1000000000000, dg := 1448484885802971, fee := 78522523 } : Step)] [-128, -640],
            17547129613991599912, -1000, 0, 76924328859, 2372437) := by
  refine ⟨wc_reachable, ?_⟩
  and_intros <;> first | (unfold validLimit; decide +kernel) | decide +kernel

theorem witness_swap_prefix :
    Reachable wh_state ∧ wh_state.pool.posLiq < 2 ^ 127 ∧
    (0 < 1000000 ∧ 1000000 ≤ U64_MAX) ∧ (0 : Nat) < 2 ^ 128 ∧ validLimit wh_state true (default_limit true 0) ∧
    1000000 ≤ balTok (balOf wh_state.bal 0) (tokIn true) ∧
    needed wh_state true (default_limit true 0) = [0, -5632, -11264, -16896] ∧
    (needed wh_state true (default_limit true 0)).take 2 = [0, -5632] ∧
    arraysForAmount wh_state true 1000000 (default_limit true 0) = 2 ∧
    arraysBound wh_state true 1000000 (default_limit true 0) = 2 ∧
    [(0 : Int), -5632, -11264].Nodup ∧ [(0 : Int), -5632, -11264].length ≤ 3 ∧ (∀ a ∈ [(0 : Int), -5632, -11264], a ∈ wh_state.arrays) ∧
    (step wh_state wh_swap).toOption.isSome = true ∧
    (step wh_state (Op.swap 0 true 1000000 0 0 [0, -5632, -11264])).toOption.isSome = true ∧
    refusedWith Err.InvalidTickArraySequence (step wh_state (Op.swap 0 true 1000000 0 0 [0])) = true ∧
    refusedWith Err.InvalidTickArraySequence (step wh_state (Op.swap 0 true 1000000 0 0 [-5632])) = true ∧
    refusedWith Err.InvalidTickArraySequence (step wh_state (Op.swap 0 true 1000000 0 0 [-5632, -11264])) = true ∧
    refusedWith Err.InvalidTickArraySequence (step wh_state (Op.swap 0 true 1000000 0 0 [])) = true := by
  refine ⟨wh_reachable, ?_⟩
  and_intros <;> first | (unfold validLimit; decide +kernel) | decide +kernel

theorem witness_swap_prefix_one :
    Reachable w_state ∧ w_state.pool.posLiq < 2 ^ 127 ∧
    (0 < 20000000000 ∧ 20000000000 ≤ U64_MAX) ∧ (0 : Nat) < 2 ^ 128 ∧ validLimit w_state false (default_limit false 0) ∧
    20000000000 ≤ balTok (balOf w_state.bal 0) (tokIn false) ∧
    needed w_state false (default_limit false 0) = [0] ∧
    (needed w_state false (default_limit false 0)).take 1 = [0] ∧
    arraysForAmount w_state false 20000000000 (default_limit false 0) = 1 ∧
    arraysBound w_state false 20000000000 (default_limit false 0) = 1 ∧
    (step w_state w_swap_up).toOption.isSome = true ∧
    refusedWith Err.InvalidTickArraySequence (step w_state (Op.swap 0 false 20000000000 0 0 [])) = true := by
  refine ⟨w_reachable, ?_⟩
  and_intros <;> first | (unfold validLimit; decide +kernel) | decide +kernel

end RomeDexClmmState.Proof
