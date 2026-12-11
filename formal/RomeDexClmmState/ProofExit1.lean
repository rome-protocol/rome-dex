-- The proofs about the state machine, part twenty-eight: the small steps of a withdrawal that cannot be refused. A transfer out of a vault whose balance covers it, with the user's balance and the vault together
-- inside one `u64`, is not refused; the lookups of a tick slot, the update of a tick that holds the liquidity being removed, the clearing of a tick and the marking of an array are not refused for a tick
-- of the band; the update of the fees of a position whose owed and accrued fees fit a `u64` is not refused.
import RomeDexClmmState.ProofFeeFinal
import RomeDexClmmState.ProofSolPay

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState

/-! Transfers. -/

theorem ex_balTok_le_sumF (l : List (Nat × Nat)) (u : Nat) (x : Tok) :
    balTok (balOf l u) x ≤ sumF l (fun b => balTok b x) := by
  have h := sumF_set (fun b => balTok b x) (balTok_zero x) (0, 0) l u
  have hg : balOf l u = l.getD u (0, 0) := rfl
  rw [hg]
  have h' : sumF (l.set u (0, 0)) (fun b => balTok b x) + balTok (l.getD u (0, 0)) x =
      sumF l (fun b => balTok b x) + (if u < l.length then balTok (0, 0) x else 0) := h
  rw [balTok_zero x] at h'
  by_cases hu : u < l.length
  · rw [if_pos hu] at h'
    omega
  · rw [if_neg hu] at h'
    omega

theorem ex_fromVault_vault_ne {s s' : State} {u : Nat} {x : Tok} {a : Nat} (h : fromVault s u x a = Except.ok s') {y : Tok} (hy : y ≠ x) :
    s'.vault y = s.vault y := by
  unfold fromVault at h
  try dsimp only at h
  by_cases c1 : s.vault x < a
  · rw [if_pos c1] at h
    exact (throw_ne_ok h).elim
  rw [if_neg c1] at h
  by_cases c2 : balTok (balOf s.bal u) x + a > U64_MAX
  · rw [if_pos c2] at h
    exact (throw_ne_ok h).elim
  rw [if_neg c2] at h
  have e := pure_ok h
  subst e
  show (s.withVault x (s.vault x - a)).vault y = s.vault y
  rw [vault_with, if_neg hy]

theorem ex_xfer_ok {s1 : State} (u : Nat) (x : Tok) {a : Nat} (ht : ∀ y, Tot s1 y ≤ U64_MAX) (ha : a ≤ s1.vault x) :
    ∃ s2, fromVault s1 u x a = Except.ok s2 ∧ (∀ y, Tot s2 y ≤ U64_MAX) ∧ (∀ y, y ≠ x → s2.vault y = s1.vault y) := by
  have htx := ht x
  unfold Tot at htx
  have hb := ex_balTok_le_sumF s1.bal u x
  have c1 : ¬ (s1.vault x < a) := by omega
  have c2 : ¬ (balTok (balOf s1.bal u) x + a > U64_MAX) := by omega
  have hex : ∃ s2, fromVault s1 u x a = Except.ok s2 := by
    unfold fromVault
    try dsimp only
    rw [if_neg c1, if_neg c2]
    exact ⟨_, rfl⟩
  obtain ⟨s2, hs2⟩ := hex
  exact ⟨s2, hs2, fun y => Nat.le_trans (fromVault_tot hs2 y) (ht y), fun y hy => ex_fromVault_vault_ne hs2 hy⟩

/-- The transfer out of a vault that the handlers make only when the amount is not zero, as one step. -/
theorem ex_xfer_ite {s1 : State} (u : Nat) (x : Tok) {a : Nat} (c : Prop) [Decidable c] (hc : c ↔ a ≠ 0)
    (ht : ∀ y, Tot s1 y ≤ U64_MAX) (ha : a ≤ s1.vault x) :
    ∃ s2, (if c then fromVault s1 u x a else pure s1) = Except.ok s2 ∧ (∀ y, Tot s2 y ≤ U64_MAX) ∧ (∀ y, y ≠ x → s2.vault y = s1.vault y) := by
  by_cases hcc : c
  · rw [if_pos hcc]
    exact ex_xfer_ok u x ht ha
  · rw [if_neg hcc]
    exact ⟨s1, rfl, ht, fun y _ => rfl⟩

