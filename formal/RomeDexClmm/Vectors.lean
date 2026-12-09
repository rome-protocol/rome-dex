-- The vector file contracts/test/vectors/lean-clmm.json, made by the model in Spec.lean: edge cases (the end ticks, the ticks around every power of two,
-- the prices at them and one either side, zero and maximal liquidity, both directions, the swap step on the edge of reaching its target, fee growth
-- counters on both sides of 2^128) and seeded random ones. The rows are replayed by a test in clmm/ (src/curve/lean_vectors.rs, `lean_vectors`): it runs
-- every row against the real functions and demands the same result, `none` included. `lake env lean --run RomeDexClmm/Vectors.lean` prints the file;
-- formal/check.sh requires it byte for byte.
-- Every number is a decimal string, because a u128 does not fit a JSON number. A row is a JSON array of strings: the operation, its arguments, then the
-- result: `none`, or `some` followed by the fields of the value.
import RomeDexClmm.Spec
open RomeDexClmm

namespace RomeDexClmm.Vectors

abbrev Gen := StateM UInt64

/-- splitmix64: a fixed, dependency-free generator, so the file is byte-stable. -/
def next : Gen UInt64 := do
  let s ← get
  let s' := s + 0x9E3779B97F4A7C15
  set s'
  let z := (s' ^^^ (s' >>> 30)) * 0xBF58476D1CE4E5B9
  let z := (z ^^^ (z >>> 27)) * 0x94D049BB133111EB
  pure (z ^^^ (z >>> 31))

def nextNat : Gen Nat := do pure (← next).toNat

/-- A value in `1..=u128::MAX`, spread over every magnitude, the extremes over-represented. -/
def huge : Gen Nat := do
  let k := (← nextNat) % 12
  if k = 0 then pure U128_MAX
  else if k = 1 then pure 1
  else
    let hi ← nextNat
    let lo ← nextNat
    let sh := (← nextNat) % 128
    pure (min U128_MAX (max 1 (((hi <<< 64) + lo) >>> sh)))

/-- A value in `1..=u64::MAX`, spread over every magnitude. -/
def wide : Gen Nat := do
  let x ← nextNat
  let sh := (← nextNat) % 64
  pure (max 1 (x >>> sh))

/-- A tick in range, uniform. -/
def randomTick : Gen Int := do
  let r := (← nextNat) % 887273
  pure ((r : Int) - 443636)

def str (n : Nat) : String := toString n
def row (xs : List String) : String := "[" ++ ",".intercalate (xs.map fun s => "\"" ++ s ++ "\"") ++ "]"
def optNat : Option Nat → List String
  | none => ["none"]
  | some v => ["some", str v]
def optInt : Option Int → List String
  | none => ["none"]
  | some v => ["some", toString v]
def optStep : Option SwapStep → List String
  | none => ["none"]
  | some s => ["some", str s.sqrt_price_next, str s.amount_in, str s.amount_out, str s.fee_amount]
def b (x : Bool) : String := if x then "1" else "0"

def rowMulShift (a c : Nat) : String := row (["mul_shift_q64", str a, str c] ++ optNat (mul_shift_q64 a c))
def rowMulDivFloor (a c d : Nat) : String := row (["mul_div_floor", str a, str c, str d] ++ optNat (mul_div_floor a c d))
def rowMulDivCeil (a c d : Nat) : String := row (["mul_div_ceil", str a, str c, str d] ++ optNat (mul_div_ceil a c d))
def rowDivFloor (n d : Nat) : String := row (["u512_div_floor", str n, str d] ++ optNat (u512_div_floor n d))
def rowDivCeil (n d : Nat) : String := row (["u512_div_ceil", str n, str d] ++ optNat (u512_div_ceil n d))
def rowTick (t : Int) : String := row (["get_sqrt_price_at_tick", toString t] ++ optNat (get_sqrt_price_at_tick t))
def rowTickAt (p : Nat) : String := row (["get_tick_at_sqrt_price", str p] ++ optInt (get_tick_at_sqrt_price p))
def rowAmount0 (a c l : Nat) (up : Bool) : String :=
  row (["get_amount_0_delta", str a, str c, str l, b up] ++ optNat (get_amount_0_delta a c l up))
