//! Stateful property test of the engine against a plain reference model.
//!
//! A random sequence of open/increase, decrease, collect, close and swap steps (both directions, with and
//! without a price limit, across tick-array boundaries and bitmap gaps) runs through `modify_position` and
//! `swap`, with the processor's bookkeeping (vault balances, u64 amounts, revert on error) reproduced on
//! the side. After every step the engine state is compared with what the model derives from the positions
//! alone:
//!
//! - `pool.liquidity` is the sum of the liquidity of the positions in range, and the sum of `liquidity_net`
//!   over the ticks at or below the current tick;
//! - `position_liquidity` is the sum of every position's liquidity;
//! - each tick's `liquidity_gross` and `liquidity_net` are the sums over the positions that bound there, and
//!   a tick no position bounds is all zero;
//! - the bitmap has a bit for an array exactly when the array holds an initialized tick;
//! - `current_tick` agrees with `sqrt_price`;
//! - fees: a modify or collect never changes what any position holds (owed plus accrued), a swap grows the
//!   total by the fee it took (never above it, and below it only by rounding), and no token is owed that was
//!   not paid in;
//! - the vault of each token covers the principal of every position (rounded down) plus every fee owed.
//!
//! `CLMM_STATEFUL_CASES` sets the number of random sequences (default 48, a quick smoke); CI runs thousands.

use super::*;
use crate::curve::fee_math::fees_owed;
use std::collections::BTreeMap;

/// Spacing-aligned ticks the positions and price limits are drawn from: array starts and ends, ticks
/// inside arrays, and far ticks that leave many empty arrays between them.
const PALETTE: [i32; 13] = [
    -30 * SPAN,
    -2 * SPAN + 320,
    -SPAN - 64,
    -SPAN,
    -256,
    -64,
    0,
    64,
    192,
    SPAN - 64,
    SPAN,
    2 * SPAN + 128,
    30 * SPAN,
];

const SLOTS: usize = 5;

/// Most fee-bearing steps one swap takes: one per crossing plus the last.
const MAX_FEE_STEPS: u128 = 17;

#[derive(Clone, Debug)]
enum Amount {
    Raw(u64),
    /// Exactly what reaches `PALETTE[target]` (probed on a copy), plus `extra` units.
    Reach { target: usize, extra: u8 },
}

#[derive(Clone, Debug)]
enum Op {
    /// Add `l` to the slot's position, opening it if it is closed.
    Increase { slot: usize, l: u128 },
    /// Remove `percent` of the slot's liquidity.
    Decrease { slot: usize, percent: u8 },
    /// Add and at once remove `l`.
    Flash { slot: usize, l: u128 },
    Collect { slot: usize },
    Close { slot: usize },
    Swap { zero_for_one: bool, amount: Amount, limit: Option<usize>, all_arrays: bool },
}

#[derive(Clone)]
struct Slot {
    lower: i32,
    upper: i32,
    pos: Option<Position>,
}

/// The engine state plus the ledgers the processor keeps in token accounts.
struct Sim {
    pool: Pool,
    arrays: Vec<(i32, Vec<u8>)>,
    slots: Vec<Slot>,
    vault: [u128; 2],
    fees_in: [u128; 2],
    collected: [u128; 2],
    last_amounts: (u64, u64),
    swaps_that_crossed: u32,
}

type Claims = Vec<(u128, u128)>;

fn tick_in(arrays: &[(i32, Vec<u8>)], tick: i32) -> Tick {
    let s = start_of(tick);
    match arrays.iter().find(|(a, _)| *a == s) {
        Some((_, d)) => get_tick(d, s, SPACING, tick).unwrap(),
        None => Tick::default(),
    }
}

