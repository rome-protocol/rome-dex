-- TRUSTED. The concrete instances the witness statements of Challenge.lean are written with: a pool of the 0.30% tier (fee 3,000 pips, tick spacing 64) created at the price 1.0
-- (tick 0), one user holding 10^15 of each token, two tick arrays (the ones that start at -5632 and at 0), and two positions of 10^12 liquidity, one over [-640, 640] and one
-- over [-128, 128] (`w_ops`, `w_state`); `wc_ops` and `wc_state` add a third tick array (the one that starts at -11264) and a third position of 10^9 liquidity over [-6016, -5952]. Each call is run by the model, and a refused call changes nothing, as the chain does. Nothing here is a claim.
import RomeDexClmmState.Spec

namespace RomeDexClmmState.Witness
open RomeDexClmm RomeDexClmmState

/-- One call on a state: its result, or the state unchanged when it is refused. -/
def stepD (s : State) (op : Op) : State :=
  match step s op with
  | Except.ok (s', _) => s'
  | Except.error _ => s

def w_world : World :=
  { fee_pips := 3000, spacing := 64, bal := [(1000000000000000, 1000000000000000)], vault0 := 0, vault1 := 0 }

/-- The price 1.0 in Q64.64, the price of tick 0. -/
def w_price : Nat := 18446744073709551616

/-- The state `initPool` returns for that world and price (the pool at tick 0, nothing else yet). -/
def w_start : State :=
  { pool := { fee_pips := 3000, spacing := 64, cur := 0, sqrtP := w_price }, bal := w_world.bal, vault0 := 0, vault1 := 0 }

def w_ops : List Op :=
  [Op.initTickArray (-5632), Op.initTickArray 0, Op.openPos 0 (-640) 640, Op.openPos 0 (-128) 128,
   Op.increase 0 (-640) 640 1000000000000 1000000000000000 1000000000000000 (-5632) 0,
   Op.increase 0 (-128) 128 1000000000000 1000000000000000 1000000000000000 (-5632) 0]

/-- The state after those calls. -/
def w_state : State := w_ops.foldl stepD w_start

/-- A swap of token 0 into the pool, down through tick -128 and on into the wide position: 12,879,040,579 is one unit more than the input that reaches tick -128, so the step after
    the crossing is left with a single unit, which the fee takes and which moves nothing. -/
def w_swap : Op := Op.swap 0 true 12879040579 0 0 [-5632, 0]


/-- A swap of token 1 into the pool, up through tick 128 and on into the wide position: 20,000,000,000 is more than the input that reaches tick 128 (about 12.8 billion), and the arrays it
    reads are the one that starts at 0 alone. -/
def w_swap_up : Op := Op.swap 0 false 20000000000 0 0 [0]

/-- The calls that add, to the state above, a third tick array (the one that starts at -11264) and a small position of 10^9 liquidity over [-6016, -5952], which lies wholly below the price limit
    of the swaps below. -/
def wc_ops : List Op :=
  w_ops ++ [Op.initTickArray (-11264), Op.openPos 0 (-6016) (-5952), Op.increase 0 (-6016) (-5952) 1000000000 1000000000000000 1000000000000000 (-11264) (-11264)]

/-- The state after those calls. -/
def wc_state : State := wc_ops.foldl stepD w_start

/-- The price limit of the swaps below: the price of tick -1000, above the small position. -/
def wc_lim : Nat := sqrtAt (-1000)

/-- A swap of token 0 down through ticks -128 and -640 with that limit, over the two arrays it reads (the ones that start at 0 and at -5632), and over those two and the third, which lies
    wholly past the limit, and over the first alone, which leaves out an array it reads. -/
def wc_swap : Op := Op.swap 0 true 100000000000 0 wc_lim [0, -5632]
def wc_swap_all : Op := Op.swap 0 true 100000000000 0 wc_lim [0, -5632, -11264]
def wc_swap_missing : Op := Op.swap 0 true 100000000000 0 wc_lim [0]

/-! Instances with fees. The pool and the first two positions are those above. `wf_swap` is a swap of 1,000,000 of token 0 that stays inside both positions' ranges (the fee is 3,000 and the tick ends at -1);
    then a third position over [-64, 64] is opened (its lower tick, at or below the current tick, is seeded with the global growth), funded with 10^9 liquidity and emptied of the same liquidity. -/

def wf_swap : Op := Op.swap 0 true 1000000 0 0 [-5632, 0]
def wf_open : Op := Op.openPos 0 (-64) 64
def wf_inc : Op := Op.increase 0 (-64) 64 1000000000 1000000000000000 1000000000000000 (-5632) 0
def wf_dec : Op := Op.decrease 0 (-64) 64 1000000000 0 0 (-5632) 0
def wf_col : Op := Op.collect 0 (-64) 64

/-- The two positions of the first instance, as the state holds them. -/
def w_pa : Position := { owner := 0, lo := -640, hi := 640, liq := 1000000000000 }
def w_pb : Position := { owner := 0, lo := -128, hi := 128, liq := 1000000000000 }

/-- A decrease of 0 of the wide position: the fee checkpoint. -/
def wf_poke : Op := Op.decrease 0 (-640) 640 0 0 0 (-5632) 0

/-- The state after the small swap (both positions have earned fees), after the third position is opened, funded, and emptied. -/
def wf1_state : State := (w_ops ++ [wf_swap]).foldl stepD w_start
def wf2_state : State := stepD wf1_state wf_open
def wf3_state : State := stepD wf2_state wf_inc
def wf4_state : State := stepD wf3_state wf_dec

/-- After the crossing swap, a third position over [-512, 128] is opened and funded: its lower tick is a new one at or below the current tick, its upper tick is the one the narrow position has. -/
def wg_inc : Op := Op.increase 0 (-512) 128 1000000000 1000000000000000 1000000000000000 (-5632) 0
def wg_state : State := (w_ops ++ [w_swap, Op.openPos 0 (-512) 128]).foldl stepD w_start

/-- The calls of a whole history: the two positions, the small swap, the third position opened, funded, the crossing swap, the third position emptied and collected. -/
def wf_ops : List Op := w_ops ++ [wf_swap, wf_open, wf_inc, w_swap, wf_dec, wf_col]

/-- One call of a history, with the outputs kept: the result, or what it was when the call is refused. -/
def runStep (acc : State × List Out) (op : Op) : State × List Out :=
  match step acc.1 op with
  | Except.ok (s', o) => (s', acc.2 ++ [o])
  | Except.error _ => acc

def wf_run : State × List Out := wf_ops.foldl runStep (w_start, [])

/-! An instance for the swaps whose walk reads fewer arrays than `needed` names. The pool and the first two positions are those above; four tick arrays hold initialized ticks (the ones that start at 0, -5632, -11264 and -16896), because two
    small positions of 10^9 liquidity over [-6016, -5952] and [-11712, -11648] lie far below the price. The walk down from the price reads the arrays 0 and -5632 and stops in the wide position's range when the amount is small, while `needed`
    (every array the walk can reach within the limit, whatever the amount) names all four. `wh_swap` is a swap of 1,000,000 of token 0 over the first two. -/
def wh_ops : List Op :=
  w_ops ++ [Op.initTickArray (-11264), Op.initTickArray (-16896), Op.openPos 0 (-6016) (-5952), Op.openPos 0 (-11712) (-11648),
    Op.increase 0 (-6016) (-5952) 1000000000 1000000000000000 1000000000000000 (-11264) (-11264),
    Op.increase 0 (-11712) (-11648) 1000000000 1000000000000000 1000000000000000 (-16896) (-16896)]

def wh_state : State := wh_ops.foldl stepD w_start

def wh_swap : Op := Op.swap 0 true 1000000 0 0 [0, -5632]

/-! An instance for a wrapped counter. The pool and the first two positions are those above, and after `wf_swap` (global growth of token 0: 27,670,116,110; the tick is -1) a position over [-64, 64] is opened and poked with a decrease of 0
    (`wr_poke`): its lower tick -64, empty and at or below the current tick, is seeded with that growth and stays empty. The crossing swap `w_swap` then takes the price below -64, and a position over [-192, -64] is opened and funded
    (`wr_open2`, `wr_inc2`): its lower tick -192 is seeded with the global growth, and its upper tick -64, above the current tick, keeps the stale seed, so the growth inside its range is 2^128 less the seed, and that is its checkpoint.
    `wr_swap`, a swap of 1,000,000 of token 0 inside the range, adds more than the seed and takes the growth inside back through 0. `wr_dec` empties the position. -/
def wr_poke : Op := Op.decrease 0 (-64) 64 0 0 0 (-5632) 0
def wr_open2 : Op := Op.openPos 0 (-192) (-64)
def wr_inc2 : Op := Op.increase 0 (-192) (-64) 1000000000 1000000000000000 1000000000000000 (-5632) (-5632)
def wr_ops : List Op := w_ops ++ [wf_swap, wf_open, wr_poke, w_swap, wr_open2, wr_inc2]
def wr_state : State := wr_ops.foldl stepD w_start
def wr_swap : Op := Op.swap 0 true 1000000 0 0 [-5632, 0]
def wr_dec : Op := Op.decrease 0 (-192) (-64) 1000000000 0 0 (-5632) (-5632)
/-- The funded position over [-192, -64] as the state holds it before `wr_swap`: its checkpoint for token 0 is 2^128 less the seed. -/
def wr_pos : Position := { owner := 0, lo := -192, hi := -64, liq := 1000000000, last0 := 2 ^ 128 - 27670116110 }
/-- The state after `wr_swap`. -/
def wr_state2 : State := stepD wr_state wr_swap

/-- Whether a call was refused with the error `e`. -/
def refusedWith {α : Type} (e : Err) : M α → Bool
  | Except.ok _ => false
  | Except.error e' => decide (e' = e)

