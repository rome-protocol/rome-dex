-- The proofs about the state machine, part thirty: the arrays a swap's walk reads are a prefix of the arrays `needed` names. A statement about any predicate on lists of arrays that holds of every cover of
-- a sorted list `N`, is carried from a list that lacks an element `b` of `N` to any list that agrees with it before `b`, and does not tell lists that agree on `N` apart: it holds of a list exactly when
-- the list contains the first `k` elements of `N`, for one `k` (`comb_prefix`). The swap call is shown to return exactly when the engine is not refused for an array, and the statement follows.
import RomeDexClmmState.ProofBar3
import RomeDexClmmState.ProofSwFinal

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem mem_filter_iff_of_mem {N V : List Int} {a : Int} (ha : a ∈ N) : (a ∈ N.filter (fun x => decide (x ∈ V))) ↔ a ∈ V := by
  rw [List.mem_filter]
  simp [ha]

theorem cons_agree {W : List Int} {b : Int} (hbW : b ∈ W) (a : Int) : (a ∈ W ↔ a ∈ b :: W) := by
  constructor
  · intro h
    exact List.mem_cons_of_mem _ h
  · intro h
    rcases List.mem_cons.mp h with h | h
    · rw [h]
      exact hbW
    · exact h

theorem cons_iff' {a b : Int} {W W' : List Int} (h : a ∈ W ↔ a ∈ W') : (a ∈ b :: W ↔ a ∈ b :: W') := by
  simp [h]