impl Sim {
    fn new(start_tick: i32, bounds: &[(usize, usize)]) -> Sim {
        let slots = bounds
            .iter()
            .map(|&(a, b)| {
                let (mut lo, mut hi) = (a.min(b), a.max(b));
                if lo == hi {
                    if lo == PALETTE.len() - 1 {
                        lo -= 1;
                    } else {
                        hi += 1;
                    }
                }
                Slot { lower: PALETTE[lo], upper: PALETTE[hi], pos: None }
            })
            .collect();
        Sim {
            pool: empty_pool_at(start_tick),
            arrays: Vec::new(),
            slots,
            vault: [0; 2],
            fees_in: [0; 2],
            collected: [0; 2],
            last_amounts: (0, 0),
            swaps_that_crossed: 0,
        }
    }

    /// Fees a position has accrued but not yet checkpointed, read from the ticks.
    fn pending(&self, pos: &Position) -> Result<(u128, u128), String> {
        if pos.liquidity == 0 {
            return Ok((0, 0));
        }
        let lo = tick_in(&self.arrays, pos.tick_lower);
        let up = tick_in(&self.arrays, pos.tick_upper);
        let (i0, i1) = fee_growth_inside_from_ticks(
            &lo,
            &up,
            pos.tick_lower,
            pos.tick_upper,
            self.pool.current_tick,
            self.pool.fee_growth_global_0,
            self.pool.fee_growth_global_1,
        );
        let p0 = fees_owed(pos.liquidity, i0, pos.fee_growth_inside_0_last).map_err(|e| format!("{e:?}"))?;
        let p1 = fees_owed(pos.liquidity, i1, pos.fee_growth_inside_1_last).map_err(|e| format!("{e:?}"))?;
        Ok((p0, p1))
    }

    /// Per slot: tokens owed plus fees accrued since the last checkpoint.
    fn claims(&self) -> Result<Claims, String> {
        self.slots
            .iter()
            .map(|s| match &s.pos {
                None => Ok((0, 0)),
                Some(p) => {
                    let (a, b) = self.pending(p)?;
                    Ok((p.tokens_owed_0 as u128 + a, p.tokens_owed_1 as u128 + b))
                }
            })
            .collect()
    }

    /// `(gross, net)` per tick, from the positions alone.
    fn model_ticks(&self) -> BTreeMap<i32, (u128, i128)> {
        let mut m: BTreeMap<i32, (u128, i128)> = BTreeMap::new();
        for s in &self.slots {
            let Some(p) = &s.pos else { continue };
            if p.liquidity == 0 {
                continue;
            }
            let l = p.liquidity;
            let lo = m.entry(p.tick_lower).or_default();
            lo.0 += l;
            lo.1 += l as i128;
            let up = m.entry(p.tick_upper).or_default();
            up.0 += l;
            up.1 -= l as i128;
        }
        m
    }

    /// Add `delta` to the slot's position as the processor does: on copies, committed only if every step
    /// and the u64 conversions succeed. `Ok(false)` is a revert.
    fn modify_slot(&mut self, slot: usize, delta: i128) -> Result<bool, String> {
        let mut pool = self.pool.clone();
        let mut arrays = self.arrays.clone();
        let (lower, upper) = (self.slots[slot].lower, self.slots[slot].upper);
        let mut pos = self.slots[slot].pos.clone().unwrap_or_else(|| open_pos(lower, upper));
        let (a0, a1) = match modify(&mut pool, &mut arrays, &mut pos, delta) {
            Ok(a) => a,
            Err(ClmmError::MathOverflow) => return Ok(false),
            Err(e) => return Err(format!("modify_position({delta}) on slot {slot} failed: {e:?}")),
        };
        let (Ok(a0), Ok(a1)) = (u64::try_from(a0), u64::try_from(a1)) else { return Ok(false) };
        if delta >= 0 {
            self.vault[0] += a0 as u128;
            self.vault[1] += a1 as u128;
        } else {
            self.vault[0] = self.vault[0].checked_sub(a0 as u128).ok_or("vault 0 cannot pay a decrease")?;
            self.vault[1] = self.vault[1].checked_sub(a1 as u128).ok_or("vault 1 cannot pay a decrease")?;
        }
        self.pool = pool;
        self.arrays = arrays;
        self.slots[slot].pos = Some(pos);
        self.last_amounts = (a0, a1);
        Ok(true)
    }