/-! Lookups of positions. -/

theorem ex_find_spec {s : State} {k : Nat × Int × Int} {p : Position} (h : s.find k = some p) :
    p ∈ s.positions ∧ p.owner = k.1 ∧ p.lo = k.2.1 ∧ p.hi = k.2.2 := by
  unfold State.find at h
  have h1 := List.find?_some h
  have h2 := List.mem_of_find?_eq_some h
  simp only [decide_eq_true_eq] at h1
  exact ⟨h2, h1⟩

theorem ex_find_isSome {s : State} {k : Nat × Int × Int} {q : Position} (hq : q ∈ s.positions) (h1 : q.owner = k.1) (h2 : q.lo = k.2.1) (h3 : q.hi = k.2.2) :
    (s.find k).isSome = true := by
  unfold State.find
  rw [List.find?_isSome]
  exact ⟨q, hq, decide_eq_true ⟨h1, h2, h3⟩⟩

/-! The bounds of the band, as the types of the arguments of a call. -/

theorem ex_fitsI32_band {i : Int} (h1 : MIN_TICK ≤ i) (h2 : i ≤ MAX_TICK) : fitsI32 i = true := by
  unfold fitsI32 I32_MIN I32_MAX
  unfold MIN_TICK MAX_TICK at *
  simp only [decide_eq_true_eq]
  omega

theorem ex_fitsI32_start (t : Int) (sp : Nat) : fitsI32 (tickArrayStartIndex t sp) = true := by
  unfold fitsI32 I32_MIN I32_MAX tickArrayStartIndex
  simp only [decide_eq_true_eq]
  omega

/-! Arrays and slots. -/

theorem ex_arrayFor_total {win : List Int} {tick : Int} {sp : Nat} (h : tickArrayStartIndex tick sp ∈ win) :
    arrayFor win tick sp = Except.ok (tickArrayStartIndex tick sp) := by
  unfold arrayFor
  try dsimp only
  rw [if_pos (contains_iff.mpr h)]
  rfl

theorem ex_tickSlot_total {sp : Nat} (hs : IsTier sp) {tick : Int} (h1 : MIN_TICK ≤ tick) (h2 : tick ≤ MAX_TICK) (hal : tick % (sp : Int) = 0) :
    ∃ k, tickSlot (tickArrayStartIndex tick sp) sp tick = Except.ok k := by
  have key : (tick - tickArrayStartIndex tick sp) % (sp : Int) = 0 ∧ 0 ≤ (tick - tickArrayStartIndex tick sp) / (sp : Int) ∧
      (tick - tickArrayStartIndex tick sp) / (sp : Int) < 88 := by
    rcases hs with rfl | rfl | rfl <;>
      simp only [tickArrayStartIndex, spanOf_8, spanOf_64, spanOf_128, ediv_eq, MIN_TICK, MAX_TICK] at * <;> omega
  unfold tickSlot
  try dsimp only
  split
  · rename_i hc
    exact absurd key.1 hc
  · split
    · rename_i hc hd
      rw [ediv_eq] at hd
      unfold TICK_ARRAY_SIZE at hd
      omega
    · exact ⟨_, rfl⟩

theorem ex_readTick_total {sp : Nat} (hs : IsTier sp) {ticks : Int → Tick} {tick : Int} (h1 : MIN_TICK ≤ tick) (h2 : tick ≤ MAX_TICK)
    (hal : tick % (sp : Int) = 0) :
    readTick sp ticks (tickArrayStartIndex tick sp) tick = Except.ok (ticks tick) := by
  obtain ⟨k, hk⟩ := ex_tickSlot_total hs h1 h2 hal
  unfold readTick
  exact bind_ok_of hk rfl

theorem ex_writeTick_total {sp : Nat} (hs : IsTier sp) {ticks : Int → Tick} {tick : Int} (h1 : MIN_TICK ≤ tick) (h2 : tick ≤ MAX_TICK)
    (hal : tick % (sp : Int) = 0) {v : Tick} :
    writeTick sp ticks (tickArrayStartIndex tick sp) tick v = Except.ok (fun x => if x = tick then v else ticks x) := by
  obtain ⟨k, hk⟩ := ex_tickSlot_total hs h1 h2 hal
  unfold writeTick
  exact bind_ok_of hk rfl

