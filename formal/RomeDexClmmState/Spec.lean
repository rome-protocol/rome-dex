-- TRUSTED. The model of the concentrated-liquidity pool as a state machine: the handlers of clmm/src/processor.rs at handler level, over an abstract state
-- (the pool's fields, the tick arrays that exist, every tick, the bitmap, the positions, both vaults and the users' token balances). It mirrors
-- clmm/src/engine.rs (`swap`, `next_target`, `array_for`, `amounts_for_liquidity`, `set_price`, `modify_position`), clmm/src/state.rs (`Tick::{update, clear, cross,
-- is_initialized}`, `Position::update_fees`, `fee_growth_inside_from_ticks`, `check_tick`, `tick_array_start_index`, `tick_offset`, and the bitmap functions of `Pool`),
-- clmm/src/processor.rs (`init_pool`, `init_tick_array`, `open_position`, `modify_liquidity`, `collect`, `close_position`, `swap`, `set_price`, `default_limit`,
-- `check_pool_params`), clmm/src/instruction.rs (the types of the arguments, and the conversion of a liquidity delta to `i128`) and clmm/src/error.rs (the error variants), one Lean function for each Rust
-- function where the Rust has one, with the same rounding, the same order of operations and the same refusals. A refusal is an `Except.error` and changes nothing: the
-- chain reverts a failed instruction whole. The functions of clmm/src/curve/ are the ones of RomeDexClmm/Spec.lean, imported, not written again: where the Rust returns
-- an error from one of them, the wrapper here returns the variant the Rust returns (the curve model has only `none`).
--
-- What the model takes as given, and what the replay checks, is written in formal/README.md ("The state machine"). In short: account validation (owner, signer, PDA and
-- key checks, the token program pin) is not modelled, a handler is given well-formed accounts, except that an account that does not exist (a tick array that was never
-- initialized, a position never opened or closed, a pool never initialized) is refused with `IllegalOwner`, as the program refuses an account it does not own. The byte layer
-- (pack, unpack, slots, header, bitmap bytes) is not modelled: the replay decodes the real accounts after every call and compares every field with this state. The bitmap's
-- byte-skipping search is modelled as its specification (the nearest set bit by a linear scan); tests in clmm/ (a property test, and the listed bitmap families, not all bitmaps) hold the Rust to that.
--
-- The last section is not Rust. It holds the definitions the statements of the state machine are written with (the sums over positions, the fee growth inside a range
-- as the state holds it, the arrays a swap reads, the exit of a position), and `Run` and `Reachable`.
import RomeDexClmm.Spec

namespace RomeDexClmmState
open RomeDexClmm

def U64_MAX : Nat := 2 ^ 64 - 1
def U128 : Nat := 2 ^ 128
def I128_MIN : Int := -(2 ^ 127)
def I128_MAX : Int := 2 ^ 127 - 1
/-- The range of an `i32` (the Rust type of a tick). -/
def I32_MIN : Int := -2147483648
def I32_MAX : Int := 2147483647
/-- `TICK_ARRAY_SIZE`: slots in a tick array. -/
def TICK_ARRAY_SIZE : Nat := 88
/-- `MAX_CROSSINGS_PER_SWAP`. -/
def MAX_CROSSINGS_PER_SWAP : Nat := 16
/-- `MAX_SWAP_ARRAYS`. -/
def MAX_SWAP_ARRAYS : Nat := 3
/-- `MIN_TIER_SPACING`. -/
def MIN_TIER_SPACING : Nat := 8
/-- `POOL_TIERS`: the permitted `(fee_pips, tick_spacing)` pairs. -/
def POOL_TIERS : List (Nat × Nat) := [(500, 8), (3000, 64), (10000, 128)]

/-- `ClmmError`, in the order of the Rust enum, then the errors the program passes on from the runtime and the token program: `IllegalOwner` (an account the program
    does not own), and the two errors of an SPL token transfer the handlers can meet (code 1, not enough tokens; code 14, the destination balance would pass `u64`). -/
inductive Err where
  | TickOutOfBounds
  | SqrtPriceOutOfBounds
  | MathOverflow
  | ZeroLiquidity
  | InvalidTickRange
  | InvalidTickArraySequence
  | InvalidInstruction
  | AlreadyInitialized
  | Uninitialized
  | AddressMismatch
  | InvalidTokenAccount
  | IncorrectTokenProgram
  | Unauthorized
  | SlippageExceeded
  | InvalidParams
  | IllegalOwner
  | TokenInsufficientFunds
  | TokenOverflow
  deriving DecidableEq, Repr

/-- The name the replay compares: the variant's name, `Token(Custom(code))` for an error of the token program. -/
def Err.name : Err → String
  | .TickOutOfBounds => "TickOutOfBounds"
  | .SqrtPriceOutOfBounds => "SqrtPriceOutOfBounds"
  | .MathOverflow => "MathOverflow"
  | .ZeroLiquidity => "ZeroLiquidity"
  | .InvalidTickRange => "InvalidTickRange"
  | .InvalidTickArraySequence => "InvalidTickArraySequence"
  | .InvalidInstruction => "InvalidInstruction"
  | .AlreadyInitialized => "AlreadyInitialized"
  | .Uninitialized => "Uninitialized"
  | .AddressMismatch => "AddressMismatch"
  | .InvalidTokenAccount => "InvalidTokenAccount"
  | .IncorrectTokenProgram => "IncorrectTokenProgram"
  | .Unauthorized => "Unauthorized"
  | .SlippageExceeded => "SlippageExceeded"
  | .InvalidParams => "InvalidParams"
  | .IllegalOwner => "IllegalOwner"
  | .TokenInsufficientFunds => "Token(Custom(1))"
  | .TokenOverflow => "Token(Custom(14))"

/-- A call that returns a value or is refused with an error. -/
abbrev M := Except Err

/-- `Option` to `M`: the Rust's `Err(e)` where the curve model has `none`. -/
def orErr {α : Type} (e : Err) : Option α → M α
  | none => throw e
  | some a => pure a

/-! The curve functions with the error the Rust returns. -/

/-- `get_sqrt_price_at_tick`: `TickOutOfBounds` outside the band, else `MathOverflow` where the model has `none`. -/
def sqrtAtTickE (t : Int) : M Nat :=
  if ¬ (MIN_TICK ≤ t ∧ t ≤ MAX_TICK) then throw Err.TickOutOfBounds
  else orErr Err.MathOverflow (get_sqrt_price_at_tick t)

/-- `get_tick_at_sqrt_price`: `SqrtPriceOutOfBounds` outside the band, else `MathOverflow` (the search calls `get_sqrt_price_at_tick` inside the band). -/
def tickAtSqrtE (p : Nat) : M Int :=
  if ¬ (MIN_SQRT_PRICE ≤ p ∧ p ≤ MAX_SQRT_PRICE) then throw Err.SqrtPriceOutOfBounds
  else orErr Err.MathOverflow (get_tick_at_sqrt_price p)

/-- `get_amount_0_delta`: `SqrtPriceOutOfBounds` for a zero price, else `MathOverflow`. -/
def amount0E (a b l : Nat) (up : Bool) : M Nat :=
  if min a b = 0 then throw Err.SqrtPriceOutOfBounds
  else orErr Err.MathOverflow (get_amount_0_delta a b l up)

/-- `get_amount_1_delta`: `MathOverflow`. -/
def amount1E (a b l : Nat) (up : Bool) : M Nat := orErr Err.MathOverflow (get_amount_1_delta a b l up)

/-- `add_liquidity_delta`: `MathOverflow`. -/
def addLiqE (l : Nat) (d : Int) : M Nat := orErr Err.MathOverflow (add_liquidity_delta l d)

/-! The state. -/

/-- One tick slot (`Tick`). `gross` is a `u128`, `net` an `i128`, the outside growths wrap in `u128`. The default is the all-zero slot. -/
structure Tick where
  gross : Nat := 0
  net : Int := 0
  out0 : Nat := 0
  out1 : Nat := 0
  deriving DecidableEq, Repr

/-- A position account, keyed by `(owner, lo, hi)` as its address is. `owner` is a number standing for the owner's key. -/
structure Position where
  owner : Nat
  lo : Int
  hi : Int
  liq : Nat := 0
  last0 : Nat := 0
  last1 : Nat := 0
  owed0 : Nat := 0
  owed1 : Nat := 0
  deriving DecidableEq, Repr