    fn exec(&mut self, op: &Op) -> Result<(), String> {
        match op {
            Op::Increase { slot, l } => {
                let before = self.claims()?;
                if self.modify_slot(*slot, *l as i128)? {
                    self.check_after_modify(&before, None)?;
                }
            }
            Op::Decrease { slot, percent } => {
                let Some(p) = &self.slots[*slot].pos else { return Ok(()) };
                if p.liquidity == 0 {
                    return Ok(());
                }
                let l = (p.liquidity * *percent as u128 / 100).clamp(1, p.liquidity);
                let before = self.claims()?;
                if self.modify_slot(*slot, -(l as i128))? {
                    self.check_after_modify(&before, None)?;
                }
            }
            Op::Flash { slot, l } => {
                let before = self.claims()?;
                if !self.modify_slot(*slot, *l as i128)? {
                    return Ok(());
                }
                self.check_after_modify(&before, None)?;
                let paid = self.last_amounts;
                if !self.modify_slot(*slot, -(*l as i128))? {
                    return Err("a decrease of the liquidity just added reverted".into());
                }
                let got = self.last_amounts;
                ensure(got.0 <= paid.0 && got.1 <= paid.1, || {
                    format!("add then remove of {l} paid {paid:?} and returned {got:?}")
                })?;
                self.check_after_modify(&before, None)?;
            }
            Op::Collect { slot } => {
                let before = self.claims()?;
                let Some(p) = self.slots[*slot].pos.as_mut() else { return Ok(()) };
                let (o0, o1) = (p.tokens_owed_0 as u128, p.tokens_owed_1 as u128);
                p.tokens_owed_0 = 0;
                p.tokens_owed_1 = 0;
                self.vault[0] = self.vault[0].checked_sub(o0).ok_or("vault 0 cannot pay a collect")?;
                self.vault[1] = self.vault[1].checked_sub(o1).ok_or("vault 1 cannot pay a collect")?;
                self.collected[0] += o0;
                self.collected[1] += o1;
                self.check_after_modify(&before, Some((*slot, o0, o1)))?;
            }
            Op::Close { slot } => {
                if let Some(p) = &self.slots[*slot].pos {
                    if p.liquidity == 0 && p.tokens_owed_0 == 0 && p.tokens_owed_1 == 0 {
                        self.slots[*slot].pos = None;
                    }
                }
            }
            Op::Swap { zero_for_one, amount, limit, all_arrays } => self.swap_step(*zero_for_one, amount, *limit, *all_arrays)?,
        }
        self.check_state()
    }

    /// A modify (or collect) moves fees between owed and accrued but never changes what a position holds.
    fn check_after_modify(&self, before: &Claims, collected: Option<(usize, u128, u128)>) -> Result<(), String> {
        let after = self.claims()?;
        for (i, (b, a)) in before.iter().zip(&after).enumerate() {
            let mut want = *b;
            if let Some((slot, o0, o1)) = collected {
                if slot == i {
                    want = (b.0 - o0, b.1 - o1);
                }
            }
            ensure(*a == want, || format!("slot {i} held {b:?} and holds {a:?}, wanted {want:?}"))?;
        }
        Ok(())
    }

