-- The vector file contracts/test/vectors/lean-fees.json, made by the model in Spec.lean: edge cases (0, 1, the u64 and u128 maxima, the
-- gross-up of every amount from 1 to 400 on the 0.30% tier, every curated tier, fee configurations a pool should never have, LP mint and burn
-- on pools of every size, counters at and above the vault) and seeded random ones. The rows of the fee, curve and swap operations are replayed
-- by a test in program/ (src/curve/base/test.rs, `lean_vectors`), the rows of the LP operations by one in program/src/processor/tests.rs
-- (`lean_vectors`): each replays its rows against the real functions and demands the same result. `lake env lean --run RomeDexFees/Vectors.lean` prints the file; formal/check.sh requires it byte for byte.
-- Every number is a decimal string, because a u128 does not fit a JSON number. A row is a JSON array of strings: the operation, its
-- arguments, then the result: `none`, or `some` followed by the fields of the value.
import RomeDexFees.Spec
open RomeDexFees

namespace RomeDexFees.Vectors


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

/-- A u64 in `1..=u64::MAX`, spread over every magnitude, the extremes over-represented. -/
def wide : Gen Nat := do
  let k := (← nextNat) % 12
  if k = 0 then pure U64_MAX
  else if k = 1 then pure 1
  else if k = 2 then pure (1 + (← nextNat) % 16)
  else
    let x ← nextNat
    let sh := (← nextNat) % 64
    pure (max 1 (x >>> sh))

/-- A value up to `u128::MAX`, spread over every magnitude: some products of two of them overflow. -/
def huge : Gen Nat := do
  let hi ← nextNat
  let lo ← nextNat
  let sh := (← nextNat) % 128
  pure (max 1 (((hi <<< 64) + lo) >>> sh))

/-- A fraction: disabled, `0/d`, or `n/d` with `n < d`, often tiny. -/
def fraction : Gen (Nat × Nat) := do
  let k := (← nextNat) % 10
  if k = 0 then pure (0, 0)
  else if k = 1 then do pure (0, ← wide)
  else if k ≤ 5 then do
    let d ← wide
    let r ← nextNat
    let sh := (← nextNat) % 41
    pure (((r % d) >>> sh), d)
  else if k ≤ 8 then do
    let r ← nextNat
    let sh := (← nextNat) % 13
    pure (((r % 10000) >>> sh), 10000)
  else do
    let d := 1 + (← nextNat) % 1000000
    pure ((← nextNat) % d, d)

def mkFees (tn td on od : Nat) : Fees := ⟨tn, td, on, od, 0, 0, 0, 0⟩

/-- The three curated tiers (trade and owner cut over 10000): 0.05%, 0.30% (0.25% LPs and 0.05% protocol) and 1.00%. -/
def tiers : List (Nat × Nat × Nat × Nat) := [(5, 10000, 0, 10000), (25, 10000, 5, 10000), (100, 10000, 0, 10000)]

/-- Configurations a pool should not have, or that sit on the edge of the types. The last three have a combined fee of 1 or more. -/
def oddFees : List (Nat × Nat × Nat × Nat) :=
  [ (1, 3, 1, 3), (1, U64_MAX, 1, U64_MAX), (U64_MAX - 1, U64_MAX, 0, 0), (1, 2, 0, 0), (0, 0, 0, 0), (0, 10000, 0, 10000),
    (1, 10000, 0, 0), (0, 0, 1, 10000), (U64_MAX - 1, U64_MAX, 1, 2), (1, 2, 1, 2), (3, 4, 1, 2), (1, 1, 0, 0), (5, 3, 0, 0) ]

def str (n : Nat) : String := toString n
def row (xs : List String) : String := "[" ++ ",".intercalate (xs.map fun s => "\"" ++ s ++ "\"") ++ "]"
def optNat : Option Nat → List String
  | none => ["none"]
  | some v => ["some", str v]
def optPair : Option (Nat × Nat) → List String
  | none => ["none"]
  | some (a, b) => ["some", str a, str b]
def optResult : Option SwapResult → List String
  | none => ["none"]
  | some r => ["some", str r.new_swap_source_amount, str r.new_swap_destination_amount, str r.source_amount_swapped,
      str r.destination_amount_swapped, str r.trade_fee, str r.owner_fee]
def feeArgs (c : Nat × Nat × Nat × Nat) : List String := [str c.1, str c.2.1, str c.2.2.1, str c.2.2.2]
def fees (c : Nat × Nat × Nat × Nat) : Fees := mkFees c.1 c.2.1 c.2.2.1 c.2.2.2