/-- The pool fields the engine reads and writes (`Pool`). Bit `i` of `bitmap` is the array that starts at `first_array_start + i * span`. -/
structure Pool where
  fee_pips : Nat
  spacing : Nat
  cur : Int
  sqrtP : Nat
  liq : Nat := 0
  fg0 : Nat := 0
  fg1 : Nat := 0
  posLiq : Nat := 0
  bitmap : Nat := 0
  deriving DecidableEq, Repr

/-- One pool and what the handlers touch. `arrays` holds the starts of the tick-array accounts that exist; `ticks` holds every tick, and a slot of an array that does not
    exist is the default; `positions` holds at most one position for a key; `vault0` and `vault1` are the token balances of the two vaults; `bal` holds the balances of
    the users, `(token 0, token 1)` for each user number. -/
structure State where
  pool : Pool
  arrays : List Int := []
  ticks : Int → Tick := fun _ => ({} : Tick)
  positions : List Position := []
  vault0 : Nat := 0
  vault1 : Nat := 0
  bal : List (Nat × Nat) := []

/-- What exists before the pool is created: the tier it will have, what each user holds, and what the two vault accounts hold (the vault accounts exist before the pool
    does, and anyone can transfer tokens into them). -/
structure World where
  fee_pips : Nat
  spacing : Nat
  bal : List (Nat × Nat)
  vault0 : Nat := 0
  vault1 : Nat := 0

inductive Tok where
  | t0
  | t1
  deriving DecidableEq, Repr

/-- The calls, with the argument ranges of their Rust types: `i32` for a tick, `u64` for an amount or a bound, `u128` for a liquidity or a price. A call whose argument is
    outside its type (including a tick that names an account: its address derives from an `i32`) is not an instruction the chain can carry; the model refuses it with
    `InvalidInstruction` at the dispatch (`argsOk`, `dispatchCheck`), before any account is read, so that every call in a `Run` is one the Rust could be given. A delta that
    is a `u128` but does not fit an `i128` is refused as `InvalidParams`, as `Processor::process` refuses it. `la` and `ua` are the tick arrays given for the lower and the
    upper bound (the same account twice is one array). `swap` takes the arrays in the order the call lists them. `donate` is a plain token transfer into a vault, which anyone
    can make. -/
inductive Op where
  | initPool (sqrtP : Nat)
  | initTickArray (start : Int)
  | openPos (owner : Nat) (lo hi : Int)
  | increase (owner : Nat) (lo hi : Int) (delta max0 max1 : Nat) (la ua : Int)
  | decrease (owner : Nat) (lo hi : Int) (delta min0 min1 : Nat) (la ua : Int)
  | collect (owner : Nat) (lo hi : Int)
  | close (owner : Nat) (lo hi : Int)
  | swap (owner : Nat) (zeroForOne : Bool) (amountIn minOut limit : Nat) (arrays : List Int)
  | setPrice (sqrtP : Nat)
  | donate (owner : Nat) (tok : Tok) (amount : Nat)
  deriving DecidableEq, Repr

/-- One `compute_swap_step` of a swap that took a fee: the tick the loop was at, the liquidity of the step, the fee growth it added and the fee. -/
structure Step where
  tick : Int
  liq : Nat
  dg : Nat
  fee : Nat
  deriving DecidableEq, Repr

/-- What a call returns besides the new state. -/
inductive Out where
  | nothing
  | modify (a0 a1 : Nat)
  | collect (a0 a1 : Nat)
  | swap (zeroForOne : Bool) (amountIn fee amountOut : Nat) (steps : List Step) (crossed : List Int)
  deriving DecidableEq, Repr

/-! state.rs -/

/-- `Tick::is_initialized`. -/
def Tick.isInitialized (t : Tick) : Bool := t.gross != 0

/-- `Tick::update`: apply a position's delta (`isUpper` selects the sign of the net), seed the outside growths on a first initialization at or below the current tick,
    and say whether the tick flipped between initialized and empty. A zero delta on an empty tick at or below the current tick seeds it and does not flip it. -/