    fn swap_step(&mut self, zero_for_one: bool, amount: &Amount, limit: Option<usize>, all_arrays: bool) -> Result<(), String> {
        let limit_sqrt = limit
            .map(|i| get_sqrt_price_at_tick(PALETTE[i]).unwrap())
            .filter(|s| if zero_for_one { *s < self.pool.sqrt_price } else { *s > self.pool.sqrt_price })
            .unwrap_or(if zero_for_one { MIN_SQRT_PRICE } else { MAX_SQRT_PRICE });
        let amt = match amount {
            Amount::Raw(a) => *a,
            Amount::Reach { target, extra } => {
                let t = get_sqrt_price_at_tick(PALETTE[*target]).unwrap();
                let valid = if zero_for_one { t < self.pool.sqrt_price } else { t > self.pool.sqrt_price };
                if !valid {
                    return Ok(());
                }
                let mut probe = self.arrays.clone();
                match self.run_swap(&mut probe, zero_for_one, 1 << 62, t, true) {
                    Ok(o) => o.amount_in + o.fee + *extra as u64,
                    Err(_) => return Ok(()),
                }
            }
        };
        if amt == 0 {
            return Ok(());
        }
        let before = self.claims()?;
        let (g0, g1) = (self.pool.fee_growth_global_0, self.pool.fee_growth_global_1);
        let mut arrays = self.arrays.clone();
        let out = match self.run_swap(&mut arrays, zero_for_one, amt, limit_sqrt, all_arrays) {
            Ok(o) => o,
            // The processor reverts these; the state stays as it was.
            Err(ClmmError::SqrtPriceOutOfBounds | ClmmError::MathOverflow | ClmmError::ZeroLiquidity) => return Ok(()),
            Err(e) => return Err(format!("swap({zero_for_one}, {amt}, limit {limit_sqrt}) failed: {e:?}")),
        };
        let paid = out.amount_in + out.fee;
        ensure(paid <= amt, || format!("swap took {paid} of {amt}"))?;
        let s = out.sqrt_price;
        ensure(
            if zero_for_one { s <= self.pool.sqrt_price && s >= limit_sqrt } else { s >= self.pool.sqrt_price && s <= limit_sqrt },
            || format!("price {} -> {s} against limit {limit_sqrt} (zero_for_one {zero_for_one})", self.pool.sqrt_price),
        )?;
        if out.liquidity != self.pool.liquidity {
            self.swaps_that_crossed += 1;
        }
        let (tin, tout) = if zero_for_one { (0, 1) } else { (1, 0) };
        self.vault[tin] += paid as u128;
        self.vault[tout] = self.vault[tout].checked_sub(out.amount_out as u128).ok_or("vault cannot pay a swap out")?;
        self.fees_in[tin] += out.fee as u128;
        self.pool.sqrt_price = out.sqrt_price;
        self.pool.current_tick = out.current_tick;
        self.pool.liquidity = out.liquidity;
        if zero_for_one {
            self.pool.fee_growth_global_0 = out.fee_growth_global_in;
        } else {
            self.pool.fee_growth_global_1 = out.fee_growth_global_in;
        }
        ensure(
            if zero_for_one { self.pool.fee_growth_global_1 == g1 } else { self.pool.fee_growth_global_0 == g0 },
            || "a swap changed the fee growth of the output token".to_string(),
        )?;
        self.arrays = arrays;

        // Per swap: every position's holding only grows, and the growth sums to the fee taken, off only by
        // rounding.
        let after = self.claims()?;
        let mut grew = [0u128; 2];
        for (i, (b, a)) in before.iter().zip(&after).enumerate() {
            ensure(a.0 >= b.0 && a.1 >= b.1, || format!("slot {i} held {b:?} and holds {a:?} after a swap"))?;
            grew[0] += a.0 - b.0;
            grew[1] += a.1 - b.1;
        }
        ensure(grew[tout] == 0, || format!("a swap paying in token {tin} credited {} fees in token {tout}", grew[tout]))?;
        let fee = out.fee as u128;
        let slack = MAX_FEE_STEPS * (self.slots.len() as u128 + 1);
        // Each holding is a floor, so a difference of two can exceed the true growth by one.
        let n = self.slots.len() as u128;
        ensure(grew[tin] <= fee + n, || format!("positions were credited {} of a fee of {fee}", grew[tin]))?;
        ensure(grew[tin] + slack >= fee, || format!("positions were credited {} of a fee of {fee}", grew[tin]))?;
        Ok(())
    }

