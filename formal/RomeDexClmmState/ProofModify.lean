-- The proofs about the state machine, part two: what a returned tick update, bitmap update and `modify_position` leave behind.
import RomeDexClmmState.ProofBasic

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

theorem throw_bind {α β : Type} {e : Err} {f : α → M β} {b : β} (h : (throw e >>= f : M β) = Except.ok b) : False := by
  cases h

theorem pure_bind_ok {α β : Type} {a : α} {f : α → M β} {b : β} (h : (pure a >>= f : M β) = Except.ok b) : f a = Except.ok b := h

theorem contains_iff {l : List Int} {a : Int} : l.contains a = true ↔ a ∈ l := by
  simp

/-! Ticks. -/

theorem beq_zero_false {a : Nat} (ha : 0 < a) : (a == 0) = false := by
  first | (simp; omega) | (simpa using Nat.pos_iff_ne_zero.mp ha) | (cases h : (a == 0) <;> simp_all)

theorem beq_zero_true {a : Nat} (ha : a = 0) : (a == 0) = true := by
  subst ha; rfl

theorem flag_false (a b : Nat) (h : ((a == 0) != (b == 0)) = false) : (0 < a ↔ 0 < b) := by
  rcases Nat.eq_zero_or_pos a with ha | ha <;> rcases Nat.eq_zero_or_pos b with hb | hb
  · omega
  · rw [beq_zero_true ha, beq_zero_false hb] at h; exact absurd h (by decide)
  · rw [beq_zero_false ha, beq_zero_true hb] at h; exact absurd h (by decide)
  · omega

theorem flag_true (a b : Nat) (h : ((a == 0) != (b == 0)) = true) : (0 < a ↔ ¬ 0 < b) := by
  rcases Nat.eq_zero_or_pos a with ha | ha <;> rcases Nat.eq_zero_or_pos b with hb | hb
  · rw [beq_zero_true ha, beq_zero_true hb] at h; exact absurd h (by decide)
  · omega
  · omega
  · rw [beq_zero_false ha, beq_zero_false hb] at h; exact absurd h (by decide)