def rowAmount1 (a c l : Nat) (up : Bool) : String :=
  row (["get_amount_1_delta", str a, str c, str l, b up] ++ optNat (get_amount_1_delta a c l up))
def rowAddLiq (l : Nat) (d : Int) : String := row (["add_liquidity_delta", str l, toString d] ++ optNat (add_liquidity_delta l d))
def rowNext0 (p l a : Nat) : String :=
  row (["next_sqrt_price_from_amount_0_in", str p, str l, str a] ++ optNat (next_sqrt_price_from_amount_0_in p l a))
def rowNext1 (p l a : Nat) : String :=
  row (["next_sqrt_price_from_amount_1_in", str p, str l, str a] ++ optNat (next_sqrt_price_from_amount_1_in p l a))
def rowStep (c t l r0 f : Nat) : String :=
  let r := min r0 U128_MAX
  row (["compute_swap_step", str c, str t, str l, str r, str f] ++ optStep (compute_swap_step c t l r f))
def rowFgDelta (f l : Nat) : String := row (["fee_growth_delta", str f, str l] ++ optNat (fee_growth_delta f l))
def rowFgInside (tl tu tc : Int) (g lo up : Nat) : String :=
  row (["fee_growth_inside", toString tl, toString tu, toString tc, str g, str lo, str up] ++
    ["some", str (fee_growth_inside tl tu tc g lo up)])
def rowFeesOwed (l n o : Nat) : String := row (["fees_owed", str l, str n, str o] ++ optNat (fees_owed l n o))

/-- Ticks at the ends, around zero, and around every power of two on both sides. -/
def edgeTicks : List Int :=
  let pows := (List.range 20).flatMap fun i =>
    let p : Int := 2 ^ i
    [p - 1, p, p + 1, -(p - 1), -p, -(p + 1)]
  [-443637, -443636, -443635, 443635, 443636, 443637, -887273, 887273, 0, 1, -1, 2, -2, 3, -3] ++ pows
    ++ [443636 - 1024, 443636 - 4096, -443636 + 1024, -443636 + 4096, 262143, 262144, 262145, -262144, 131071, 65535, 65536, 524287, -524287]

/-- Prices at the edge ticks, one either side, and the ends of the range. -/
def edgePrices : List Nat :=
  let atTicks := edgeTicks.flatMap fun t => match get_sqrt_price_at_tick t with
    | none => []
    | some v => [v - 1, v, v + 1]
  [0, 1, MIN_SQRT_PRICE - 1, MIN_SQRT_PRICE, MIN_SQRT_PRICE + 1, MAX_SQRT_PRICE - 1, MAX_SQRT_PRICE, MAX_SQRT_PRICE + 1, Q64, Q64 - 1, Q64 + 1,
   2 ^ 96, 2 ^ 127, U128_MAX] ++ atTicks

def edgeLiquidity : List Nat := [0, 1, 2, 1000, 2 ^ 32, 2 ^ 64 - 1, 2 ^ 64, 2 ^ 64 + 1, 2 ^ 96, 2 ^ 127, U128_MAX - 1, U128_MAX]
def edgeAmounts : List Nat := [0, 1, 2, 3, 1000, 999999, 1000000, 2 ^ 64 - 1, 2 ^ 64, 2 ^ 127, U128_MAX - 1, U128_MAX]
def edgeFees : List Nat := [0, 1, 100, 500, 3000, 10000, 500000, 999998, 999999, 1000000, 1000001, 2 ^ 32 - 1]

/-- A handful of prices to pair with each other: both orders, the same price twice, the ends. -/
def pairPrices : List Nat :=
  let ts : List Int := [-443636, -300000, -65536, -1024, -1, 0, 1, 60, 1024, 65536, 300000, 443636]
  [1, MIN_SQRT_PRICE, Q64 - 1, 2 ^ 127, U128_MAX] ++ ts.filterMap get_sqrt_price_at_tick