    fn run_swap(
        &self,
        arrays: &mut [(i32, Vec<u8>)],
        zero_for_one: bool,
        amount: u64,
        limit: u128,
        all_arrays: bool,
    ) -> Result<SwapOutcome, ClmmError> {
        let mut window: Vec<ArrayRefMut> = arrays
            .iter_mut()
            .filter(|(_, d)| all_arrays || array_has_initialized_tick(d))
            .map(|(s, d)| ArrayRefMut { start: *s, data: d })
            .collect();
        swap(&self.pool, &mut window, zero_for_one, amount, limit)
    }

    /// The invariants that hold between any two steps.
    fn check_state(&self) -> Result<(), String> {
        let pool = &self.pool;
        let positions: Vec<&Position> = self.slots.iter().filter_map(|s| s.pos.as_ref()).collect();

        // Liquidity in range and the sum of all liquidity.
        let in_range: u128 = positions
            .iter()
            .filter(|p| p.tick_lower <= pool.current_tick && pool.current_tick < p.tick_upper)
            .map(|p| p.liquidity)
            .sum();
        ensure(pool.liquidity == in_range, || {
            format!("pool.liquidity {} but the positions in range at tick {} hold {in_range}", pool.liquidity, pool.current_tick)
        })?;
        let total: u128 = positions.iter().map(|p| p.liquidity).sum();
        ensure(pool.position_liquidity == total, || format!("position_liquidity {} but positions hold {total}", pool.position_liquidity))?;

        // Ticks.
        let model = self.model_ticks();
        let mut net_at_or_below: i128 = 0;
        for (start, data) in &self.arrays {
            for slot in 0..TICK_ARRAY_SIZE {
                let tick = start + slot as i32 * SPACING as i32;
                let t = get_tick(data, *start, SPACING, tick).unwrap();
                match model.get(&tick) {
                    Some((gross, net)) => {
                        ensure(t.liquidity_gross == *gross && t.liquidity_net == *net, || {
                            format!("tick {tick}: gross {} net {} but the positions give gross {gross} net {net}", t.liquidity_gross, t.liquidity_net)
                        })?;
                        if tick <= pool.current_tick {
                            net_at_or_below += t.liquidity_net;
                        }
                    }
                    None => ensure(t == Tick::default(), || format!("tick {tick} is bound by no position but holds {t:?}"))?,
                }
            }
        }
        ensure(net_at_or_below >= 0 && net_at_or_below as u128 == pool.liquidity, || {
            format!("liquidity_net summed at or below tick {} is {net_at_or_below}, pool.liquidity {}", pool.current_tick, pool.liquidity)
        })?;
        for tick in model.keys() {
            ensure(self.arrays.iter().any(|(s, _)| *s == start_of(*tick)), || format!("tick {tick} is bound but its array does not exist"))?;
        }

        // Bitmap.
        let mut want_arrays: Vec<i32> = model.keys().map(|t| start_of(*t)).collect();
        want_arrays.dedup();
        for (start, data) in &self.arrays {
            ensure(pool.array_initialized(*start) == want_arrays.contains(start), || {
                format!("bitmap bit of array {start} is {} but it holds an initialized tick: {} (has_tick {})", pool.array_initialized(*start), want_arrays.contains(start), array_has_initialized_tick(data))
            })?;
        }
        let bits: u32 = pool.tick_array_bitmap.iter().map(|b| b.count_ones()).sum();
        ensure(bits as usize == want_arrays.len(), || format!("{bits} bitmap bits set for {} arrays with a tick", want_arrays.len()))?;

        // Price and tick.
        let s = pool.sqrt_price;
        ensure((MIN_SQRT_PRICE..=MAX_SQRT_PRICE).contains(&s), || format!("price {s} outside the band"))?;
        let by_price = get_tick_at_sqrt_price(s).unwrap();
        let rests_on_crossed_tick = pool.current_tick < MAX_TICK && s == get_sqrt_price_at_tick(pool.current_tick + 1).unwrap();
        ensure(pool.current_tick == by_price || rests_on_crossed_tick, || {
            format!("current_tick {} but the price {s} is at tick {by_price}", pool.current_tick)
        })?;

        // Fees: nothing is owed that was not paid in.
        let claims = self.claims()?;
        for t in [0usize, 1] {
            let held: u128 = claims.iter().map(|c| if t == 0 { c.0 } else { c.1 }).sum();
            ensure(held + self.collected[t] <= self.fees_in[t], || {
                format!("token {t}: positions hold {held} and have collected {} but only {} was paid in as fees", self.collected[t], self.fees_in[t])
            })?;
        }

        // Vault solvency: principal (rounded down) plus every fee owed.
        let mut need = [0u128; 2];
        for p in &positions {
            let (a0, a1) = amounts_for_liquidity(pool.sqrt_price, pool.current_tick, p.tick_lower, p.tick_upper, p.liquidity, false)
                .map_err(|e| format!("{e:?}"))?;
            need[0] += a0;
            need[1] += a1;
        }
        for (t, need_t) in need.iter().enumerate() {
            let fees: u128 = claims.iter().map(|c| if t == 0 { c.0 } else { c.1 }).sum();
            ensure(self.vault[t] >= need_t + fees, || {
                format!("vault {t} holds {} but principal {need_t} plus fees {fees} is owed", self.vault[t])
            })?;
        }
        Ok(())
    }
}