def rowCeilDiv (a b : Nat) : String := row (["checked_ceil_div", str a, str b] ++ optPair (checked_ceil_div a b))
def rowFee (a n d : Nat) : String := row (["calculate_fee", str a, str n, str d] ++ optNat (calculate_fee a n d))
def rowPre (c : Nat × Nat × Nat × Nat) (post : Nat) : String :=
  row (["pre_trading_fee_amount"] ++ feeArgs c ++ [str post] ++ optNat ((fees c).pre_trading_fee_amount post))
def rowToExactOut (d s t : Nat) : String :=
  row (["swap_to_exact_out", str d, str s, str t] ++
    optNat ((constant_product.swap_to_exact_out d s t).map (·.source_amount_swapped)))
def rowSwap (c : Nat × Nat × Nat × Nat) (a s t : Nat) : String :=
  row (["swap"] ++ feeArgs c ++ [str a, str s, str t] ++ optResult (SwapCurve.swap (fees c) a s t))
def rowExactOut (c : Nat × Nat × Nat × Nat) (d s t : Nat) : String :=
  row (["swap_for_exact_out"] ++ feeArgs c ++ [str d, str s, str t] ++ optResult (SwapCurve.swap_for_exact_out (fees c) d s t))

def optTT : Option TradingTokenResult → List String
  | none => ["none"]
  | some r => ["some", str r.token_a_amount, str r.token_b_amount]
def roundName : RoundDirection → String
  | .Floor => "floor"
  | .Ceiling => "ceiling"

def rowPtt (pt s a b : Nat) (rd : RoundDirection) : String :=
  row (["pool_tokens_to_trading_tokens", str pt, str s, str a, str b, roundName rd] ++
    optTT (constant_product.pool_tokens_to_trading_tokens pt s a b rd))
def rowLpOwned (v p : Nat) : String := row (["lp_owned", str v, str p] ++ optNat (Processor.lp_owned v p))
def rowEffective (m : Nat) : String := row (["effective_lp_supply", str m] ++ optNat (some (Processor.effective_lp_supply m)))
def rowDeposit (pt m va vb pa pb : Nat) : String :=
  row (["deposit_all", str pt, str m, str va, str vb, str pa, str pb] ++ optTT (Processor.deposit_all pt m va vb pa pb))
def rowWithdraw (pt m va vb pa pb : Nat) : String :=
  row (["withdraw_all", str pt, str m, str va, str vb, str pa, str pb] ++ optTT (Processor.withdraw_all pt m va vb pa pb))

def amounts : List Nat := [0, 1, 2, 3, 9999, 10000, 10001, U64_MAX, U64_MAX + 1, U128_MAX - 1, U128_MAX]
def fractions : List (Nat × Nat) := [(0, 0), (0, 10000), (1, 10000), (25, 10000), (1, 3), (U64_MAX - 1, U64_MAX), (1, 0), (5, 3)]
def smallValues : List Nat := [0, 1, 2, 3, 7, 10, 99, 100, 10000, U64_MAX, U64_MAX + 1, U128_MAX - 1, U128_MAX]
def reserves : List (Nat × Nat) :=
  [(1, 1), (1, 2), (2, 2), (3, 1000), (1000000, 1000000), (U64_MAX, U64_MAX), (1, U64_MAX), (U64_MAX, 1), (1000000000000, 1000000),
   (U128_MAX, 2)]
def allFees : List (Nat × Nat × Nat × Nat) := tiers ++ oddFees

def edgeRows : List String :=
  let ceil := smallValues.flatMap fun a => smallValues.map fun b => rowCeilDiv a b
  let fee := amounts.flatMap fun a => fractions.map fun (n, d) => rowFee a n d
  -- the gross-up of every amount from 1 to 400 on the 0.30% tier, and of 1 to 40 on the others
  let pre400 := (List.range 400).map fun i => rowPre (25, 10000, 5, 10000) (i + 1)
  let preTiers := (tiers.filter (· ≠ (25, 10000, 5, 10000))).flatMap fun c => (List.range 40).map fun i => rowPre c (i + 1)
  let preEdge := allFees.flatMap fun c => amounts.map fun p => rowPre c p
  let toOut := reserves.flatMap fun (s, t) =>
    ([0, 1, 2, t / 2, t - 1, t, t + 1] : List Nat).map fun d => rowToExactOut d s t
  -- exact-out on the 0.30% tier: every output from 1 to 400 on a pool of a million each side
  let out400 := (List.range 400).map fun i => rowExactOut (25, 10000, 5, 10000) (i + 1) 1000000 1000000
  let outEdge := allFees.flatMap fun c => reserves.flatMap fun (s, t) =>
    ([0, 1, 2, 3, t / 2, t - 1, t, t + 1] : List Nat).map fun d => rowExactOut c d s t
  let swapEdge := allFees.flatMap fun c => reserves.flatMap fun (s, t) =>
    ([0, 1, 2, 3, 332, 333, 10000, U64_MAX, U128_MAX] : List Nat).map fun a => rowSwap c a s t
  ceil ++ fee ++ pre400 ++ preTiers ++ preEdge ++ toOut ++ out400 ++ outEdge ++ swapEdge