def Tick.update (t : Tick) (delta : Int) (isUpper : Bool) (tickIndex cur : Int) (g0 g1 : Nat) : M (Tick × Bool) := do
  let grossAfter ← addLiqE t.gross delta
  let t1 : Tick := if t.gross = 0 ∧ tickIndex ≤ cur then { t with out0 := g0, out1 := g1 } else t
  let net' : Int := if isUpper then t1.net - delta else t1.net + delta
  if net' < I128_MIN ∨ I128_MAX < net' then throw Err.MathOverflow
  pure ({ t1 with gross := grossAfter, net := net' }, (grossAfter == 0) != (t.gross == 0))

/-- `Tick::clear`. -/
def Tick.clear (t : Tick) : Tick := { t with out0 := 0, out1 := 0 }

/-- `Tick::cross`: flip the outside growths; the net is returned as it is. -/
def Tick.cross (t : Tick) (g0 g1 : Nat) : Tick × Int :=
  ({ t with out0 := wrapping_sub g0 t.out0, out1 := wrapping_sub g1 t.out1 }, t.net)

/-- `Position::update_fees`: accrue the fees since the checkpoint at the current inside growth, then checkpoint. -/
def Position.updateFees (p : Position) (in0 in1 : Nat) : M Position := do
  let o0 ← orErr Err.MathOverflow (fees_owed p.liq in0 p.last0)
  let o1 ← orErr Err.MathOverflow (fees_owed p.liq in1 p.last1)
  if o0 > U64_MAX ∨ o1 > U64_MAX then throw Err.MathOverflow
  let n0 := p.owed0 + o0
  let n1 := p.owed1 + o1
  if n0 > U64_MAX ∨ n1 > U64_MAX then throw Err.MathOverflow
  pure { p with owed0 := n0, owed1 := n1, last0 := in0, last1 := in1 }

/-- `fee_growth_inside_from_ticks`. -/
def feeGrowthInsideFromTicks (lower upper : Tick) (tl tu cur : Int) (g0 g1 : Nat) : Nat × Nat :=
  (fee_growth_inside tl tu cur g0 lower.out0 upper.out0, fee_growth_inside tl tu cur g1 lower.out1 upper.out1)

/-- `check_tick`: inside the band, and a multiple of the spacing. -/
def checkTick (tick : Int) (spacing : Nat) : M Unit :=
  if ¬ (MIN_TICK ≤ tick ∧ tick ≤ MAX_TICK) then throw Err.TickOutOfBounds
  else if tick % (spacing : Int) ≠ 0 then throw Err.InvalidTickRange
  else pure ()

/-- `TICK_ARRAY_SIZE * tick_spacing`. -/
def spanOf (spacing : Nat) : Int := (TICK_ARRAY_SIZE : Int) * (spacing : Int)

/-- `tick_array_start_index`: floor-aligned to the span, clamped to the `i32` range. -/
def tickArrayStartIndex (tick : Int) (spacing : Nat) : Int :=
  max (-(2 ^ 31)) (min (2 ^ 31 - 1) (Int.ediv tick (spanOf spacing) * spanOf spacing))

/-- `tick_offset`, as a slot number: refused if the tick is not a multiple of the spacing from the start, or outside the array. -/
def tickSlot (start : Int) (spacing : Nat) (tick : Int) : M Nat :=
  let rel := tick - start
  if rel % (spacing : Int) ≠ 0 then throw Err.InvalidTickRange
  else
    let slot := Int.ediv rel (spacing : Int)
    if slot < 0 ∨ (TICK_ARRAY_SIZE : Int) ≤ slot then throw Err.TickOutOfBounds
    else pure slot.toNat

/-- `get_tick`: the tick, read from the array that starts at `start`. -/
def readTick (spacing : Nat) (ticks : Int → Tick) (start tick : Int) : M Tick := do
  let _ ← tickSlot start spacing tick
  pure (ticks tick)

/-- `set_tick`: write the tick into the array that starts at `start`. -/
def writeTick (spacing : Nat) (ticks : Int → Tick) (start tick : Int) (v : Tick) : M (Int → Tick) := do
  let _ ← tickSlot start spacing tick
  pure (fun t => if t = tick then v else ticks t)

/-- `slot_initialized`: slot `k` of the array that starts at `start` holds a tick with liquidity. -/
def slotInit (spacing : Nat) (ticks : Int → Tick) (start : Int) (k : Nat) : Bool :=
  (ticks (start + (k : Int) * (spacing : Int))).gross != 0

/-- `array_has_initialized_tick`. -/
def arrayHasInitialized (spacing : Nat) (ticks : Int → Tick) (start : Int) : Bool :=
  (List.range TICK_ARRAY_SIZE).any (fun k => slotInit spacing ticks start k)

/-- `Pool::first_array_start`. -/
def firstArrayStart (p : Pool) : Int := Int.ediv MIN_TICK (spanOf p.spacing) * spanOf p.spacing

/-- `tick_array_count`: the arrays whose start lies in the band at this spacing. -/
def tickArrayCount (spacing : Nat) : Nat :=
  (Int.ediv MAX_TICK (spanOf spacing) - Int.ediv MIN_TICK (spanOf spacing) + 1).toNat

/-- `Pool::bitmap_bits`: none for a spacing the bitmap cannot cover. -/
def bitmapBits (p : Pool) : Nat := if p.spacing < MIN_TIER_SPACING then 0 else tickArrayCount p.spacing

/-- `Pool::array_bit`: the bit of the array that starts at `start`, if an array of the band starts there. -/
def arrayBit (p : Pool) (start : Int) : Option Nat :=
  if bitmapBits p = 0 then none
  else
    let span := spanOf p.spacing
    let rel := start - firstArrayStart p
    if rel < 0 ∨ rel % span ≠ 0 then none
    else
      let bit := (Int.ediv rel span).toNat
      if bit < bitmapBits p then some bit else none

/-- `Pool::array_initialized`. -/
def arrayInitialized (p : Pool) (start : Int) : Bool :=
  match arrayBit p start with
  | none => false
  | some b => p.bitmap.testBit b

/-- `Pool::set_array_initialized`: `TickOutOfBounds` for a start no array of the band has. -/
def setArrayInitialized (p : Pool) (start : Int) (v : Bool) : M Pool :=
  match arrayBit p start with
  | none => throw Err.TickOutOfBounds
  | some b =>
    if v then pure { p with bitmap := if p.bitmap.testBit b then p.bitmap else p.bitmap + 2 ^ b }
    else pure { p with bitmap := if p.bitmap.testBit b then p.bitmap - 2 ^ b else p.bitmap }

/-- `Pool::next_initialized_array`, as its specification: the start of the nearest array with its bit set, strictly below the array of `start` going down (`z`) or strictly
    above going up; `start` need not be an array start. -/
def nextInitializedArray (p : Pool) (start : Int) (z : Bool) : Option Int :=
  let bits := bitmapBits p
  if bits = 0 then none
  else
    let span := spanOf p.spacing
    let first := firstArrayStart p
    let at_ := Int.ediv (start - first) span
    if z then
      let from_ := min (at_ - 1) ((bits : Int) - 1)
      ((List.range bits).filter (fun (i : Nat) => decide ((i : Int) ≤ from_) && p.bitmap.testBit i)).getLast?.map
        (fun (i : Nat) => first + (i : Int) * span)
    else
      let from_ := max (at_ + 1) 0
      ((List.range bits).filter (fun (i : Nat) => decide (from_ ≤ (i : Int)) && p.bitmap.testBit i)).head?.map
        (fun (i : Nat) => first + (i : Int) * span)

/-! engine.rs -/

/-- `array_for`: the provided array holding `tick`. -/
def arrayFor (win : List Int) (tick : Int) (spacing : Nat) : M Int :=
  let start := tickArrayStartIndex tick spacing
  if win.contains start then pure start else throw Err.InvalidTickArraySequence

/-- The loop of `next_target`; `fuel` bounds the walk over arrays (each round moves to a later set bit, and the bitmap has at most 1,262 bits). -/
def nextTargetLoop (pool : Pool) (ticks : Int → Tick) (win : List Int) (z : Bool) (lim : Nat) : Nat → Int → Int → M (Int × Bool)
  | 0, _, _ => throw Err.MathOverflow
  | fuel + 1, cand, start =>
    let sp : Int := (pool.spacing : Int)
    let span : Int := spanOf pool.spacing
    let edge : Int := if z then MIN_TICK else MAX_TICK
    let advance : M (Int × Bool) :=
      match nextInitializedArray pool start z with
      | some next => nextTargetLoop pool ticks win z lim fuel (if z then next + span - sp else next) next
      | none => pure (edge, false)
    if arrayInitialized pool start then
      if win.contains start then
        let slot : Nat := (Int.ediv (cand - start) sp).toNat
        let found : Option Nat :=
          if z then ((List.range (slot + 1)).reverse).find? (fun k => slotInit pool.spacing ticks start k)
          else ((List.range TICK_ARRAY_SIZE).filter (fun k => slot ≤ k)).find? (fun k => slotInit pool.spacing ticks start k)
        match found with
        | some k => pure (start + (k : Int) * sp, true)
        | none => advance
      else do
        let near ← sqrtAtTickE (max MIN_TICK (min MAX_TICK cand))
        if (z && decide (near < lim)) || (!z && decide (lim < near)) then pure (edge, false)
        else throw Err.InvalidTickArraySequence
    else advance

/-- `next_target`: the next aligned tick to step toward from `tick` (exclusive going up, inclusive going down) and whether it is initialized; with none left in the
    direction, the band edge and `false`. -/
def nextTarget (pool : Pool) (ticks : Int → Tick) (win : List Int) (tick : Int) (z : Bool) (lim : Nat) : M (Int × Bool) :=
  let sp : Int := (pool.spacing : Int)
  let aligned := Int.ediv tick sp * sp
  let cand := if z then aligned else aligned + sp
  nextTargetLoop pool ticks win z lim (bitmapBits pool + 2) cand (tickArrayStartIndex cand pool.spacing)

/-- The variables of the swap loop of `swap`. -/
structure SwapSt where
  ticks : Int → Tick
  sqrtP : Nat
  tick : Int
  liq : Nat
  fgIn : Nat
  remaining : Nat
  totalIn : Nat
  totalOut : Nat
  totalFee : Nat
  crossings : Nat
  steps : List Step
  crossed : List Int

/-- The loop of `swap`, `fuel` iterations at most (the loop ends after at most 17: every iteration but the last crosses an initialized tick, and the 16th crossing ends it). -/
def swapLoop (pool : Pool) (z : Bool) (lim : Nat) (win : List Int) : Nat → SwapSt → M SwapSt
  | 0, _ => throw Err.MathOverflow
  | fuel + 1, st =>
    if ¬ (0 < st.remaining ∧ st.sqrtP ≠ lim) then pure st
    else do
      let stepStart := st.sqrtP
      let (nextTick, initialized) ← nextTarget pool st.ticks win st.tick z lim
      let targetSqrt ← sqrtAtTickE (max MIN_TICK (min MAX_TICK nextTick))
      let clamped : Nat := if z then max targetSqrt lim else min targetSqrt lim
      let st1 : SwapSt ←
        if st.liq = 0 then pure { st with sqrtP := clamped }
        else do
          let stp ← orErr Err.MathOverflow (compute_swap_step st.sqrtP clamped st.liq st.remaining pool.fee_pips)
          let used ← orErr Err.MathOverflow (checked_add stp.amount_in stp.fee_amount)
          let rem ← orErr Err.MathOverflow (checked_sub st.remaining used)
          let tin ← orErr Err.MathOverflow (checked_add st.totalIn stp.amount_in)
          let tout ← orErr Err.MathOverflow (checked_add st.totalOut stp.amount_out)
          let tfee ← orErr Err.MathOverflow (checked_add st.totalFee stp.fee_amount)
          if stp.fee_amount > 0 then do
            let dg ← orErr Err.MathOverflow (fee_growth_delta stp.fee_amount st.liq)
            pure { st with remaining := rem, totalIn := tin, totalOut := tout, totalFee := tfee,
                           fgIn := (st.fgIn + dg) % U128, sqrtP := stp.sqrt_price_next,
                           steps := st.steps ++ [({ tick := st.tick, liq := st.liq, dg := dg, fee := stp.fee_amount } : Step)] }
          else
            pure { st with remaining := rem, totalIn := tin, totalOut := tout, totalFee := tfee, sqrtP := stp.sqrt_price_next }
      if st1.sqrtP = targetSqrt then do
        let st2 : SwapSt ←
          if initialized then do
            let start ← arrayFor win nextTick pool.spacing
            let t ← readTick pool.spacing st1.ticks start nextTick
            let (g0, g1) : Nat × Nat := if z then (st1.fgIn, pool.fg1) else (pool.fg0, st1.fgIn)
            let (t', net) := t.cross g0 g1
            let ticks' ← writeTick pool.spacing st1.ticks start nextTick t'
            let signed : Int ← if z then (if net = I128_MIN then throw Err.MathOverflow else pure (-net)) else pure net
            let liq' ← addLiqE st1.liq signed
            pure { st1 with ticks := ticks', liq := liq', crossings := st1.crossings + 1, crossed := st1.crossed ++ [nextTick] }
          else pure st1
        let st3 : SwapSt := { st2 with tick := if z then nextTick - 1 else nextTick }
        if st3.crossings ≥ MAX_CROSSINGS_PER_SWAP then pure st3 else swapLoop pool z lim win fuel st3
      else if st1.sqrtP ≠ stepStart then do
        let t ← tickAtSqrtE st1.sqrtP
        swapLoop pool z lim win fuel { st1 with tick := t }
      else swapLoop pool z lim win fuel st1

/-- `SwapOutcome`, with the ticks the swap wrote, and the trace of the steps that took a fee and the ticks it crossed. -/
structure SwapRes where
  amountIn : Nat
  fee : Nat
  amountOut : Nat
  sqrtP : Nat
  cur : Int
  liq : Nat
  fgIn : Nat
  ticks : Int → Tick
  steps : List Step
  crossed : List Int

/-- `engine::swap`: exact-in over the arrays `win` (the starts the call lists, all of which exist). -/
def swapEngine (pool : Pool) (ticks : Int → Tick) (win : List Int) (z : Bool) (amountIn : Nat) (lim : Nat) : M SwapRes := do
  if amountIn = 0 then throw Err.ZeroLiquidity
  let validLim : Bool :=
    if z then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < pool.sqrtP) else decide (pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE)
  if !validLim then throw Err.SqrtPriceOutOfBounds
  let st0 : SwapSt :=
    { ticks := ticks, sqrtP := pool.sqrtP, tick := pool.cur, liq := pool.liq, fgIn := (if z then pool.fg0 else pool.fg1),
      remaining := amountIn, totalIn := 0, totalOut := 0, totalFee := 0, crossings := 0, steps := [], crossed := [] }
  let st ← swapLoop pool z lim win 40 st0
  if st.totalIn > U64_MAX ∨ st.totalFee > U64_MAX ∨ st.totalOut > U64_MAX then throw Err.MathOverflow
  pure { amountIn := st.totalIn, fee := st.totalFee, amountOut := st.totalOut, sqrtP := st.sqrtP,
         cur := max MIN_TICK (min MAX_TICK st.tick), liq := st.liq, fgIn := st.fgIn, ticks := st.ticks,
         steps := st.steps, crossed := st.crossed }

/-- `amounts_for_liquidity`: the token amounts for `l` over `[tl, tu]` at the price; `up` rounds up (paid in), else down (paid out). -/
def amountsForLiquidity (sqrtP : Nat) (cur tl tu : Int) (l : Nat) (up : Bool) : M (Nat × Nat) := do
  let sl ← sqrtAtTickE tl
  let su ← sqrtAtTickE tu
  if cur < tl then
    let a0 ← amount0E sl su l up
    pure (a0, 0)
  else if cur < tu then
    let a0 ← amount0E sqrtP su l up
    let a1 ← amount1E sl sqrtP l up
    pure (a0, a1)
  else
    let a1 ← amount1E sl su l up
    pure (0, a1)

/-- `engine::set_price`: refused once any position holds liquidity, or outside the band. -/
def setPriceE (pool : Pool) (p : Nat) : M Pool :=
  if pool.posLiq ≠ 0 then throw Err.InvalidParams
  else if ¬ (MIN_SQRT_PRICE ≤ p ∧ p ≤ MAX_SQRT_PRICE) then throw Err.SqrtPriceOutOfBounds
  else do
    let t ← tickAtSqrtE p
    pure { pool with cur := t, sqrtP := p }

/-- What `modify_position` leaves: the pool, the position, the ticks, and the amounts to move. -/
structure ModRes where
  pool : Pool
  pos : Position
  ticks : Int → Tick
  a0 : Nat
  a1 : Nat

/-- The `update_tick` closure of `modify_position`: find the array of the tick in the window, apply the delta to the tick, write it back. -/
def updTick (pool : Pool) (win : List Int) (delta : Int) (tk : Int → Tick) (tick : Int) (isUpper : Bool) :
    M ((Int → Tick) × Tick × Bool) := do
  let start ← arrayFor win tick pool.spacing
  let t ← readTick pool.spacing tk start tick
  let (t', flipped) ← t.update delta isUpper tick pool.cur pool.fg0 pool.fg1
  let tk' ← writeTick pool.spacing tk start tick t'
  pure (tk', t', flipped)

/-- Clear a boundary tick that flipped empty, now that the fees are checkpointed. -/
def clearTick (pool : Pool) (win : List Int) (tk : Int → Tick) (tick : Int) (flipped : Bool) (t : Tick) : M (Int → Tick) :=
  if flipped && !t.isInitialized then do
    let start ← arrayFor win tick pool.spacing
    writeTick pool.spacing tk start tick t.clear
  else pure tk

/-- A tick that flipped may have made its array's first or last initialized tick: record whether the array holds an initialized tick. -/
def markArray (pool : Pool) (win : List Int) (tk : Int → Tick) (pl : Pool) (tick : Int) (flipped : Bool) : M Pool :=
  if flipped then do
    let start ← arrayFor win tick pool.spacing
    setArrayInitialized pl start (arrayHasInitialized pool.spacing tk start)
  else pure pl

/-- `engine::modify_position`: apply `delta` to the position and, if in range, the pool; `win` holds the array of each bound. -/
def modifyPosition (pool : Pool) (ticks : Int → Tick) (p : Position) (win : List Int) (delta : Int) : M ModRes := do
  let tl := p.lo
  let tu := p.hi
  let newPosLiq ← addLiqE p.liq delta
  let (ticks1, lower, lowerFlipped) ← updTick pool win delta ticks tl false
  let (ticks2, upper, upperFlipped) ← updTick pool win delta ticks1 tu true
  let (in0, in1) := feeGrowthInsideFromTicks lower upper tl tu pool.cur pool.fg0 pool.fg1
  let p1 ← p.updateFees in0 in1
  let p2 : Position := { p1 with liq := newPosLiq }
  let posLiq ← addLiqE pool.posLiq delta
  let liq ← if tl ≤ pool.cur ∧ pool.cur < tu then addLiqE pool.liq delta else pure pool.liq
  let ticks3 ← clearTick pool win ticks2 tl lowerFlipped lower
  let ticks4 ← clearTick pool win ticks3 tu upperFlipped upper
  let pool1 : Pool := { pool with posLiq := posLiq, liq := liq }
  let pool2 ← markArray pool win ticks4 pool1 tl lowerFlipped
  let pool3 ← markArray pool win ticks4 pool2 tu upperFlipped
  let (a0, a1) ← amountsForLiquidity pool.sqrtP pool.cur tl tu delta.natAbs (decide (0 ≤ delta))
  pure { pool := pool3, pos := p2, ticks := ticks4, a0 := a0, a1 := a1 }

/-! processor.rs -/

/-- `default_limit`: the limit, or the band edge for the direction if it is zero. -/
def defaultLimit (z : Bool) (lim : Nat) : Nat :=
  if lim ≠ 0 then lim else if z then MIN_SQRT_PRICE else MAX_SQRT_PRICE

/-- `check_pool_params`: the tier is in the table and the price is inside the band. -/
def checkPoolParams (fee spacing sqrtP : Nat) : M Unit :=
  if !(POOL_TIERS.contains (fee, spacing)) then throw Err.InvalidParams
  else if ¬ (MIN_SQRT_PRICE ≤ sqrtP ∧ sqrtP ≤ MAX_SQRT_PRICE) then throw Err.SqrtPriceOutOfBounds
  else pure ()

def balOf (l : List (Nat × Nat)) (u : Nat) : Nat × Nat := l.getD u (0, 0)

def balTok (b : Nat × Nat) : Tok → Nat
  | .t0 => b.1
  | .t1 => b.2

def balWith (b : Nat × Nat) : Tok → Nat → Nat × Nat
  | .t0, v => (v, b.2)
  | .t1, v => (b.1, v)

def State.vault (s : State) : Tok → Nat
  | .t0 => s.vault0
  | .t1 => s.vault1

def State.withVault (s : State) : Tok → Nat → State
  | .t0, v => { s with vault0 := v }
  | .t1, v => { s with vault1 := v }

/-- An SPL transfer of `amt` from user `u`'s token account into the vault of `x`: refused if the user holds less, or the vault balance would pass `u64`. -/
def toVault (s : State) (u : Nat) (x : Tok) (amt : Nat) : M State :=
  let b := balOf s.bal u
  if balTok b x < amt then throw Err.TokenInsufficientFunds
  else if s.vault x + amt > U64_MAX then throw Err.TokenOverflow
  else
    let s1 := s.withVault x (s.vault x + amt)
    pure { s1 with bal := s.bal.set u (balWith b x (balTok b x - amt)) }

/-- An SPL transfer of `amt` out of the vault of `x` to user `u`'s token account, signed by the pool. -/
def fromVault (s : State) (u : Nat) (x : Tok) (amt : Nat) : M State :=
  let b := balOf s.bal u
  if s.vault x < amt then throw Err.TokenInsufficientFunds
  else if balTok b x + amt > U64_MAX then throw Err.TokenOverflow
  else
    let s1 := s.withVault x (s.vault x - amt)
    pure { s1 with bal := s.bal.set u (balWith b x (balTok b x + amt)) }

def State.find (s : State) (k : Nat × Int × Int) : Option Position := s.positions.find? (fun p => decide (p.owner = k.1 ∧ p.lo = k.2.1 ∧ p.hi = k.2.2))

/-- The positions with `p` replaced by `q` (same key). -/
def replacePos (ps : List Position) (p q : Position) : List Position :=
  ps.map (fun r => if r.owner = p.owner ∧ r.lo = p.lo ∧ r.hi = p.hi then q else r)

/-- `init_pool`, on a pool that does not exist: the tier and the price are checked, the current tick is the price's tick. -/
def initPool (w : World) (sqrtP : Nat) : M State := do
  checkPoolParams w.fee_pips w.spacing sqrtP
  let cur ← tickAtSqrtE sqrtP
  pure { pool := { fee_pips := w.fee_pips, spacing := w.spacing, cur := cur, sqrtP := sqrtP }, bal := w.bal, vault0 := w.vault0, vault1 := w.vault1 }

/-- `init_tick_array`: aligned to the span and overlapping the band, and not yet there. -/
def doInitTickArray (s : State) (start : Int) : M State := do
  let sp := s.pool.spacing
  if tickArrayStartIndex start sp ≠ start ∨ MAX_TICK < start ∨ start + spanOf sp ≤ MIN_TICK then throw Err.InvalidParams
  if s.arrays.contains start then throw Err.AlreadyInitialized
  pure { s with arrays := s.arrays ++ [start] }

/-- `open_position`: both bounds in the band and aligned, the lower below the upper, and no position there yet. -/
def doOpen (s : State) (owner : Nat) (lo hi : Int) : M State := do
  checkTick lo s.pool.spacing
  checkTick hi s.pool.spacing
  if hi ≤ lo then throw Err.InvalidTickRange
  if (s.find (owner, lo, hi)).isSome then throw Err.AlreadyInitialized
  pure { s with positions := s.positions ++ [({ owner := owner, lo := lo, hi := hi } : Position)] }

/-- `modify_liquidity`, increase (`delta` positive) or decrease: the position, then the lower array, then the upper one if it is another account; the engine; the `u64`
    amounts; the slippage bounds (maximums for an increase, minimums for a decrease); then the transfers, token 0 before token 1, each only if the amount is not zero. -/
def doModify (s : State) (owner : Nat) (lo hi : Int) (delta : Int) (b0 b1 : Nat) (la ua : Int) : M (State × Out) := do
  let p ← orErr Err.IllegalOwner (s.find (owner, lo, hi))
  if !(s.arrays.contains la) then throw Err.IllegalOwner
  if !(la == ua) && !(s.arrays.contains ua) then throw Err.IllegalOwner
  let win : List Int := if la == ua then [la] else [la, ua]
  let r ← modifyPosition s.pool s.ticks p win delta
  if r.a0 > U64_MAX ∨ r.a1 > U64_MAX then throw Err.MathOverflow
  let within : Bool :=
    if 0 ≤ delta then decide (r.a0 ≤ b0 ∧ r.a1 ≤ b1) else decide (b0 ≤ r.a0 ∧ b1 ≤ r.a1)
  if !within then throw Err.SlippageExceeded
  let s1 : State := { s with pool := r.pool, ticks := r.ticks, positions := replacePos s.positions p r.pos }
  let s2 ← if r.a0 = 0 then pure s1 else if 0 ≤ delta then toVault s1 owner .t0 r.a0 else fromVault s1 owner .t0 r.a0
  let s3 ← if r.a1 = 0 then pure s2 else if 0 ≤ delta then toVault s2 owner .t1 r.a1 else fromVault s2 owner .t1 r.a1
  pure (s3, .modify r.a0 r.a1)

/-- `collect`: pay out what the position is owed, token 0 then token 1, each only if it is not zero. -/
def doCollect (s : State) (owner : Nat) (lo hi : Int) : M (State × Out) := do
  let p ← orErr Err.IllegalOwner (s.find (owner, lo, hi))
  let s1 : State := { s with positions := replacePos s.positions p { p with owed0 := 0, owed1 := 0 } }
  let s2 ← if p.owed0 > 0 then fromVault s1 owner .t0 p.owed0 else pure s1
  let s3 ← if p.owed1 > 0 then fromVault s2 owner .t1 p.owed1 else pure s2
  pure (s3, .collect p.owed0 p.owed1)

/-- `close_position`: only a position with no liquidity and nothing owed. -/
def doClose (s : State) (owner : Nat) (lo hi : Int) : M (State × Out) := do
  let p ← orErr Err.IllegalOwner (s.find (owner, lo, hi))
  if p.liq ≠ 0 ∨ p.owed0 ≠ 0 ∨ p.owed1 ≠ 0 then throw Err.InvalidParams
  pure ({ s with positions := s.positions.filter (fun q => decide (¬ (q.owner = p.owner ∧ q.lo = p.lo ∧ q.hi = p.hi))) }, .nothing)

/-- Whether an array start is listed twice. -/
def hasDup : List Int → Bool
  | [] => false
  | a :: rest => rest.contains a || hasDup rest

def tokIn (z : Bool) : Tok := if z then .t0 else .t1
def tokOut (z : Bool) : Tok := if z then .t1 else .t0

/-- `swap`: more than three arrays or a repeated one is refused, then each array must exist, then the engine; the slippage bound; the pool, the arrays and then the
    tokens move (the input with its fee into the vault, then the output out of the other vault). -/
def doSwap (s : State) (owner : Nat) (z : Bool) (amountIn minOut limitArg : Nat) (arrs : List Int) : M (State × Out) := do
  if arrs.length > MAX_SWAP_ARRAYS then throw Err.InvalidTickArraySequence
  if hasDup arrs then throw Err.InvalidTickArraySequence
  if arrs.any (fun a => !(s.arrays.contains a)) then throw Err.IllegalOwner
  let r ← swapEngine s.pool s.ticks arrs z amountIn (defaultLimit z limitArg)
  if r.amountOut < minOut then throw Err.SlippageExceeded
  let pool' : Pool :=
    { s.pool with sqrtP := r.sqrtP, cur := r.cur, liq := r.liq,
                  fg0 := if z then r.fgIn else s.pool.fg0, fg1 := if z then s.pool.fg1 else r.fgIn }
  let s1 : State := { s with pool := pool', ticks := r.ticks }
  let payIn := r.amountIn + r.fee
  if payIn > U64_MAX then throw Err.MathOverflow
  let s2 ← if payIn > 0 then toVault s1 owner (tokIn z) payIn else pure s1
  let s3 ← if r.amountOut > 0 then fromVault s2 owner (tokOut z) r.amountOut else pure s2
  pure (s3, .swap z r.amountIn r.fee r.amountOut r.steps r.crossed)

def fitsU64 (n : Nat) : Bool := decide (n ≤ U64_MAX)
def fitsU128 (n : Nat) : Bool := decide (n < U128)
def fitsI32 (i : Int) : Bool := decide (I32_MIN ≤ i ∧ i ≤ I32_MAX)

/-- Every argument of a call is inside the Rust type it has (the owner is a number standing for a key and has no range). -/
def argsOk : Op → Bool
  | .initPool p => fitsU128 p
  | .initTickArray st => fitsI32 st
  | .openPos _ lo hi => fitsI32 lo && fitsI32 hi
  | .increase _ lo hi d m0 m1 la ua => fitsI32 lo && fitsI32 hi && fitsU128 d && fitsU64 m0 && fitsU64 m1 && fitsI32 la && fitsI32 ua
  | .decrease _ lo hi d m0 m1 la ua => fitsI32 lo && fitsI32 hi && fitsU128 d && fitsU64 m0 && fitsU64 m1 && fitsI32 la && fitsI32 ua
  | .collect _ lo hi => fitsI32 lo && fitsI32 hi
  | .close _ lo hi => fitsI32 lo && fitsI32 hi
  | .swap _ _ a m l arrs => fitsU64 a && fitsU64 m && fitsU128 l && arrs.all fitsI32
  | .setPrice p => fitsU128 p
  | .donate _ _ a => fitsU64 a

/-- The dispatch: an argument outside its Rust type is refused as `InvalidInstruction`; a liquidity that does not fit an `i128` is refused as `InvalidParams`; both before any
    account is read. -/
def dispatchCheck (op : Op) : M Unit := do
  if !argsOk op then throw Err.InvalidInstruction
  match op with
  | .increase _ _ _ d _ _ _ _ => if 2 ^ 127 ≤ d then throw Err.InvalidParams else pure ()
  | .decrease _ _ _ d _ _ _ _ => if 2 ^ 127 ≤ d then throw Err.InvalidParams else pure ()
  | _ => pure ()

-- The refusal of an out-of-range argument has no row in the replay (the Rust side parses fixed-width integers, so the file cannot carry one); these are kernel evaluations of
-- `argsOk`, one for each argument kind just past its range and one in range.
example : argsOk (.swap 0 true (U64_MAX + 1) 0 0 []) = false := by decide +kernel
example : argsOk (.swap 0 true 0 (U64_MAX + 1) 0 []) = false := by decide +kernel
example : argsOk (.swap 0 true 0 0 U128 []) = false := by decide +kernel
example : argsOk (.swap 0 true 0 0 0 [I32_MAX + 1]) = false := by decide +kernel
example : argsOk (.swap 0 true U64_MAX U64_MAX (U128 - 1) [I32_MIN, I32_MAX]) = true := by decide +kernel
example : argsOk (.increase 0 0 64 1 (U64_MAX + 1) 0 0 0) = false := by decide +kernel
example : argsOk (.decrease 0 0 64 U128 0 0 0 0) = false := by decide +kernel
example : argsOk (.increase 0 (I32_MIN - 1) 64 1 0 0 0 0) = false := by decide +kernel
example : argsOk (.openPos 0 0 (I32_MAX + 1)) = false := by decide +kernel
example : argsOk (.initTickArray (I32_MIN - 1)) = false := by decide +kernel
example : argsOk (.initPool U128) = false := by decide +kernel
example : argsOk (.setPrice U128) = false := by decide +kernel
example : argsOk (.donate 0 .t0 (U64_MAX + 1)) = false := by decide +kernel
example : argsOk (.collect 0 I32_MIN I32_MAX) = true := by decide +kernel

/-- The handler a call names, on a pool that exists, once the dispatch has passed it. -/
def stepOp (s : State) : Op → M (State × Out)
  | .initPool p => do
      checkPoolParams s.pool.fee_pips s.pool.spacing p
      throw Err.AlreadyInitialized
  | .initTickArray st => do
      let s' ← doInitTickArray s st
      pure (s', .nothing)
  | .openPos o lo hi => do
      let s' ← doOpen s o lo hi
      pure (s', .nothing)
  | .increase o lo hi d m0 m1 la ua =>
      doModify s o lo hi (d : Int) m0 m1 la ua
  | .decrease o lo hi d m0 m1 la ua =>
      doModify s o lo hi (-(d : Int)) m0 m1 la ua
  | .collect o lo hi => doCollect s o lo hi
  | .close o lo hi => doClose s o lo hi
  | .swap o z a m l arrs => doSwap s o z a m l arrs
  | .setPrice p => do
      let pool' ← setPriceE s.pool p
      pure ({ s with pool := pool' }, .nothing)
  | .donate o x a => do
      let s' ← toVault s o x a
      pure (s', .nothing)

/-- One call on a pool that exists: the dispatch, then the handler. A refused call returns an error and the caller keeps the state it had. -/
def step (s : State) (op : Op) : M (State × Out) := do
  dispatchCheck op
  stepOp s op

/-- A state that holds only what exists before the pool does (its tokens): the pool fields are placeholders, no call but a transfer reads them. -/
def preState (w : World) : State :=
  { pool := { fee_pips := w.fee_pips, spacing := w.spacing, cur := 0, sqrtP := 0 }, bal := w.bal, vault0 := w.vault0, vault1 := w.vault1 }

/-- One call on a pool that may not exist yet: the first `initPool` creates it; before that a transfer into a vault works (a plain token transfer), and every other call is
    refused (a pool account the program does not own is `IllegalOwner`, after the dispatch, which refuses an argument outside its type first). The world changes only by such a transfer. -/
def stepM (w : World) (st : Option State) (op : Op) : M (World × Option State × Out) := do
  dispatchCheck op
  match st, op with
  | none, .initPool p => do
      let s ← initPool w p
      pure (w, some s, .nothing)
  | none, .donate o x a => do
      let s ← toVault (preState w) o x a
      pure ({ w with bal := s.bal, vault0 := s.vault0, vault1 := s.vault1 }, none, .nothing)
  | none, _ => throw Err.IllegalOwner
  | some s, _ => do
      let (s', o) ← stepOp s op
      pure (w, some s', o)

/-! Not Rust: the definitions the statements about the state machine are written with. -/

def Position.key (p : Position) : Nat × Int × Int := (p.owner, p.lo, p.hi)
def Position.owed (p : Position) : Tok → Nat
  | .t0 => p.owed0
  | .t1 => p.owed1
def Position.last (p : Position) : Tok → Nat
  | .t0 => p.last0
  | .t1 => p.last1

def sumLiq (ps : List Position) : Nat := (ps.map (fun p => p.liq)).foldl (· + ·) 0
def sumN (ps : List Position) (f : Position → Nat) : Nat := (ps.map f).foldl (· + ·) 0

/-- The price at a tick of the band (0 outside it); every statement that uses it says the tick is inside the band. -/
def sqrtAt (t : Int) : Nat := (get_sqrt_price_at_tick t).getD 0

/-- `fee_growth_inside_from_ticks` over the state's ticks, for token `x`. -/
def inside (s : State) (p : Position) (x : Tok) : Nat :=
  match x with
  | .t0 => fee_growth_inside p.lo p.hi s.pool.cur s.pool.fg0 (s.ticks p.lo).out0 (s.ticks p.hi).out0
  | .t1 => fee_growth_inside p.lo p.hi s.pool.cur s.pool.fg1 (s.ticks p.lo).out1 (s.ticks p.hi).out1

/-- The fees a position has accrued since its checkpoint, rounded down, as `fees_owed` computes them (without its refusal). -/
def pending (s : State) (p : Position) (x : Tok) : Nat := p.liq * wrapping_sub (inside s p x) (p.last x) / 2 ^ 64

def sumSteps (ks : List Step) : Nat := (ks.map (fun k => k.dg)).foldl (· + ·) 0

def default_limit (z : Bool) (lim : Nat) : Nat := defaultLimit z lim

/-- A limit strictly on the swap's side of the price, inside the band. -/
def validLimit (s : State) (z : Bool) (lim : Nat) : Prop :=
  if z then MIN_SQRT_PRICE ≤ lim ∧ lim < s.pool.sqrtP else s.pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE

def insertInt (x : Int) : List Int → List Int
  | [] => [x]
  | y :: ys => if x ≤ y then x :: y :: ys else y :: insertInt x ys

/-- Ascending order. -/
def sortInts (l : List Int) : List Int := l.foldr insertInt []

/-- Every initialized tick of an existing array, ascending. -/
def allInitTicks (s : State) : List Int :=
  let sp : Int := (s.pool.spacing : Int)
  let all : List Int := (s.arrays.map (fun a => (List.range TICK_ARRAY_SIZE).map (fun (k : Nat) => a + (k : Int) * sp))).foldl (· ++ ·) []
  sortInts (all.filter (fun t => (s.ticks t).gross != 0))

/-- The initialized ticks `t` with `b < t ≤ a` (going down, `z`, in descending order) or `a < t ≤ b` (going up, ascending), over the slots of the existing arrays. -/
def initializedBetween (s : State) (z : Bool) (a b : Int) : List Int :=
  if z then ((allInitTicks s).filter (fun t => decide (b < t ∧ t ≤ a))).reverse
  else (allInitTicks s).filter (fun t => decide (a < t ∧ t ≤ b))

/-- The first candidate tick of a swap: the aligned tick at or below the current tick going down, the next aligned tick above it going up. -/
def firstCandidate (s : State) (z : Bool) : Int :=
  let sp : Int := (s.pool.spacing : Int)
  let aligned := Int.ediv s.pool.cur sp * sp
  if z then aligned else aligned + sp

/-- The price at a tick, with the tick kept inside the band as the engine keeps it. -/
def sqrtAtClamped (t : Int) : Nat := sqrtAt (max MIN_TICK (min MAX_TICK t))

/-- Whether a tick's price is at or before the limit in the walking direction. -/
def withinLimit (z : Bool) (lim : Nat) (t : Int) : Bool :=
  if z then decide (lim ≤ sqrtAtClamped t) else decide (sqrtAtClamped t ≤ lim)

/-- The arrays a swap may read, in walking order: the array of the first candidate when its bit is set, then every array with its bit set beyond it. -/
def walkArrays (s : State) (z : Bool) : List Int :=
  let a0 := tickArrayStartIndex (firstCandidate s z) s.pool.spacing
  let setStarts : List Int :=
    ((List.range (bitmapBits s.pool)).filter (fun i => s.pool.bitmap.testBit i)).map
      (fun (i : Nat) => firstArrayStart s.pool + (i : Int) * spanOf s.pool.spacing)
  let beyond : List Int :=
    if z then (setStarts.filter (fun a => decide (a < a0))).reverse else setStarts.filter (fun a => decide (a0 < a))
  (if arrayInitialized s.pool a0 then [a0] else []) ++ beyond

/-- The nearest slot a walk reads in an array: the first candidate for the first array, else the slot facing the walk. -/
def nearTick (s : State) (z : Bool) (a : Int) : Int :=
  let sp : Int := (s.pool.spacing : Int)
  if a = tickArrayStartIndex (firstCandidate s z) s.pool.spacing then firstCandidate s z
  else if z then a + spanOf s.pool.spacing - sp else a

/-- The arrays a swap must be given, in walking order: every array with its bit set whose nearest slot is at or before the limit, up to the array of the 16th initialized
    tick the walk meets within the limit. An array wholly past the limit is never in it. -/
def needed (s : State) (z : Bool) (lim : Nat) : List Int :=
  let fc := firstCandidate s z
  let ws := (walkArrays s z).filter (fun a => withinLimit z lim (nearTick s z a))
  let ts : List Int := if z then ((allInitTicks s).filter (fun t => decide (t ≤ fc))).reverse else (allInitTicks s).filter (fun t => decide (fc ≤ t))
  let within := (ts.filter (fun t => withinLimit z lim t)).take MAX_CROSSINGS_PER_SWAP
  if within.length < MAX_CROSSINGS_PER_SWAP then ws
  else
    let cut := tickArrayStartIndex ((within.getLast?).getD fc) s.pool.spacing
    ws.filter (fun a => if z then decide (cut ≤ a) else decide (a ≤ cut))

/-- Whether a call's result is the refusal for a tick array that is missing or out of order. -/
def isArrayRefusal {α : Type} : M α → Bool
  | Except.error Err.InvalidTickArraySequence => true
  | _ => false

/-- The least `k` of `0 .. n` for which `p k` holds, and `n` when none does. -/
def leastWith : (Nat → Bool) → Nat → Nat
  | _, 0 => 0
  | p, n + 1 => if p 0 = true then 0 else leastWith (fun k => p (k + 1)) n + 1

/-- The number of arrays of `needed` that a swap of `amt` reads, defined from the model's engine alone: the least `k` such that the swap engine, run over the first `k` arrays of `needed` (with no cap on their number), is not refused for an array.
    It depends on the amount: a small swap stops inside the first arrays and a large one walks on. The engine run over all of `needed` is never refused for an array, so the count is at most the length of `needed`. -/
def arraysForAmount (s : State) (z : Bool) (amt lim : Nat) : Nat :=
  leastWith (fun k => !isArrayRefusal (swapEngine s.pool s.ticks ((needed s z lim).take k) z amt lim)) (needed s z lim).length

/-- The place of `a` in a list of arrays: its index, and the length of the list when it is not in it. -/
def posOf (a : Int) : List Int → Nat
  | [] => 0
  | b :: l => if b = a then 0 else posOf a l + 1

/-- The initialized ticks a swap meets, in the order it meets them: from the first candidate tick on, in the swap's direction. -/
def walkTicks (s : State) (z : Bool) : List Int :=
  let fc := firstCandidate s z
  if z then ((allInitTicks s).filter (fun t => decide (t ≤ fc))).reverse else (allInitTicks s).filter (fun t => decide (fc ≤ t))

/-- The first initialized tick on the swap's way that a swap which crossed the ticks `crossed` did not cross (none when it crossed them all). -/
def firstUncrossed (s : State) (z : Bool) (crossed : List Int) : Option Int :=
  (walkTicks s z).find? (fun t => !crossed.contains t)

/-- A bound on the number of arrays of `needed` that a swap of `amt` reads, taken from one run of the swap engine over all of `needed`, not from runs over shorter lists: the swap's walk stops, at the latest, in the array of the first initialized
    tick it did not cross (the next tick it would have stepped to), so the bound is the number of arrays of `needed` up to and including that array (all of them when the run crossed every tick, or the array is not in `needed`, or the run is refused). An engine whose walk demanded
    arrays beyond that one still returns this same run over all of `needed`, so its bound stays small. -/
def arraysBound (s : State) (z : Bool) (amt lim : Nat) : Nat :=
  match swapEngine s.pool s.ticks (needed s z lim) z amt lim with
  | Except.ok r =>
      match firstUncrossed s z r.crossed with
      | some t => min (needed s z lim).length (posOf (tickArrayStartIndex t s.pool.spacing) (needed s z lim) + 1)
      | none => (needed s z lim).length
  | Except.error _ => (needed s z lim).length

/-- `next_target` with the fuel of its loop as an argument. `nextTarget` is this with the number of bits of the bitmap plus two; the Rust loop has no bound. `next_target_fuel_irrelevant` says the answer is the same for every fuel from there on. -/
def nextTargetF (fuel : Nat) (pool : Pool) (ticks : Int → Tick) (win : List Int) (tick : Int) (z : Bool) (lim : Nat) : M (Int × Bool) :=
  let sp : Int := (pool.spacing : Int)
  let aligned := Int.ediv tick sp * sp
  let cand := if z then aligned else aligned + sp
  nextTargetLoop pool ticks win z lim fuel cand (tickArrayStartIndex cand pool.spacing)

/-- `engine::swap` with the fuel of its loop as an argument. `swapEngine` is this with 40; the Rust loop has no bound. `swap_fuel_irrelevant` says the result is the same for every fuel from 18 on. -/
def swapEngineF (fuel : Nat) (pool : Pool) (ticks : Int → Tick) (win : List Int) (z : Bool) (amountIn : Nat) (lim : Nat) : M SwapRes := do
  if amountIn = 0 then throw Err.ZeroLiquidity
  let validLim : Bool :=
    if z then decide (MIN_SQRT_PRICE ≤ lim ∧ lim < pool.sqrtP) else decide (pool.sqrtP < lim ∧ lim ≤ MAX_SQRT_PRICE)
  if !validLim then throw Err.SqrtPriceOutOfBounds
  let st0 : SwapSt :=
    { ticks := ticks, sqrtP := pool.sqrtP, tick := pool.cur, liq := pool.liq, fgIn := (if z then pool.fg0 else pool.fg1),
      remaining := amountIn, totalIn := 0, totalOut := 0, totalFee := 0, crossings := 0, steps := [], crossed := [] }
  let st ← swapLoop pool z lim win fuel st0
  if st.totalIn > U64_MAX ∨ st.totalFee > U64_MAX ∨ st.totalOut > U64_MAX then throw Err.MathOverflow
  pure { amountIn := st.totalIn, fee := st.totalFee, amountOut := st.totalOut, sqrtP := st.sqrtP,
         cur := max MIN_TICK (min MAX_TICK st.tick), liq := st.liq, fgIn := st.fgIn, ticks := st.ticks,
         steps := st.steps, crossed := st.crossed }

/-- Exit of one position, read in the state it runs in: if it holds liquidity, a decrease of all of it with minimums 0 over the arrays of its bounds; then collect;
    then close. -/
def exitOne (s : State) (k : Nat × Int × Int) : M State := do
  let p ← orErr Err.IllegalOwner (s.find k)
  let la := tickArrayStartIndex p.lo s.pool.spacing
  let ua := tickArrayStartIndex p.hi s.pool.spacing
  let s1 : State ←
    if p.liq ≠ 0 then do
      let (s', _) ← step s (.decrease p.owner p.lo p.hi p.liq 0 0 la ua)
      pure s'
    else pure s
  let (s2, _) ← step s1 (.collect p.owner p.lo p.hi)
  let (s3, _) ← step s2 (.close p.owner p.lo p.hi)
  pure s3

def exitAll (s : State) : List (Nat × Int × Int) → M State
  | [] => pure s
  | k :: ks => do
      let s' ← exitOne s k
      exitAll s' ks

/-- The key of the position a call names, for the calls on one position (`openPos`, `increase`, `decrease`, `collect`, `close`); none for the other calls. -/
def Op.posKey : Op → Option (Nat × Int × Int)
  | .openPos o lo hi => some (o, lo, hi)
  | .increase o lo hi _ _ _ _ _ => some (o, lo, hi)
  | .decrease o lo hi _ _ _ _ _ => some (o, lo, hi)
  | .collect o lo hi => some (o, lo, hi)
  | .close o lo hi => some (o, lo, hi)
  | _ => none

/-- The user whose token accounts a call moves tokens of (`increase`, `decrease`, `collect`, `swap`, `donate`); none for the calls that move no tokens. -/
def Op.holder : Op → Option Nat
  | .increase o _ _ _ _ _ _ _ => some o
  | .decrease o _ _ _ _ _ _ _ => some o
  | .collect o _ _ => some o
  | .swap o _ _ _ _ _ => some o
  | .donate o _ _ => some o
  | _ => none

/-- The sum of the fees of the steps of a swap. -/
def sumFees (ks : List Step) : Nat := (ks.map (fun k => k.fee)).foldl (· + ·) 0

/-- Whether the steps `ks` of a swap that took the fee `fee`, from the positions `ps`, meet what `swap_steps_credit_fee` says: the fees add up to `fee`, and every step has liquidity, took the growth `fee_growth_delta` gives for its fee and
    liquidity, and was taken at a liquidity that is the sum of the liquidity of the positions whose range holds its tick. The witness of that theorem decides this on an instance. -/
def stepsCreditFee (ps : List Position) (fee : Nat) (ks : List Step) : Bool :=
  decide (sumFees ks = fee) &&
    ks.all (fun k => decide (0 < k.liq ∧ fee_growth_delta k.fee k.liq = some k.dg ∧
      k.liq = sumLiq (ps.filter (fun p => decide (p.lo ≤ k.tick ∧ k.tick < p.hi)))))

/-- `stepsCreditFee` of a swap's output (false for the output of another call). -/
def Out.creditsFee (ps : List Position) : Out → Bool
  | Out.swap _ _ fee _ ks _ => stepsCreditFee ps fee ks
  | _ => false

/-- The signed liquidity change of an increase (`up`) or a decrease of `d`. -/
def liqDelta (up : Bool) (d : Nat) : Int := if up then (d : Int) else -(d : Int)

/-- The fee a call's output reports for token `x`: the fee of a swap whose input token is `x`, else 0. -/
def Out.feeIn (o : Out) (x : Tok) : Nat :=
  match o with
  | Out.swap z _ fee _ _ _ => if tokIn z = x then fee else 0
  | _ => 0

/-- What a call's output reports as paid out of positions' owed fees in token `x`: a `collect`'s amount of `x`, else 0. -/
def Out.collectedOf (o : Out) (x : Tok) : Nat :=
  match o with
  | Out.collect a0 a1 => (match x with | Tok.t0 => a0 | Tok.t1 => a1)
  | _ => 0

/-- The fees the swaps of a run took, in token `x` (the sum of the `fee` of every swap output whose input token is `x`). -/
def feesIn (outs : List Out) (x : Tok) : Nat := (outs.map (fun o => o.feeIn x)).foldl (· + ·) 0

/-- What the collects of a run paid out, in token `x`. -/
def collected (outs : List Out) (x : Tok) : Nat := (outs.map (fun o => o.collectedOf x)).foldl (· + ·) 0

/-- Runs from a state; a refused call changes nothing (the chain reverts a failed instruction whole). -/
inductive Run : State → List Op → State → List Out → Prop where
  | nil (s : State) : Run s [] s []
  | ok {s : State} {ops : List Op} {s₁ : State} {outs : List Out} {op : Op} {s₂ : State} {o : Out} :
      Run s ops s₁ outs → step s₁ op = Except.ok (s₂, o) → Run s (ops ++ [op]) s₂ (outs ++ [o])
  | err {s : State} {ops : List Op} {s₁ : State} {outs : List Out} {op : Op} {e : Err} :
      Run s ops s₁ outs → step s₁ op = Except.error e → Run s (ops ++ [op]) s₁ outs

/-- A world whose token balances are token-account balances of one mint each: the supply of a mint is one `u64`, so, for each token, the balances of all the users and of
    the vault together fit a `u64`. A transfer keeps that sum, so no destination balance plus an amount can pass `u64`, as on the chain. -/
def World.Fits (w : World) : Prop :=
  w.bal.foldl (fun a b => a + b.1) 0 + w.vault0 ≤ U64_MAX ∧ w.bal.foldl (fun a b => a + b.2) 0 + w.vault1 ≤ U64_MAX

/-- A state some run from a created pool reaches, from a world whose balances fit one `u64` supply for each token and with calls whose arguments the Rust types hold (the dispatch refuses the rest, and a
    refused call is not in the run's states). -/
def Reachable (s : State) : Prop :=
  ∃ (w : World) (p : Nat) (s₀ : State) (ops : List Op) (outs : List Out),
    w.Fits ∧ initPool w p = Except.ok s₀ ∧ Run s₀ ops s outs

/-! Not Rust: exact amounts as fractions, for the statements about what the vaults hold. -/

/-- A fraction `n / d` of two naturals, written out. Sums of exact amounts with different denominators are compared by cross-multiplication, so that no rational type is needed. -/
structure Fr where
  n : Nat
  d : Nat

/-- `a + b`, as a fraction. -/
def Fr.add (a b : Fr) : Fr := ⟨a.n * b.d + b.n * a.d, a.d * b.d⟩

/-- The sum of a list of fractions (`0 / 1` for the empty list). -/
def frSum : List Fr → Fr
  | [] => ⟨0, 1⟩
  | a :: l => Fr.add a (frSum l)

/-- `a ≤ v` for a natural `v`: `n ≤ v * d`. -/
def Fr.LeNat (a : Fr) (v : Nat) : Prop := a.n ≤ v * a.d

/-- The price a position is valued at: the price of its lower tick if the current tick is below the position's range, the pool's price if it is inside, the price of its upper tick above (the three
    branches of `amountsForLiquidity`). -/
def valuePrice (s : State) (q : Position) : Nat :=
  if s.pool.cur < q.lo then sqrtAt q.lo else if s.pool.cur < q.hi then s.pool.sqrtP else sqrtAt q.hi

/-- The exact amount of token `x` the position's liquidity is worth at the pool's price, before any rounding: token 0 is `L * 2^64 * (1 / c - 1 / su)` and token 1 is `L * (c - sl) / 2^64`, with `c` the price the position
    is valued at and `sl`, `su` the prices of its bounds. -/
def exactPrincipal (s : State) (q : Position) : Tok → Fr
  | Tok.t0 => ⟨q.liq * 2 ^ 64 * (sqrtAt q.hi - valuePrice s q), valuePrice s q * sqrtAt q.hi⟩
  | Tok.t1 => ⟨q.liq * (valuePrice s q - sqrtAt q.lo), 2 ^ 64⟩

/-- What a position is owed in token `x` at its checkpoint plus what it has accrued since, before the rounding down of the accrued part: `(owed * 2^64 + liquidity * growth since the checkpoint) / 2^64`. -/
def feeClaim (s : State) (q : Position) (x : Tok) : Fr :=
  ⟨q.owed x * 2 ^ 64 + q.liq * wrapping_sub (inside s q x) (q.last x), 2 ^ 64⟩

/-- What the program pays out of token `x` for the whole liquidity of a position at the current price and tick (`amountsForLiquidity` rounding down); 0 where the computation is refused. -/
def payOut (s : State) (q : Position) (x : Tok) : Nat :=
  match amountsForLiquidity s.pool.sqrtP s.pool.cur q.lo q.hi q.liq false with
  | Except.ok (a0, a1) => (match x with | Tok.t0 => a0 | Tok.t1 => a1)
  | Except.error _ => 0

end RomeDexClmmState