fn ensure(ok: bool, msg: impl FnOnce() -> String) -> Result<(), String> {
    if ok {
        Ok(())
    } else {
        Err(msg())
    }
}

fn run(start_tick: i32, bounds: &[(usize, usize)], ops: &[Op]) -> Result<Sim, String> {
    let mut sim = Sim::new(start_tick, bounds);
    for (i, op) in ops.iter().enumerate() {
        sim.exec(op).map_err(|e| format!("step {i} ({op:?}): {e}"))?;
    }
    Ok(sim)
}

// ── strategies ──────────────────────────────────────────────────────────

fn cases() -> u32 {
    std::env::var("CLMM_STATEFUL_CASES").ok().and_then(|v| v.parse().ok()).unwrap_or(48)
}

fn liquidity() -> impl Strategy<Value = u128> {
    (20u32..53, 0u128..(1 << 20)).prop_map(|(e, m)| (1u128 << e) + m)
}

fn raw_amount() -> impl Strategy<Value = u64> {
    (0u32..62, any::<u64>()).prop_map(|(e, m)| (1u64 << e) | (m & ((1u64 << e) - 1)))
}

fn op() -> impl Strategy<Value = Op> {
    let slot = 0..SLOTS;
    let tick = 0..PALETTE.len();
    let amount = prop_oneof![
        55 => raw_amount().prop_map(Amount::Raw),
        45 => (tick.clone(), 0u8..4).prop_map(|(target, extra)| Amount::Reach { target, extra }),
    ];
    prop_oneof![
        24 => (slot.clone(), liquidity()).prop_map(|(slot, l)| Op::Increase { slot, l }),
        12 => (slot.clone(), 1u8..=100).prop_map(|(slot, percent)| Op::Decrease { slot, percent }),
        4 => (slot.clone(), liquidity()).prop_map(|(slot, l)| Op::Flash { slot, l }),
        6 => slot.clone().prop_map(|slot| Op::Collect { slot }),
        4 => slot.clone().prop_map(|slot| Op::Close { slot }),
        50 => (
            proptest::bool::ANY,
            amount,
            proptest::option::of(tick),
            proptest::bool::ANY,
        ).prop_map(|(zero_for_one, amount, limit, all_arrays)| Op::Swap { zero_for_one, amount, limit, all_arrays }),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig { cases: cases(), max_shrink_iters: 4096, ..ProptestConfig::default() })]

    #[test]
    fn prop_stateful_engine_matches_the_reference_model(
        start_tick in -300i32..300,
        bounds in proptest::collection::vec((0..PALETTE.len(), 0..PALETTE.len()), SLOTS..=SLOTS),
        ops in proptest::collection::vec(op(), 1..60),
    ) {
        if let Err(e) = run(start_tick, &bounds, &ops) {
            prop_assert!(false, "{}", e);
        }
    }
}