def randomFees : Gen (Nat × Nat × Nat × Nat) := do
  if (← nextNat) % 3 = 0 then
    pure (tiers[(← nextNat) % 3]!)
  else
    let (tn, td) ← fraction
    let (on, od) ← fraction
    pure (tn, td, on, od)

/-- A reserve or an amount: mostly a u64, sometimes a u128 (to reach the overflow refusals). -/
def amount : Gen Nat := do
  if (← nextNat) % 8 = 0 then huge else wide

def randomRows (n : Nat) : Gen (List String) := do
  let mut out : List String := []
  for _ in List.range n do
    let c ← randomFees
    let s ← amount
    let t ← amount
    let a ← amount
    let d ← amount
    let sh := (← nextNat) % 41
    let dd := (1 + d % t) >>> sh
    out := out ++ [rowExactOut c (max 1 dd) s t, rowSwap c a s t, rowPre c a, rowToExactOut (max 1 dd) s t]
  for _ in List.range (n / 4) do
    let a ← amount
    let n' ← wide
    let d' ← wide
    let b ← amount
    out := out ++ [rowCeilDiv a b, rowFee a (n' % d') d']
  pure out

/-- LP mint and burn: the curve's share on pools of every size, the LP-owned reserve, the effective supply, and the two handler computations. -/
def lpEdgeRows : List String :=
  let pts : List Nat := [0, 1, 2, 3, 1000, 12345, U64_MAX, U128_MAX]
  let supplies : List Nat := [0, 1, 2, 1000, 1001, 1000000000, U64_MAX + 1000, U128_MAX]
  let pairs : List (Nat × Nat) :=
    [(0, 0), (1, 1), (1, U64_MAX), (1000, 2000), (999999, 1), (U64_MAX, U64_MAX), (U128_MAX, 1), (1, U128_MAX)]
  let ptt := pts.flatMap fun pt => supplies.flatMap fun sp => pairs.flatMap fun (a, b) =>
    [rowPtt pt sp a b .Floor, rowPtt pt sp a b .Ceiling]
  let vals : List Nat := [0, 1, 2, 999, 1000, 1001, 123456789, U64_MAX - 1, U64_MAX]
  let owned := vals.flatMap fun v => vals.map fun p => rowLpOwned v p
  let eff := ([0, 1, 999, 1000, 1001, 1000000000, U64_MAX - 1, U64_MAX] : List Nat).map rowEffective
  let dpts : List Nat := [0, 1, 2, 10, 999, 1000, 1001, 123456, 1000000, U64_MAX]
  let minted : List Nat := [0, 1, 999, 1000, 1000000, 999999000, U64_MAX]
  -- (vault a, vault b, counter a, counter b)
  let pools : List (Nat × Nat × Nat × Nat) :=
    [(0, 0, 0, 0), (1, 1, 0, 0), (1000, 1000, 0, 0), (1000000, 2000000, 0, 0), (1000000, 2000000, 100, 200), (1000, 1000, 1000, 0),
     (5, 7, 6, 0), (U64_MAX, U64_MAX, 0, 0), (U64_MAX, U64_MAX, U64_MAX, U64_MAX), (1, 1000000, 0, 0), (1000000000, 1000000000, 500000000, 0),
     (3, 1000000, 0, 0), (1000000, 1000000, 0, 999999), (U64_MAX, 1, 0, 0)]
  let hand := dpts.flatMap fun pt => minted.flatMap fun m => pools.flatMap fun (va, vb, pa, pb) =>
    [rowDeposit pt m va vb pa pb, rowWithdraw pt m va vb pa pb]
  ptt ++ owned ++ eff ++ hand

/-- LP rows from the generator: pools of any size, counters mostly below the vault, pool tokens up to and past the supply. -/
def lpRandomRows (n : Nat) : Gen (List String) := do
  let mut out : List String := []
  for _ in List.range n do
    let m ← wide
    let va ← wide
    let vb ← wide
    let ca := (← nextNat) % 101
    let cb := (← nextNat) % 101
    let pa := if (← nextNat) % 10 = 0 then min (va + 1) U64_MAX else va * ca / 100
    let pb := if (← nextNat) % 10 = 0 then min (vb + 1) U64_MAX else vb * cb / 100
    let r ← wide
    let sh := (← nextNat) % 41
    let pt := max 1 (r >>> sh)
    let wpt := min U64_MAX (1 + (← nextNat) % (m + 1000))
    let wpt := if (← nextNat) % 5 = 0 then pt else wpt
    let x ← amount
    let y ← amount
    let z ← amount
    let w ← amount
    out := out ++ [rowDeposit pt m va vb pa pb, rowWithdraw wpt m va vb pa pb, rowDeposit (wpt / 7) m va vb pa pb,
      rowPtt x y z w .Floor, rowPtt x y z w .Ceiling, rowPtt (min pt m) (m + 1000) va vb .Ceiling, rowPtt (min pt m) (m + 1000) va vb .Floor,
      rowLpOwned (va % (U64_MAX + 1)) (pa % (U64_MAX + 1))]
  pure out

/-- `Fees::validate` on four fractions (trade, owner trade, owner withdraw, host), each a numerator and a denominator. -/
def rowValidate (a b c d : Nat × Nat) : String :=
  row (["fees_validate", str a.1, str a.2, str b.1, str b.2, str c.1, str c.2, str d.1, str d.2,
    toString (Fees.validate ⟨a.1, a.2, b.1, b.2, c.1, c.2, d.1, d.2⟩)])

/-- The fractions `validate_fraction` is judged on: disabled (0/0), 0/d, n/0 with n above 0, n equal to d, n above d, n below d, the u64 edges. -/
def validateFractions : List (Nat × Nat) :=
  [(0, 0), (0, 1), (1, 0), (1, 1), (1, 2), (2, 1), (5, 3), (25, 10000), (U64_MAX, 0), (U64_MAX, U64_MAX), (U64_MAX - 1, U64_MAX), (0, U64_MAX)]

/-- `Fees::validate`: every fraction alone in each of the four slots (the others disabled), every pair in the trade and owner slots, and
    every fee configuration of the other rows. Appended after all other rows, so the rows above keep their place. -/
def validateRows : List String :=
  let z : Nat × Nat := (0, 0)
  let single := validateFractions.flatMap fun f => [rowValidate f z z z, rowValidate z f z z, rowValidate z z f z, rowValidate z z z f]
  let pairs := validateFractions.flatMap fun f => validateFractions.map fun g => rowValidate f g z z
  let configs := allFees.map fun c => rowValidate (c.1, c.2.1) (c.2.2.1, c.2.2.2) z z
  single ++ pairs ++ configs

def file : String :=
  let rows := edgeRows ++ Id.run ((randomRows 500).run' 0x524F4D4544455846) ++ lpEdgeRows ++ Id.run ((lpRandomRows 300).run' 0x4C504D41544831)
    ++ validateRows
  "{\"about\":\"rome-dex formal/RomeDexFees/Vectors.lean: rows [op, args, result]. calculate_fee [amount, num, den]; checked_ceil_div [a, b] -> none | some quotient divisor; pre_trading_fee_amount [tradeNum, tradeDen, ownerNum, ownerDen, post]; swap_to_exact_out [out, src, dst] -> none | some input; swap [fees(4), in, src, dst] and swap_for_exact_out [fees(4), out, src, dst] -> none | some newSrc newDst srcSwapped dstSwapped tradeFee ownerFee; pool_tokens_to_trading_tokens [poolTokens, supply, a, b, floor|ceiling] -> none | some a b; lp_owned [vault, counter] -> none | some x; effective_lp_supply [minted] -> some v; deposit_all and withdraw_all [poolTokens, minted, vaultA, vaultB, counterA, counterB] -> none | some a b; fees_validate [tradeNum, tradeDen, ownerTradeNum, ownerTradeDen, withdrawNum, withdrawDen, hostNum, hostDen] -> true | false\",\"cases\":[\n"
    ++ ",\n".intercalate rows ++ "\n]}\n"

end RomeDexFees.Vectors

def main : IO Unit := IO.print RomeDexFees.Vectors.file