/-! Instances with a second user, for the statements about what a user receives and pays. The pool, the tier, the price and the calls are those of the first instance (user 0 makes every call); user 1 holds 5 x 10^14 of each
    token and makes none (`wu_world`, `wu_start`). `wu_open_state` is the state after the two positions, the small swap and the third position over [-64, 64] opened (it holds no liquidity); `wu_funded_state` is the same with that position
    funded; `wu_col_state` is the state of the history `wf_ops` just before its collect (the third position emptied, owed what it earned in the crossing swap). The bounds of the four calls below are the exact amounts the calls pay, and one unit less (more) than the exact amount. -/

def wu_world : World :=
  { fee_pips := 3000, spacing := 64, bal := [(1000000000000000, 1000000000000000), (500000000000000, 500000000000000)], vault0 := 0, vault1 := 0 }

def wu_start : State :=
  { pool := { fee_pips := 3000, spacing := 64, cur := 0, sqrtP := w_price }, bal := wu_world.bal, vault0 := 0, vault1 := 0 }

def wu_state : State := w_ops.foldl stepD wu_start
def wu_open_state : State := (w_ops ++ [wf_swap, wf_open]).foldl stepD wu_start
def wu_funded_state : State := (w_ops ++ [wf_swap, wf_open, wf_inc]).foldl stepD wu_start
def wu_col_state : State := (w_ops ++ [wf_swap, wf_open, wf_inc, w_swap, wf_dec]).foldl stepD wu_start

def wu_inc_tight : Op := Op.increase 0 (-64) 64 1000000000 3195225 3194228 (-5632) 0
def wu_inc_low : Op := Op.increase 0 (-64) 64 1000000000 3195224 3194228 (-5632) 0
def wu_dec_tight : Op := Op.decrease 0 (-64) 64 1000000000 3195224 3194227 (-5632) 0
def wu_dec_high : Op := Op.decrease 0 (-64) 64 1000000000 3195225 3194227 (-5632) 0

end RomeDexClmmState.Witness
