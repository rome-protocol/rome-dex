-- The proofs about the state machine, part eleven: what a returned swap says, read off the engine and the loop.
import RomeDexClmmState.ProofList

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem step_swap_ok {s s' : State} {o : Nat} {z : Bool} {amt mo lim : Nat} {arrs : List Int} {out : Out}
    (h : step s (Op.swap o z amt mo lim arrs) = Except.ok (s', out)) :
    amt ≤ U128_MAX ∧ doSwap s o z amt mo lim arrs = Except.ok (s', out) := by
  unfold step at h
  obtain ⟨u, hd, h⟩ := bind_ok h
  simp only [stepOp] at h
  refine ⟨?_, h⟩
  have := dispatch_swap hd
  have h2 : U64_MAX ≤ U128_MAX := by decide
  omega

/-- Everything a returned swap tells, in one place. -/
theorem swap_facts {s s' : State} (hI : Inv s) {o : Nat} {z : Bool} {amt mo lim : Nat} {arrs : List Int} {ain fee aout : Nat} {ks : List Step} {crossed : List Int}
    (h : step s (Op.swap o z amt mo lim arrs) = Except.ok (s', Out.swap z ain fee aout ks crossed)) :
    ∃ st : SwapSt, LI s z (defaultLimit z lim) amt st ∧ ain + fee ≤ amt ∧ mo ≤ aout ∧ s'.pool.sqrtP = st.sqrtP ∧
      s'.pool.cur = max MIN_TICK (min MAX_TICK st.tick) ∧ crossed = st.crossed ∧ st.crossings ≤ 16 ∧
      s'.vault (tokIn z) = s.vault (tokIn z) + (ain + fee) ∧ s'.vault (tokOut z) + aout = s.vault (tokOut z) := by
  obtain ⟨hamt, hd⟩ := step_swap_ok h
  obtain ⟨r, hr, _, _, _, hmo, hpool, hticks, hpos, harr, hout, hv1, hv2⟩ := doSwap_ok hd
  simp only [Out.swap.injEq] at hout
  obtain ⟨_, h1, h2, h3, h4, h5⟩ := hout
  obtain ⟨st, hl, hli, e1, e2, e3, e4, e5, e6, e7, e8, e9, e10⟩ := swapEngine_ok hI hamt hr
  have hsq : s'.pool.sqrtP = st.sqrtP := by rw [hpool]; exact e4
  have hcur : s'.pool.cur = max MIN_TICK (min MAX_TICK st.tick) := by rw [hpool]; exact e5
  have hlam := hli.amt
  refine ⟨st, hli, ?_, ?_, hsq, hcur, ?_, e10, ?_, ?_⟩
  · rw [h1, h2, e1, e2]; omega
  · rw [h3]; exact hmo
  · rw [h5, e9]
  · rw [hv1, h1, h2]
  · rw [h3]; exact hv2

end RomeDexClmmState.Proof
