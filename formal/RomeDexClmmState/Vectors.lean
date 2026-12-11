-- The vector file contracts/test/vectors/lean-clmm-state.json, made by the model in Spec.lean: operation sequences for the real handlers, each operation with the model's
-- result (`ok`, or the error it is refused with) and, after a success, every change to the state the model makes. The sequences are of two kinds: scripted edges for each of the
-- three tiers (the lifecycle of a position, the flash open and close that a fee-bearing pool must not pay for, a downward crossing that lands exactly on a tick and the swap
-- steps that move nothing, the cap of 16 crossings, the edges of the tick-array window, the outermost ticks and the band edges of the price, zero deltas that seed empty ticks,
-- every refusal of every handler, the limits of the token balances) and seeded random ones over a palette of ticks (array starts and ends, ticks near the price, far ticks, the
-- outermost aligned ticks). A test in clmm/ (src/processor/tests/lean_state.rs, `lean_vectors_*`) runs every operation through the real `Processor::process` and the real SPL token
-- processor and compares the whole state after every operation. `lake env lean --run RomeDexClmmState/Vectors.lean` prints the file; formal/check.sh requires it byte for byte.
-- A row is a JSON array of strings, every number a decimal string, the convention of the other vector files.
import RomeDexClmmState.Spec
open RomeDexClmm RomeDexClmmState

namespace RomeDexClmmState.Vectors

/-- 2^64 - 1. -/
def M64 : Nat := 2 ^ 64 - 1
/-- What each user holds at the start of most sequences, of each token. -/
def B0 : Nat := 2 ^ 62
def users3 : List (Nat × Nat) := [(B0, B0), (B0, B0), (B0, B0)]
def tiers : List (Nat × Nat) := [(500, 8), (3000, 64), (10000, 128)]

def dummyState : State := { pool := { fee_pips := 0, spacing := 8, cur := 0, sqrtP := 1 } }

/-- What the builder carries: the generator, the pool's tier and users, the state the model is in (none until the pool is created), the ticks any liquidity call has named
    (the only ticks a call can change), the rows so far (latest first). -/
structure Bld where
  rng : UInt64
  w : World
  m : Option State
  cands : List Int
  rows : List String
  /-- Whether the world of the sequence in progress is one `Reachable` starts from (`World.Fits`), and what the generator found against the law of such a world. -/
  fits : Bool := true
  bad : List String := []

abbrev B := StateM Bld

