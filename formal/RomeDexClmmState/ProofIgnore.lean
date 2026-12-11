-- The proofs about the state machine, part twenty: the arrays a swap must be given. A swap given arrays that differ from another swap's only in arrays it does not need has the same outcome,
-- success or refusal, state and output alike; and a swap given every array it needs is not refused for a missing one.
import RomeDexClmmState.ProofNoISEQ

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem hasDup_false : ∀ (l : List Int), l.Nodup → hasDup l = false
  | [], _ => rfl
  | a :: rest, h => by
    obtain ⟨h1, h2⟩ := List.nodup_cons.mp h
    have hc : rest.contains a = false := by
      cases hh : rest.contains a
      · rfl
      · exact absurd (contains_iff.mp hh) h1
    show (rest.contains a || hasDup rest) = false
    rw [hc, hasDup_false rest h2]
    rfl

/-- The starts of the arrays whose bit is set. -/
def bitStarts (p : Pool) : List Int :=
  ((List.range (bitmapBits p)).filter (fun i => p.bitmap.testBit i)).map (fun (i : Nat) => firstArrayStart p + (i : Int) * spanOf p.spacing)

theorem mem_bitStarts {p : Pool} {y : Int} (hy : arrayInitialized p y = true) : y ∈ bitStarts p := by
  obtain ⟨j, hj, hjb⟩ := arrayInit_bit hy
  obtain ⟨e1, e2, _⟩ := arrayBit_some hj
  unfold bitStarts
  refine List.mem_map.mpr ⟨j, ?_, e1.symm⟩
  exact List.mem_filter.mpr ⟨List.mem_range.mpr e2, by simpa using hjb⟩

theorem throw_bind_eq {α β : Type} (e : Err) (f : α → M β) : ((throw e : M α) >>= f) = (throw e : M β) := rfl

theorem engine_cong {s : State} {z : Bool} {amt lim : Nat} {W W' : List Int} (hI : Inv s) (hamt : amt ≤ U128_MAX)
    (hsub : ∀ a ∈ W', a ∈ W) (hN : ∀ a ∈ W, a ∈ needed s z lim → a ∈ W') :
    swapEngine s.pool s.ticks W z amt lim = swapEngine s.pool s.ticks W' z amt lim := by
  unfold swapEngine
  by_cases h0 : amt = 0
  · rw [if_pos h0, if_pos h0, throw_bind_eq, throw_bind_eq]
  · rw [if_neg h0, if_neg h0]
    try dsimp only
    by_cases hv : (!(if z = true then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < s.pool.sqrtP) else decide (s.pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE))) = true
    · rw [if_pos hv, if_pos hv, throw_bind_eq, throw_bind_eq]
    · rw [if_neg hv, if_neg hv]
      have hl := limOk_of hv
      have e : swapLoop s.pool z lim W 40 (swapInit s.pool s.ticks z amt) = swapLoop s.pool z lim W' 40 (swapInit s.pool s.ticks z amt) :=
        loop_cong hI hl hamt hsub hN 40 _ (LI_init hI hl) (by show 0 < 16; decide)
      unfold swapInit at e
      rw [e]

theorem engine_noiseq {s : State} {z : Bool} {amt lim : Nat} {W : List Int} (hI : Inv s) (hamt : amt ≤ U128_MAX)
    (hall : ∀ a, arrayInitialized s.pool a = true → a ∈ W) : NI (swapEngine s.pool s.ticks W z amt lim) := by
  unfold swapEngine
  by_cases h0 : amt = 0
  · rw [if_pos h0]
    exact NI_throw_bind (by decide) _
  · rw [if_neg h0]
    try dsimp only
    by_cases hv : (!(if z = true then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < s.pool.sqrtP) else decide (s.pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE))) = true
    · rw [if_pos hv]
      exact NI_throw_bind (by decide) _
    · rw [if_neg hv]
      have hl := limOk_of hv
      refine NI_bind (swapLoop_noiseq hI hl hamt hall 40 _ (LI_init hI hl) (by show 0 < 16; decide)) (fun st _ => ?_)
      by_cases hc : st.totalIn > U64_MAX ∨ st.totalFee > U64_MAX ∨ st.totalOut > U64_MAX
      · rw [if_pos hc]
        exact NI_throw_bind (by decide) _
      · rw [if_neg hc]
        exact NI_pure _

theorem NI_toVault (s : State) (u : Nat) (x : Tok) (amt : Nat) : NI (toVault s u x amt) := by
  unfold toVault
  try dsimp only
  split
  · exact NI_throw (by decide)
  · split
    · exact NI_throw (by decide)
    · exact NI_pure _