// ── the harness reaches what it claims to ───────────────────────────────

/// Palette indices.
const T_M30: usize = 0;
const T_M256: usize = 4;
const T_M64: usize = 5;
const T_0: usize = 6;
const T_64: usize = 7;
const T_192: usize = 8;
const T_P2: usize = 11;

fn inc(slot: usize, l: u128) -> Op {
    Op::Increase { slot, l }
}

fn swap_op(zero_for_one: bool, amount: Amount, limit: Option<usize>) -> Op {
    Op::Swap { zero_for_one, amount, limit, all_arrays: false }
}

#[test]
fn scripted_run_crosses_ticks_in_both_directions_and_across_far_arrays() {
    // Slots over [-256, 64], [-64, 192], [0, 64], [-30*SPAN, 2*SPAN+128], [-64, 2*SPAN+128].
    let bounds = [(T_M256, T_64), (T_M64, T_192), (T_0, T_64), (T_M30, T_P2), (T_M64, T_P2)];
    let ops = [
        inc(0, 1 << 40),
        inc(1, 1 << 38),
        inc(2, 1 << 36),
        inc(3, 1 << 34),
        inc(4, 1 << 35),
        // Down across -64 and -256, with one extra unit to force a zero-movement step after each cross.
        swap_op(true, Amount::Reach { target: T_M64, extra: 1 }, None),
        swap_op(true, Amount::Reach { target: T_M256, extra: 1 }, None),
        Op::Collect { slot: 0 },
        // Back up across both and on to 192.
        swap_op(false, Amount::Reach { target: T_M64, extra: 0 }, None),
        swap_op(false, Amount::Reach { target: T_192, extra: 2 }, Some(T_192)),
        Op::Flash { slot: 2, l: 1 << 30 },
        Op::Decrease { slot: 1, percent: 100 },
        Op::Collect { slot: 1 },
        Op::Close { slot: 1 },
        swap_op(true, Amount::Raw(1 << 50), None),
        swap_op(false, Amount::Raw(1 << 50), None),
    ];
    let sim = run(0, &bounds, &ops).unwrap();
    assert!(sim.swaps_that_crossed >= 4, "only {} swaps changed the in-range liquidity", sim.swaps_that_crossed);
    assert!(sim.fees_in[0] > 0 && sim.fees_in[1] > 0, "fees were paid in both tokens");
    assert!(sim.collected[0] > 0, "a collect paid something");
}

#[test]
fn scripted_run_leaves_the_bitmap_gaps_empty() {
    // A far position pair keeps ~60 arrays between; a swap that walks them needs only the arrays with ticks.
    let bounds = [(T_M30, T_M256), (T_64, T_P2), (T_M64, T_0), (T_M30, T_0), (T_M256, T_64)];
    let ops = [
        inc(0, 1 << 40),
        inc(1, 1 << 40),
        inc(2, 1 << 40),
        inc(3, 1 << 36),
        inc(4, 1 << 36),
        swap_op(true, Amount::Raw(1 << 58), None),
        swap_op(false, Amount::Raw(1 << 58), None),
        Op::Decrease { slot: 0, percent: 100 },
        Op::Decrease { slot: 3, percent: 100 },
        swap_op(true, Amount::Raw(1 << 58), None),
    ];
    run(0, &bounds, &ops).unwrap();
}