/-- splitmix64: a fixed, dependency-free generator, so the file is byte-stable. -/
def nextRaw : B UInt64 := do
  let b ← get
  let s' := b.rng + 0x9E3779B97F4A7C15
  let z := (s' ^^^ (s' >>> 30)) * 0xBF58476D1CE4E5B9
  let z := (z ^^^ (z >>> 27)) * 0x94D049BB133111EB
  set { b with rng := s' }
  pure (z ^^^ (z >>> 31))

/-- A number below `n`. -/
def rnd (n : Nat) : B Nat := do
  let r ← nextRaw
  pure (r.toNat % (max n 1))

/-- A number below `n`, for `n` up to 2^128. -/
def rndBig (n : Nat) : B Nat := do
  let a ← nextRaw
  let b ← nextRaw
  pure (((a.toNat * 2 ^ 64) + b.toNat) % (max n 1))

def pick {α : Type} [Inhabited α] (xs : List α) : B α := do
  let i ← rnd xs.length
  pure (xs.getD i default)

def str (n : Nat) : String := toString n
def istr (i : Int) : String := toString i
def row (xs : List String) : String := "[" ++ ",".intercalate (xs.map fun s => "\"" ++ s ++ "\"") ++ "]"

def emit (r : String) : B Unit := modify fun b => { b with rows := r :: b.rows }

def curS : B State := do
  let b ← get
  pure (b.m.getD dummyState)

/-- The arrays cell of an increase or a decrease: `auto` when they are the arrays of the two bounds, else the starts. -/
def arrSpec (sp : Nat) (lo hi la ua : Int) : String :=
  if la = tickArrayStartIndex lo sp ∧ ua = tickArrayStartIndex hi sp then "auto"
  else if la = ua then istr la
  else istr la ++ ";" ++ istr ua

def opCells (sp : Nat) : Op → List String
  | .initPool p => ["init_pool", str p]
  | .initTickArray st => ["init_array", istr st]
  | .openPos u lo hi => ["open", str u, istr lo, istr hi]
  | .increase u lo hi d m0 m1 la ua => ["increase", str u, istr lo, istr hi, str d, str m0, str m1, arrSpec sp lo hi la ua]
  | .decrease u lo hi d m0 m1 la ua => ["decrease", str u, istr lo, istr hi, str d, str m0, str m1, arrSpec sp lo hi la ua]
  | .collect u lo hi => ["collect", str u, istr lo, istr hi]
  | .close u lo hi => ["close", str u, istr lo, istr hi]
  | .swap u z a m l arrs =>
    ["swap", str u, (if z then "1" else "0"), str a, str m, str l, (if arrs.isEmpty then "-" else ";".intercalate (arrs.map istr))]
  | .setPrice p => ["set_price", str p]
  | .donate u x a => ["donate", str u, (match x with | .t0 => "0" | .t1 => "1"), str a]

def bitmapStarts (p : Pool) : List Int :=
  ((List.range (bitmapBits p)).filter (fun i => p.bitmap.testBit i)).map (fun (i : Nat) => firstArrayStart p + (i : Int) * spanOf p.spacing)

def poolRow (p : Pool) : String :=
  row ["pool", istr p.cur, str p.sqrtP, str p.liq, str p.fg0, str p.fg1, str p.posLiq,
       (if (bitmapStarts p).isEmpty then "-" else ";".intercalate ((bitmapStarts p).map istr))]

def tickRow (sp : Nat) (t : Int) (v : Tick) : String :=
  row ["tick", istr (tickArrayStartIndex t sp), istr t, str v.gross, istr v.net, str v.out0, str v.out1]

def posRow (p : Position) : String :=
  row ["pos", str p.owner, istr p.lo, istr p.hi, str p.liq, str p.last0, str p.last1, str p.owed0, str p.owed1]

def sameKey (p q : Position) : Bool := decide (p.owner = q.owner ∧ p.lo = q.lo ∧ p.hi = q.hi)

/-- The tokens a call can change before and after: the users' balances and the two vaults, of the pool if it exists, else of the world. -/
def tokensOf (w : World) : Option State → List (Nat × Nat) × (Nat × Nat)
  | none => (w.bal, (w.vault0, w.vault1))
  | some s => (s.bal, (s.vault0, s.vault1))

/-- The rows that turn the expected state before a call into the state after it: the pool if any field changed, the new arrays, each named tick that changed, each position
    that changed or went, the vaults, each user whose balance changed. -/
def deltaRows (sp : Nat) (w0 w1 : World) (before after : Option State) (cands : List Int) : List String :=
  let (oldBal, oldVaults) := tokensOf w0 before
  let (newBal, newVaults) := tokensOf w1 after
  let vaultR : List String := if decide (oldVaults ≠ newVaults) then [row ["vaults", str newVaults.1, str newVaults.2]] else []
  let balR : List String := (List.range newBal.length).filterMap (fun i =>
    if decide (balOf oldBal i = balOf newBal i) then none else some (row ["bal", str i, str (balOf newBal i).1, str (balOf newBal i).2]))
  match after with
  | none => vaultR ++ balR
  | some a =>
    let poolChanged : Bool := match before with
      | none => true
      | some b => decide (b.pool ≠ a.pool)
    let oldArrays : List Int := match before with
      | none => []
      | some b => b.arrays
    let oldTick : Int → Tick := fun t => match before with
      | none => ({} : Tick)
      | some b => b.ticks t
    let oldPos : List Position := match before with
      | none => []
      | some b => b.positions
    let poolR : List String := if poolChanged then [poolRow a.pool] else []
    let arrR : List String := (a.arrays.filter (fun x => !(oldArrays.contains x))).map (fun x => row ["array", istr x])
    let tickR : List String := (cands.filter (fun t => decide (a.ticks t ≠ oldTick t))).map (fun t => tickRow sp t (a.ticks t))
    let posR : List String := a.positions.filterMap (fun p =>
      match oldPos.find? (fun q => sameKey p q) with
      | some q => if q = p then none else some (posRow p)
      | none => some (posRow p))
    let delR : List String := oldPos.filterMap (fun q =>
      if a.positions.any (fun p => sameKey p q) then none else some (row ["posdel", str q.owner, istr q.lo, istr q.hi]))
    poolR ++ arrR ++ tickR ++ posR ++ delR ++ vaultR ++ balR

def addCand (cs : List Int) (t : Int) : List Int := if cs.contains t then cs else cs ++ [t]

/-- One operation: its row, the model's verdict, and after a success the state rows. -/
instance (w : World) : Decidable w.Fits := by unfold World.Fits; infer_instance

/-- The token totals (users and vault, each token) of the world or of the state. -/
def totals (w : World) (m : Option State) : Nat × Nat :=
  let (bal, (v0, v1)) := tokensOf w m
  (bal.foldl (fun a b => a + b.1) 0 + v0, bal.foldl (fun a b => a + b.2) 0 + v1)

/-- The law of a world that fits: no call is refused with the token program's overflow, and no call changes either total. Both are checked on every operation of every
    generated sequence that starts from such a world, so a broken law makes the generator fail. -/
def lawBroken (b : Bld) (r : Except Err (World × Option State × Out)) : Option String :=
  if !b.fits then none else
  match r with
  | .error e => if e.name = "Token(Custom(14))" then some "a token overflow in a world that fits" else none
  | .ok (w', m', _) => if totals b.w b.m = totals w' m' then none else some "a call changed the total of a token"

/-- One operation under the step function `stp` (the model's `stepM`, or a broken one the negative test below hands it): its row, the verdict of `stp`, the law of a world that fits checked on it,
    and after a success the state rows. -/
def doOpWith (stp : World → Option State → Op → Except Err (World × Option State × Out)) (op : Op) : B Unit := do
  let b ← get
  match lawBroken b (stp b.w b.m op) with
  | some msg => modify fun x => { x with bad := (msg ++ " (" ++ (opCells b.w.spacing op).foldl (fun a c => a ++ " " ++ c) "" ++ ")") :: x.bad }
  | none => pure ()
  emit (row ("op" :: opCells b.w.spacing op))
  let cands : List Int := match op with
    | .increase _ lo hi _ _ _ _ _ => addCand (addCand b.cands lo) hi
    | .decrease _ lo hi _ _ _ _ _ => addCand (addCand b.cands lo) hi
    | _ => b.cands
  match stp b.w b.m op with
  | .error e => do
    emit (row ["err", e.name])
    modify fun x => { x with cands := cands }
  | .ok (w', m', _) => do
    emit (row ["ok"])
    for r in deltaRows b.w.spacing b.w w' b.m m' cands do emit r
    modify fun x => { x with w := w', m := m', cands := cands }

def doOp (op : Op) : B Unit := doOpWith stepM op

/-- A new sequence: the tier, and what each user holds. -/
def beginSeq (name : String) (fee sp : Nat) (bal : List (Nat × Nat)) : B Unit := do
  modify fun b => { b with w := { fee_pips := fee, spacing := sp, bal := bal }, m := none, cands := [], fits := decide (({ fee_pips := fee, spacing := sp, bal := bal } : World).Fits) }
  emit (row (["seq", name, str fee, str sp, str bal.length] ++ (bal.map (fun p => [str p.1, str p.2])).foldl (· ++ ·) []))

def tierName (fee sp : Nat) : String := "_" ++ str fee ++ "_" ++ str sp

/-! Helpers for the scripts. -/

def startOf (sp : Nat) (t : Int) : Int := tickArrayStartIndex t sp

def inc (u : Nat) (lo hi : Int) (d m0 m1 : Nat) : B Unit := do
  let s ← curS
  doOp (.increase u lo hi d m0 m1 (startOf s.pool.spacing lo) (startOf s.pool.spacing hi))

def dec (u : Nat) (lo hi : Int) (d m0 m1 : Nat) : B Unit := do
  let s ← curS
  doOp (.decrease u lo hi d m0 m1 (startOf s.pool.spacing lo) (startOf s.pool.spacing hi))

def ensureArray (st : Int) : B Unit := do
  let s ← curS
  if s.arrays.contains st then pure () else doOp (.initTickArray st)

def ensureFor (lo hi : Int) : B Unit := do
  let s ← curS
  ensureArray (startOf s.pool.spacing lo)
  ensureArray (startOf s.pool.spacing hi)

/-- Create the arrays, open the position if it is not there, and add `l` of liquidity with no slippage bound. -/
def fund (u : Nat) (lo hi : Int) (l : Nat) : B Unit := do
  ensureFor lo hi
  let s ← curS
  if (s.find (u, lo, hi)).isNone then doOp (.openPos u lo hi)
  inc u lo hi l M64 M64

/-- Remove all of a position's liquidity, collect, and close it. -/
def exitPos (u : Nat) (lo hi : Int) : B Unit := do
  let s ← curS
  let held := ((s.find (u, lo, hi)).map (fun p => p.liq)).getD 0
  if held ≠ 0 then dec u lo hi held 0 0
  doOp (.collect u lo hi)
  doOp (.close u lo hi)

/-- A swap over exactly the arrays the model says it reads. -/
def swapNeeded (u : Nat) (z : Bool) (amt minOut lim : Nat) : B Unit := do
  let s ← curS
  doOp (.swap u z amt minOut lim (needed s z (defaultLimit z lim)))

/-- The input that takes the price to `tick`'s price in one step, fee included. -/
def reachAmount (s : State) (z : Bool) (tick : Int) : Nat :=
  let tp := sqrtAt tick
  let l := s.pool.liq
  let fee := s.pool.fee_pips
  let x : Nat := (if z then get_amount_0_delta tp s.pool.sqrtP l true else get_amount_1_delta s.pool.sqrtP tp l true).getD 0
  min M64 (max 1 ((x * 1000000 + (1000000 - fee) - 1) / (1000000 - fee)))

/-- The nearest initialized tick the next step walks to. -/
def nextInitTick (s : State) (z : Bool) : Option Int :=
  let fc := firstCandidate s z
  if z then ((allInitTicks s).filter (fun t => decide (t ≤ fc))).getLast? else (allInitTicks s).find? (fun t => decide (fc ≤ t))

/-- A swap with `k` more than the input that reaches the next initialized tick (one less for `k = 0`... the amounts around the target). -/
def reachSwap (u : Nat) (z : Bool) (extra : Int) : B Unit := do
  let s ← curS
  match nextInitTick s z with
  | none => pure ()
  | some t =>
    let amt : Nat := (max 1 ((reachAmount s z t : Int) + extra)).toNat
    swapNeeded u z (min M64 amt) 0 0

/-! The scripted sequences, for one tier. -/

def seqLifecycle (fee sp : Nat) : B Unit := do
  let s : Int := sp
  beginSeq ("lifecycle" ++ tierName fee sp) fee sp users3
  doOp (.initPool Q64)
  fund 0 (-2 * s) (2 * s) 1000000000000
  inc 0 (-2 * s) (2 * s) 1000000000000 1 1
  doOp (.close 0 (-2 * s) (2 * s))
  swapNeeded 1 true 1000000000 0 0
  swapNeeded 1 false 500000000 0 0
  dec 0 (-2 * s) (2 * s) 500000000000 0 0
  doOp (.collect 0 (-2 * s) (2 * s))
  dec 0 (-2 * s) (2 * s) 500000000000 0 0
  doOp (.collect 0 (-2 * s) (2 * s))
  doOp (.close 0 (-2 * s) (2 * s))
  doOp (.close 0 (-2 * s) (2 * s))
  fund 0 (-2 * s) (2 * s) 1000000
  doOp (.setPrice Q64)
  exitPos 0 (-2 * s) (2 * s)
  doOp (.setPrice (sqrtAt (3 * s)))

/-- The shape of the drain a premature clear of a tick would allow: fund a range, run a swap that earns a fee, open a second range inside it, add liquidity to it
    and take the same liquidity out at once. -/
def seqFlash (fee sp : Nat) : B Unit := do
  let s : Int := sp
  beginSeq ("flash_open_then_close" ++ tierName fee sp) fee sp users3
  doOp (.initPool Q64)
  fund 0 (-4 * s) (4 * s) 1000000000000
  swapNeeded 1 true 100000000 0 0
  swapNeeded 1 false 200000000 0 0
  fund 2 (-s) s 1000000000000
  dec 2 (-s) s 1000000000000 0 0
  doOp (.collect 2 (-s) s)
  doOp (.close 2 (-s) s)
  fund 2 (-3 * s) (-s) 1000000000000
  dec 2 (-3 * s) (-s) 1000000000000 0 0
  doOp (.collect 2 (-3 * s) (-s))
  fund 2 s (3 * s) 1000000000000
  dec 2 s (3 * s) 1000000000000 0 0
  doOp (.collect 2 s (3 * s))
  exitPos 0 (-4 * s) (4 * s)

/-- A downward step that ends exactly on a tick (the inputs around the one that reaches it), the step that then moves nothing in either direction, and the tick the
    current tick rests one below. -/
def seqCross (fee sp : Nat) : B Unit := do
  let s : Int := sp
  beginSeq ("downward_cross_on_a_tick" ++ tierName fee sp) fee sp users3
  doOp (.initPool Q64)
  fund 0 (-2 * s) (2 * s) 1099511627776
  fund 0 (-4 * s) (2 * s) 549755813888
  fund 0 (-s) (4 * s) 549755813888
  reachSwap 1 true 0
  reachSwap 1 true 1
  reachSwap 1 false 0
  reachSwap 1 false 1
  reachSwap 1 true 0
  reachSwap 1 true (-1)
  reachSwap 1 true 2
  reachSwap 1 false 3
  reachSwap 1 false 0
  reachSwap 1 false 1
  reachSwap 1 true 0
  reachSwap 1 true 0
  reachSwap 1 false 0
  reachSwap 1 false 0
  swapNeeded 1 true 1 0 0
  swapNeeded 1 false 1 0 0
  swapNeeded 1 true 1000000000000 0 0
  swapNeeded 1 false 1000000000000 0 0
  exitPos 0 (-2 * s) (2 * s)
  exitPos 0 (-4 * s) (2 * s)
  exitPos 0 (-s) (4 * s)

/-- Nested ranges, so that more than 16 initialized ticks lie in each direction, and a swap that the cap ends with input left. -/
def seqCap (fee sp : Nat) : B Unit := do
  let s : Int := sp
  beginSeq ("crossing_cap_16" ++ tierName fee sp) fee sp users3
  doOp (.initPool Q64)
  for k in List.range 20 do
    fund 0 (-(((k : Int) + 1) * s)) (((k : Int) + 1) * s) 1000000000
  swapNeeded 1 true 1000000000000 0 0
  swapNeeded 1 true 1000000000000 0 0
  swapNeeded 1 false 1000000000000 0 0
  swapNeeded 1 false 1000000000000 0 0
  swapNeeded 1 true 2000000000000 0 0
  swapNeeded 1 false 5 0 0
  -- the same walk spread over three arrays: ranges ten spacings apart
  beginSeq ("crossing_cap_16_wide" ++ tierName fee sp) fee sp users3
  doOp (.initPool Q64)
  for k in List.range 20 do
    fund 0 (-(((k : Int) + 1) * 10 * s)) (((k : Int) + 1) * 10 * s) 1000000000
  swapNeeded 1 true 100000000000000 0 0
  swapNeeded 1 true 100000000000000 0 0
  swapNeeded 1 false 100000000000000 0 0
  swapNeeded 1 false 100000000000000 0 0
  swapNeeded 1 true 100000000000000 0 0
  let st ← curS
  doOp (.swap 1 false 100000000000000 0 0 (st.arrays.take 3))
  doOp (.swap 1 false 100000000000000 0 0 st.arrays)

/-- Ticks at the first and the last slot of an array and the array after it, a swap across the boundary both ways, and every list of arrays: the ones the walk
    reads, one more, one fewer, four, a repeat, none, one that does not exist, and arrays wholly past the limit. -/
def seqWindow (fee sp : Nat) : B Unit := do
  let s : Int := sp
  let span : Int := 88 * s
  beginSeq ("tick_array_window_edges" ++ tierName fee sp) fee sp users3
  doOp (.initPool Q64)
  fund 0 0 (87 * s) 1000000000000
  fund 0 (87 * s) span 1000000000000
  fund 0 (-s) (span + s) 1000000000000
  fund 0 (-span) (-s) 1000000000000
  fund 0 (-(2 * span)) (3 * span) 1000000000
  fund 0 (-(5 * span)) (5 * span) 1000
  let st ← curS
  let all := st.arrays
  swapNeeded 1 false 50000000000 0 0
  swapNeeded 1 true 50000000000 0 0
  for z in [true, false] do
    let st1 ← curS
    let need := needed st1 z (defaultLimit z 0)
    doOp (.swap 1 z 1000000000000 0 0 (need ++ (all.filter (fun a => !need.contains a)).take 1))
    doOp (.swap 1 z 1000000000000 0 0 need.dropLast)
    doOp (.swap 1 z 1000000000000 0 0 (need ++ need))
    doOp (.swap 1 z 1000000000000 0 0 (all.take 4))
    doOp (.swap 1 z 1000000000000 0 0 [])
    doOp (.swap 1 z 1000000000000 0 0 (need ++ [span * 40]))
    doOp (.swap 1 z 1000000000000 0 0 need.reverse)
  -- a limit just above and just below a tick price: arrays wholly past it are not read
  for z in [true, false] do
    let st1 ← curS
    let lim := if z then sqrtAt (st1.pool.cur - 3 * s) else sqrtAt (st1.pool.cur + 4 * s)
    swapNeeded 1 z 1000000000000 0 lim
    swapNeeded 1 z 1000000000000 0 (lim + 1)
    swapNeeded 1 z 1000000000000 0 (lim - 1)
    let st2 ← curS
    doOp (.swap 1 z 1000000000000 0 lim (needed st2 z (defaultLimit z lim) ++ (all.filter (fun a => !(needed st2 z (defaultLimit z lim)).contains a)).take 1))
    doOp (.swap 1 z 1000000000000 0 lim [])
  -- a limit exactly at the nearest slot of an array the walk must read: that array is needed, so leaving it out is refused (a refused call changes nothing, so the
  -- refusals can be asked one after the other), and one unit either side of it
  for z in [true, false] do
    let st1 ← curS
    for a in (walkArrays st1 z).drop 1 do
      let lim := sqrtAt (nearTick st1 z a)
      let need := needed st1 z (defaultLimit z lim)
      doOp (.swap 1 z 1000000000000000000 0 lim (need.filter (fun x => x != a)))
      doOp (.swap 1 z 1000000000000000000 0 (lim + 1) ((needed st1 z (defaultLimit z (lim + 1))).filter (fun x => x != a)))
      doOp (.swap 1 z 1000000000000000000 0 (lim - 1) ((needed st1 z (defaultLimit z (lim - 1))).filter (fun x => x != a)))
      swapNeeded 1 z 1000000000000000000 0 lim

/-- The outermost aligned ticks, positions across the whole band, the price at and next to the ends of the band, and a swap to each end with the default limit. -/
def seqBand (fee sp : Nat) : B Unit := do
  let s : Int := sp
  let edge : Int := Int.ediv 443636 s * s
  let tail : String := tierName fee sp
  beginSeq ("band_edges" ++ tail) fee sp users3
  doOp (.initPool Q64)
  fund 0 (-edge) edge 1000000
  fund 0 (-edge) 0 1000000000
  fund 0 0 edge 1000000000
  fund 1 (edge - s) edge 1000000000000000
  fund 1 (-edge) (-edge + s) 1000000000000000
  swapNeeded 2 true 1000000000000000 0 0
  swapNeeded 2 false 1000000000000000 0 0
  swapNeeded 2 true 4000000000000000 0 0
  swapNeeded 2 false 4000000000000000 0 0
  swapNeeded 2 true 4000000000000000 0 0
  swapNeeded 2 false 4000000000000000 0 0
  exitPos 0 (-edge) edge
  exitPos 0 (-edge) 0
  exitPos 0 0 edge
  exitPos 1 (edge - s) edge
  exitPos 1 (-edge) (-edge + s)
  -- the price at the ends of the band
  for p in [MIN_SQRT_PRICE, MIN_SQRT_PRICE + 1, MAX_SQRT_PRICE, MAX_SQRT_PRICE - 1, sqrtAt (-edge), sqrtAt edge, sqrtAt (-edge) - 1, sqrtAt edge + 1] do
    beginSeq ("band_price" ++ tail) fee sp users3
    doOp (.initPool p)
    fund 0 (-edge) edge 1000000
    fund 0 (edge - s) edge 1000000
    fund 0 (-edge) (-edge + s) 1000000
    swapNeeded 1 true 1000000000 0 0
    swapNeeded 1 false 1000000000 0 0
    swapNeeded 1 true 1000000000 0 (MIN_SQRT_PRICE + 1)
    swapNeeded 1 false 1000000000 0 (MAX_SQRT_PRICE - 1)
    swapNeeded 1 true 1000000000 0 MIN_SQRT_PRICE
    swapNeeded 1 false 1000000000 0 MAX_SQRT_PRICE
    doOp (.setPrice p)

/-- A position with no liquidity that is still owed one token cannot be closed, whichever token it is owed. -/
def seqCloseOwed (fee sp : Nat) : B Unit := do
  let s : Int := sp
  beginSeq ("close_needs_nothing_owed" ++ tierName fee sp) fee sp users3
  doOp (.initPool Q64)
  fund 0 (-4 * s) (4 * s) 1000000000000
  fund 2 (-2 * s) (2 * s) 1000000000000
  for z in [true, false] do
    swapNeeded 1 z 100000000 0 0
    dec 2 (-2 * s) (2 * s) 1000000000000 0 0
    doOp (.close 2 (-2 * s) (2 * s))
    doOp (.collect 2 (-2 * s) (2 * s))
    doOp (.close 2 (-2 * s) (2 * s))
    fund 2 (-2 * s) (2 * s) 1000000000000
  exitPos 2 (-2 * s) (2 * s)
  exitPos 0 (-4 * s) (4 * s)

/-- The price moves only while no position holds liquidity. -/
def seqSetPrice (fee sp : Nat) : B Unit := do
  let s : Int := sp
  beginSeq ("set_price" ++ tierName fee sp) fee sp users3
  doOp (.initPool Q64)
  doOp (.setPrice (sqrtAt (7 * s)))
  doOp (.setPrice (sqrtAt (7 * s) + 12345))
  doOp (.setPrice MIN_SQRT_PRICE)
  doOp (.setPrice MAX_SQRT_PRICE)
  doOp (.setPrice (MIN_SQRT_PRICE - 1))
  doOp (.setPrice (MAX_SQRT_PRICE + 1))
  doOp (.setPrice 0)
  doOp (.setPrice (2 ^ 128 - 1))
  doOp (.openPos 0 (-s) s)
  doOp (.setPrice Q64)
  fund 0 (-s) s 1000000000
  doOp (.setPrice Q64)
  doOp (.setPrice (sqrtAt (7 * s)))
  dec 0 (-s) s 1000000000 0 0
  doOp (.setPrice (sqrtAt (-9 * s)))
  doOp (.setPrice (sqrtAt (7 * s)))
  swapNeeded 1 true 1000 0 0
  fund 0 (-s) s 1
  doOp (.setPrice Q64)
  exitPos 0 (-s) s
  doOp (.setPrice Q64)

/-- Zero deltas: a poke on an empty position seeds the empty ticks at or below the price with the growth, and leaves them with no liquidity; later funding, a swap and a
    removal run on those stale values. -/
def seqPokes (fee sp : Nat) : B Unit := do
  let s : Int := sp
  beginSeq ("zero_delta_pokes" ++ tierName fee sp) fee sp users3
  doOp (.initPool Q64)
  fund 0 (-4 * s) (4 * s) 1000000000000
  swapNeeded 1 true 100000000 0 0
  swapNeeded 1 false 250000000 0 0
  swapNeeded 1 true 30000000 0 0
  doOp (.openPos 2 (-2 * s) (3 * s))
  ensureFor (-2 * s) (3 * s)
  inc 2 (-2 * s) (3 * s) 0 M64 M64
  dec 2 (-2 * s) (3 * s) 0 0 0
  doOp (.openPos 2 (5 * s) (6 * s))
  ensureFor (5 * s) (6 * s)
  inc 2 (5 * s) (6 * s) 0 M64 M64
  dec 2 (5 * s) (6 * s) 0 0 0
  swapNeeded 1 false 800000000 0 0
  swapNeeded 1 true 900000000 0 0
  inc 2 (-2 * s) (3 * s) 1000000000 M64 M64
  swapNeeded 1 false 800000000 0 0
  swapNeeded 1 true 1800000000 0 0
  dec 2 (-2 * s) (3 * s) 0 0 0
  dec 2 (-2 * s) (3 * s) 1000000000 0 0
  dec 2 (-2 * s) (3 * s) 0 0 0
  doOp (.collect 2 (-2 * s) (3 * s))
  fund 2 (5 * s) (6 * s) 1000000000
  swapNeeded 1 false 800000000 0 0
  dec 2 (5 * s) (6 * s) 1000000000 0 0
  doOp (.collect 2 (5 * s) (6 * s))
  dec 0 (-4 * s) (4 * s) 0 0 0
  doOp (.collect 0 (-4 * s) (4 * s))
  exitPos 0 (-4 * s) (4 * s)
  exitPos 2 (-2 * s) (3 * s)
  exitPos 2 (5 * s) (6 * s)

/-- Every refusal of every handler, and what a refused call leaves (nothing). -/
def seqRefusals (fee sp : Nat) : B Unit := do
  let s : Int := sp
  let span : Int := 88 * s
  beginSeq ("refusals" ++ tierName fee sp) fee sp [(B0, B0), (B0, B0), (0, 0)]
  doOp (.swap 0 true 1000 0 0 [])
  doOp (.initTickArray 0)
  doOp (.openPos 0 (-s) s)
  doOp (.increase 0 (-s) s (2 ^ 127) 0 0 0 0)
  doOp (.decrease 0 (-s) s (2 ^ 127 + 5) 0 0 0 0)
  doOp (.increase 0 (-s) s 1 0 0 0 0)
  doOp (.collect 0 (-s) s)
  doOp (.close 0 (-s) s)
  doOp (.setPrice Q64)
  doOp (.donate 0 .t0 5)
  doOp (.initPool 0)
  doOp (.initPool (MIN_SQRT_PRICE - 1))
  doOp (.initPool (MAX_SQRT_PRICE + 1))
  doOp (.initPool (2 ^ 128 - 1))
  doOp (.initPool Q64)
  doOp (.initPool Q64)
  doOp (.initPool 0)
  doOp (.initPool (sqrtAt s))
  -- init_array
  doOp (.initTickArray s)
  doOp (.initTickArray (span - s))
  doOp (.initTickArray (MAX_TICK + 1))
  doOp (.initTickArray (Int.ediv MAX_TICK span * span + span))
  doOp (.initTickArray (Int.ediv MIN_TICK span * span - span))
  doOp (.initTickArray (Int.ediv MIN_TICK span * span))
  doOp (.initTickArray (Int.ediv MIN_TICK span * span))
  doOp (.initTickArray 0)
  doOp (.initTickArray 0)
  doOp (.initTickArray (-span))
  -- open
  doOp (.openPos 0 (MIN_TICK - 1) s)
  doOp (.openPos 0 (-s) (MAX_TICK + 1))
  doOp (.openPos 0 (-s + 1) s)
  doOp (.openPos 0 (-s) (s + 1))
  doOp (.openPos 0 s s)
  doOp (.openPos 0 s (-s))
  doOp (.openPos 0 MIN_TICK s)
  doOp (.openPos 0 (-s) MAX_TICK)
  doOp (.openPos 0 (-s) s)
  doOp (.openPos 0 (-s) s)
  doOp (.openPos 1 (-s) s)
  -- increase and decrease
  doOp (.increase 2 (-s) s 1000 M64 M64 0 0)
  doOp (.increase 0 (-s) s 1000 M64 M64 span span)
  doOp (.increase 0 (-s) s 1000 M64 M64 (-span) 0)
  doOp (.increase 0 (-s) s 1000 M64 M64 0 (-span))
  doOp (.increase 0 (-s) s 1000 M64 M64 (-span) (-span))
  doOp (.increase 0 (-s) s 1000 M64 M64 0 0)
  doOp (.increase 0 (-s) s 1000 M64 M64 (-span) 0)
  inc 0 (-s) s 1000000000000 1 1
  inc 0 (-s) s 1000000000000 0 0
  inc 0 (-s) s 1000000000000 M64 0
  inc 0 (-s) s 1000000000000 0 M64
  inc 2 (-s) s 1000000000000 M64 M64
  inc 0 (-s) s (2 ^ 127 - 1) M64 M64
  inc 0 (-s) s (2 ^ 113) M64 M64
  inc 0 (-s) s 1000000000000 M64 M64
  dec 0 (-s) s 1000000000001 0 0
  dec 0 (-s) s 1000000000000 M64 M64
  dec 0 (-s) s 1000000000000 M64 0
  dec 0 (-s) s 1000000000000 0 M64
  dec 0 (-s) s 0 M64 M64
  dec 0 (-s) s (2 ^ 127) 0 0
  dec 0 (-s) s 0 0 0
  inc 1 (-s) s 1000000000000 M64 M64
  dec 1 (-s) s 1 0 0
  -- close and collect
  doOp (.close 0 (-s) s)
  doOp (.close 1 (-s) s)
  doOp (.collect 2 (-s) s)
  doOp (.collect 0 (-2 * s) s)
  doOp (.close 2 (-s) s)
  -- swaps
  doOp (.swap 0 true 0 0 0 [0])
  doOp (.swap 0 true 1000 0 Q64 [0])
  doOp (.swap 0 true 1000 0 (Q64 + 1) [0])
  doOp (.swap 0 false 1000 0 Q64 [0])
  doOp (.swap 0 false 1000 0 (Q64 - 1) [0])
  doOp (.swap 0 true 1000 0 (MIN_SQRT_PRICE - 1) [0])
  doOp (.swap 0 false 1000 0 (MAX_SQRT_PRICE + 1) [0])
  doOp (.swap 0 true 1000 0 0 [0, -span, span, 2 * span])
  doOp (.swap 0 true 1000 0 0 [0, 0])
  doOp (.swap 0 true 1000 0 0 [0, -span, 0])
  doOp (.swap 0 true 1000 0 0 [3 * span])
  doOp (.swap 0 true 1000 0 0 [0, 3 * span])
  doOp (.swap 0 true 1000 M64 0 [0, -span])
  doOp (.swap 0 false 1000 M64 0 [0, -span])
  doOp (.swap 2 true 1000 0 0 [0, -span])
  doOp (.swap 2 false 1000 0 0 [0, -span])
  doOp (.swap 0 true 1 0 0 [0, -span])
  doOp (.swap 0 false 1 0 0 [0, -span])
  doOp (.swap 0 true M64 0 0 [0, -span])
  doOp (.swap 0 false M64 0 0 [0, -span])
  doOp (.swap 0 true 1000 0 0 [])
  doOp (.swap 0 false 1000 0 0 [])
  -- the pool and a position that has fees to collect, then the refusals that need them
  inc 0 (-s) s 1000000000000 M64 M64
  swapNeeded 0 true 100000000 0 0
  swapNeeded 0 false 100000000 0 0
  dec 0 (-s) s 1000000000000 0 0
  doOp (.close 0 (-s) s)
  doOp (.collect 0 (-s) s)
  doOp (.close 0 (-s) s)
  doOp (.close 0 (-s) s)

/-- The limits of the token balances: a user close to the `u64` maximum who is paid, a vault close to it, a user who cannot pay. -/
def seqTokens (fee sp : Nat) : B Unit := do
  let s : Int := sp
  beginSeq ("token_limits" ++ tierName fee sp) fee sp [(B0, B0), (M64 - 1000, M64 - 1000), (M64, M64), (0, 0)]
  doOp (.initPool Q64)
  fund 0 (-2 * s) (2 * s) 1000000000000
  swapNeeded 1 true 1000000000 0 0
  swapNeeded 1 false 1000000000 0 0
  swapNeeded 3 true 1000000000 0 0
  swapNeeded 3 false 1000000000 0 0
  swapNeeded 2 true 1000000000 0 0
  doOp (.donate 2 .t0 M64)
  doOp (.donate 1 .t0 1000)
  doOp (.donate 2 .t1 7)
  doOp (.donate 3 .t0 1)
  doOp (.donate 3 .t0 0)
  doOp (.donate 1 .t1 (M64 - 1000))
  swapNeeded 0 true 1000000000 0 0
  swapNeeded 0 false 1000000000 0 0
  dec 0 (-2 * s) (2 * s) 500000000000 0 0
  doOp (.collect 0 (-2 * s) (2 * s))
  exitPos 0 (-2 * s) (2 * s)
  -- a position whose payout would take a user past the maximum
  fund 1 (-s) s 1000000000
  dec 1 (-s) s 1000000000 0 0
  fund 3 (-s) s 1000000000
  fund 2 (-s) s 1000000000

def edgeSeqs (fee sp : Nat) : B Unit := do
  seqLifecycle fee sp
  seqFlash fee sp
  seqCross fee sp
  seqCap fee sp
  seqWindow fee sp
  seqBand fee sp
  seqCloseOwed fee sp
  seqSetPrice fee sp
  seqPokes fee sp
  seqRefusals fee sp
  seqTokens fee sp

/-- Pools that are refused at creation: a tier not in the table, in every way. -/
def seqBadTiers : B Unit := do
  for (fee, sp) in [(3000, 32), (500, 64), (10000, 8), (0, 64), (1, 1), (3000, 0), (100000, 128), (3001, 64)] do
    beginSeq ("bad_tier_" ++ str fee ++ "_" ++ str sp) fee sp users3
    doOp (.initPool Q64)
    doOp (.initPool (MIN_SQRT_PRICE - 1))
    doOp (.initTickArray 0)
    doOp (.swap 0 true 1000 0 0 [])

/-! Random sequences. -/

def palette (sp : Nat) : List Int :=
  let s : Int := sp
  let span : Int := 88 * s
  let edge : Int := Int.ediv 443636 s * s
  [0, s, -s, 2 * s, -2 * s, 3 * s, -3 * s, 5 * s, -5 * s, 8 * s, -8 * s, 13 * s, -13 * s, 21 * s, -21 * s,
   span - s, -(span - s), span, -span, span + s, -(span + s), 2 * span, -2 * span, 5 * span, -5 * span, edge, -edge]

def liqChoices : List Nat :=
  [1, 7, 1000, 1000000, 1000000, 1000000000, 1000000000, 1000000000000, 1000000000000, 3000000000000, 1000000000000000,
   1000000000000000000, 2 ^ 100, 2 ^ 113, 2 ^ 127 - 1, 2 ^ 127]

def amtChoices : List Nat := [1, 1000, 1000000, 1000000000, 10000000000, 1000000000000, 1000000000000000]

def randomInitPrice (sp : Nat) : B Nat := do
  let k ← rnd 20
  let t ← pick (palette sp)
  let off ← rnd 3
  if k < 8 then pure Q64
  else if k < 13 then pure (sqrtAt t)
  else if k < 16 then pure (sqrtAt t + off + 1)
  else if k = 16 then pure MIN_SQRT_PRICE
  else if k = 17 then pure MAX_SQRT_PRICE
  else if k = 18 then pure (MIN_SQRT_PRICE + 1)
  else pure (MAX_SQRT_PRICE - 1)

/-- The limit of a random swap: none, the price at a tick on the swap's side of the price, one unit either side of it, a random price on that side, or one the engine refuses. -/
def chooseLimit (s : State) (z : Bool) : B Nat := do
  let kind ← rnd 12
  let k ← rnd 40
  let sp : Int := s.pool.spacing
  let t : Int := if z then s.pool.cur - sp * (k : Int) else s.pool.cur + sp * ((k : Int) + 1)
  let r ← rndBig (2 ^ 96)
  if kind < 5 then pure 0
  else if kind < 8 then pure (sqrtAt t)
  else if kind = 8 then pure (sqrtAt t + 1)
  else if kind = 9 then pure (sqrtAt t - 1)
  else if kind = 10 then
    pure (if z then MIN_SQRT_PRICE + r % (max 1 (s.pool.sqrtP - MIN_SQRT_PRICE)) else s.pool.sqrtP + 1 + r % (max 1 (MAX_SQRT_PRICE - s.pool.sqrtP)))
  else pure (if r % 2 = 0 then s.pool.sqrtP else (if z then s.pool.sqrtP + 1 else s.pool.sqrtP - 1))

def rIncrease (u : Nat) (lo hi : Int) : B Unit := do
  let mode ← rnd 10
  if mode < 9 then ensureFor lo hi
  let s ← curS
  let open_ ← rnd 10
  if (s.find (u, lo, hi)).isNone && open_ < 9 then doOp (.openPos u lo hi)
  let d ← pick liqChoices
  let b0 ← pick ([M64, M64, M64, M64, 1000000, 0, 1] : List Nat)
  let b1 ← pick ([M64, M64, M64, M64, 1000000, 0, 1] : List Nat)
  inc u lo hi d b0 b1

def rDecrease (u : Nat) (lo hi : Int) : B Unit := do
  let s ← curS
  let held := ((s.find (u, lo, hi)).map (fun p => p.liq)).getD 0
  let d ← pick ([held, held, held / 2, held / 3 + 1, 0, 1, held + 1, 1000000] : List Nat)
  let b0 ← pick ([0, 0, 0, 0, 1000, M64] : List Nat)
  let b1 ← pick ([0, 0, 0, 0, 1000, M64] : List Nat)
  dec u lo hi d b0 b1

def rPoke (u : Nat) (lo hi : Int) : B Unit := do
  let s ← curS
  let w ← rnd 10
  if (s.find (u, lo, hi)).isNone && w < 8 then
    ensureFor lo hi
    doOp (.openPos u lo hi)
  let kind ← rnd 2
  if kind = 0 then inc u lo hi 0 M64 M64 else dec u lo hi 0 0 0

def rSwap (u : Nat) : B Unit := do
  let s ← curS
  let zr ← rnd 2
  let z : Bool := decide (zr = 1)
  let ak ← rnd 9
  let ai ← pick amtChoices
  let lim ← chooseLimit s z
  let amt : Nat :=
    if ak < 7 then ai
    else if ak = 7 then (match nextInitTick s z with | none => ai | some t => min M64 (reachAmount s z t + (ai % 3)))
    else M64
  let mk ← rnd 8
  let minOut : Nat := if mk < 6 then 0 else if mk = 6 then 1 else M64
  let need := needed s z (defaultLimit z lim)
  let strat ← rnd 20
  let extra : List Int := ((s.arrays.filter (fun a => !need.contains a)).head?).toList
  let arrs : List Int :=
    if strat < 9 then need
    else if strat < 12 then need ++ extra
    else if strat < 14 then need.drop 1
    else if strat < 15 then need.dropLast
    else if strat < 17 then need.reverse
    else if strat = 17 then need ++ need
    else if strat = 18 then s.arrays.take 3
    else []
  doOp (.swap u z amt minOut lim arrs)

def rClose (u : Nat) (lo hi : Int) : B Unit := do
  let w ← rnd 3
  if w = 0 then doOp (.close u lo hi) else exitPos u lo hi

def rInitArray (sp : Nat) : B Unit := do
  let t ← pick (palette sp)
  let w ← rnd 12
  if w = 0 then doOp (.initTickArray (t + 1)) else doOp (.initTickArray (startOf sp t))

def rSetPrice (sp : Nat) : B Unit := do
  let t ← pick (palette sp)
  let k ← rnd 8
  let off ← rnd 5
  if k < 4 then doOp (.setPrice (sqrtAt t))
  else if k < 6 then doOp (.setPrice (sqrtAt t + off))
  else if k = 6 then doOp (.setPrice (if off < 2 then MIN_SQRT_PRICE else MAX_SQRT_PRICE))
  else doOp (.setPrice (if off < 2 then MIN_SQRT_PRICE - 1 else MAX_SQRT_PRICE + 1))

def rDonate (u : Nat) : B Unit := do
  let t ← rnd 2
  let a ← pick ([0, 1, 1000, 1000000000] : List Nat)
  doOp (.donate u (if t = 0 then Tok.t0 else Tok.t1) a)

def randStep (sp : Nat) (ranges : List (Int × Int)) : B Unit := do
  let k ← rnd 100
  let u ← rnd 3
  let (lo, hi) ← pick ranges
  if k < 14 then rIncrease u lo hi
  else if k < 22 then rDecrease u lo hi
  else if k < 26 then rPoke u lo hi
  else if k < 62 then rSwap u
  else if k < 69 then doOp (.collect u lo hi)
  else if k < 74 then rClose u lo hi
  else if k < 80 then doOp (.openPos u lo hi)
  else if k < 85 then rInitArray sp
  else if k < 90 then rSetPrice sp
  else if k < 95 then rDonate u
  else (do
    let s ← curS
    let zr ← rnd 2
    let zb : Bool := decide (zr = 1)
    match nextInitTick s zb with
    | none => pure ()
    | some t => swapNeeded u zb (reachAmount s zb t) 0 0)

def pickRanges (sp : Nat) : B (List (Int × Int)) := do
  let n ← rnd 3
  let mut out : List (Int × Int) := []
  for _ in List.range (3 + n) do
    let a ← pick (palette sp)
    let b ← pick (palette sp)
    if a < b then out := out ++ [(a, b)] else if b < a then out := out ++ [(b, a)] else out := out ++ [(a, a + (sp : Int))]
  pure out

def randomSeq (fee sp idx n : Nat) : B Unit := do
  beginSeq ("random_" ++ str fee ++ "_" ++ str idx) fee sp users3
  let pre ← rnd 6
  if pre = 0 then doOp (.swap 0 true 1000 0 0 [])
  if pre = 1 then doOp (.initPool 0)
  let p ← randomInitPrice sp
  doOp (.initPool p)
  let ranges ← pickRanges sp
  for r in ranges.take 2 do
    let l ← pick ([1000000000, 1000000000000, 1000000000000000] : List Nat)
    fund 0 r.1 r.2 l
  for _ in List.range n do
    randStep sp ranges

def randomSeqs (perTier n : Nat) : B Unit := do
  for (fee, sp) in tiers do
    for i in List.range perTier do
      randomSeq fee sp i n

def runAll : B Unit := do
  for (fee, sp) in tiers do
    edgeSeqs fee sp
  seqBadTiers
  randomSeqs 36 36

def initBld : Bld :=
  { rng := 0x434C4D4D53544154, w := { fee_pips := 3000, spacing := 64, bal := [] }, m := none, cands := [], rows := [] }

def built : Bld := (Id.run (runAll.run initBld)).2

def file : String :=
  let rows := built.rows.reverse
  "{\"about\":\"rome-dex formal/RomeDexClmmState/Vectors.lean: operation sequences for the CLMM handlers, each operation with the model's verdict and the changes to the state. Every row is a JSON array of strings with no escapes, every number a decimal string. seq [name, fee_pips, spacing, users, then bal0 and bal1 of each user]; op [init_pool, price] [init_array, start] [open, user, lo, hi] [increase|decrease, user, lo, hi, delta, bound0, bound1, arrays auto|a|a;b, a being one start used for both bounds] [collect|close, user, lo, hi] [swap, user, zeroForOne 0|1, amountIn, minOut, limit, arrays -|a;b;c] [set_price, price] [donate, user, token 0|1, amount]; then ok or [err, Name] (a ClmmError variant, IllegalOwner for an account the program does not own, Token(Custom(code)) for an error of the token program); then, after an ok, the rows that change the expected state: pool [tick, price, liquidity, growth0, growth1, positionLiquidity, bitmap array starts or -], array [start], tick [arrayStart, tick, gross, net, outside0, outside1] (all zero removes it), pos [user, lo, hi, liquidity, last0, last1, owed0, owed1], posdel [user, lo, hi], vaults [v0, v1], bal [user, b0, b1]. After every operation the test compares the full pool, every tick of every array, the bitmap, every position, both vaults and every user balance.\",\"cases\":[\n"
    ++ ",\n".intercalate rows ++ "\n]}\n"

/-! The check of the law is itself tested. A check that never fires proves nothing, so the generator runs the same check on three deliberately broken step functions and a sequence that must pass, and
    `main` fails unless the check refuses the first two, leaves the third alone and passes the control. The runs use a builder of their own, so nothing they do reaches the vector file. -/

/-- A model that breaks the law: the first vault gains one token that nobody paid. -/
def stepMints (w : World) (st : Option State) (op : Op) : Except Err (World × Option State × Out) :=
  match stepM w st op with
  | .ok (w', some s, o) => .ok (w', some { s with vault0 := s.vault0 + 1 }, o)
  | r => r

/-- A model that refuses a transfer with the token program's overflow. -/
def stepOverflows (w : World) (st : Option State) (op : Op) : Except Err (World × Option State × Out) :=
  match op with
  | .donate _ _ _ => .error Err.TokenOverflow
  | _ => stepM w st op

/-- What the check finds on a sequence of two calls (the pool is created, then one token is donated to a vault) run by `stp` over a world with these balances. -/
def negRun (stp : World → Option State → Op → Except Err (World × Option State × Out)) (bal : List (Nat × Nat)) : List String :=
  let sq : B Unit := do
    beginSeq "negative" 3000 64 bal
    doOpWith stp (.initPool Q64)
    doOpWith stp (.donate 0 .t0 1)
  (Id.run (sq.run initBld)).2.bad

/-- A world whose first token is more than one `u64` supply: `World.Fits` is false for it, so the law is not applied. -/
def bigWorld : List (Nat × Nat) := [(2 ^ 64 - 1, 0), (1, 0)]

/-- What went wrong with the check, if anything: empty when it refused both broken models, left the world that does not fit alone, and passed the model itself. -/
def negativeChecks : List String :=
  (if (negRun stepMints users3).isEmpty then ["a model that mints a token was not refused"] else []) ++
  (if (negRun stepOverflows users3).isEmpty then ["a refusal by token overflow in a world that fits was not refused"] else []) ++
  (if (negRun stepOverflows bigWorld).isEmpty then [] else ["the law was applied to a world that does not fit"]) ++
  (if (negRun stepM users3).isEmpty then [] else ["the model itself was refused"])

example : decide (({ fee_pips := 3000, spacing := 64, bal := users3 } : World).Fits) = true := by decide +kernel
example : decide (({ fee_pips := 3000, spacing := 64, bal := bigWorld } : World).Fits) = false := by decide +kernel

end RomeDexClmmState.Vectors

def main : IO Unit := do
  unless RomeDexClmmState.Vectors.built.bad.isEmpty do
    throw (IO.userError ("the model breaks the law of a world that fits: " ++ ", ".intercalate RomeDexClmmState.Vectors.built.bad))
  unless RomeDexClmmState.Vectors.negativeChecks.isEmpty do
    throw (IO.userError ("the check of the law of a world that fits does not fire as it must: " ++ ", ".intercalate RomeDexClmmState.Vectors.negativeChecks))
  IO.eprintln "formal: the check of the law of a world that fits refused a model that mints a token and a refusal by token overflow, left a world that does not fit alone, and passed the model"
  IO.print RomeDexClmmState.Vectors.file
