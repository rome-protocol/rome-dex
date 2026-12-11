-- The proofs about the state machine, part three: the invariant of the structure (positions, ticks, bitmap, liquidity, price), and that every call but a swap keeps it.
import RomeDexClmmState.ProofModify

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- What every reachable state satisfies, as a statement about the four parts of the state it is about. -/
structure InvP (pool : Pool) (ticks : Int → Tick) (ps : List Position) (arrays : List Int) : Prop where
  tier : IsTier pool.spacing
  nodup : ps.Pairwise (fun a b => ¬ SameKey a b)
  posOk : ∀ p ∈ ps, p.lo < p.hi ∧ MIN_TICK < p.lo ∧ p.hi < MAX_TICK ∧ p.lo % (pool.spacing : Int) = 0 ∧
    p.hi % (pool.spacing : Int) = 0 ∧ p.liq ≤ U128_MAX ∧
    (0 < p.liq → tickArrayStartIndex p.lo pool.spacing ∈ arrays ∧ tickArrayStartIndex p.hi pool.spacing ∈ arrays)
  gross : ∀ t, (ticks t).gross = sumN ps (fun r => if r.lo = t ∨ r.hi = t then r.liq else 0)
  net : ∀ t, (ticks t).net = (sumN ps (fun r => if r.lo = t then r.liq else 0) : Int) - (sumN ps (fun r => if r.hi = t then r.liq else 0) : Int)
  bitmap : ∀ a, arrayInitialized pool a = true ↔ ∃ t, tickArrayStartIndex t pool.spacing = a ∧ 0 < (ticks t).gross
  liq : pool.liq = sumN ps (fun r => if r.lo ≤ pool.cur ∧ pool.cur < r.hi then r.liq else 0) ∧ pool.liq ≤ U128_MAX
  posLiq : pool.posLiq = sumN ps (fun r => r.liq) ∧ pool.posLiq ≤ U128_MAX
  price : MIN_TICK ≤ pool.cur ∧ pool.cur ≤ MAX_TICK ∧ MIN_SQRT_PRICE ≤ pool.sqrtP ∧ pool.sqrtP ≤ MAX_SQRT_PRICE ∧
    sqrtAt pool.cur ≤ pool.sqrtP ∧ (pool.cur < MAX_TICK → pool.sqrtP ≤ sqrtAt (pool.cur + 1))
  arrs : arrays.Nodup ∧ ∀ a ∈ arrays, a % spanOf pool.spacing = 0

def Inv (s : State) : Prop := InvP s.pool s.ticks s.positions s.arrays

theorem Inv.congr {s s' : State} (hp : s'.pool = s.pool) (ht : s'.ticks = s.ticks) (hq : s'.positions = s.positions)
    (ha : s'.arrays = s.arrays) (h : Inv s) : Inv s' := by
  unfold Inv at *
  rw [hp, ht, hq, ha]
  exact h

/-! Sums. -/

theorem sumN_pos_exists {ps : List Position} {f : Position → Nat} (h : 0 < sumN ps f) : ∃ q ∈ ps, 0 < f q := by
  induction ps with
  | nil => exact absurd h (by simp [sumN_nil])
  | cons a rest ih =>
    rw [sumN_cons] at h
    by_cases ha : 0 < f a
    · exact ⟨a, List.mem_cons_self, ha⟩
    · have : 0 < sumN rest f := by omega
      obtain ⟨q, hq, hf⟩ := ih this
      exact ⟨q, List.mem_cons_of_mem _ hq, hf⟩

theorem sumN_zero_of {ps : List Position} {f : Position → Nat} (h : sumN ps f = 0) : ∀ q ∈ ps, f q = 0 := by
  intro q hq
  have := sumN_le_of_mem (f := f) hq
  omega

/-- A tick that holds liquidity is aligned, inside the band, and in an array that exists. -/
theorem gross_pos_facts {pool : Pool} {ticks : Int → Tick} {ps : List Position} {arrays : List Int} (h : InvP pool ticks ps arrays)
    {t : Int} (ht : 0 < (ticks t).gross) :
    t % (pool.spacing : Int) = 0 ∧ MIN_TICK < t ∧ t < MAX_TICK ∧ tickArrayStartIndex t pool.spacing ∈ arrays := by
  rw [h.gross t] at ht
  obtain ⟨q, hq, hf⟩ := sumN_pos_exists ht
  obtain ⟨a1, a2, a3, a4, a5, a6, a7⟩ := h.posOk q hq
  by_cases hc : q.lo = t ∨ q.hi = t
  · rw [if_pos hc] at hf
    rcases hc with hc | hc
    · subst hc; exact ⟨a4, a2, by omega, (a7 hf).1⟩
    · subst hc; exact ⟨a5, by omega, a3, (a7 hf).2⟩
  · rw [if_neg hc] at hf; exact absurd hf (by omega)

/-! The first state. -/

theorem checkPoolParams_ok {fee sp p : Nat} {u : Unit} (h : checkPoolParams fee sp p = Except.ok u) :
    IsTier sp ∧ MIN_SQRT_PRICE ≤ p ∧ p ≤ MAX_SQRT_PRICE := by
  unfold checkPoolParams at h
  split at h
  · exact (throw_ne_ok h).elim
  · rename_i h1
    split at h
    · exact (throw_ne_ok h).elim
    · rename_i h2
      refine ⟨tier_of_pools fee sp (by simpa using h1), ?_⟩
      exact Decidable.not_not.mp h2

theorem inv_init {w : World} {p : Nat} {s : State} (h : initPool w p = Except.ok s) : Inv s := by
  unfold initPool at h
  obtain ⟨_, h1, h⟩ := bind_ok h
  obtain ⟨htier, hp1, hp2⟩ := checkPoolParams_ok h1
  obtain ⟨cur, h2, h⟩ := bind_ok h
  have e := pure_ok h
  subst e
  obtain ⟨hc1, hc2, hc3, hc4, hc5, _⟩ := tickAt_spec (tickAtSqrtE_ok h2).2.2
  refine ⟨htier, List.Pairwise.nil, fun q hq => absurd hq (by simp), fun t => rfl, fun t => rfl, ?_, ⟨rfl, Nat.zero_le _⟩, ⟨rfl, Nat.zero_le _⟩, ?_, ?_⟩
  · intro a
    constructor
    · intro hb
      unfold arrayInitialized at hb
      split at hb
      · exact absurd hb (by simp)
      · simp at hb
    · rintro ⟨t, _, ht⟩
      exact absurd ht (by simp)
  · exact ⟨hc1, hc2, hp1, hp2, hc3, fun hlt => Nat.le_of_lt (hc4 hlt)⟩
  · exact ⟨List.nodup_nil, fun a ha => absurd ha (by simp)⟩

end RomeDexClmmState.Proof