theorem tick_update_ok {t t' : Tick} {fl : Bool} {delta : Int} {isUpper : Bool} {idx cur : Int} {g0 g1 : Nat}
    (h : t.update delta isUpper idx cur g0 g1 = Except.ok (t', fl)) :
    (t'.gross : Int) = t.gross + delta ∧ t'.net = (if isUpper then t.net - delta else t.net + delta) ∧
    (fl = false → (0 < t'.gross ↔ 0 < t.gross)) ∧ (fl = true → (0 < t'.gross ↔ ¬ 0 < t.gross)) ∧
    (t.gross ≤ U128_MAX → t'.gross ≤ U128_MAX) := by
  unfold Tick.update at h
  obtain ⟨gA, h1, h⟩ := bind_ok h
  have ha := addLiqE_ok h1
  dsimp only at h
  repeat' (first | (exact (throw_bind h).elim) | (split at h))
  all_goals
    have h2 := pure_ok h
    simp only [Prod.mk.injEq] at h2
    obtain ⟨e1, e2⟩ := h2
    subst e1
    subst e2
    refine ⟨ha.1, ?_, ?_, ?_, ha.2⟩
    · simp_all
    · intro hf
      exact flag_false gA t.gross hf
    · intro hf
      exact flag_true gA t.gross hf

/-! Slots and arrays. -/

theorem arrayFor_ok {win : List Int} {tick : Int} {sp : Nat} {start : Int} (h : arrayFor win tick sp = Except.ok start) :
    start = tickArrayStartIndex tick sp ∧ start ∈ win := by
  unfold arrayFor at h
  dsimp only at h
  split at h
  · rename_i hc
    have e := pure_ok h
    subst e
    exact ⟨rfl, contains_iff.mp hc⟩
  · exact (throw_ne_ok h).elim

theorem readTick_ok {sp : Nat} {ticks : Int → Tick} {start tick : Int} {t : Tick} (h : readTick sp ticks start tick = Except.ok t) :
    t = ticks tick := by
  unfold readTick at h
  obtain ⟨_, _, h⟩ := bind_ok h
  exact (pure_ok h).symm

theorem writeTick_ok {sp : Nat} {ticks f : Int → Tick} {start tick : Int} {v : Tick} (h : writeTick sp ticks start tick v = Except.ok f) :
    f = fun x => if x = tick then v else ticks x := by
  unfold writeTick at h
  obtain ⟨_, _, h⟩ := bind_ok h
  exact (pure_ok h).symm

theorem updTick_ok {pool : Pool} {win : List Int} {delta : Int} {tk tk' : Int → Tick} {tick : Int} {isUpper : Bool} {t' : Tick} {fl : Bool}
    (h : updTick pool win delta tk tick isUpper = Except.ok (tk', t', fl)) :
    tickArrayStartIndex tick pool.spacing ∈ win ∧
    (tk tick).update delta isUpper tick pool.cur pool.fg0 pool.fg1 = Except.ok (t', fl) ∧
    tk' = fun x => if x = tick then t' else tk x := by
  unfold updTick at h
  obtain ⟨start, h1, h⟩ := bind_ok h
  obtain ⟨hs, hm⟩ := arrayFor_ok h1
  obtain ⟨t0, h2, h⟩ := bind_ok h
  have e0 := readTick_ok h2
  dsimp only at h
  obtain ⟨⟨t1, f1⟩, h3, h⟩ := bind_ok h
  dsimp only at h
  obtain ⟨tk1, h4, h⟩ := bind_ok h
  have e1 := writeTick_ok h4
  have e2 := pure_ok h
  simp only [Prod.mk.injEq] at e2
  obtain ⟨a1, a2, a3⟩ := e2
  subst a1; subst a2; subst a3
  refine ⟨by rw [← hs]; exact hm, ?_, e1⟩
  rw [← e0]; exact h3

theorem clearTick_ok {pool : Pool} {win : List Int} {tk tk' : Int → Tick} {tick : Int} {fl : Bool} {t : Tick}
    (htk : (tk tick).gross = t.gross ∧ (tk tick).net = t.net) (h : clearTick pool win tk tick fl t = Except.ok tk') :
    (∀ x, x ≠ tick → tk' x = tk x) ∧ (tk' tick).gross = t.gross ∧ (tk' tick).net = t.net := by
  unfold clearTick at h
  split at h
  · obtain ⟨_, _, h⟩ := bind_ok h
    have e := writeTick_ok h
    subst e
    refine ⟨fun x hx => by simp [hx], ?_, ?_⟩ <;> simp [Tick.clear]
  · have e := pure_ok h
    subst e
    exact ⟨fun x _ => rfl, htk.1, htk.2⟩

/-! The bitmap. -/

theorem arrayBit_some {p : Pool} {a : Int} {b : Nat} (h : arrayBit p a = some b) :
    a = firstArrayStart p + (b : Int) * spanOf p.spacing ∧ b < bitmapBits p ∧ 8 ≤ p.spacing := by
  unfold arrayBit at h
  split at h
  · exact nomatch h
  · rename_i hb
    dsimp only at h
    split at h
    · exact nomatch h
    · rename_i hr
      split at h
      · rename_i hlt
        have hb' := Option.some.inj h
        subst hb'
        have hmin : MIN_TIER_SPACING = 8 := rfl
        have hsp : 8 ≤ p.spacing := by
          unfold bitmapBits at hb
          split at hb
          · exact absurd rfl hb
          · omega
        have hspan : 0 < spanOf p.spacing := by
          unfold spanOf TICK_ARRAY_SIZE
          omega
        have hr' : ¬ (a - firstArrayStart p < 0 ∨ (a - firstArrayStart p) % spanOf p.spacing ≠ 0) := hr
        have hr1 : 0 ≤ a - firstArrayStart p := by omega
        have hr2 : (a - firstArrayStart p) % spanOf p.spacing = 0 := by omega
        have hq : 0 ≤ (a - firstArrayStart p) / spanOf p.spacing := Int.ediv_nonneg hr1 (Int.le_of_lt hspan)
        have hdiv := Int.ediv_mul_cancel_of_emod_eq_zero hr2
        have hcast : (((Int.ediv (a - firstArrayStart p) (spanOf p.spacing)).toNat : Nat) : Int) = (a - firstArrayStart p) / spanOf p.spacing := by
          rw [ediv_eq]; exact Int.toNat_of_nonneg hq
        refine ⟨?_, hlt, hsp⟩
        rw [hcast]
        omega
      · exact nomatch h

theorem arrayBit_inj {p : Pool} {a a' : Int} {b : Nat} (h : arrayBit p a = some b) (h' : arrayBit p a' = some b) : a = a' := by
  have e1 := (arrayBit_some h).1
  have e2 := (arrayBit_some h').1
  rw [e1, e2]

theorem arrayInitialized_of_none {p : Pool} {a : Int} (h : arrayBit p a = none) : arrayInitialized p a = false := by
  unfold arrayInitialized; rw [h]

theorem arrayInitialized_of_some {p : Pool} {a : Int} {b : Nat} (h : arrayBit p a = some b) : arrayInitialized p a = p.bitmap.testBit b := by
  unfold arrayInitialized; rw [h]

theorem setArr_ok {p p' : Pool} {start : Int} {v : Bool} (h : setArrayInitialized p start v = Except.ok p') :
    (∃ b, arrayBit p start = some b) ∧ (∃ bm, p' = { p with bitmap := bm }) ∧
      ∀ a, arrayInitialized p' a = (if a = start then v else arrayInitialized p a) := by
  unfold setArrayInitialized at h
  cases hb : arrayBit p start with
  | none => rw [hb] at h; exact (throw_ne_ok h).elim
  | some b =>
    rw [hb] at h
    dsimp only at h
    have key : ∃ bm, p' = { p with bitmap := bm } ∧ ∀ j, bm.testBit j = (if j = b then v else p.bitmap.testBit j) := by
      cases v
      · have e := pure_ok h
        refine ⟨_, e.symm, ?_⟩
        intro j
        by_cases hs : p.bitmap.testBit b = true
        · rw [if_pos hs]
          rw [testBit_sub_pow_of_set b j p.bitmap hs]
          by_cases hj : j = b
          · simp [hj]
          · simp [hj]
        · have hs' : p.bitmap.testBit b = false := by simpa using hs
          rw [if_neg hs]
          by_cases hj : j = b
          · subst hj; simp [hs']
          · simp [hj]
      · have e := pure_ok h
        refine ⟨_, e.symm, ?_⟩
        intro j
        by_cases hs : p.bitmap.testBit b = true
        · rw [if_pos hs]
          by_cases hj : j = b
          · subst hj; simp [hs]
          · simp [hj]
        · have hs' : p.bitmap.testBit b = false := by simpa using hs
          rw [if_neg hs]
          rw [testBit_add_pow_of_clear b j p.bitmap hs']
          by_cases hj : j = b
          · simp [hj]
          · simp [hj]
    obtain ⟨bm, hp', hbit⟩ := key
    subst hp'
    refine ⟨⟨b, rfl⟩, ⟨bm, rfl⟩, ?_⟩
    intro a
    by_cases ha : a = start
    · subst ha
      rw [if_pos rfl, arrayInitialized_of_some (p := { p with bitmap := bm }) hb, hbit, if_pos rfl]
    · rw [if_neg ha]
      cases hb' : arrayBit p a with
      | none => rw [arrayInitialized_of_none (p := { p with bitmap := bm }) hb', arrayInitialized_of_none hb']
      | some b' =>
        rw [arrayInitialized_of_some (p := { p with bitmap := bm }) hb', arrayInitialized_of_some hb']
        show bm.testBit b' = p.bitmap.testBit b'
        rw [hbit]
        have hne : b' ≠ b := by
          intro hbb
          subst hbb
          exact ha (arrayBit_inj hb' hb)
        rw [if_neg hne]



theorem markArray_ok {pool : Pool} {win : List Int} {tk : Int → Tick} {pl pl' : Pool} {tick : Int} {fl : Bool}
    (h : markArray pool win tk pl tick fl = Except.ok pl') :
    (∃ bm, pl' = { pl with bitmap := bm }) ∧
    (fl = false → pl' = pl) ∧
    (fl = true → tickArrayStartIndex tick pool.spacing ∈ win ∧
      ∀ a, arrayInitialized pl' a = (if a = tickArrayStartIndex tick pool.spacing
        then arrayHasInitialized pool.spacing tk (tickArrayStartIndex tick pool.spacing) else arrayInitialized pl a)) := by
  unfold markArray at h
  split at h
  · rename_i hf
    obtain ⟨start, h1, h2⟩ := bind_ok h
    obtain ⟨hs, hm⟩ := arrayFor_ok h1
    obtain ⟨_, hbm, hai⟩ := setArr_ok h2
    refine ⟨hbm, fun hh => by rw [hf] at hh; exact absurd hh (by decide), fun _ => ⟨?_, ?_⟩⟩
    · rw [← hs]; exact hm
    · rw [← hs]; exact hai
  · rename_i hf
    have e := pure_ok h
    subst e
    refine ⟨⟨pl.bitmap, rfl⟩, fun _ => rfl, fun hh => by rw [hh] at hf; exact absurd rfl hf⟩

theorem updateFees_ok {p p1 : Position} {in0 in1 : Nat} (h : p.updateFees in0 in1 = Except.ok p1) :
    p1.owner = p.owner ∧ p1.lo = p.lo ∧ p1.hi = p.hi ∧ p1.liq = p.liq := by
  unfold Position.updateFees at h
  obtain ⟨_, _, h⟩ := bind_ok h
  obtain ⟨_, _, h⟩ := bind_ok h
  dsimp only at h
  repeat' (first | (exact (throw_bind h).elim) | (split at h))
  all_goals
    have e := pure_ok h
    subst e
    exact ⟨rfl, rfl, rfl, rfl⟩


/-- What a returned `modify_position` leaves behind. -/
theorem modifyPosition_ok {pool : Pool} {ticks : Int → Tick} {p : Position} {win : List Int} {delta : Int} {r : ModRes}
    (hlt : p.lo < p.hi) (h : modifyPosition pool ticks p win delta = Except.ok r) :
    (r.pos.owner = p.owner ∧ r.pos.lo = p.lo ∧ r.pos.hi = p.hi ∧ (r.pos.liq : Int) = p.liq + delta ∧
      (p.liq ≤ U128_MAX → r.pos.liq ≤ U128_MAX)) ∧
    (r.pool.spacing = pool.spacing ∧ r.pool.fee_pips = pool.fee_pips ∧ r.pool.cur = pool.cur ∧ r.pool.sqrtP = pool.sqrtP ∧
      r.pool.fg0 = pool.fg0 ∧ r.pool.fg1 = pool.fg1) ∧
    ((r.pool.posLiq : Int) = pool.posLiq + delta ∧ (pool.posLiq ≤ U128_MAX → r.pool.posLiq ≤ U128_MAX)) ∧
    ((r.pool.liq : Int) = pool.liq + (if p.lo ≤ pool.cur ∧ pool.cur < p.hi then delta else 0) ∧
      (pool.liq ≤ U128_MAX → r.pool.liq ≤ U128_MAX)) ∧
    (∀ x, ((r.ticks x).gross : Int) = (ticks x).gross + (if x = p.lo ∨ x = p.hi then delta else 0)) ∧
    (∀ x, (r.ticks x).net = (ticks x).net + (if x = p.lo then delta else 0) - (if x = p.hi then delta else 0)) ∧
    tickArrayStartIndex p.lo pool.spacing ∈ win ∧ tickArrayStartIndex p.hi pool.spacing ∈ win ∧
    ∃ flL flU : Bool,
      (flL = false → (0 < (r.ticks p.lo).gross ↔ 0 < (ticks p.lo).gross)) ∧
      (flL = true → (0 < (r.ticks p.lo).gross ↔ ¬ 0 < (ticks p.lo).gross)) ∧
      (flU = false → (0 < (r.ticks p.hi).gross ↔ 0 < (ticks p.hi).gross)) ∧
      (flU = true → (0 < (r.ticks p.hi).gross ↔ ¬ 0 < (ticks p.hi).gross)) ∧
      ∀ a, arrayInitialized r.pool a =
        (if (flU = true ∧ a = tickArrayStartIndex p.hi pool.spacing) ∨ (flL = true ∧ a = tickArrayStartIndex p.lo pool.spacing)
          then arrayHasInitialized pool.spacing r.ticks a else arrayInitialized pool a) := by
  unfold modifyPosition at h
  obtain ⟨nl, h1, h⟩ := bind_ok h
  have hnl := addLiqE_ok h1
  obtain ⟨⟨ticks1, lower, fl1⟩, h2, h⟩ := bind_ok h
  try dsimp only at h
  obtain ⟨⟨ticks2, upper, fl2⟩, h3, h⟩ := bind_ok h
  try dsimp only at h
  generalize feeGrowthInsideFromTicks lower upper p.lo p.hi pool.cur pool.fg0 pool.fg1 = F at h
  rcases F with ⟨in0, in1⟩
  try dsimp only at h
  obtain ⟨p1, h4, h⟩ := bind_ok h
  have hp1 := updateFees_ok h4
  try dsimp only at h
  obtain ⟨pl, h5, h⟩ := bind_ok h
  have hpl := addLiqE_ok h5
  split at h
  all_goals
    obtain ⟨lq, h6, h⟩ := bind_ok h
    obtain ⟨ticks3, h7, h⟩ := bind_ok h
    obtain ⟨ticks4, h8, h⟩ := bind_ok h
    obtain ⟨pool2, h9, h⟩ := bind_ok h
    obtain ⟨pool3, h10, h⟩ := bind_ok h
    obtain ⟨⟨a0, a1⟩, h11, h⟩ := bind_ok h
    have e := pure_ok h
    subst e
    -- the two tick updates
    obtain ⟨hwl, hul, e1⟩ := updTick_ok h2
    obtain ⟨hwu, huu, e2⟩ := updTick_ok h3
    have hne : p.hi ≠ p.lo := by omega
    have hne' : p.lo ≠ p.hi := by omega
    have t1u : ticks1 p.hi = ticks p.hi := by rw [e1]; simp [hne]
    rw [t1u] at huu
    obtain ⟨lg, ln, lf0, lf1, _⟩ := tick_update_ok hul
    obtain ⟨ug, un, uf0, uf1, _⟩ := tick_update_ok huu
    have t2l : ticks2 p.lo = lower := by rw [e2]; simp [hne', e1]
    have t2u : ticks2 p.hi = upper := by rw [e2]; simp
    obtain ⟨c3a, c3g, c3n⟩ := clearTick_ok (by rw [t2l]; exact ⟨rfl, rfl⟩) h7
    have t3u : ticks3 p.hi = upper := by rw [c3a p.hi hne, t2u]
    obtain ⟨c4a, c4g, c4n⟩ := clearTick_ok (by rw [t3u]; exact ⟨rfl, rfl⟩) h8
    have t4l : ticks4 p.lo = ticks3 p.lo := c4a p.lo hne'
    have hgross : ∀ x, ((ticks4 x).gross : Int) = (ticks x).gross + (if x = p.lo ∨ x = p.hi then delta else 0) := by
      intro x
      by_cases hx : x = p.hi
      · subst hx; rw [c4g]; simp [hne]; omega
      · by_cases hx2 : x = p.lo
        · subst hx2; rw [c4a _ hx, c3g]; simp; omega
        · rw [c4a _ hx, c3a _ hx2, e2]; simp [hx, hx2, e1]
    have hnet : ∀ x, (ticks4 x).net = (ticks x).net + (if x = p.lo then delta else 0) - (if x = p.hi then delta else 0) := by
      intro x
      by_cases hx : x = p.hi
      · subst hx; rw [c4n]; simp [hne]; simp at un; omega
      · by_cases hx2 : x = p.lo
        · subst hx2; rw [c4a _ hx, c3n]; simp [hx]; simp at ln; omega
        · rw [c4a _ hx, c3a _ hx2, e2]; simp [hx, hx2, e1]
    -- the arrays
    obtain ⟨⟨bm2, e9⟩, f9, g9⟩ := markArray_ok h9
    obtain ⟨⟨bm3, e10⟩, f10, g10⟩ := markArray_ok h10
    -- pool2 and pool3 differ from the pool only in the sums and the bitmap
    have hl : ((lq : Int) = pool.liq + (if p.lo ≤ pool.cur ∧ pool.cur < p.hi then delta else 0)) ∧ (pool.liq ≤ U128_MAX → lq ≤ U128_MAX) := by
      first
        | (have hh := addLiqE_ok h6
           rw [if_pos (by assumption)]
           exact hh)
        | (have hh := pure_ok h6
           rw [if_neg (by assumption)]
           subst hh
           exact ⟨by simp, fun x => x⟩)
    have hB1 : ∀ a, arrayInitialized ({ pool with posLiq := pl, liq := lq } : Pool) a = arrayInitialized pool a := fun a => rfl
    refine ⟨⟨?_, ?_, ?_, ?_, ?_⟩, ⟨?_, ?_, ?_, ?_, ?_, ?_⟩, ⟨?_, ?_⟩, ⟨?_, ?_⟩, hgross, hnet, hwl, hwu, fl1, fl2, ?_, ?_, ?_, ?_, ?_⟩
    · exact hp1.1
    · exact hp1.2.1
    · exact (hp1.2.2).1
    · simp only [(hp1.2.2).2]; exact hnl.1
    · intro hp; simp only [(hp1.2.2).2]; exact hnl.2 hp
    · show pool3.spacing = pool.spacing
      rw [e10, e9]
    · show pool3.fee_pips = pool.fee_pips
      rw [e10, e9]
    · show pool3.cur = pool.cur
      rw [e10, e9]
    · show pool3.sqrtP = pool.sqrtP
      rw [e10, e9]
    · show pool3.fg0 = pool.fg0
      rw [e10, e9]
    · show pool3.fg1 = pool.fg1
      rw [e10, e9]
    · show (pool3.posLiq : Int) = _
      rw [e10, e9]; exact hpl.1
    · intro hp
      show pool3.posLiq ≤ U128_MAX
      rw [e10, e9]; exact hpl.2 hp
    · show (pool3.liq : Int) = _
      rw [e10, e9]; exact hl.1
    · intro hp
      show pool3.liq ≤ U128_MAX
      rw [e10, e9]; exact hl.2 hp
    · intro hf
      show (0 < (ticks4 p.lo).gross ↔ _)
      rw [t4l, c3g]; exact lf0 hf
    · intro hf
      show (0 < (ticks4 p.lo).gross ↔ _)
      rw [t4l, c3g]; exact lf1 hf
    · intro hf
      show (0 < (ticks4 p.hi).gross ↔ _)
      rw [c4g]; exact uf0 hf
    · intro hf
      show (0 < (ticks4 p.hi).gross ↔ _)
      rw [c4g]; exact uf1 hf
    · intro a
      show arrayInitialized pool3 a = _
      cases hf2 : fl2
      · rw [f10 hf2]
        cases hf1 : fl1
        · rw [f9 hf1]
          simp [hB1]
        · obtain ⟨_, g9'⟩ := g9 hf1
          rw [g9' a]
          by_cases ha : a = tickArrayStartIndex p.lo pool.spacing
          · subst ha; simp
          · simp [ha, hB1]
      · obtain ⟨_, g10'⟩ := g10 hf2
        rw [g10' a]
        by_cases ha : a = tickArrayStartIndex p.hi pool.spacing
        · subst ha; simp
        · cases hf1 : fl1
          · rw [f9 hf1]
            simp [ha, hB1]
          · obtain ⟨_, g9'⟩ := g9 hf1
            rw [g9' a]
            by_cases ha2 : a = tickArrayStartIndex p.lo pool.spacing
            · subst ha2; simp [ha]
            · simp [ha, ha2, hB1]

end RomeDexClmmState.Proof