def edgeRows : List String :=
  let mulShift := edgeAmounts.flatMap fun a => edgeAmounts.map fun c => rowMulShift a c
  let mulFloor := edgeAmounts.flatMap fun a => edgeAmounts.flatMap fun c =>
    ([0, 1, 2, 2 ^ 64, 2 ^ 127, U128_MAX] : List Nat).map fun d => rowMulDivFloor a c d
  let mulCeil := edgeAmounts.flatMap fun a => edgeAmounts.flatMap fun c =>
    ([0, 1, 2, 2 ^ 64, 2 ^ 127, U128_MAX] : List Nat).map fun d => rowMulDivCeil a c d
  -- the 512-bit divisions, around the u128 limit and with a zero divisor
  let big : List Nat := [0, 1, 2, U128_MAX, 2 ^ 128, 2 ^ 128 + 1, 2 ^ 256 - 1, 2 ^ 256, 2 ^ 320 - 1, 2 ^ 511, 2 ^ 512 - 1]
  let divs := big.flatMap fun n => ([0, 1, 2, 3, U128_MAX, 2 ^ 128, 2 ^ 256 - 1] : List Nat).flatMap fun d =>
    [rowDivFloor n d, rowDivCeil n d]
  let ticks := edgeTicks.map rowTick
  let tickAt := edgePrices.map rowTickAt
  -- the amount deltas: every pair of the paired prices, both orders, every liquidity, both roundings
  let am := pairPrices.flatMap fun a => pairPrices.flatMap fun c => ([0, 1, 2 ^ 64, 2 ^ 96, U128_MAX] : List Nat).flatMap fun l =>
    [rowAmount0 a c l true, rowAmount0 a c l false, rowAmount1 a c l true, rowAmount1 a c l false]
  let addLiq := edgeAmounts.flatMap fun l => ([0, 1, -1, 2 ^ 64, -(2 ^ 64), 2 ^ 127 - 1, -(2 ^ 127)] : List Int).map fun d => rowAddLiq l d
  let nx := pairPrices.flatMap fun p => ([0, 1, 2 ^ 64, 2 ^ 127, U128_MAX] : List Nat).flatMap fun l => edgeAmounts.flatMap fun a => [rowNext0 p l a, rowNext1 p l a]
  -- the swap step: each direction, the target near and far, the input around what reaches it
  let stepPrices : List Nat := [1, MIN_SQRT_PRICE, 2 ^ 127] ++ (([-65536, 0, 60, 65536, 443636] : List Int).filterMap get_sqrt_price_at_tick)
  let steps := stepPrices.flatMap fun c => stepPrices.flatMap fun t => ([0, 1, 2 ^ 64, U128_MAX] : List Nat).flatMap fun l =>
    ([0, 3000, 999999, 1000000] : List Nat).flatMap fun f =>
      let toTarget : Nat := (if c ≥ t then get_amount_0_delta t c l true else get_amount_1_delta c t l true).getD 0
      ([0, toTarget - 1, toTarget, toTarget + 1, toTarget * 2, 1000000] : List Nat).map fun r => rowStep c t l r f
  let fg := edgeAmounts.flatMap fun f => edgeLiquidity.map fun l => rowFgDelta f l
  let globals : List Nat := [0, 1, 2 ^ 127, U128_MAX]
  let ft : List Int := [-100, -1, 0, 1, 100]
  let inside := globals.flatMap fun g => globals.flatMap fun lo => globals.flatMap fun up => ft.flatMap fun tc =>
    [rowFgInside (-1) 1 tc g lo up, rowFgInside 0 0 tc g lo up, rowFgInside (-100) 100 tc g lo up]
  let owed := edgeLiquidity.flatMap fun l => globals.flatMap fun n => globals.map fun o => rowFeesOwed l n o
  mulShift ++ mulFloor ++ mulCeil ++ divs ++ ticks ++ tickAt ++ am ++ addLiq ++ nx ++ steps ++ fg ++ inside ++ owed

/-- Every tick that is a multiple of 1999 (a prime, so every residue of the bit pattern), the price at it, and the tick back. -/
def sweepRows : List String :=
  (List.range 445).flatMap fun (i : Nat) =>
    let t : Int := (i : Int) * 1999 - 443636
    match get_sqrt_price_at_tick t with
    | none => [rowTick t]
    | some v => [rowTick t, rowTickAt v, rowTickAt (v + 1), rowTickAt (v - 1)]