theorem NI_fromVault (s : State) (u : Nat) (x : Tok) (amt : Nat) : NI (fromVault s u x amt) := by
  unfold fromVault
  try dsimp only
  split
  · exact NI_throw (by decide)
  · split
    · exact NI_throw (by decide)
    · exact NI_pure _

theorem NI_doSwap {s : State} (hI : Inv s) {o : Nat} {z : Bool} {amt mo lim : Nat} {arrs : List Int} (hamt : amt ≤ U128_MAX)
    (hlen : arrs.length ≤ 3) (hnd : arrs.Nodup) (hcover : ∀ a ∈ needed s z (defaultLimit z lim), a ∈ arrs) :
    NI (doSwap s o z amt mo lim arrs) := by
  have hM : MAX_SWAP_ARRAYS = 3 := rfl
  unfold doSwap
  try dsimp only
  have c1 : ¬ arrs.length > MAX_SWAP_ARRAYS := by omega
  rw [if_neg c1]
  have c2 : ¬ hasDup arrs = true := by rw [hasDup_false arrs hnd]; simp
  rw [if_neg c2]
  by_cases c3 : arrs.any (fun a => !(s.arrays.contains a)) = true
  · rw [if_pos c3]
    exact NI_throw_bind (by decide) _
  · rw [if_neg c3]
    have hNIeng : NI (swapEngine s.pool s.ticks arrs z amt (defaultLimit z lim)) := by
      have heq := engine_cong (z := z) (lim := defaultLimit z lim) (W := arrs ++ bitStarts s.pool) (W' := arrs) hI hamt
        (fun a ha => List.mem_append_left _ ha) (fun a _ hn => hcover a hn)
      rw [← heq]
      exact engine_noiseq hI hamt (fun a ha => List.mem_append_right _ (mem_bitStarts ha))
    refine NI_bind hNIeng (fun r _ => ?_)
    by_cases c4 : r.amountOut < mo
    · rw [if_pos c4]
      exact NI_throw_bind (by decide) _
    · rw [if_neg c4]
      by_cases c5 : r.amountIn + r.fee > U64_MAX
      · rw [if_pos c5]
        exact NI_throw_bind (by decide) _
      · rw [if_neg c5]
        split
        · refine NI_bind (NI_toVault _ _ _ _) (fun s2 _ => ?_)
          split
          · exact NI_bind (NI_fromVault _ _ _ _) (fun s3 _ => NI_pure _)
          · exact NI_bind (NI_pure _) (fun s3 _ => NI_pure _)
        · refine NI_bind (NI_pure _) (fun s2 _ => ?_)
          split
          · exact NI_bind (NI_fromVault _ _ _ _) (fun s3 _ => NI_pure _)
          · exact NI_bind (NI_pure _) (fun s3 _ => NI_pure _)

theorem doSwap_cong {s : State} (hI : Inv s) {o : Nat} {z : Bool} {amt mo lim : Nat} {arrs : List Int} (hamt : amt ≤ U128_MAX)
    (hnd : arrs.Nodup) (hlen : arrs.length ≤ 3) (hex : ∀ a ∈ arrs, a ∈ s.arrays) :
    doSwap s o z amt mo lim arrs = doSwap s o z amt mo lim (arrs.filter (fun a => decide (a ∈ needed s z (defaultLimit z lim)))) := by
  have hM : MAX_SWAP_ARRAYS = 3 := rfl
  have hlen' := List.length_filter_le (fun a => decide (a ∈ needed s z (defaultLimit z lim))) arrs
  have hnd' : (arrs.filter (fun a => decide (a ∈ needed s z (defaultLimit z lim)))).Nodup := List.Pairwise.filter _ hnd
  unfold doSwap
  try dsimp only
  have c1 : ¬ arrs.length > MAX_SWAP_ARRAYS := by omega
  have c1' : ¬ (arrs.filter (fun a => decide (a ∈ needed s z (defaultLimit z lim)))).length > MAX_SWAP_ARRAYS := by omega
  have c2 : ¬ hasDup arrs = true := by rw [hasDup_false arrs hnd]; simp
  have c2' : ¬ hasDup (arrs.filter (fun a => decide (a ∈ needed s z (defaultLimit z lim)))) = true := by
    rw [hasDup_false _ hnd']; simp
  have c3 : ¬ arrs.any (fun a => !(s.arrays.contains a)) = true := by
    intro hh
    obtain ⟨a, ha, hp⟩ := List.any_eq_true.mp hh
    have := contains_iff.mpr (hex a ha)
    rw [this] at hp
    exact absurd hp (by decide)
  have c3' : ¬ (arrs.filter (fun a => decide (a ∈ needed s z (defaultLimit z lim)))).any (fun a => !(s.arrays.contains a)) = true := by
    intro hh
    obtain ⟨a, ha, hp⟩ := List.any_eq_true.mp hh
    have := contains_iff.mpr (hex a (List.mem_filter.mp ha).1)
    rw [this] at hp
    exact absurd hp (by decide)
  rw [if_neg c1, if_neg c1', if_neg c2, if_neg c2', if_neg c3, if_neg c3']
  have hee := engine_cong (z := z) (lim := defaultLimit z lim) (W := arrs) (W' := arrs.filter (fun a => decide (a ∈ needed s z (defaultLimit z lim)))) hI hamt
    (fun a ha => (List.mem_filter.mp ha).1)
    (fun a ha hn => List.mem_filter.mpr ⟨ha, by simpa using hn⟩)
  rw [hee]

theorem dispatchCheck_swap_eq {o : Nat} {z : Bool} {a m l : Nat} {arrs arrs' : List Int} (h : arrs.all fitsI32 = arrs'.all fitsI32) :
    dispatchCheck (Op.swap o z a m l arrs) = dispatchCheck (Op.swap o z a m l arrs') := by
  have hargs : argsOk (Op.swap o z a m l arrs) = argsOk (Op.swap o z a m l arrs') := by
    simp only [argsOk, h]
  unfold dispatchCheck
  rw [hargs]

theorem fits_of_array {s : State} (hI1 : Inv1 s) (hI : Inv s) {a : Int} (ha : a ∈ s.arrays) : fitsI32 a = true := by
  obtain ⟨_, h2, h3⟩ := hI1.1 a ha
  have hs := span_le_20000 hI.tier
  unfold fitsI32 I32_MIN I32_MAX
  simp only [decide_eq_true_eq]
  unfold MIN_TICK MAX_TICK at *
  omega

theorem swap_ignores_core {s : State} (hI : Inv s) (hI1 : Inv1 s) {o : Nat} {z : Bool} {amt mo lim : Nat} {arrs : List Int}
    (hnd : arrs.Nodup) (hlen : arrs.length ≤ 3) (hex : ∀ a ∈ arrs, a ∈ s.arrays) :
    step s (.swap o z amt mo lim arrs) =
      step s (.swap o z amt mo lim (arrs.filter (fun a => decide (a ∈ needed s z (defaultLimit z lim))))) := by
  have h1 : arrs.all fitsI32 = true := List.all_eq_true.mpr (fun a ha => fits_of_array hI1 hI (hex a ha))
  have h2 : (arrs.filter (fun a => decide (a ∈ needed s z (defaultLimit z lim)))).all fitsI32 = true :=
    List.all_eq_true.mpr (fun a ha => fits_of_array hI1 hI (hex a (List.mem_filter.mp ha).1))
  have hd := dispatchCheck_swap_eq (o := o) (z := z) (a := amt) (m := mo) (l := lim)
    (arrs := arrs) (arrs' := arrs.filter (fun a => decide (a ∈ needed s z (defaultLimit z lim)))) (by rw [h1, h2])
  unfold step
  rw [hd]
  apply bind_congr_ok
  intro u hu
  have hamt : amt ≤ U128_MAX := by
    have := dispatch_swap hu
    have h2 : U64_MAX ≤ U128_MAX := by decide
    omega
  exact doSwap_cong hI hamt hnd hlen hex

theorem swap_has_its_core {s : State} (hI : Inv s) {o : Nat} {z : Bool} {amt mo lim : Nat} {arrs : List Int}
    (hlen : arrs.length ≤ 3) (hnd : arrs.Nodup) (hcover : ∀ a ∈ needed s z (defaultLimit z lim), a ∈ arrs) :
    step s (.swap o z amt mo lim arrs) ≠ Except.error Err.InvalidTickArraySequence := by
  intro hbad
  have hNI : NI (step s (Op.swap o z amt mo lim arrs)) := by
    unfold step
    refine NI_bind ?_ (fun u hu => ?_)
    · unfold dispatchCheck
      by_cases hc : (!argsOk (Op.swap o z amt mo lim arrs)) = true
      · rw [if_pos hc]
        first
          | exact NI_throw (by decide)
          | exact NI_throw_bind (by decide) _
      · rw [if_neg hc]
        first
          | exact NI_pure _
          | exact NI_bind (NI_pure _) (fun _ _ => NI_pure _)
    · have hamt : amt ≤ U128_MAX := by
        have := dispatch_swap hu
        have h2 : U64_MAX ≤ U128_MAX := by decide
        omega
      exact NI_doSwap hI hamt hlen hnd hcover
  exact hNI _ hbad rfl

end RomeDexClmmState.Proof