/-! The update of a tick that holds the liquidity being removed. -/

theorem ex_addLiqE_dec {l n : Nat} (h : n ≤ l) (hn : 0 < n) : addLiqE l (-(n : Int)) = Except.ok (l - n) := by
  unfold addLiqE orErr add_liquidity_delta checked_sub
  have h1 : ¬ ((-(n : Int)) ≥ 0) := by omega
  rw [if_neg h1]
  have h2 : (-(n : Int)).natAbs = n := by
    first | simp | omega
  rw [h2, if_pos h]
  rfl

theorem ex_tick_update_dec {t : Tick} {l : Nat} (hl : 0 < l) (hg : l ≤ t.gross) (hg0 : 0 < t.gross) {isUpper : Bool} {idx cur : Int} {g0 g1 : Nat}
    {X : Int} (hX : (if isUpper then t.net - -(l : Int) else t.net + -(l : Int)) = X) (hX1 : I128_MIN ≤ X) (hX2 : X ≤ I128_MAX) :
    ∃ t' fl, t.update (-(l : Int)) isUpper idx cur g0 g1 = Except.ok (t', fl) ∧ t'.out0 = t.out0 ∧ t'.out1 = t.out1 := by
  have ha : addLiqE t.gross (-(l : Int)) = Except.ok (t.gross - l) := ex_addLiqE_dec hg hl
  have hs : ¬ (t.gross = 0 ∧ idx ≤ cur) := fun hh => by omega
  refine ⟨{ t with gross := t.gross - l, net := X }, ((t.gross - l == 0) != (t.gross == 0)), ?_, rfl, rfl⟩
  unfold Tick.update
  refine bind_ok_of ha ?_
  try dsimp only
  rw [if_neg hs, hX]
  have hn : ¬ (X < I128_MIN ∨ I128_MAX < X) := by omega
  rw [if_neg hn]
  rfl

