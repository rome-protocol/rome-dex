-- TRUSTED. What the proofs about the CLMM state machine guarantee: the theorems below, each under the name it has in the proof files, with `sorry` as its proof. This file imports only the
-- spec and the instances, so nothing of the proofs is loaded while it is read. `lake comparator` (formal/comparator-clmm-state.json) builds it on its own, then requires each theorem of
-- Proofs.lean to have exactly this statement as a kernel term, to rest on no axiom but propext, Classical.choice and Quot.sound, and to be accepted by Lean's kernel
-- (formal/README.md, "How the statements are checked").
-- Every statement but `fees_owed_le_paid` (about any run from a created pool, `initPool` then `Run`) is about a state `s` with `Reachable s` (`everyone_can_exit` and the three swap statements `swap_only_refused_for_arrays`, `swap_succeeds_with_its_arrays` and `swap_succeeds_with_needed_arrays` add one bound on the position liquidity, stated in them): the pool was created by `init_pool` from a world whose token balances fit one `u64` supply for each token (`World.Fits`), and some sequence
-- of calls (any handler, any arguments of its Rust type, any order, a refused call changing nothing) led to `s`. No other hypothesis about the state is made.
-- The `witness_*` theorems at the end are not about all states: each is a concrete instance (RomeDexClmmState/Instances.lean: a 0.30% pool at the price 1.0 with two tick arrays and two positions; for the arrays statements the same pool with a third tick array and a third position; for `witness_swap_succeeds` the same pool with four tick arrays and four positions (Instances.lean, `wh_state`); for `witness_fee_fixed_off_swap`, `witness_modify_conserves`, `witness_open_then_close` and `witness_fees_history`, the pool with its two tick arrays and a third position, over [-512, 128] or over [-64, 64], opened after the swap); for `witness_fee_wrap`, the same pool after the small swap, with a position over [-64, 64] poked and a position over [-192, -64] funded after the crossing swap) on which
-- every hypothesis of the theorems it names holds together, and on which the swap each success theorem is about does return, with the values stated.
import RomeDexClmmState.Spec
import RomeDexClmmState.Instances

namespace RomeDexClmmState.Proof
open RomeDexClmm RomeDexClmmState
open RomeDexClmmState.Witness

/-- C8, C11. Each tick's gross and net liquidity are the sums over the positions bounded there; every initialized tick is aligned to the spacing, strictly inside the band and in an array that exists;
    an existing array's bit is set exactly when the array holds an initialized tick, and no bit is set for an array that does not exist. -/
theorem reachable_ticks_and_bitmap (s : State) (h : Reachable s) :
    (∀ t : Int,
      (s.ticks t).gross = sumLiq (s.positions.filter (fun p => p.lo = t ∨ p.hi = t)) ∧
      (s.ticks t).net = (sumLiq (s.positions.filter (fun p => p.lo = t)) : Int) - (sumLiq (s.positions.filter (fun p => p.hi = t)) : Int)) ∧
    (∀ t : Int, 0 < (s.ticks t).gross →
      t % (s.pool.spacing : Int) = 0 ∧ MIN_TICK < t ∧ t < MAX_TICK ∧ tickArrayStartIndex t s.pool.spacing ∈ s.arrays) ∧
    (∀ a ∈ s.arrays, arrayInitialized s.pool a = true ↔ ∃ t, tickArrayStartIndex t s.pool.spacing = a ∧ 0 < (s.ticks t).gross) ∧
    (∀ a, arrayInitialized s.pool a = true → a ∈ s.arrays) := sorry

/-- C8. The liquidity in range is the sum over the positions whose range holds the current tick, and the pool's position liquidity is the sum over all positions. -/
theorem reachable_liquidity (s : State) (h : Reachable s) :
    s.pool.liq = sumLiq (s.positions.filter (fun p => p.lo ≤ s.pool.cur ∧ s.pool.cur < p.hi)) ∧
    s.pool.posLiq = sumLiq s.positions := sorry

/-- C8. The current tick and the price are inside the band, the price is at or above the price of the current tick, and at or below the price of the tick above (equal to it just after a downward crossing). -/
theorem reachable_price_coherent (s : State) (h : Reachable s) :
    MIN_TICK ≤ s.pool.cur ∧ s.pool.cur ≤ MAX_TICK ∧
    MIN_SQRT_PRICE ≤ s.pool.sqrtP ∧ s.pool.sqrtP ≤ MAX_SQRT_PRICE ∧
    sqrtAt s.pool.cur ≤ s.pool.sqrtP ∧
    (s.pool.cur < MAX_TICK → s.pool.sqrtP ≤ sqrtAt (s.pool.cur + 1)) := sorry

/-- I1. Every tick array that exists starts at a multiple of the span of the pool's spacing (the start `tickArrayStartIndex` gives for it), starts at or below the top of the band and ends above the bottom of it,
    and no array is listed twice; and a tick outside every array that exists is the default tick (no liquidity, no net, no outside growth). -/
theorem reachable_arrays (s : State) (h : Reachable s) :
    s.arrays.Nodup ∧
    (∀ a ∈ s.arrays, tickArrayStartIndex a s.pool.spacing = a ∧ a ≤ MAX_TICK ∧ MIN_TICK < a + spanOf s.pool.spacing) ∧
    (∀ t : Int, tickArrayStartIndex t s.pool.spacing ∉ s.arrays → s.ticks t = ({} : Tick)) := sorry

/-- C8. A swap that returned takes at most what it was offered (the input and its fee together), pays at least the minimum asked, moves the price toward its limit and not past it (the band edge when the limit is 0),
    moves the input vault up by exactly what it took and the output vault down by exactly what it paid. -/