theorem comb_prefix (R : Int → Int → Prop) (hasym : ∀ a b, R a b → ¬ R b a) :
    ∀ (N : List Int), N.Pairwise R → ∀ (Ok : List Int → Prop),
      (∀ W, (∀ a ∈ N, a ∈ W) → Ok W) →
      (∀ W W' b, b ∈ N → b ∉ W → (∀ a, R a b → (a ∈ W ↔ a ∈ W')) → Ok W → Ok W') →
      (∀ W W', (∀ a ∈ N, (a ∈ W ↔ a ∈ W')) → (Ok W ↔ Ok W')) →
      ∃ k, k ≤ N.length ∧ ∀ W, Ok W ↔ ∀ a ∈ N.take k, a ∈ W := by
  intro N
  induction N with
  | nil =>
    intro _ Ok H1 _ _
    refine ⟨0, Nat.le_refl _, fun W => ?_⟩
    constructor
    · intro _ a ha
      simp at ha
    · intro _
      exact H1 W (fun a ha => by simp at ha)
  | cons b N' ih =>
    intro hN Ok H1 H2 H3
    obtain ⟨hbN', hN'⟩ := List.pairwise_cons.mp hN
    have hnotR : ∀ a ∈ b :: N', ¬ R a b := by
      intro a ha h
      rcases List.mem_cons.mp ha with h0 | ha'
      · rw [h0] at h
        exact hasym b b h h
      · exact hasym _ _ h (hbN' a ha')
    by_cases hA : ∃ W₀, b ∉ W₀ ∧ Ok W₀
    · refine ⟨0, Nat.zero_le _, fun W => ?_⟩
      obtain ⟨W₀, hbW₀, hOk₀⟩ := hA
      have hall : ∀ V, Ok V := by
        intro V
        have hW₀' : Ok ((b :: N').filter (fun x => decide (x ∈ W₀))) :=
          (H3 W₀ _ (fun a ha => (mem_filter_iff_of_mem ha).symm)).mp hOk₀
        have hbW₀' : b ∉ (b :: N').filter (fun x => decide (x ∈ W₀)) := by
          intro h
          exact hbW₀ ((mem_filter_iff_of_mem List.mem_cons_self).mp h)
        have hV' : Ok ((b :: N').filter (fun x => decide (x ∈ V))) :=
          H2 _ _ b List.mem_cons_self hbW₀'
            (fun a hR => ⟨fun h => absurd hR (hnotR a (List.mem_filter.mp h).1), fun h => absurd hR (hnotR a (List.mem_filter.mp h).1)⟩) hW₀'
        exact (H3 V _ (fun a ha => (mem_filter_iff_of_mem ha).symm)).mpr hV'
      constructor
      · intro _ a ha
        simp at ha
      · intro _
        exact hall W
    · have hno : ∀ W₀, b ∉ W₀ → ¬ Ok W₀ := fun W₀ h hok => hA ⟨W₀, h, hok⟩
      have H1' : ∀ W, (∀ a ∈ N', a ∈ W) → Ok (b :: W) := by
        intro W hW
        refine H1 (b :: W) (fun a ha => ?_)
        rcases List.mem_cons.mp ha with h | h
        · rw [h]
          exact List.mem_cons_self
        · exact List.mem_cons_of_mem _ (hW a h)
      have H2' : ∀ W W' b', b' ∈ N' → b' ∉ W → (∀ a, R a b' → (a ∈ W ↔ a ∈ W')) → Ok (b :: W) → Ok (b :: W') := by
        intro W W' b' hb'N hb'W hag hok
        have hne : b' ≠ b := by
          intro e
          have h1 := hbN' b' hb'N
          rw [e] at h1
          exact hasym b b h1 h1
        refine H2 (b :: W) (b :: W') b' (List.mem_cons_of_mem _ hb'N) ?_ (fun a hR => cons_iff' (hag a hR)) hok
        intro h
        rcases List.mem_cons.mp h with h | h
        · exact hne h
        · exact hb'W h
      have H3' : ∀ W W', (∀ a ∈ N', (a ∈ W ↔ a ∈ W')) → (Ok (b :: W) ↔ Ok (b :: W')) := by
        intro W W' hag
        refine H3 (b :: W) (b :: W') (fun a ha => ?_)
        rcases List.mem_cons.mp ha with h | h
        · rw [h]
          simp
        · exact cons_iff' (hag a h)
      obtain ⟨k', hk', hOk'⟩ := ih hN' (fun W => Ok (b :: W)) H1' H2' H3'
      refine ⟨k' + 1, ?_, fun W => ?_⟩
      · simp only [List.length_cons]
        omega
      · have hcons : (b :: N').take (k' + 1) = b :: N'.take k' := rfl
        rw [hcons]
        constructor
        · intro hok
          have hbW : b ∈ W := Classical.byContradiction (fun h => hno W h hok)
          have hok2 : Ok (b :: W) := (H3 W (b :: W) (fun a _ => cons_agree hbW a)).mp hok
          have hh := (hOk' W).mp hok2
          intro a ha
          rcases List.mem_cons.mp ha with h | h
          · rw [h]
            exact hbW
          · exact hh a h
        · intro hcov
          have hbW : b ∈ W := hcov b List.mem_cons_self
          have htail : ∀ a ∈ N'.take k', a ∈ W := fun a ha => hcov a (List.mem_cons_of_mem _ ha)
          have hok2 : Ok (b :: W) := (hOk' W).mpr htail
          exact (H3 W (b :: W) (fun a _ => cons_agree hbW a)).mpr hok2

theorem swap_prefix_core {s : State} (h : Reachable s) {z : Bool} {amt L : Nat} (hamt : amt ≤ U128_MAX) :
    ∃ k, k ≤ (needed s z L).length ∧ ∀ W : List Int,
      (swapEngine s.pool s.ticks W z amt L ≠ Except.error Err.InvalidTickArraySequence ↔ ∀ a ∈ (needed s z L).take k, a ∈ W) := by
  have hI := reachable_inv h
  refine comb_prefix (SBef z) (fun a b h1 => sbef_asym z h1) (needed s z L) (needed_sorted hI z L)
    (fun W => swapEngine s.pool s.ticks W z amt L ≠ Except.error Err.InvalidTickArraySequence) ?_ ?_ ?_
  · intro W hW
    exact engine_ni_cover hI hamt hW
  · intro W W' b hb hbW hag hok
    have e := engine_bar_needed hI hamt hb hbW hag hok
    show swapEngine s.pool s.ticks W' z amt L ≠ Except.error Err.InvalidTickArraySequence
    rw [← e]
    exact hok
  · intro W W' hag
    show swapEngine s.pool s.ticks W z amt L ≠ Except.error Err.InvalidTickArraySequence ↔ swapEngine s.pool s.ticks W' z amt L ≠ Except.error Err.InvalidTickArraySequence
    rw [engine_agree hI hamt hag]

theorem NI_doSwap_eng {s : State} {o : Nat} {z : Bool} {amt mo lim : Nat} {arrs : List Int}
    (hlen : arrs.length ≤ 3) (hnd : arrs.Nodup)
    (hE : NI (swapEngine s.pool s.ticks arrs z amt (defaultLimit z lim))) : NI (doSwap s o z amt mo lim arrs) := by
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
    refine NI_bind hE (fun r _ => ?_)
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

theorem NI_step_swap_eng {s : State} {o : Nat} {z : Bool} {amt mo lim : Nat} {arrs : List Int}
    (hlen : arrs.length ≤ 3) (hnd : arrs.Nodup)
    (hE : NI (swapEngine s.pool s.ticks arrs z amt (defaultLimit z lim))) : NI (step s (Op.swap o z amt mo lim arrs)) := by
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
  · exact NI_doSwap_eng hlen hnd hE

theorem step_ok_iff_engine {s : State} (h : Reachable s) (hcap : s.pool.posLiq < 2 ^ 127) {o : Nat} {z : Bool} {amt lim : Nat} {arrs : List Int}
    (hamt : 0 < amt ∧ amt ≤ U64_MAX) (hlimT : lim < 2 ^ 128) (hlim : validLimit s z (defaultLimit z lim))
    (hnd : arrs.Nodup) (hlen : arrs.length ≤ 3) (hex : ∀ a ∈ arrs, a ∈ s.arrays) (hfund : amt ≤ balTok (balOf s.bal o) (tokIn z)) :
    (∃ s' out, step s (Op.swap o z amt 0 lim arrs) = Except.ok (s', out)) ↔
      swapEngine s.pool s.ticks arrs z amt (defaultLimit z lim) ≠ Except.error Err.InvalidTickArraySequence := by
  constructor
  · rintro ⟨s', out, hs⟩
    obtain ⟨_, hd⟩ := step_swap_ok hs
    obtain ⟨r, hr, _⟩ := doSwap_ok hd
    intro he
    rw [hr] at he
    cases he
  · intro hE
    have hne := sw_step_ne h hcap (o := o) (z := z) (arrs := arrs) hamt hlimT hlim hex hfund
    have hNIE : NI (swapEngine s.pool s.ticks arrs z amt (defaultLimit z lim)) := by
      intro e he heq
      apply hE
      rw [he, heq]
    have hNI := NI_step_swap_eng (s := s) (o := o) (mo := 0) hlen hnd hNIE
    cases hs : step s (Op.swap o z amt 0 lim arrs) with
    | ok r => exact ⟨r.1, r.2, rfl⟩
    | error e =>
      exfalso
      exact hNI e hs (hne e hs)

theorem leastWith_eq : ∀ (n : Nat) (p : Nat → Bool) (m : Nat), m ≤ n → p m = true → (∀ j, j < m → p j = false) → leastWith p n = m := by
  intro n
  induction n with
  | zero =>
    intro p m hm hp hj
    have h0 : m = 0 := by omega
    subst h0
    simp [leastWith]
  | succ n ih =>
    intro p m hm hp hj
    cases m with
    | zero =>
      simp [leastWith, hp]
    | succ m' =>
      have h0 : p 0 = false := hj 0 (by omega)
      have e := ih (fun k => p (k + 1)) m' (by omega) hp (fun j hjm => hj (j + 1) (by omega))
      simp [leastWith, h0, e]

theorem notRefusal_iff {α : Type} (r : M α) : (!isArrayRefusal r) = true ↔ r ≠ Except.error Err.InvalidTickArraySequence := by
  cases r with
  | error e => cases e <;> first | simp [isArrayRefusal] | (constructor <;> intro hh <;> simp_all [isArrayRefusal])
  | ok v => simp [isArrayRefusal]

theorem le_of_take_sub : ∀ (N : List Int), N.Nodup → ∀ (k0 k : Nat), k0 ≤ N.length → (∀ a ∈ N.take k0, a ∈ N.take k) → k0 ≤ k := by
  intro N
  induction N with
  | nil =>
    intro _ k0 k hk0 _
    simp only [List.length_nil] at hk0
    omega
  | cons b N' ih =>
    intro hnd k0 k hk0 hsub
    have hnd' := List.nodup_cons.mp hnd
    cases k0 with
    | zero => omega
    | succ k0' =>
      cases k with
      | zero =>
        exfalso
        have hb : b ∈ (b :: N').take (k0' + 1) := by simp
        have := hsub b hb
        simp at this
      | succ k' =>
        have hk0' : k0' ≤ N'.length := by simp only [List.length_cons] at hk0; omega
        have key : k0' ≤ k' := by
          refine ih hnd'.2 k0' k' hk0' (fun a ha => ?_)
          have haN : a ∈ N' := List.mem_of_mem_take ha
          have h1 : a ∈ (b :: N').take (k0' + 1) := by
            simp only [List.take_succ_cons, List.mem_cons]
            exact Or.inr ha
          have h2 := hsub a h1
          simp only [List.take_succ_cons, List.mem_cons] at h2
          rcases h2 with h3 | h3
          · subst h3
            exact absurd haN hnd'.1
          · exact h3
        omega

theorem swap_prefix_main (s : State) (h : Reachable s) (hcap : s.pool.posLiq < 2 ^ 127)
    (o : Nat) (z : Bool) (amt lim : Nat)
    (hamt : 0 < amt ∧ amt ≤ U64_MAX) (hlimT : lim < 2 ^ 128) (hlim : validLimit s z (default_limit z lim))
    (hfund : amt ≤ balTok (balOf s.bal o) (tokIn z)) :
    arraysForAmount s z amt (default_limit z lim) ≤ (needed s z (default_limit z lim)).length ∧
      ∀ arrs : List Int, arrs.Nodup → arrs.length ≤ 3 → (∀ a ∈ arrs, a ∈ s.arrays) →
        ((∃ s' out, step s (.swap o z amt 0 lim arrs) = Except.ok (s', out)) ↔
          ∀ a ∈ (needed s z (default_limit z lim)).take (arraysForAmount s z amt (default_limit z lim)), a ∈ arrs) := by
  have hamt' : amt ≤ U128_MAX := by
    have h1 := hamt.2
    have h2 : U64_MAX ≤ U128_MAX := by decide
    omega
  obtain ⟨k, hk, hiff⟩ := swap_prefix_core h (z := z) (amt := amt) (L := defaultLimit z lim) hamt'
  have hsorted := needed_sorted (reachable_inv h) z (defaultLimit z lim)
  have hnd : (needed s z (defaultLimit z lim)).Nodup :=
    List.Pairwise.imp (fun {a b} hab => by intro e; subst e; exact sbef_asym z hab hab) hsorted
  have e : arraysForAmount s z amt (defaultLimit z lim) = k := by
    unfold arraysForAmount
    refine leastWith_eq _ _ k hk ?_ ?_
    · exact (notRefusal_iff _).mpr ((hiff ((needed s z (defaultLimit z lim)).take k)).mpr (fun a ha => ha))
    · intro j hj
      refine Bool.eq_false_iff.mpr (fun hp => ?_)
      have h1 := (hiff ((needed s z (defaultLimit z lim)).take j)).mp ((notRefusal_iff _).mp hp)
      have h2 := le_of_take_sub _ hnd k j hk h1
      omega
  have e' : arraysForAmount s z amt (default_limit z lim) = k := e
  refine ⟨by rw [e']; exact hk, fun arrs hnd' hlen hex => ?_⟩
  rw [e', step_ok_iff_engine h hcap hamt hlimT hlim hnd' hlen hex hfund]
  exact hiff arrs

end RomeDexClmmState.Proof