/-- A price from the generator: the price at a random tick, or a random value in the range, or a random u128. -/
def randomPrice : Gen Nat := do
  let k := (← nextNat) % 4
  if k = 0 then do
    let t ← randomTick
    pure ((get_sqrt_price_at_tick t).getD 1)
  else if k = 1 then do
    let t ← randomTick
    pure (((get_sqrt_price_at_tick t).getD 1) + (← nextNat) % 3 - 1)
  else if k = 2 then do
    let v ← huge
    pure (MIN_SQRT_PRICE + v % (MAX_SQRT_PRICE - MIN_SQRT_PRICE))
  else huge

def randomRows (n : Nat) : Gen (List String) := do
  let mut out : List String := []
  for _ in List.range n do
    let t ← randomTick
    let p ← randomPrice
    let a ← randomPrice
    let c ← randomPrice
    let l ← huge
    let amt ← huge
    let up := (← nextNat) % 2 = 0
    -- a target within a few thousand ticks of a price at a tick, in either direction
    let t0 ← randomTick
    let span : Int := ((← nextNat) % 20000 : Nat) - 10000
    let cur := (get_sqrt_price_at_tick t0).getD 1
    let tgt := (get_sqrt_price_at_tick (max (-443636) (min 443636 (t0 + span)))).getD 1
    let w1 ← wide
    let w2 ← wide
    let liq := if (← nextNat) % 3 = 0 then l else w1 * w2
    let f ← do
      let k := (← nextNat) % 3
      if k = 0 then pure ((← nextNat) % 1000000) else if k = 1 then pure (edgeFees[(← nextNat) % edgeFees.length]!) else pure ((← nextNat) % 10000)
    let toTarget : Nat := (if cur ≥ tgt then get_amount_0_delta tgt cur liq true else get_amount_1_delta cur tgt liq true).getD 0
    let sh := (← nextNat) % 40
    let r := match (← nextNat) % 4 with
      | 0 => toTarget
      | 1 => toTarget - toTarget / 3
      | 2 => (toTarget * 2) >>> (sh % 3)
      | _ => amt >>> (sh * 3)
    let g ← huge
    let lo ← huge
    let upv ← huge
    let tc ← randomTick
    let tl ← randomTick
    let tu ← randomTick
    out := out ++ [rowTick t, rowTickAt p, rowAmount0 a c l up, rowAmount1 a c l up, rowAmount0 a c l (!up), rowAmount1 a c l (!up),
      rowNext0 p liq (amt >>> sh), rowNext1 p liq (amt >>> sh), rowStep cur tgt liq r f, rowStep tgt cur liq r f,
      rowFgDelta amt l, rowFgInside tl tu tc g lo upv, rowFeesOwed l g lo, rowMulShift l amt, rowMulDivFloor l amt g, rowMulDivCeil l amt g,
      rowAddLiq l (Int.ofNat (amt % (2 ^ 127)) - (if up then 0 else (2 ^ 126 : Int)))]
  pure out

def file : String :=
  let rows := edgeRows ++ sweepRows ++ Id.run ((randomRows 250).run' 0x434C4D4D4D415448)
  "{\"about\":\"rome-dex formal/RomeDexClmm/Vectors.lean: rows [op, args, result], every number a decimal string. mul_shift_q64 [a, b]; mul_div_floor and mul_div_ceil [a, b, denom]; u512_div_floor and u512_div_ceil [num, denom] -> none | some q; get_sqrt_price_at_tick [tick] -> none | some price; get_tick_at_sqrt_price [price] -> none | some tick; get_amount_0_delta and get_amount_1_delta [a, b, liquidity, roundUp 0|1] -> none | some amount; add_liquidity_delta [liquidity, delta] -> none | some liquidity; next_sqrt_price_from_amount_0_in and next_sqrt_price_from_amount_1_in [price, liquidity, amount] -> none | some price; compute_swap_step [current, target, liquidity, remaining, feePips] -> none | some next in out fee; fee_growth_delta [fee, liquidity]; fee_growth_inside [lower, upper, current, global, lowerOutside, upperOutside] -> some growth; fees_owed [liquidity, now, last]\",\"cases\":[\n"
    ++ ",\n".intercalate rows ++ "\n]}\n"

end RomeDexClmm.Vectors

def main : IO Unit := IO.print RomeDexClmm.Vectors.file