theorem swap_respects_offer_and_limit (s s' : State) (h : Reachable s)
    (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int) (ain fee aout : Nat) (ks : List Step) (crossed : List Int)
    (hs : step s (.swap o z amt mo lim arrs) = Except.ok (s', .swap z ain fee aout ks crossed)) :
    ain + fee ≤ amt ∧ mo ≤ aout ∧
    (if z then default_limit z lim ≤ s'.pool.sqrtP ∧ s'.pool.sqrtP ≤ s.pool.sqrtP
          else s.pool.sqrtP ≤ s'.pool.sqrtP ∧ s'.pool.sqrtP ≤ default_limit z lim) ∧
    s'.vault (tokIn z) = s.vault (tokIn z) + ain + fee ∧
    s'.vault (tokOut z) + aout = s.vault (tokOut z) := sorry

/-- C11. A swap that returned crossed exactly the initialized ticks between its start tick and its end tick, in the order it met them, each once, and at most 16. -/
theorem swap_crosses_exactly (s s' : State) (h : Reachable s)
    (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int) (ain fee aout : Nat) (ks : List Step) (crossed : List Int)
    (hs : step s (.swap o z amt mo lim arrs) = Except.ok (s', .swap z ain fee aout ks crossed)) :
    crossed = initializedBetween s z s.pool.cur s'.pool.cur ∧ crossed.length ≤ 16 := sorry

/-- C11c. An array that `needed` does not name never changes a swap's outcome. For a call that lists at most three distinct arrays, all of which exist, the call that lists only those of them that `needed` names (the arrays
    the walk can reach within the limit, whatever the amount: the arrays with their bit set, from the one of the first candidate tick on, whose nearest slot is at or before the limit, up to the array of the 16th initialized tick
    within the limit) has the same result as the call that lists them all: the same refusal, or the same state and output. An array that `needed` names but this swap's walk does not reach is kept by the filter, so the statement
    says nothing about dropping it. -/
theorem swap_ignores_unneeded_arrays (s : State) (h : Reachable s)
    (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int)
    (hnd : arrs.Nodup) (hlen : arrs.length ≤ 3) (hex : ∀ a ∈ arrs, a ∈ s.arrays) :
    step s (.swap o z amt mo lim arrs) =
      step s (.swap o z amt mo lim (arrs.filter (fun a => decide (a ∈ needed s z (default_limit z lim))))) := sorry

/-- C11c. A call that lists at most three distinct arrays, among them every array that `needed` names (the arrays the walk can reach within the limit, whatever the amount: a superset of what one swap reads), is not refused
    for a missing array (`InvalidTickArraySequence`). It may be refused for another reason (an amount of zero, a limit on the wrong side of the price, a minimum not met, a transfer that fails, an array that does not exist).
    It says nothing about a swap whose `needed` names more than three arrays, for which no list meets both hypotheses. -/
theorem swap_has_its_arrays (s : State) (h : Reachable s)
    (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int)
    (hlen : arrs.length ≤ 3) (hnd : arrs.Nodup) (hcover : ∀ a ∈ needed s z (default_limit z lim), a ∈ arrs) :
    step s (.swap o z amt mo lim arrs) ≠ Except.error Err.InvalidTickArraySequence := sorry

/-- C7. A swap that returned adds to the growth inside a funded position's range, for the input token, exactly the growth of the steps it took while the loop's tick was inside the range (modulo 2^128, the way
    the counters wrap), and leaves the growth inside, for the other token, as it was. The position is any one with liquidity in the state the swap started from. -/
theorem swap_fee_growth_inside (s s' : State) (h : Reachable s)
    (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int) (ain fee aout : Nat) (ks : List Step) (crossed : List Int)
    (hs : step s (.swap o z amt mo lim arrs) = Except.ok (s', .swap z ain fee aout ks crossed))
    (p : Position) (hp : p ∈ s.positions) (hl : 0 < p.liq) :
    wrapping_sub (inside s' p (tokIn z)) (inside s p (tokIn z)) = sumSteps (ks.filter (fun k => decide (p.lo ≤ k.tick ∧ k.tick < p.hi))) % U128 ∧
    inside s' p (tokOut z) = inside s p (tokOut z) := sorry

/-- C7. A call that is not a swap and returned does not change the growth inside the range of a position that has liquidity and is still in the pool unchanged, whichever tokens' growth and whichever other
    position the call changed (including one that shares a bound tick with it, and a bound tick that was empty, seeded or cleared). -/
theorem fee_growth_inside_fixed_off_swap (s s' : State) (h : Reachable s) (op : Op) (o : Out)
    (hop : ∀ (ow : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int), op ≠ Op.swap ow z amt mo lim arrs)
    (hs : step s op = Except.ok (s', o))
    (p : Position) (hp : p ∈ s.positions) (hp' : p ∈ s'.positions) (hl : 0 < p.liq) (x : Tok) :
    inside s' p x = inside s p x := sorry

/-- C9. An increase or a decrease of a position that exists and that returned moves the position's liquidity, the pool's total liquidity and, when the position's range holds the current tick, the pool's liquidity in range by exactly
    the change; leaves the current tick, the price and the global growth alone; pays exactly the amounts the engine gives for that liquidity (rounded up for a change of 0 or more, as the program rounds it, down otherwise) into
    the vaults or out of them; moves exactly the fees the position had accrued since its checkpoint into what it is owed; leaves nothing pending on it afterwards; and changes no other position's pending fees. -/
theorem modify_conserves (s s' : State) (h : Reachable s) (op : Op) (a0 a1 : Nat)
    (w : Nat) (lo hi : Int) (d b0 b1 : Nat) (la ua : Int) (up : Bool)
    (hop : op = if up then Op.increase w lo hi d b0 b1 la ua else Op.decrease w lo hi d b0 b1 la ua)
    (hs : step s op = Except.ok (s', Out.modify a0 a1))
    (p : Position) (hp : s.find (w, lo, hi) = some p) :
    ∃ p', s'.find (w, lo, hi) = some p' ∧ (p'.liq : Int) = p.liq + liqDelta up d ∧ (s'.pool.posLiq : Int) = s.pool.posLiq + liqDelta up d ∧
      (s'.pool.liq : Int) = s.pool.liq + (if p.lo ≤ s.pool.cur ∧ s.pool.cur < p.hi then liqDelta up d else 0) ∧
      s'.pool.cur = s.pool.cur ∧ s'.pool.sqrtP = s.pool.sqrtP ∧ s'.pool.fg0 = s.pool.fg0 ∧ s'.pool.fg1 = s.pool.fg1 ∧
      amountsForLiquidity s.pool.sqrtP s.pool.cur lo hi d (decide (0 ≤ liqDelta up d)) = Except.ok (a0, a1) ∧
      (0 ≤ liqDelta up d → s'.vault0 = s.vault0 + a0 ∧ s'.vault1 = s.vault1 + a1) ∧
      (liqDelta up d < 0 → s'.vault0 + a0 = s.vault0 ∧ s'.vault1 + a1 = s.vault1) ∧
      p'.owed0 = p.owed0 + pending s p Tok.t0 ∧ p'.owed1 = p.owed1 + pending s p Tok.t1 ∧
      pending s' p' Tok.t0 = 0 ∧ pending s' p' Tok.t1 = 0 ∧
      (∀ q ∈ s.positions, q.key ≠ p.key → q ∈ s'.positions ∧ pending s' q Tok.t0 = pending s q Tok.t0 ∧ pending s' q Tok.t1 = pending s q Tok.t1) := sorry

/-- C9, the regression of a past failure (an empty position funded and emptied at once was credited fees out of nothing, and could collect them). For a position that exists with no liquidity, an increase of `d` that returned,
    followed by a decrease of the same `d` (minimums 0) that returned, pays out no more of either token than was paid in, and leaves what the position is owed exactly what it was before. -/
theorem open_then_close_credits_nothing (s s₁ s₂ : State) (h : Reachable s)
    (w : Nat) (lo hi : Int) (d m0 m1 : Nat) (la ua : Int) (a0 a1 b0 b1 : Nat)
    (p : Position) (hp : s.find (w, lo, hi) = some p) (hp0 : p.liq = 0)
    (h₁ : step s (Op.increase w lo hi d m0 m1 la ua) = Except.ok (s₁, Out.modify a0 a1))
    (h₂ : step s₁ (Op.decrease w lo hi d 0 0 la ua) = Except.ok (s₂, Out.modify b0 b1)) :
    b0 ≤ a0 ∧ b1 ≤ a1 ∧ ∃ p₂, s₂.find (w, lo, hi) = some p₂ ∧ p₂.owed0 = p.owed0 ∧ p₂.owed1 = p.owed1 := sorry

/-- C6. One swap that returned credits the positions, before each position's rounding down, at most the fee it took: the sum over the positions of the position's liquidity times the growth inside its range that the swap
    added, for the input token, is at most the fee times 2^64. No slack. -/
theorem swap_credit_le_fee (s s' : State) (h : Reachable s)
    (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int) (ain fee aout : Nat) (ks : List Step) (crossed : List Int)
    (hs : step s (.swap o z amt mo lim arrs) = Except.ok (s', .swap z ain fee aout ks crossed)) :
    sumN s.positions (fun p => p.liq * wrapping_sub (inside s' p (tokIn z)) (inside s p (tokIn z))) ≤ fee * 2 ^ 64 := sorry

/-- C6. Over a whole history from a created pool, and for each of the two tokens, what the positions are owed at their checkpoints plus what they have accrued since (each rounded down, as the program pays it) plus what the collects
    have paid out never exceeds the fees the swaps took in that token. -/
theorem fees_owed_le_paid (w : World) (p : Nat) (s₀ s : State) (ops : List Op) (outs : List Out)
    (h₀ : initPool w p = Except.ok s₀) (hr : Run s₀ ops s outs) (x : Tok) :
    sumN s.positions (fun q => q.owed x + pending s q x) + collected outs x ≤ feesIn outs x := sorry

/-- C10. In every reachable state and for each token, the computation of the withdrawal of every position (all its liquidity, at the pool's price and tick, rounded down as the program pays it: `amountsForLiquidity` with the rounding
    down) returns, and the withdrawals of all the positions together with everything the positions are owed (`owed`) and everything they have accrued since their checkpoints (`pending`, rounded down) are at most what the token's vault
    holds. -/
theorem vault_covers_payouts (s : State) (h : Reachable s) (x : Tok) :
    (∀ q ∈ s.positions, ∃ a0 a1, amountsForLiquidity s.pool.sqrtP s.pool.cur q.lo q.hi q.liq false = Except.ok (a0, a1)) ∧
    sumN s.positions (fun q => payOut s q x + q.owed x + pending s q x) ≤ s.vault x := sorry

/-- C10, exact. In every reachable state and for each token, the exact principal of every position (its liquidity's worth of the token at the pool's price, before any rounding, as a fraction), together with what the position is owed and
    has accrued since its checkpoint (before the rounding down, as a fraction: `feeClaim`), added up over the positions as fractions, is at most what the token's vault holds. The sum is compared with the vault by cross-multiplication
    (`Fr.LeNat`): its numerator is at most the vault times its denominator. -/
theorem vault_covers_exact (s : State) (h : Reachable s) (x : Tok) :
    (frSum (s.positions.map (fun q => Fr.add (exactPrincipal s q x) (feeClaim s q x)))).LeNat (s.vault x) := sorry

/-- C10, liveness. In every reachable state whose position liquidity is below 2^127, take any list of distinct positions that exist (by key), in any order. Exit them one after another: for a position, if it holds liquidity, a decrease of all of
    it (minimums 0, over the tick arrays of its two bounds, the arrays of `tickArrayStartIndex`), then collect, then close (`exitOne`, `exitAll`). Every call returns, no call is refused, and none of the exited positions exists afterwards. -/
theorem everyone_can_exit (s : State) (h : Reachable s) (hcap : s.pool.posLiq < 2 ^ 127)
    (order : List (Nat × Int × Int)) (hnd : order.Nodup) (hin : ∀ k ∈ order, (s.find k).isSome) :
    ∃ s', exitAll s order = Except.ok s' ∧ ∀ k ∈ order, s'.find k = none := sorry

/-- C11c, liveness. In every reachable state whose position liquidity is below 2^127, a swap whose arguments are the ones the program accepts is refused for one reason only: an array. The call is of an exact-in swap of `amt` (not zero, a `u64`)
    with the minimum 0, a limit of the Rust type (`lim` below 2^128, not above `u128`) that is strictly on the swap's side of the price once the default is applied, a list of arrays all of which exist, and an owner whose token account holds the
    amount. Then the call returns, or it is refused with `InvalidTickArraySequence` (an array the walk needs is not in the list, or the list has more than three arrays or repeats one). There is no other refusal: no overflow in any step of the walk,
    in the totals, in the fee growth or in the liquidity, no transfer refused, no step that fails for the amount. -/
theorem swap_only_refused_for_arrays (s : State) (h : Reachable s) (hcap : s.pool.posLiq < 2 ^ 127)
    (o : Nat) (z : Bool) (amt lim : Nat) (arrs : List Int)
    (hamt : 0 < amt ∧ amt ≤ U64_MAX) (hlimT : lim < 2 ^ 128) (hlim : validLimit s z (default_limit z lim))
    (hex : ∀ a ∈ arrs, a ∈ s.arrays) (hfund : amt ≤ balTok (balOf s.bal o) (tokIn z)) :
    (∃ s' out, step s (.swap o z amt 0 lim arrs) = Except.ok (s', out)) ∨
      step s (.swap o z amt 0 lim arrs) = Except.error Err.InvalidTickArraySequence := sorry

/-- C11c, strong, the cover that depends on the amount. For a valid swap (the arguments of the statement above: an amount that is not zero and a `u64`, minimum 0, a limit of the Rust type that is on the swap's side of the price once the default
    is applied, an owner holding the amount), let `k` be `arraysForAmount`: the least number of the first arrays of `needed` over which the model's swap engine is not refused for an array (`Spec.lean`, defined from the engine's own run, with no cap on the
    number of arrays). Then `k` is at most the length of `needed`; `k` is at most `arraysBound` (`Spec.lean`), which is taken from one run of the same engine over all of `needed`, not from runs over shorter lists: the number of arrays of `needed` up to and including the array
    of the first initialized tick, in the swap's direction, that the run did not cross (all of `needed` when the run crossed every tick, or is refused, or that array is not in `needed`); and for every list of at most three distinct arrays that exist the call returns exactly when every array of
    `(needed ...).take k` is in the list. A list that holds the first `k` arrays of `needed` and passes the program's three-array cap returns, and a list that lacks one of them does not return (by the statement above it is refused with `InvalidTickArraySequence`). When `k` is more than 3, no list of at most
    three holds the prefix, so no such list returns: the program refuses the call, which is its three-array cap (`MAX_SWAP_ARRAYS`, 3), a property of the program and not of the model. What the bound gives: an engine that differs from the model's only in that its walk demands arrays past the array of the first tick it did not cross (the eager walk, which
    demands every array of `needed` whatever the amount) is false for this statement, because the run over all of `needed` is the same for it and for the model, so its bound stays small while its `k` grows (`Mutants.lean`, `eager_engine_bound_false`); a swap handler that demands every array of `needed` before it calls the engine is false for the
    list part (`eager_walk_prefix_false`). What it does not give: a lower bound on `k` (an engine that read fewer arrays than the walk needs is not excluded by this statement), and a justification of the count from the curve: the count is the engine's own. -/
theorem swap_succeeds_with_its_arrays (s : State) (h : Reachable s) (hcap : s.pool.posLiq < 2 ^ 127)
    (o : Nat) (z : Bool) (amt lim : Nat)
    (hamt : 0 < amt ∧ amt ≤ U64_MAX) (hlimT : lim < 2 ^ 128) (hlim : validLimit s z (default_limit z lim))
    (hfund : amt ≤ balTok (balOf s.bal o) (tokIn z)) :
    arraysForAmount s z amt (default_limit z lim) ≤ (needed s z (default_limit z lim)).length ∧
      arraysForAmount s z amt (default_limit z lim) ≤ arraysBound s z amt (default_limit z lim) ∧
      ∀ arrs : List Int, arrs.Nodup → arrs.length ≤ 3 → (∀ a ∈ arrs, a ∈ s.arrays) →
        ((∃ s' out, step s (.swap o z amt 0 lim arrs) = Except.ok (s', out)) ↔
          ∀ a ∈ (needed s z (default_limit z lim)).take (arraysForAmount s z amt (default_limit z lim)), a ∈ arrs) := sorry

/-- C11c, strong, the cover that does not depend on the amount. A valid swap over at most three distinct arrays that exist, among them every array `needed` names, returns. -/
theorem swap_succeeds_with_needed_arrays (s : State) (h : Reachable s) (hcap : s.pool.posLiq < 2 ^ 127)
    (o : Nat) (z : Bool) (amt lim : Nat) (arrs : List Int)
    (hamt : 0 < amt ∧ amt ≤ U64_MAX) (hlimT : lim < 2 ^ 128) (hlim : validLimit s z (default_limit z lim))
    (hnd : arrs.Nodup) (hlen : arrs.length ≤ 3) (hex : ∀ a ∈ arrs, a ∈ s.arrays) (hfund : amt ≤ balTok (balOf s.bal o) (tokIn z))
    (hcover : ∀ a ∈ needed s z (default_limit z lim), a ∈ arrs) :
    ∃ s' out, step s (.swap o z amt 0 lim arrs) = Except.ok (s', out) := sorry

/-- C9, the user side. A collect that returned pays exactly what the position was owed, token 0 and token 1: the amounts it returns are `owed0` and `owed1`, each vault falls by exactly that, the position is still there with the same record
    and nothing owed (the program's collect has no amount argument: it pays all that is owed), and, for an owner who has an account, the owner's balance rises by exactly those amounts. -/
theorem collect_pays_owed (s s' : State) (h : Reachable s) (w : Nat) (lo hi : Int) (a0 a1 : Nat)
    (hs : step s (Op.collect w lo hi) = Except.ok (s', Out.collect a0 a1))
    (p : Position) (hp : s.find (w, lo, hi) = some p) :
    a0 = p.owed0 ∧ a1 = p.owed1 ∧ s'.vault0 + a0 = s.vault0 ∧ s'.vault1 + a1 = s.vault1 ∧
    s'.find (w, lo, hi) = some ({ p with owed0 := 0, owed1 := 0 } : Position) ∧
    (w < s.bal.length → balTok (balOf s'.bal w) Tok.t0 = balTok (balOf s.bal w) Tok.t0 + a0 ∧
      balTok (balOf s'.bal w) Tok.t1 = balTok (balOf s.bal w) Tok.t1 + a1) := sorry

/-- C10, the user side. A call that returned creates and destroys no token. The user whose account the call moves tokens of (`Op.holder`: the owner of an increase, a decrease, a collect or a swap, the sender of a donation), when that user has an account, holds
    afterwards, for each token, plus the vault of that token, exactly what the user and the vault held together before, so what leaves the vault arrives at the user and the other way; every other user's balance is unchanged; and a call that moves
    no tokens (a call with no `holder`) leaves both vaults as they were. -/
theorem tokens_conserved (s s' : State) (h : Reachable s) (op : Op) (out : Out)
    (hs : step s op = Except.ok (s', out)) :
    (∀ u, op.holder ≠ some u → balOf s'.bal u = balOf s.bal u) ∧
    (∀ u, op.holder = some u → u < s.bal.length → ∀ x, balTok (balOf s'.bal u) x + s'.vault x = balTok (balOf s.bal u) x + s.vault x) ∧
    (op.holder = none → s'.vault0 = s.vault0 ∧ s'.vault1 = s.vault1) := sorry

/-- C9, the frame. A call that returned leaves every position it does not name as it was: the position, with every field, is still in the pool. A call names the position of its key (`Op.posKey`: open, increase, decrease, collect, close); a swap, a
    price change, a donation and a tick-array initialization name none. -/
theorem others_untouched (s s' : State) (h : Reachable s) (op : Op) (out : Out)
    (hs : step s op = Except.ok (s', out))
    (q : Position) (hq : q ∈ s.positions) (hne : op.posKey ≠ some q.key) :
    q ∈ s'.positions := sorry

/-- C6, the fee a swap credits is not lost. For a swap that returned, the fees of its steps add up to the fee the swap took, and every step has liquidity, took its fee growth as the program computes it from the step's fee and liquidity
    (the fee, times 2^64, divided by the liquidity, rounded down: `fee_growth_delta`), and was taken at a liquidity that is exactly the sum of the liquidity of the positions whose range holds the step's tick. The positions are credited the step's growth
    for their share of that liquidity, so a step's fee is credited whole, up to the rounding of that one division. -/
theorem swap_steps_credit_fee (s s' : State) (h : Reachable s)
    (o : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int) (ain fee aout : Nat) (ks : List Step) (crossed : List Int)
    (hs : step s (.swap o z amt mo lim arrs) = Except.ok (s', .swap z ain fee aout ks crossed)) :
    sumFees ks = fee ∧
    ∀ k ∈ ks, 0 < k.liq ∧ fee_growth_delta k.fee k.liq = some k.dg ∧
      k.liq = sumLiq (s.positions.filter (fun p => decide (p.lo ≤ k.tick ∧ k.tick < p.hi))) := sorry

/-- C9, the slippage bounds. An increase that returned pays at most the maximums it was given, a decrease that returned (of liquidity above 0) receives at least the minimums it was given; a decrease of 0 takes the increase branch, as the program does. -/
theorem modify_respects_bounds (s s' : State) (h : Reachable s) (op : Op) (a0 a1 : Nat)
    (w : Nat) (lo hi : Int) (d b0 b1 : Nat) (la ua : Int) (up : Bool)
    (hop : op = if up then Op.increase w lo hi d b0 b1 la ua else Op.decrease w lo hi d b0 b1 la ua)
    (hs : step s op = Except.ok (s', Out.modify a0 a1)) :
    (0 ≤ liqDelta up d → a0 ≤ b0 ∧ a1 ≤ b1) ∧ (liqDelta up d < 0 → b0 ≤ a0 ∧ b1 ≤ a1) := sorry

/-- C11c, the fuel of the swap loop. The loop of `swap` has no bound in the Rust and the model gives it 40 iterations (`swapEngine`); `swapEngineF` is the same engine with the number of iterations as an argument. For every reachable state, every list of arrays,
    direction, limit and amount that is a `u64`, the engine run with any fuel from 18 on returns exactly what `swapEngine` returns, the result or the refusal. Every iteration of the loop either crosses a tick, or ends the loop, or leaves the amount at 0 or the price
    at the limit, and the loop ends after the 16th crossing, so a run has at most 17 iterations; none of the hypotheses of the liveness statements (position liquidity below 2^127, an owner holding the amount, a vault bound) is used. So the model returns the Rust's result on every run in which the Rust loop ends. -/
theorem swap_fuel_irrelevant (s : State) (h : Reachable s) (win : List Int) (z : Bool) (amt lim : Nat) (hamt : amt ≤ U64_MAX) (n : Nat) (hn : 18 ≤ n) :
    swapEngineF n s.pool s.ticks win z amt lim = swapEngine s.pool s.ticks win z amt lim := sorry

/-- C11c, the fuel of the walk for the next tick. `nextTarget` runs its loop over arrays for the number of bits of the bitmap plus two rounds, where the Rust loop has no bound; `nextTargetF` is the same function with the number of rounds as an argument. For every reachable
    state's pool, any tick data, list of arrays, direction, limit and tick in the range the loop keeps it in, the walk run with any number of rounds from the number of bits plus two on returns exactly what `nextTarget` returns, the answer or the refusal (it never returns `MathOverflow`, its answer for running out of fuel). -/
theorem next_target_fuel_irrelevant (s : State) (h : Reachable s) (ticks : Int → Tick) (win : List Int) (z : Bool) (lim : Nat) (tick : Int)
    (htick : MIN_TICK - 1 ≤ tick ∧ tick ≤ MAX_TICK) (n : Nat) (hn : bitmapBits s.pool + 2 ≤ n) :
    nextTargetF n s.pool ticks win tick z lim = nextTarget s.pool ticks win tick z lim := sorry

-- Witnesses.

/-- Witness for `reachable_ticks_and_bitmap`, `reachable_liquidity`, `reachable_price_coherent` and `reachable_arrays`, whose only hypothesis is `Reachable s`: the state after two tick arrays and two positions (each of 10^12 liquidity,
    one over [-640, 640] and one over [-128, 128]) are in place is reachable, its liquidity in range and in total are the sum of the two, the ticks and both arrays are as the first theorem says, its price is the price of its tick, and its two arrays are the ones listed, with the ticks outside them (5632 and -6000) the default tick. -/
theorem witness_reachable_state :
    Reachable w_state ∧ w_state.pool.cur = 0 ∧ w_state.pool.sqrtP = 18446744073709551616 ∧ w_state.pool.liq = 2000000000000 ∧ w_state.pool.posLiq = 2000000000000 ∧
    (w_state.ticks (-640)).gross = 1000000000000 ∧ (w_state.ticks (-128)).gross = 1000000000000 ∧ (w_state.ticks (-128)).net = 1000000000000 ∧
    (w_state.ticks 128).net = -1000000000000 ∧ (w_state.ticks 0).gross = 0 ∧
    arrayInitialized w_state.pool (-5632) = true ∧ arrayInitialized w_state.pool 0 = true ∧ arrayInitialized w_state.pool 5632 = false ∧
    sumLiq (w_state.positions.filter (fun p => p.lo ≤ w_state.pool.cur ∧ w_state.pool.cur < p.hi)) = 2000000000000 ∧
    initializedBetween w_state true w_state.pool.cur (-1000) = [-128, -640] ∧
    w_state.arrays = [-5632, 0] ∧ w_state.ticks 5632 = ({} : Tick) ∧ w_state.ticks (-6000) = ({} : Tick) := sorry

/-- Witness for `swap_respects_offer_and_limit` and `swap_crosses_exactly`: that state is reachable, and a swap of 12,879,040,579 of token 0 over the arrays -5632 and 0, with no minimum and no limit, returns:
    it takes 12,840,403,456 and a fee of 38,637,123 (together the whole offer), pays 12,758,491,366, makes two steps (the second takes a fee of 1 and moves nothing), crosses tick -128 and ends at tick -129 with price
    of tick -128, the liquidity in range being that of the wide position; the vaults move by exactly those amounts. -/
theorem witness_swap_crossing :
    Reachable w_state ∧
    (step w_state w_swap).toOption.map (fun r => (r.2, r.1.pool.sqrtP, r.1.pool.cur, r.1.pool.liq, r.1.vault0, r.1.vault1)) =
      some (Out.swap true 12840403456 38637123 12758491366
              [({ tick := 0, liq := 2000000000000, dg := 356364550639346, fee := 38637122 } : Step),
               ({ tick := -129, liq := 1000000000000, dg := 18446744, fee := 1 } : Step)] [-128],
            18329067761203520318, -129, 1000000000000, 50750154676, 25112622731) ∧
    initializedBetween w_state true w_state.pool.cur (-129) = [-128] := sorry

/-- Witness for `swap_respects_offer_and_limit` and `swap_crosses_exactly`, upward: from that state, a swap of 20,000,000,000 of token 1 over the array that starts at 0, with no minimum and no limit, returns:
    it takes 19,939,999,999 and a fee of 60,000,001 (together the whole offer), pays 19,718,697,258, makes two steps (the second takes a fee of 21,362,879), crosses tick 128 and ends at tick 268 inside the
    wide position, whose liquidity (10^12) is then the liquidity in range; the vaults move by exactly those amounts. -/
theorem witness_swap_crossing_up :
    Reachable w_state ∧
    (step w_state w_swap_up).toOption.map (fun r => (r.2, r.1.pool.sqrtP, r.1.pool.cur, r.1.pool.liq, r.1.vault0, r.1.vault1)) =
      some (Out.swap false 19939999999 60000001 19718697258
              [({ tick := 0, liq := 2000000000000, dg := 356364550639346, fee := 38637122 } : Step),
               ({ tick := 128, liq := 1000000000000, dg := 394075561590624, fee := 21362879 } : Step)] [128],
            18696140332335747439, 268, 1000000000000, 18152416839, 57871114097) ∧
    initializedBetween w_state false w_state.pool.cur 268 = [128] := sorry

/-- Witness for `swap_ignores_unneeded_arrays` and `swap_has_its_arrays`: the state after those calls and, besides, a third tick array (the one that starts at -11264) with a small position of 10^9 liquidity over
    [-6016, -5952] is reachable; a swap of token 0 with the price limit of tick -1000 (the price 17,547,129,613,991,599,912, above the small position) reads the arrays 0 and -5632 (`needed` is [0, -5632]); the call over
    those two returns, and the call over the three arrays 0, -5632 and -11264 (distinct, at most three, all existing, and the call over the two arrays among them that `needed` names is the first call) returns exactly the same
    values (a swap of 38,936,055,117 and a fee of 117,159,645, paying 37,871,114,094, crossing -128 and -640 and ending at tick -1000 with no liquidity in range); the call over the array 0 alone, which leaves out
    an array the walk reads, is refused with `InvalidTickArraySequence`. -/
theorem witness_swap_arrays :
    Reachable wc_state ∧ needed wc_state true (default_limit true wc_lim) = [0, -5632] ∧
    wc_state.arrays = [-5632, 0, -11264] ∧
    [0, -5632, -11264].Nodup ∧ [0, -5632, -11264].length ≤ 3 ∧ (∀ a ∈ [0, -5632, -11264], a ∈ wc_state.arrays) ∧
    [0, -5632, -11264].filter (fun a => decide (a ∈ needed wc_state true (default_limit true wc_lim))) = [0, -5632] ∧
    (∀ a ∈ needed wc_state true (default_limit true wc_lim), a ∈ [0, -5632]) ∧
    (step wc_state wc_swap).toOption.map (fun r => (r.2, r.1.pool.sqrtP, r.1.pool.cur, r.1.pool.liq, r.1.vault0, r.1.vault1)) =
      some (Out.swap true 38936055117 117159645 37871114094
              [({ tick := 0, liq := 2000000000000, dg := 356364550639346, fee := 38637122 } : Step),
               ({ tick := -129, liq := 1000000000000, dg := 1448484885802971, fee := 78522523 } : Step)] [-128, -640],
            17547129613991599912, -1000, 0, 76924328859, 2372437) ∧
    (step wc_state wc_swap_all).toOption.map (fun r => (r.2, r.1.pool.sqrtP, r.1.pool.cur, r.1.pool.liq, r.1.vault0, r.1.vault1)) =
      some (Out.swap true 38936055117 117159645 37871114094
              [({ tick := 0, liq := 2000000000000, dg := 356364550639346, fee := 38637122 } : Step),
               ({ tick := -129, liq := 1000000000000, dg := 1448484885802971, fee := 78522523 } : Step)] [-128, -640],
            17547129613991599912, -1000, 0, 76924328859, 2372437) ∧
    (match step wc_state wc_swap_missing with | Except.ok _ => false | Except.error e => decide (e = Err.InvalidTickArraySequence)) = true := sorry

/-- Witness for `swap_fee_growth_inside` and `swap_credit_le_fee`: from the state of the first instance (two positions of 10^12 liquidity, one over [-640, 640] and one over [-128, 128], at tick 0), both swaps return. The crossing swap of that instance (12,879,040,579 of token 0, two steps, the second a fee of 1 at tick -129, outside the narrow position) adds, to the growth inside the wide position's range for token 0, 356,364,569,086,090 (the two steps' growth, 356,364,550,639,346 and 18,446,744) and to the narrow position's 356,364,550,639,346 (the first step only); the growth inside for token 1 is unchanged for both; and the sum of liquidity times growth over the positions is at most the fee (38,637,123) times 2^64. The small swap (1,000,000 of token 0, one step, a fee of 3,000) adds 27,670,116,110 to both positions. Both positions are in the pool and have liquidity. -/
theorem witness_swap_fees :
    Reachable w_state ∧ w_pa ∈ w_state.positions ∧ w_pb ∈ w_state.positions ∧ 0 < w_pa.liq ∧ 0 < w_pb.liq ∧
    (step w_state w_swap).toOption.map (fun r => (r.2,
        wrapping_sub (inside r.1 w_pa (tokIn true)) (inside w_state w_pa (tokIn true)),
        wrapping_sub (inside r.1 w_pb (tokIn true)) (inside w_state w_pb (tokIn true)),
        decide (inside r.1 w_pa (tokOut true) = inside w_state w_pa (tokOut true) ∧ inside r.1 w_pb (tokOut true) = inside w_state w_pb (tokOut true)),
        decide (sumN w_state.positions (fun p => p.liq * wrapping_sub (inside r.1 p (tokIn true)) (inside w_state p (tokIn true))) ≤ 38637123 * 2 ^ 64))) =
      some (Out.swap true 12840403456 38637123 12758491366
              [({ tick := 0, liq := 2000000000000, dg := 356364550639346, fee := 38637122 } : Step),
               ({ tick := -129, liq := 1000000000000, dg := 18446744, fee := 1 } : Step)] [-128],
            356364569086090, 356364550639346, true, true) ∧
    (step w_state wf_swap).toOption.map (fun r => (r.2,
        wrapping_sub (inside r.1 w_pa (tokIn true)) (inside w_state w_pa (tokIn true)),
        wrapping_sub (inside r.1 w_pb (tokIn true)) (inside w_state w_pb (tokIn true)),
        decide (inside r.1 w_pa (tokOut true) = inside w_state w_pa (tokOut true) ∧ inside r.1 w_pb (tokOut true) = inside w_state w_pb (tokOut true)),
        decide (sumN w_state.positions (fun p => p.liq * wrapping_sub (inside r.1 p (tokIn true)) (inside w_state p (tokIn true))) ≤ 3000 * 2 ^ 64))) =
      some (Out.swap true 997000 3000 996999 [({ tick := 0, liq := 2000000000000, dg := 27670116110, fee := 3000 } : Step)] [],
            27670116110, 27670116110, true, true) := sorry

/-- Witness for `fee_growth_inside_fixed_off_swap`: after the crossing swap, a third position over [-512, 128] is opened (it has no liquidity yet); funding it with 10^9 liquidity returns (12,799,448 of token 0 and 18,894,606 of token 1), seeds its new lower tick -512 with the global growth (which is above 0), and puts liquidity on tick 128, which the narrow position has as its upper bound (its liquidity there goes to 1,001,000,000,000); the call is an increase, not a swap; the narrow position (with liquidity) is in the pool before and after, as is the wide one, and the growth inside the range of each, for both tokens, is what it was. -/
theorem witness_fee_fixed_off_swap :
    Reachable wg_state ∧ (∀ (ow : Nat) (z : Bool) (amt mo lim : Nat) (arrs : List Int), wg_inc ≠ Op.swap ow z amt mo lim arrs) ∧
    w_pb ∈ wg_state.positions ∧ 0 < w_pb.liq ∧
    (step wg_state wg_inc).toOption.map (fun r => (r.2, decide (w_pb ∈ r.1.positions),
        decide (inside r.1 w_pb Tok.t0 = inside wg_state w_pb Tok.t0), decide (inside r.1 w_pb Tok.t1 = inside wg_state w_pb Tok.t1),
        decide (w_pa ∈ r.1.positions), decide (inside r.1 w_pa Tok.t0 = inside wg_state w_pa Tok.t0), decide (inside r.1 w_pa Tok.t1 = inside wg_state w_pa Tok.t1),
        (r.1.ticks 128).gross, decide ((r.1.ticks (-512)).out0 = r.1.pool.fg0 ∧ 0 < r.1.pool.fg0))) =
      some (Out.modify 12799448 18894606, true, true, true, true, true, true, 1001000000000, true) := sorry

/-- Witness for `modify_conserves`: a third position over [-64, 64] is opened after the small swap (it holds nothing and is owed nothing); funding it with 10^9 liquidity returns 3,195,225 of token 0 and 3,194,228 of token 1, moves the in-range and total liquidity up by exactly 10^9 (to 2,001,000,000,000), leaves the tick at -1, owes the position 0 with nothing pending, and leaves the pending fees of the other two positions at 1,499; emptying it of 10^9 returns 3,195,224 and 3,194,227 (a unit less of each: rounded down against up), moves the liquidity back and the vaults down by those amounts, leaves the position owed 0 with nothing pending. A decrease of 0 of the wide position (the fee checkpoint) returns nothing, leaves its liquidity, takes its pending 1,499 into what it is owed, moves its checkpoint to the growth inside (27,670,116,110), leaves nothing pending on it, and leaves the narrow position's pending fees at 1,499. -/
theorem witness_modify_conserves :
    Reachable wf2_state ∧ wf2_state.find (0, -64, 64) = some ({ owner := 0, lo := -64, hi := 64 } : Position) ∧
    (step wf2_state wf_inc).toOption.map (fun r => (r.2,
        (r.1.find (0, -64, 64)).map (fun p' => (p'.liq, p'.owed0, p'.owed1, p'.last0, p'.last1, pending r.1 p' Tok.t0, pending r.1 p' Tok.t1)),
        r.1.pool.liq, r.1.pool.posLiq, r.1.pool.cur, r.1.vault0, r.1.vault1, pending r.1 w_pa Tok.t0, pending r.1 w_pb Tok.t0)) =
      some (Out.modify 3195225 3194228, some (1000000000, 0, 0, 0, 0, 0, 0), 2001000000000, 2001000000000, -1, 37875309322, 37873311326, 1499, 1499) ∧
    Reachable (stepD wf2_state wf_inc) ∧
    (stepD wf2_state wf_inc).find (0, -64, 64) = some ({ owner := 0, lo := -64, hi := 64, liq := 1000000000 } : Position) ∧
    (step (stepD wf2_state wf_inc) wf_dec).toOption.map (fun r => (r.2,
        (r.1.find (0, -64, 64)).map (fun p' => (p'.liq, p'.owed0, p'.owed1, p'.last0, p'.last1, pending r.1 p' Tok.t0, pending r.1 p' Tok.t1)),
        r.1.pool.liq, r.1.pool.posLiq, r.1.pool.cur, r.1.vault0, r.1.vault1, pending r.1 w_pa Tok.t0, pending r.1 w_pb Tok.t0)) =
      some (Out.modify 3195224 3194227, some (0, 0, 0, 0, 0, 0, 0), 2000000000000, 2000000000000, -1, 37872114098, 37870117099, 1499, 1499) ∧
    Reachable wf1_state ∧ wf1_state.find (0, -640, 640) = some w_pa ∧
    (step wf1_state wf_poke).toOption.map (fun r => (r.2,
        (r.1.find (0, -640, 640)).map (fun p' => (p'.liq, p'.owed0, p'.owed1, p'.last0, p'.last1, pending r.1 p' Tok.t0, pending r.1 p' Tok.t1)),
        r.1.pool.liq, r.1.vault0, r.1.vault1, pending r.1 w_pb Tok.t0)) =
      some (Out.modify 0 0, some (1000000000000, 1499, 0, 27670116110, 0, 0, 0), 2000000000000, 37872114097, 37870117098, 1499) := sorry

/-- Witness for `open_then_close_credits_nothing`: the position over [-64, 64] exists with no liquidity in a pool where fees have been earned (1,499 pending on each of the other two positions); funding it with 10^9 liquidity returns, and emptying it of the same 10^9 returns, with 3,195,224 of token 0 and 3,194,227 of token 1 paid out, no more than the 3,195,225 and 3,194,228 paid in, and the position is owed 0 and 0, what it was owed before. -/
theorem witness_open_then_close :
    Reachable wf2_state ∧ wf2_state.find (0, -64, 64) = some ({ owner := 0, lo := -64, hi := 64 } : Position) ∧
    ({ owner := 0, lo := -64, hi := 64 } : Position).liq = 0 ∧
    (step wf2_state wf_inc).toOption.map (fun r => r.2) = some (Out.modify 3195225 3194228) ∧
    (step (stepD wf2_state wf_inc) wf_dec).toOption.map (fun r => (r.2, (r.1.find (0, -64, 64)).map (fun p₂ => (p₂.owed0, p₂.owed1)))) =
      some (Out.modify 3195224 3194227, some (0, 0)) ∧
    3195224 ≤ 3195225 ∧ 3194227 ≤ 3194228 := sorry

/-- Witness for `fees_owed_le_paid`: a history from a created pool (the first instance's two positions, the small swap, a third position over [-64, 64] opened and funded, the crossing swap, the third position emptied and collected), all of whose calls return: the swaps took 38,640,123 of token 0 in fees; the positions are owed and have pending 38,630,480, and 9,642 was collected, together 38,640,122, below the fees; token 1 has no fees, nothing owed and nothing collected. -/
theorem witness_fees_history :
    initPool w_world w_price = Except.ok w_start ∧ Run w_start wf_ops wf_run.1 wf_run.2 ∧
    feesIn wf_run.2 Tok.t0 = 38640123 ∧ collected wf_run.2 Tok.t0 = 9642 ∧
    sumN wf_run.1.positions (fun q => q.owed Tok.t0 + pending wf_run.1 q Tok.t0) = 38630480 ∧
    sumN wf_run.1.positions (fun q => q.owed Tok.t0 + pending wf_run.1 q Tok.t0) + collected wf_run.2 Tok.t0 ≤ feesIn wf_run.2 Tok.t0 ∧
    feesIn wf_run.2 Tok.t1 = 0 ∧ collected wf_run.2 Tok.t1 = 0 ∧
    sumN wf_run.1.positions (fun q => q.owed Tok.t1 + pending wf_run.1 q Tok.t1) = 0 := sorry

/-- Witness for `vault_covers_payouts` and `vault_covers_exact`, whose only hypothesis is `Reachable s`: the state after the two positions of the first instance and the small swap (a swap of 1,000,000 of token 0 that takes a fee of 3,000; each position has
    1,499 of token 0 pending and is owed nothing) is reachable; the computation of the two positions' withdrawals returns (the wide one pays out 31,492,366,912 of token 0 and 31,491,369,912 of token 1, the narrow one 6,379,744,183 and 6,378,747,183); in token 0
    the withdrawals and the fees pending add up to 37,872,114,093, at most the 37,872,114,097 the vault holds, and in token 1 the withdrawals add up to 37,870,117,095, at most the 37,870,117,098 the vault holds; and the sum of the exact principals
    and exact fee claims, as fractions, is at most the vault in each token. -/
theorem witness_vault_covers :
    Reachable wf1_state ∧
    wf1_state.positions.map (fun q => (payOut wf1_state q Tok.t0, payOut wf1_state q Tok.t1, q.owed0, q.owed1, pending wf1_state q Tok.t0, pending wf1_state q Tok.t1)) =
      [(31492366912, 31491369912, 0, 0, 1499, 0), (6379744183, 6378747183, 0, 0, 1499, 0)] ∧
    (∀ q ∈ wf1_state.positions, (amountsForLiquidity wf1_state.pool.sqrtP wf1_state.pool.cur q.lo q.hi q.liq false).toOption.isSome = true) ∧
    sumN wf1_state.positions (fun q => payOut wf1_state q Tok.t0 + q.owed Tok.t0 + pending wf1_state q Tok.t0) = 37872114093 ∧ wf1_state.vault0 = 37872114097 ∧
    sumN wf1_state.positions (fun q => payOut wf1_state q Tok.t1 + q.owed Tok.t1 + pending wf1_state q Tok.t1) = 37870117095 ∧ wf1_state.vault1 = 37870117098 ∧
    (frSum (wf1_state.positions.map (fun q => Fr.add (exactPrincipal wf1_state q Tok.t0) (feeClaim wf1_state q Tok.t0)))).LeNat wf1_state.vault0 ∧
    (frSum (wf1_state.positions.map (fun q => Fr.add (exactPrincipal wf1_state q Tok.t1) (feeClaim wf1_state q Tok.t1)))).LeNat wf1_state.vault1 := sorry

/-- Witness for `everyone_can_exit`: the state after the two funded positions (10^12 liquidity each, over [-640, 640] and [-128, 128]), the small swap (1,499 of token 0 pending on each) and a third position over [-64, 64] that was opened and holds no liquidity is
    reachable; its position liquidity (2 x 10^12) is below 2^127; the three keys are distinct and exist. The exit of the three in the order empty, wide, narrow returns, and so does the exit in the order narrow, empty, wide: in both, no position is left,
    the position liquidity is 0, the vaults are left with 4 of token 0 and 3 of token 1 (the rounding dust: the vaults held 37,872,114,097 and 37,870,117,098), and none of the three keys is found. -/
theorem witness_everyone_can_exit :
    Reachable wf2_state ∧ wf2_state.pool.posLiq < 2 ^ 127 ∧
    ([(0, -64, 64), (0, -640, 640), (0, -128, 128)] : List (Nat × Int × Int)).Nodup ∧
    (∀ k ∈ ([(0, -64, 64), (0, -640, 640), (0, -128, 128)] : List (Nat × Int × Int)), (wf2_state.find k).isSome) ∧
    (exitAll wf2_state [(0, -64, 64), (0, -640, 640), (0, -128, 128)]).toOption.map
      (fun s' => (s'.positions.length, s'.pool.posLiq, s'.vault0, s'.vault1,
        decide (∀ k ∈ ([(0, -64, 64), (0, -640, 640), (0, -128, 128)] : List (Nat × Int × Int)), s'.find k = none))) = some (0, 0, 4, 3, true) ∧
    (exitAll wf2_state [(0, -128, 128), (0, -64, 64), (0, -640, 640)]).toOption.map
      (fun s' => (s'.positions.length, s'.pool.posLiq, s'.vault0, s'.vault1,
        decide (∀ k ∈ ([(0, -128, 128), (0, -64, 64), (0, -640, 640)] : List (Nat × Int × Int)), s'.find k = none))) = some (0, 0, 4, 3, true) := sorry

/-- Witness for `swap_only_refused_for_arrays`, on a swap whose `needed` names more than three arrays: a state with four tick arrays that hold initialized ticks (the pool of the first instance with two small positions far below the price)
    is reachable and its position liquidity is below 2^127; `needed` names four arrays, more than a list of at most three can hold, yet a swap of 1,000,000 of token 0 over the two arrays 0 and -5632 (valid: not zero, a `u64`, the default limit on the swap's side
    of the price, two distinct arrays that exist, an owner holding the amount) is not refused with `InvalidTickArraySequence` and returns, leaving 2 x 10^12 liquidity in range (no tick is crossed: the amount runs out inside the narrow position's range); the same call
    over the array 0 alone is refused with `InvalidTickArraySequence`. -/
theorem witness_swap_succeeds :
    Reachable wh_state ∧ wh_state.pool.posLiq < 2 ^ 127 ∧
    (0 < 1000000 ∧ 1000000 ≤ U64_MAX) ∧ (0 : Nat) < 2 ^ 128 ∧ validLimit wh_state true (default_limit true 0) ∧
    [(0 : Int), -5632].Nodup ∧ [(0 : Int), -5632].length ≤ 3 ∧ (∀ a ∈ [(0 : Int), -5632], a ∈ wh_state.arrays) ∧
    1000000 ≤ balTok (balOf wh_state.bal 0) (tokIn true) ∧
    (needed wh_state true (default_limit true 0)).length = 4 ∧
    refusedWith Err.InvalidTickArraySequence (step wh_state wh_swap) = false ∧
    (step wh_state wh_swap).toOption.isSome = true ∧
    (step wh_state wh_swap).toOption.map (fun r => r.1.pool.liq) = some 2000000000000 ∧
    refusedWith Err.InvalidTickArraySequence (step wh_state (Op.swap 0 true 1000000 0 0 [0])) = true := sorry

/-- Witness for `swap_only_refused_for_arrays` and `swap_succeeds_with_needed_arrays`, on a swap whose `needed` names at most three arrays (so that the cover `hcover` of the last holds): the state of `witness_swap_arrays`
    (the pool with a third tick array and a third position) is reachable and its position liquidity is below 2^127; `needed` for a swap of token 0 with the limit of tick -1000 (the default limit is that limit) is [0, -5632]; a swap of 100,000,000,000 of token 0
    with no minimum over the two arrays 0 and -5632 is valid (not zero, a `u64`, the limit below 2^128 and on the swap's side of the price and inside the band, two distinct arrays, at most three, both exist, the owner holds the amount), the list holds every array `needed` names,
    the call is not refused with `InvalidTickArraySequence`, and it returns (it takes 38,936,055,117 and a fee of 117,159,645, pays 37,871,114,094, crosses -128 and -640, and ends at tick -1000 with no liquidity in range). -/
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
            17547129613991599912, -1000, 0, 76924328859, 2372437) := sorry

/-- Witness for `swap_succeeds_with_its_arrays`, with `k = 2` (on the instance of `witness_swap_succeeds`): the state is reachable, its position liquidity is below 2^127, the swap of 1,000,000 of token 0 is valid (not zero, a `u64`, the default limit on the swap's side of the
    price, an owner holding the amount); `needed` names the four arrays 0, -5632, -11264 and -16896, its first two are 0 and -5632, and the call returns over the two, and over the three 0, -5632 and -11264 (distinct, existing, at most three, holding the first two);
    it is refused with `InvalidTickArraySequence` over the array 0 alone, over -5632 alone, over -5632 and -11264 (which leave out 0) and over no array. -/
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
    refusedWith Err.InvalidTickArraySequence (step wh_state (Op.swap 0 true 1000000 0 0 [])) = true := sorry

/-- Witness for `swap_succeeds_with_its_arrays`, with `k = 1`: on the first instance, a swap of 20,000,000,000 of token 1 with the default limit (upward) is valid, `needed` names the array 0 alone, its first array is 0, the call returns over the array 0
    and is refused with `InvalidTickArraySequence` over no array. -/
theorem witness_swap_prefix_one :
    Reachable w_state ∧ w_state.pool.posLiq < 2 ^ 127 ∧
    (0 < 20000000000 ∧ 20000000000 ≤ U64_MAX) ∧ (0 : Nat) < 2 ^ 128 ∧ validLimit w_state false (default_limit false 0) ∧
    20000000000 ≤ balTok (balOf w_state.bal 0) (tokIn false) ∧
    needed w_state false (default_limit false 0) = [0] ∧
    (needed w_state false (default_limit false 0)).take 1 = [0] ∧
    arraysForAmount w_state false 20000000000 (default_limit false 0) = 1 ∧
    arraysBound w_state false 20000000000 (default_limit false 0) = 1 ∧
    (step w_state w_swap_up).toOption.isSome = true ∧
    refusedWith Err.InvalidTickArraySequence (step w_state (Op.swap 0 false 20000000000 0 0 [])) = true := sorry

/-- Witness for a wrapped counter, for `swap_fee_growth_inside` and `modify_conserves` (the statements already hold for it; this instance shows it). After the small swap (global growth of token 0: 27,670,116,110), a position over [-64, 64] is opened and poked, which seeds its lower tick -64
    with that growth, and the tick stays empty; the crossing swap takes the price below -64 without crossing it; a position over [-192, -64] is then opened and funded with 10^9 liquidity: its upper tick -64 is above the current tick, so it keeps the stale seed,
    and the growth inside its range, and so its checkpoint for token 0, is 2^128 less the seed (at or above 2^127). A swap of 1,000,000 of token 0 inside that range returns and takes the growth inside back through 0: the growth inside after is below the growth inside before, while the
    difference modulo 2^128 is above 0 and is the sum of the growth of the steps taken while the tick was inside the range (the growth inside for token 1 is unchanged). The position is then emptied of 10^9 by a decrease that returns: the vaults fall by exactly what is paid,
    the position is owed exactly what was pending on it across the wrap (above 0), and nothing is pending after. -/
theorem witness_fee_wrap :
    Reachable wr_state ∧ wr_state.find (0, -192, -64) = some wr_pos ∧ 2 ^ 127 ≤ wr_pos.last0 ∧ 0 < wr_pos.liq ∧
    (wr_state.ticks (-64)).out0 = 27670116110 ∧ 27670116110 < wr_state.pool.fg0 ∧
    (step wr_state wr_swap).toOption.map (fun r => (
        decide (inside r.1 wr_pos Tok.t0 < inside wr_state wr_pos Tok.t0),
        decide (0 < wrapping_sub (inside r.1 wr_pos Tok.t0) (inside wr_state wr_pos Tok.t0)),
        (match r.2 with
          | Out.swap _ _ _ _ ks _ =>
              decide (wrapping_sub (inside r.1 wr_pos Tok.t0) (inside wr_state wr_pos Tok.t0) =
                sumSteps (ks.filter (fun k => decide (wr_pos.lo ≤ k.tick ∧ k.tick < wr_pos.hi))) % U128)
          | _ => false),
        decide (inside r.1 wr_pos Tok.t1 = inside wr_state wr_pos Tok.t1))) = some (true, true, true, true) ∧
    Reachable wr_state2 ∧ wr_state2.find (0, -192, -64) = some wr_pos ∧
    (step wr_state2 wr_dec).toOption.map (fun r => (
        (match r.2 with
          | Out.modify a0 a1 => decide (r.1.vault0 + a0 = wr_state2.vault0 ∧ r.1.vault1 + a1 = wr_state2.vault1)
          | _ => false),
        (r.1.find (0, -192, -64)).map (fun p' => (p'.liq, decide (p'.owed0 = wr_pos.owed0 + pending wr_state2 wr_pos Tok.t0),
          decide (0 < p'.owed0), pending r.1 p' Tok.t0, pending r.1 p' Tok.t1)))) = some (true, some (0, true, true, 0, 0)) := sorry

/-- Witness for `collect_pays_owed`, on the instance with a second user (`wu_world`: user 1 holds 5 x 10^14 of each token and makes no call): the state of the history `wf_ops` just before its collect is reachable; the third position over [-64, 64]
    exists, holds no liquidity and is owed 9,642 of token 0 and nothing of token 1 (what it earned in the crossing swap); its collect returns 9,642 and 0, each vault falls by exactly that (token 1 by nothing), the position is
    there owed 0 and 0 with every other field as it was, and the owner's balance rises by exactly 9,642 of token 0. The owner has an account (user 0). -/
theorem witness_collect_pays :
    Reachable wu_col_state ∧ 0 < wu_col_state.bal.length ∧
    (wu_col_state.find (0, -64, 64)).map (fun p => (p.liq, p.owed0, p.owed1)) = some (0, 9642, 0) ∧
    (step wu_col_state wf_col).toOption.map (fun r => (r.2,
        decide (r.1.vault0 + 9642 = wu_col_state.vault0), decide (r.1.vault1 = wu_col_state.vault1),
        decide (r.1.find (0, -64, 64) = (wu_col_state.find (0, -64, 64)).map (fun q => { q with owed0 := 0, owed1 := 0 })),
        (r.1.find (0, -64, 64)).map (fun p => (p.liq, p.owed0, p.owed1)),
        decide (balTok (balOf r.1.bal 0) Tok.t0 = balTok (balOf wu_col_state.bal 0) Tok.t0 + 9642),
        decide (balTok (balOf r.1.bal 0) Tok.t1 = balTok (balOf wu_col_state.bal 0) Tok.t1))) =
      some (Out.collect 9642 0, true, true, true, some (0, 0, 0), true, true) := sorry

/-- Witness for `tokens_conserved`, on the instance with a second user: the instance is reachable and has two users. The crossing swap of user 0 (the first instance's `w_swap`) moves the user's balance of both tokens and both vaults, and for each token the user's
    balance plus the vault is what it was, while user 1's balance is unchanged; a donation of user 1 (1,000 of token 0) moves user 1's balance and the vault of token 0 by the same amount and leaves user 0's balance as it was; the opening of a position
    (a call with no token user) leaves both vaults as they were. -/
theorem witness_tokens_conserved :
    Reachable wu_state ∧ 1 < wu_state.bal.length ∧
    w_swap.holder = some 0 ∧ (Op.donate 1 Tok.t0 1000).holder = some 1 ∧ (Op.openPos 0 (-64) 64).holder = none ∧
    (step wu_state w_swap).toOption.map (fun r => (
        decide (balTok (balOf r.1.bal 0) Tok.t0 + r.1.vault0 = balTok (balOf wu_state.bal 0) Tok.t0 + wu_state.vault0),
        decide (balTok (balOf r.1.bal 0) Tok.t1 + r.1.vault1 = balTok (balOf wu_state.bal 0) Tok.t1 + wu_state.vault1),
        decide (balOf r.1.bal 0 ≠ balOf wu_state.bal 0), decide (r.1.vault0 ≠ wu_state.vault0), decide (r.1.vault1 ≠ wu_state.vault1),
        decide (balOf r.1.bal 1 = balOf wu_state.bal 1))) = some (true, true, true, true, true, true) ∧
    (step wu_state (Op.donate 1 Tok.t0 1000)).toOption.map (fun r => (
        decide (balTok (balOf r.1.bal 1) Tok.t0 + r.1.vault0 = balTok (balOf wu_state.bal 1) Tok.t0 + wu_state.vault0),
        decide (balTok (balOf r.1.bal 1) Tok.t1 + r.1.vault1 = balTok (balOf wu_state.bal 1) Tok.t1 + wu_state.vault1),
        decide (balTok (balOf r.1.bal 1) Tok.t0 + 1000 = balTok (balOf wu_state.bal 1) Tok.t0),
        decide (balOf r.1.bal 0 = balOf wu_state.bal 0))) = some (true, true, true, true) ∧
    (step wu_state (Op.openPos 0 (-64) 64)).toOption.map (fun r => (
        decide (r.1.vault0 = wu_state.vault0), decide (r.1.vault1 = wu_state.vault1), decide (r.1.bal = wu_state.bal))) = some (true, true, true) := sorry

/-- Witness for `others_untouched`, on the instance with a second user: the state with the third position over [-64, 64] opened is reachable and holds three positions; the funding of that position returns, and the two other positions (the wide and the narrow one,
    funded) are in the pool as they were, while the funded position's own record changed (it holds liquidity now); the crossing swap, which names no position, returns and leaves all three as they were; the call that names the position
    is the position's own (`posKey` is its key) and the swap names none. -/
theorem witness_others_untouched :
    Reachable wu_open_state ∧ wu_open_state.positions.length = 3 ∧ w_pa ∈ wu_open_state.positions ∧ w_pb ∈ wu_open_state.positions ∧
    wf_inc.posKey = some (0, -64, 64) ∧ w_swap.posKey = none ∧ w_pa.key ≠ (0, -64, 64) ∧ w_pb.key ≠ (0, -64, 64) ∧
    (step wu_open_state wf_inc).toOption.map (fun r => (r.2,
        decide (∀ q ∈ wu_open_state.positions, wf_inc.posKey ≠ some q.key → q ∈ r.1.positions),
        decide (w_pa ∈ r.1.positions), decide (w_pb ∈ r.1.positions),
        decide (({ owner := 0, lo := -64, hi := 64 } : Position) ∉ r.1.positions))) = some (Out.modify 3195225 3194228, true, true, true, true) ∧
    (step wu_open_state w_swap).toOption.map (fun r => (decide (∀ q ∈ wu_open_state.positions, w_swap.posKey ≠ some q.key → q ∈ r.1.positions), decide (r.1.positions = wu_open_state.positions))) =
      some (true, true) := sorry

/-- Witness for `swap_steps_credit_fee`: the crossing swap of the first instance (a swap of 12,879,040,579 of token 0 down through tick -128) returns two steps that took a fee: at tick 0 with liquidity 2 x 10^12 (the sum of the two positions' liquidity, both ranges hold
    tick 0), a fee of 38,637,122 and growth 356,364,550,639,346, and at tick -129 with liquidity 10^12 (the wide position alone), a fee of 1 and growth 18,446,744; the fees add up to the swap's fee 38,637,123; every step has liquidity, its growth is
    `fee_growth_delta` of its fee and liquidity, and its liquidity is the sum over the positions whose range holds its tick. -/
theorem witness_swap_steps :
    Reachable w_state ∧
    (step w_state w_swap).toOption.map (fun r => (r.2, r.2.creditsFee w_state.positions)) =
      some (Out.swap true 12840403456 38637123 12758491366
              [({ tick := 0, liq := 2000000000000, dg := 356364550639346, fee := 38637122 } : Step),
               ({ tick := -129, liq := 1000000000000, dg := 18446744, fee := 1 } : Step)] [-128], true) := sorry

/-- Witness for `modify_respects_bounds`, with bounds that bind, on the instance with a second user: the third position over [-64, 64] exists with no liquidity; its funding with 10^9 liquidity returns 3,195,225 of token 0 and 3,194,228 of token 1 when the maximums are exactly those
    (so `a0 ≤ b0` and `a1 ≤ b1` with equality) and is refused with `SlippageExceeded` when the maximum of token 0 is one unit less; once funded, its emptying of the same 10^9 returns 3,195,224 and 3,194,227 when the minimums are exactly those, and is refused with
    `SlippageExceeded` when the minimum of token 0 is one unit more. -/
theorem witness_modify_bounds :
    Reachable wu_open_state ∧ Reachable wu_funded_state ∧
    liqDelta true 1000000000 = 1000000000 ∧ liqDelta false 1000000000 = -1000000000 ∧
    (step wu_open_state wu_inc_tight).toOption.map (fun r => r.2) = some (Out.modify 3195225 3194228) ∧
    refusedWith Err.SlippageExceeded (step wu_open_state wu_inc_low) = true ∧
    (step wu_funded_state wu_dec_tight).toOption.map (fun r => r.2) = some (Out.modify 3195224 3194227) ∧
    refusedWith Err.SlippageExceeded (step wu_funded_state wu_dec_high) = true := sorry

/-- Witness for `swap_fuel_irrelevant`, on the crossing swap of the first instance (a swap of 12,879,040,579 of token 0 over the arrays -5632 and 0, with the default limit): the state is reachable, the amount is a `u64`, and the engine run with 18, 19, 40 and 1000 iterations returns the same
    result as `swapEngine`, which is the swap of `witness_swap_crossing` (it takes 12,840,403,456 and a fee of 38,637,123, pays 12,758,491,366, ends at price 18329067761203520318 on tick -129 with liquidity 10^12, and crosses tick -128). -/
theorem witness_swap_fuel :
    Reachable w_state ∧ 12879040579 ≤ U64_MAX ∧ 18 ≤ 18 ∧ 18 ≤ 19 ∧ 18 ≤ 40 ∧ 18 ≤ 1000 ∧
    (swapEngine w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) =
      some (12840403456, 38637123, 12758491366, 18329067761203520318, -129, 1000000000000, [-128]) ∧
    (swapEngineF 18 w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) =
      (swapEngine w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) ∧
    (swapEngineF 19 w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) =
      (swapEngine w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) ∧
    (swapEngineF 40 w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) =
      (swapEngine w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) ∧
    (swapEngineF 1000 w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) =
      (swapEngine w_state.pool w_state.ticks [-5632, 0] true 12879040579 (default_limit true 0)).toOption.map
      (fun r => (r.amountIn, r.fee, r.amountOut, r.sqrtP, r.cur, r.liq, r.crossed)) := sorry

/-- Witness for `next_target_fuel_irrelevant`, on the first instance (initialized ticks -640, -128, 128, 640; 158 bits, so 160 rounds): the state is reachable, the tick is in range, and the walk from tick 0 downward over the arrays 0 and -5632 finds tick -128 (initialized),
    and the walk from tick 700 upward over the array 0 finds none and answers the band edge 443636 (not initialized); each is the same with 160, 161 and 1000 rounds as with `nextTarget`. -/
theorem witness_next_target_fuel :
    Reachable w_state ∧ (MIN_TICK - 1 ≤ 0 ∧ (0 : Int) ≤ MAX_TICK) ∧ (MIN_TICK - 1 ≤ 700 ∧ (700 : Int) ≤ MAX_TICK) ∧ bitmapBits w_state.pool + 2 ≤ 160 ∧
    (nextTarget w_state.pool w_state.ticks [-5632, 0] 0 true (default_limit true 0)).toOption = some (-128, true) ∧
    (nextTargetF 160 w_state.pool w_state.ticks [-5632, 0] 0 true (default_limit true 0)).toOption = some (-128, true) ∧
    (nextTargetF 161 w_state.pool w_state.ticks [-5632, 0] 0 true (default_limit true 0)).toOption = some (-128, true) ∧
    (nextTargetF 1000 w_state.pool w_state.ticks [-5632, 0] 0 true (default_limit true 0)).toOption = some (-128, true) ∧
    (nextTarget w_state.pool w_state.ticks [0] 700 false (default_limit false 0)).toOption = some (443636, false) ∧
    (nextTargetF 160 w_state.pool w_state.ticks [0] 700 false (default_limit false 0)).toOption = some (443636, false) ∧
    (nextTargetF 161 w_state.pool w_state.ticks [0] 700 false (default_limit false 0)).toOption = some (443636, false) ∧
    (nextTargetF 1000 w_state.pool w_state.ticks [0] 700 false (default_limit false 0)).toOption = some (443636, false) := sorry

end RomeDexClmmState.Proof
