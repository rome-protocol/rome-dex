-- The proofs about the state machine, part seven: the liquidity in range at a tick, as a sum over the positions.
import RomeDexClmmState.ProofNext

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-- The liquidity of the positions whose range holds the tick `x`. -/
def Lsum (ps : List Position) (x : Int) : Nat := sumN ps (fun r => if r.lo ≤ x ∧ x < r.hi then r.liq else 0)

theorem sumN_add (ps : List Position) (f g : Position → Nat) : sumN ps (fun r => f r + g r) = sumN ps f + sumN ps g := by
  induction ps with
  | nil => rfl
  | cons a rest ih => rw [sumN_cons, sumN_cons, sumN_cons, ih]; omega

theorem sumN_zero_fn (ps : List Position) : sumN ps (fun _ => 0) = 0 := by
  induction ps with
  | nil => rfl
  | cons a rest ih => rw [sumN_cons, ih]

/-- A position with liquidity has both its bounds initialized. -/
theorem bounds_init {pool : Pool} {ticks : Int → Tick} {ps : List Position} {arrays : List Int} (h : InvP pool ticks ps arrays)
    {q : Position} (hq : q ∈ ps) (hl : 0 < q.liq) : 0 < (ticks q.lo).gross ∧ 0 < (ticks q.hi).gross := by
  constructor
  · rw [h.gross q.lo]
    have := sumN_le_of_mem (f := fun r => if r.lo = q.lo ∨ r.hi = q.lo then r.liq else 0) hq
    simp at this
    omega
  · rw [h.gross q.hi]
    have := sumN_le_of_mem (f := fun r => if r.lo = q.hi ∨ r.hi = q.hi then r.liq else 0) hq
    simp at this
    omega

/-- With no initialized tick in `(b, a]`, the liquidity in range is the same at `a` and at `b`. -/
theorem Lsum_eq {pool : Pool} {ticks : Int → Tick} {ps : List Position} {arrays : List Int} (h : InvP pool ticks ps arrays)
    {a b : Int} (hba : b ≤ a) (hno : ∀ t, 0 < (ticks t).gross → ¬ (b < t ∧ t ≤ a)) : Lsum ps a = Lsum ps b := by
  unfold Lsum
  apply sumN_congr
  intro q hq
  by_cases hl : 0 < q.liq
  · obtain ⟨i1, i2⟩ := bounds_init h hq hl
    have n1 := hno _ i1
    have n2 := hno _ i2
    obtain ⟨p1, _⟩ := h.posOk q hq
    show (if q.lo ≤ a ∧ a < q.hi then q.liq else 0) = (if q.lo ≤ b ∧ b < q.hi then q.liq else 0)
    split <;> split <;> omega
  · have : q.liq = 0 := by omega
    simp [this]

/-- With no initialized tick at or below `x`, nothing is in range at `x`. -/
theorem Lsum_zero_below {pool : Pool} {ticks : Int → Tick} {ps : List Position} {arrays : List Int} (h : InvP pool ticks ps arrays)
    {x : Int} (hno : ∀ t, 0 < (ticks t).gross → ¬ t ≤ x) : Lsum ps x = 0 := by
  unfold Lsum
  have : sumN ps (fun r => if r.lo ≤ x ∧ x < r.hi then r.liq else 0) = sumN ps (fun _ => 0) := by
    apply sumN_congr
    intro q hq
    by_cases hl : 0 < q.liq
    · obtain ⟨i1, _⟩ := bounds_init h hq hl
      have := hno _ i1
      show (if q.lo ≤ x ∧ x < q.hi then q.liq else 0) = 0
      split <;> omega
    · have : q.liq = 0 := by omega
      simp [this]
  rw [this]
  exact sumN_zero_fn ps

/-- With no initialized tick above `x`, nothing is in range at `x`. -/
theorem Lsum_zero_above {pool : Pool} {ticks : Int → Tick} {ps : List Position} {arrays : List Int} (h : InvP pool ticks ps arrays)
    {x : Int} (hno : ∀ t, 0 < (ticks t).gross → ¬ x < t) : Lsum ps x = 0 := by
  unfold Lsum
  have : sumN ps (fun r => if r.lo ≤ x ∧ x < r.hi then r.liq else 0) = sumN ps (fun _ => 0) := by
    apply sumN_congr
    intro q hq
    by_cases hl : 0 < q.liq
    · obtain ⟨_, i2⟩ := bounds_init h hq hl
      have := hno _ i2
      show (if q.lo ≤ x ∧ x < q.hi then q.liq else 0) = 0
      split <;> omega
    · have : q.liq = 0 := by omega
      simp [this]
  rw [this]
  exact sumN_zero_fn ps

/-- Crossing a tick moves the liquidity in range by that tick's net: `L(x) + (Σ hi = x) = L(x-1) + (Σ lo = x)`. -/
theorem Lsum_shift {pool : Pool} {ticks : Int → Tick} {ps : List Position} {arrays : List Int} (h : InvP pool ticks ps arrays) (x : Int) :
    (Lsum ps x : Int) = (Lsum ps (x - 1) : Int) + (ticks x).net := by
  have hn := h.net x
  have key : sumN ps (fun r => (if r.lo ≤ x ∧ x < r.hi then r.liq else 0) + (if r.hi = x then r.liq else 0)) =
      sumN ps (fun r => (if r.lo ≤ x - 1 ∧ x - 1 < r.hi then r.liq else 0) + (if r.lo = x then r.liq else 0)) := by
    apply sumN_congr
    intro q hq
    obtain ⟨p1, _⟩ := h.posOk q hq
    show (if q.lo ≤ x ∧ x < q.hi then q.liq else 0) + (if q.hi = x then q.liq else 0) =
      (if q.lo ≤ x - 1 ∧ x - 1 < q.hi then q.liq else 0) + (if q.lo = x then q.liq else 0)
    split <;> split <;> split <;> split <;> omega
  rw [sumN_add, sumN_add] at key
  unfold Lsum
  rw [hn]
  omega

end RomeDexClmmState.Proof