theorem ex_updTick_dec {pool : Pool} {win : List Int} {tk : Int → Tick} {tick : Int} {isUpper : Bool} {l : Nat}
    (hs : IsTier pool.spacing) (hwin : tickArrayStartIndex tick pool.spacing ∈ win)
    (h1 : MIN_TICK ≤ tick) (h2 : tick ≤ MAX_TICK) (hal : tick % (pool.spacing : Int) = 0)
    (hl : 0 < l) (hg : l ≤ (tk tick).gross) (hg0 : 0 < (tk tick).gross)
    {X : Int} (hX : (if isUpper then (tk tick).net - -(l : Int) else (tk tick).net + -(l : Int)) = X) (hX1 : I128_MIN ≤ X) (hX2 : X ≤ I128_MAX) :
    ∃ t' fl, updTick pool win (-(l : Int)) tk tick isUpper = Except.ok (fun x => if x = tick then t' else tk x, t', fl) ∧
      t'.out0 = (tk tick).out0 ∧ t'.out1 = (tk tick).out1 := by
  obtain ⟨t', fl, hu, e0, e1⟩ := ex_tick_update_dec (idx := tick) (cur := pool.cur) (g0 := pool.fg0) (g1 := pool.fg1) hl hg hg0 hX hX1 hX2
  refine ⟨t', fl, ?_, e0, e1⟩
  have hr := ex_readTick_total hs (ticks := tk) h1 h2 hal
  have hw := ex_writeTick_total hs (ticks := tk) h1 h2 hal (v := t')
  unfold updTick
  refine bind_ok_of (ex_arrayFor_total hwin) ?_
  try dsimp only
  refine bind_ok_of hr ?_
  try dsimp only
  refine bind_ok_of hu ?_
  try dsimp only
  refine bind_ok_of hw ?_
  rfl

/-! Clearing a tick and marking an array. -/

theorem ex_clearTick_total {pool : Pool} {win : List Int} {tk : Int → Tick} {tick : Int} {fl : Bool} {t : Tick}
    (hs : IsTier pool.spacing) (hwin : tickArrayStartIndex tick pool.spacing ∈ win)
    (h1 : MIN_TICK ≤ tick) (h2 : tick ≤ MAX_TICK) (hal : tick % (pool.spacing : Int) = 0) :
    ∃ tk', clearTick pool win tk tick fl t = Except.ok tk' := by
  unfold clearTick
  split
  · exact ⟨_, bind_ok_of (ex_arrayFor_total hwin) (ex_writeTick_total hs h1 h2 hal)⟩
  · exact ⟨_, rfl⟩

theorem ex_arrayBit_spacing {p q : Pool} (h : p.spacing = q.spacing) (a : Int) : arrayBit p a = arrayBit q a := by
  unfold arrayBit bitmapBits firstArrayStart
  rw [h]

theorem ex_setArr_total {p : Pool} {a : Int} {b : Nat} (v : Bool) (h : arrayBit p a = some b) :
    ∃ p', setArrayInitialized p a v = Except.ok p' := by
  unfold setArrayInitialized
  rw [h]
  cases v
  · exact ⟨_, rfl⟩
  · exact ⟨_, rfl⟩

theorem ex_markArray_total {pool pl : Pool} {win : List Int} {tk : Int → Tick} {tick : Int} {fl : Bool}
    (hsp : pl.spacing = pool.spacing) (hwin : tickArrayStartIndex tick pool.spacing ∈ win)
    (hini : arrayInitialized pool (tickArrayStartIndex tick pool.spacing) = true) :
    ∃ pl', markArray pool win tk pl tick fl = Except.ok pl' := by
  obtain ⟨j, hj, _⟩ := arrayInit_bit hini
  have hj' : arrayBit pl (tickArrayStartIndex tick pool.spacing) = some j := by
    rw [ex_arrayBit_spacing hsp]
    exact hj
  unfold markArray
  split
  · obtain ⟨p', hp'⟩ := ex_setArr_total (p := pl) (a := tickArrayStartIndex tick pool.spacing)
      (arrayHasInitialized pool.spacing tk (tickArrayStartIndex tick pool.spacing)) hj'
    exact ⟨p', bind_ok_of (ex_arrayFor_total hwin) hp'⟩
  · exact ⟨_, rfl⟩

theorem ex_markArray_spacing {pool pl pl' : Pool} {win : List Int} {tk : Int → Tick} {tick : Int} {fl : Bool}
    (h : markArray pool win tk pl tick fl = Except.ok pl') : pl'.spacing = pl.spacing := by
  obtain ⟨⟨bm, e⟩, _⟩ := markArray_ok h
  rw [e]

/-! The fees of a position. -/

theorem ex_updateFees_total {p : Position} {in0 in1 : Nat} (hl : p.liq ≤ U128_MAX)
    (h0 : p.owed0 + p.liq * wrapping_sub in0 p.last0 / 2 ^ 64 ≤ U64_MAX) (h1 : p.owed1 + p.liq * wrapping_sub in1 p.last1 / 2 ^ 64 ≤ U64_MAX) :
    ∃ p1 : Position, p.updateFees in0 in1 = Except.ok p1 ∧ p1.liq = p.liq := by
  have hu : U64_MAX ≤ U128_MAX := by decide
  have e0 := RomeDexClmm.Proof.fees_owed_eq (now := in0) (last := p.last0) hl
  have e1 := RomeDexClmm.Proof.fees_owed_eq (now := in1) (last := p.last1) hl
  generalize hO0 : p.liq * wrapping_sub in0 p.last0 / 2 ^ 64 = o0 at h0 e0
  generalize hO1 : p.liq * wrapping_sub in1 p.last1 / 2 ^ 64 = o1 at h1 e1
  have f0 : fees_owed p.liq in0 p.last0 = some o0 := by
    rw [e0, if_pos (by omega)]
  have f1 : fees_owed p.liq in1 p.last1 = some o1 := by
    rw [e1, if_pos (by omega)]
  have c3 : ¬ (o0 > U64_MAX ∨ o1 > U64_MAX) := by omega
  have c4 : ¬ (p.owed0 + o0 > U64_MAX ∨ p.owed1 + o1 > U64_MAX) := by omega
  refine ⟨{ p with owed0 := p.owed0 + o0, owed1 := p.owed1 + o1, last0 := in0, last1 := in1 }, ?_, rfl⟩
  unfold Position.updateFees
  refine bind_ok_of (a := o0) (by rw [f0]; rfl) ?_
  try dsimp only
  refine bind_ok_of (a := o1) (by rw [f1]; rfl) ?_
  try dsimp only
  rw [if_neg c3]
  try dsimp only
  rw [if_neg c4]
  rfl

end RomeDexClmmState.Proof
