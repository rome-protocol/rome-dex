//! Guards on two behaviors of the program that hold today and that a change must not alter without the model, the proofs and the vectors being
//! looked at again: where a swap that ends at a band edge stores the current tick, and what an `IncreaseLiquidity` of zero does.
//! Both run through the real handlers (the world of `lean_state`).

use {
    super::{
        lean_state::{View, World},
        *,
    },
    crate::{
        curve::tick_math::{get_sqrt_price_at_tick, get_tick_at_sqrt_price, MAX_SQRT_PRICE, MAX_TICK, MIN_SQRT_PRICE, MIN_TICK},
        state::{check_tick, Tick, MIN_TIER_SPACING, TICK_ARRAY_SIZE},
    },
};

const BIG: u64 = 1_000_000_000_000_000;
const U64_MAX: &str = "18446744073709551615";

fn price_of(tick: i32) -> String {
    get_sqrt_price_at_tick(tick).unwrap().to_string()
}

// ── the band edges ────────────────────────────────────────────────────

/// A swap may end on the band edge, where the stored tick is clamped into `[MIN_TICK, MAX_TICK]`. That is safe only because no position boundary can
/// sit on an edge: no pool tier's spacing divides it, and a spacing that did could not hold a position at all.
#[test]
fn no_allowed_tick_spacing_can_place_a_position_boundary_on_a_band_edge() {
    for (_, spacing) in POOL_TIERS {
        for edge in [MIN_TICK, MAX_TICK] {
            assert_eq!(check_tick(edge, *spacing), Err(ClmmError::InvalidTickRange), "an edge is not a multiple of spacing {spacing}");
        }
        let outermost = MAX_TICK.div_euclid(*spacing as i32) * *spacing as i32;
        assert!(outermost < MAX_TICK && -outermost > MIN_TICK, "the outermost boundary of spacing {spacing} is inside the band");
    }
    // Every spacing there is: only the three tiers make a pool, and a spacing that divides an edge is too small for the bitmap.
    let fees = [500u32, 3000, 10000];
    for spacing in 1..=u16::MAX {
        for fee in fees {
            assert_eq!(check_pool_params(fee, spacing, 1 << 64).is_ok(), POOL_TIERS.contains(&(fee, spacing)), "pool params ({fee}, {spacing})");
        }
        if MIN_TICK % spacing as i32 == 0 {
            assert!(!POOL_TIERS.iter().any(|t| t.1 == spacing), "a tier spacing divides the band edge: {spacing}");
            assert!(spacing < MIN_TIER_SPACING, "{spacing} divides the band edge and the bitmap would cover it");
            let mut pool = Pool { tick_spacing: spacing, ..Pool::default() };
            assert!(pool.set_array_initialized(0, true).is_err(), "no array of spacing {spacing} can be marked initialized");
        }
    }
}

#[test]
fn a_swap_that_ends_on_a_band_edge_stores_the_edge_tick() {
    let mut w = World::new(500, 8, &[[BIG, BIG], [BIG, BIG]]);
    let start = price_of(-443_616);
    let boundary = price_of(-443_632);
    w.apply(&["init_pool", &start]).unwrap();
    w.apply(&["init_array", "-444224"]).unwrap();
    // The outermost boundaries a spacing-8 position can have are -443632 and 443632; this one holds a range at the floor.
    w.apply(&["open", "0", "-443632", "-443600"]).unwrap();
    w.apply(&["increase", "0", "-443632", "-443600", "1048576", U64_MAX, U64_MAX, "auto"]).unwrap();
    let pool = |w: &World| w.view().pool.expect("the pool exists");

    // Down to exactly the lowest allowed boundary: the cross lands on it and the tick is one below it, inside the band.
    w.apply(&["swap", "1", "1", "10000000000000", "0", &boundary, "-444224"]).unwrap();
    let p = pool(&w);
    assert_eq!((p.cur, p.sqrt, p.liq), (-443_633, get_sqrt_price_at_tick(-443_632).unwrap(), 0));

    // Down to the floor: the price is the floor price and the stored tick is the floor tick, not the one below it.
    w.apply(&["swap", "1", "1", "1000", "0", "0", "-444224"]).unwrap();
    let p = pool(&w);
    assert_eq!((p.cur, p.sqrt, p.liq), (MIN_TICK, MIN_SQRT_PRICE, 0));
    assert_eq!(get_tick_at_sqrt_price(MIN_SQRT_PRICE), Ok(MIN_TICK), "the stored tick is the price's tick");

    // Up to the top: no clamp is needed, the edge tick is stored as it is.
    w.apply(&["swap", "1", "0", "1000000", "0", "0", "-444224"]).unwrap();
    let p = pool(&w);
    assert_eq!((p.cur, p.sqrt, p.liq), (MAX_TICK, MAX_SQRT_PRICE, 0));
    assert_eq!(get_tick_at_sqrt_price(MAX_SQRT_PRICE), Ok(MAX_TICK));

    // An edge cannot be a boundary: the handler refuses it for the tier.
    let mut v = World::new(500, 8, &[[BIG, BIG]]);
    v.apply(&["init_pool", &start]).unwrap();
    assert_eq!(v.apply(&["open", "0", "-443636", "-443628"]), Err(ClmmError::InvalidTickRange.into()));
    assert_eq!(v.apply(&["open", "0", "443628", "443636"]), Err(ClmmError::InvalidTickRange.into()));
}

// ── a zero liquidity delta ────────────────────────────────────────────

/// A pool at tick 0, spacing 64, whose funded position of user 0 on `[-640, 640]` has earned fees in both tokens from a swap each way.
fn pool_with_fees() -> World {
    let mut w = World::new(3000, 64, &[[BIG, BIG], [BIG, BIG]]);
    let price = (1u128 << 64).to_string();
    w.apply(&["init_pool", &price]).unwrap();
    for start in ["-5632", "0", "-16896", "16896"] {
        w.apply(&["init_array", start]).unwrap();
    }
    w.apply(&["open", "0", "-640", "640"]).unwrap();
    w.apply(&["increase", "0", "-640", "640", "1000000000000", U64_MAX, U64_MAX, "auto"]).unwrap();
    w.apply(&["swap", "1", "1", "1000000000", "0", "0", "0;-5632"]).unwrap();
    w.apply(&["swap", "1", "0", "1000000000", "0", "0", "-5632;0"]).unwrap();
    w
}

/// `IncreaseLiquidity` with a delta of zero is accepted (its doc says `> 0`, the dispatch does not refuse it). The law it follows is stated and
/// tested in `a_zero_liquidity_increase_is_the_fee_checkpoint_of_a_zero_decrease_on_every_position`; this test holds the concrete examples.
/// The law, on every position: each boundary tick that is empty and at or below the current tick takes the pool's two fee growths as its
/// `fee_growth_outside` (its liquidity stays zero, so it is not initialized and its array's bit stays clear), then the fee checkpoint of
/// `DecreaseLiquidity` of zero runs (owed += liquidity * (inside - last) >> 64, last := inside); no token moves. An empty tick can keep such a
/// seed from an earlier zero delta (it is cleared only when a tick flips empty); a stale value there is an arbitrary per-tick offset, which the
/// inside-growth arithmetic cancels. The examples below check this on a funded position and on empty positions, each against its
/// `DecreaseLiquidity`-of-zero twin.
#[test]
fn zero_liquidity_increase_examples() {
    let mut w = pool_with_fees();
    // A position that straddles the price, one wholly below it and one wholly above it, all opened and empty.
    let ranges = [(-128, 128), (-16896, -16832), (16896, 16960)];
    for (lo, hi) in ranges {
        w.apply(&["open", "1", &lo.to_string(), &hi.to_string()]).unwrap();
    }
    let before = w.view();
    let (g0, g1) = {
        let p = before.pool.as_ref().unwrap();
        (p.fg0, p.fg1)
    };
    assert!(g0 != 0 && g1 != 0, "the pool carries fee growth in both tokens");

    for (lo, hi) in ranges {
        w.apply(&["increase", "1", &lo.to_string(), &hi.to_string(), "0", "0", "0", "auto"]).unwrap();
    }
    let after = w.view();

    assert_eq!(after.pool, before.pool, "the pool, its liquidity and its bitmap are unchanged");
    assert_eq!((after.vaults, &after.users), (before.vaults, &before.users), "no token moves");
    assert_eq!(after.positions, before.positions, "no position changes: nothing is credited");
    for (lo, hi) in ranges {
        assert_eq!(after.positions[&(1, lo, hi)], [0; 5]);
    }
    let seeded = Tick { fee_growth_outside_0: g0, fee_growth_outside_1: g1, ..Tick::default() };
    assert_eq!(after.arrays[&-5632][&-128], seeded, "the lower bound of the straddling range is seeded");
    assert!(!after.arrays[&0].contains_key(&128), "its upper bound, above the price, is not");
    assert_eq!(after.arrays[&-16896][&-16896], seeded, "both bounds of the range below the price are seeded");
    assert_eq!(after.arrays[&-16896][&-16832], seeded);
    assert!(after.arrays[&16896].is_empty(), "the range above the price seeds nothing");
    let mut rest = after.arrays.clone();
    rest.get_mut(&-5632).unwrap().remove(&-128);
    rest.get_mut(&-16896).unwrap().clear();
    assert_eq!(rest, before.arrays, "no other tick changes");
    assert!(!after.pool.as_ref().unwrap().bitmap.contains(&-16896), "an array holding only seeded empty ticks has no bit");

    // A funded position: the same call is the fee checkpoint of `DecreaseLiquidity` of zero.
    let funded = (0, -640, 640);
    let (pre, pool_pre) = (w.view(), w.view().pool.unwrap());
    let held = pre.positions[&funded];
    assert!(held[0] > 0 && held[1..] == [0; 4], "the position is funded and has not been checkpointed");
    w.apply(&["increase", "0", "-640", "640", "0", "0", "0", "auto"]).unwrap();
    let post = w.view();
    let (owed_0, owed_1) = ((held[0] * g0) >> 64, (held[0] * g1) >> 64);
    assert!(owed_0 > 0 && owed_1 > 0, "the position has pending fees in both tokens");
    assert_eq!(post.positions[&funded], [held[0], g0, g1, owed_0, owed_1], "the pending fees are owed and the last-seen growths are current");
    assert_eq!(post.pool, pre.pool, "the pool is unchanged");
    assert_eq!((post.vaults, &post.users), (pre.vaults, &pre.users), "no token moves");
    assert_eq!(post.arrays, pre.arrays, "no tick changes");
    let mut others = post.positions.clone();
    others.remove(&funded);
    let mut others_pre = pre.positions.clone();
    others_pre.remove(&funded);
    assert_eq!(others, others_pre, "no other position changes");
    let mut twin = pool_with_fees();
    twin.apply(&["decrease", "0", "-640", "640", "0", "0", "0", "auto"]).unwrap();
    let twin = twin.view();
    assert_eq!(post.positions[&funded], twin.positions[&funded], "it equals the checkpoint of DecreaseLiquidity of zero");
    assert_eq!((twin.pool.as_ref(), twin.vaults, &twin.users), (Some(&pool_pre), pre.vaults, &pre.users), "which moves nothing else either");

    // Empty positions on ticks another position holds: not unchanged. The owed fees stay 0, but the last-seen growths become the inside growths,
    // as `DecreaseLiquidity` of zero does it, and nothing else changes. [-640, 640] is the funded position's own range, so its inside growth is
    // the pool's; [-640, 128] shares one tick, its other bound is empty and above the price.
    for (lo, hi) in [(-640, 640), (-640, 128)] {
        w.apply(&["open", "1", &lo.to_string(), &hi.to_string()]).unwrap();
        let (pre, key) = (w.view(), (1, lo, hi));
        assert_eq!(pre.positions[&key], [0; 5], "a freshly opened position");
        let mut twin = w.clone();
        w.apply(&["increase", "1", &lo.to_string(), &hi.to_string(), "0", "0", "0", "auto"]).unwrap();
        twin.apply(&["decrease", "1", &lo.to_string(), &hi.to_string(), "0", "0", "0", "auto"]).unwrap();
        let post = w.view();
        assert_eq!(post.positions[&key], [0, g0, g1, 0, 0], "owed stays 0 and the last-seen growths are the inside growths ({lo}, {hi})");
        assert_eq!((post.pool.as_ref(), &post.arrays, post.vaults, &post.users), (pre.pool.as_ref(), &pre.arrays, pre.vaults, &pre.users));
        assert_eq!(post, twin.view(), "it equals the checkpoint of DecreaseLiquidity of zero");
    }

    // The seed is not a credit: a real increase seeds again from the current growths, and adding then removing at once earns nothing.
    w.apply(&["swap", "1", "1", "500000000", "0", "0", "0;-5632"]).unwrap();
    let grown = w.view().pool.unwrap();
    assert!(grown.fg0 > g0);
    w.apply(&["increase", "1", "-128", "128", "1000000000000", U64_MAX, U64_MAX, "auto"]).unwrap();
    assert_eq!(w.view().arrays[&-5632][&-128].fee_growth_outside_0, grown.fg0, "a real increase seeds the empty tick again");
    w.apply(&["decrease", "1", "-128", "128", "1000000000000", "0", "0", "auto"]).unwrap();
    let end = w.view();
    assert_eq!((end.positions[&(1, -128, 128)][3], end.positions[&(1, -128, 128)][4]), (0, 0), "nothing is owed");
    assert!(!end.arrays[&-5632].contains_key(&-128), "the emptied tick is cleared");
}

// ── the law of a zero liquidity delta ─────────────────────────────────

/// `(a * b) >> 64` when it fits in a `u64`, from the 64-bit halves, so that the check does not use the program's `mul_div_floor`.
fn mul_shr_64(a: u128, b: u128) -> Option<u64> {
    let (a1, a0, b1, b0) = (a >> 64, a & u64::MAX as u128, b >> 64, b & u64::MAX as u128);
    if a1 * b1 != 0 {
        return None; // the product is at least 2^128, so the shifted value is at least 2^64
    }
    let sum = (a1 * b0).checked_add(a0 * b1)?.checked_add((a0 * b0) >> 64)?;
    u64::try_from(sum).ok()
}

/// The law, written out from the rule and not from the code: the state after a zero-delta call on `pos` (`increase 0` and `decrease 0` are the
/// same call), or `None` if it is refused. Each boundary tick that is empty and at or below the price takes the pool's growths as its outside
/// growths; the inside growths are worked out from the two ticks as they are then; `owed += liquidity * (inside - last) >> 64`, `last := inside`
/// (the subtraction wraps modulo 2^128); nothing else changes, no token moves. A refusal (an owed amount that does not fit in 64 bits, or an
/// array that was never initialized) changes nothing.
fn zero_delta_law(pre: &View, spacing: u16, pos: (usize, i32, i32)) -> Option<View> {
    let pool = pre.pool.as_ref()?;
    let span = TICK_ARRAY_SIZE as i64 * spacing as i64;
    let start = |t: i32| ((t as i64).div_euclid(span) * span) as i32;
    let (_, lo, hi) = pos;
    let mut post = pre.clone();
    let mut outside = [[0u128; 2]; 2];
    for (i, t) in [lo, hi].into_iter().enumerate() {
        let mut tick = *pre.arrays.get(&start(t))?.get(&t).unwrap_or(&Tick::default());
        if tick.liquidity_gross == 0 && t <= pool.cur {
            tick.fee_growth_outside_0 = pool.fg0;
            tick.fee_growth_outside_1 = pool.fg1;
        }
        outside[i] = [tick.fee_growth_outside_0, tick.fee_growth_outside_1];
        let slots = post.arrays.get_mut(&start(t)).unwrap();
        if tick == Tick::default() {
            slots.remove(&t);
        } else {
            slots.insert(t, tick);
        }
    }
    let row = post.positions.get_mut(&pos)?;
    for (k, global) in [pool.fg0, pool.fg1].into_iter().enumerate() {
        let below = if pool.cur >= lo { outside[0][k] } else { global.wrapping_sub(outside[0][k]) };
        let above = if pool.cur < hi { outside[1][k] } else { global.wrapping_sub(outside[1][k]) };
        let inside = global.wrapping_sub(below).wrapping_sub(above);
        let credit = mul_shr_64(row[0], inside.wrapping_sub(row[1 + k]))?;
        row[3 + k] = u64::try_from(row[3 + k]).ok()?.checked_add(credit)? as u128;
        row[1 + k] = inside;
    }
    Some(post)
}

/// A small deterministic generator (splitmix64), so that a failing scenario is replayed by its number.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}

/// What the scenarios between them reached, so that the law test can require that it did not run on easy cases only.
#[derive(Default, Debug)]
struct Reached {
    probes: u32,
    refused: u32,
    /// A fresh position (all zero) on two empty ticks.
    fresh_alone: u32,
    /// A position with no liquidity, on a tick another position holds.
    empty_sharing_a_tick: u32,
    /// A funded position whose owed fees grew.
    funded_credited: u32,
    /// An emptied position (liquidity 0 after being funded) whose stale last-seen growths moved.
    emptied_stale_last_moved: u32,
    /// A position with no liquidity whose last-seen growths moved.
    empty_last_moved: u32,
    /// A call that changed a tick (a seed).
    seeded: u32,
    /// A call after a swap that changed the pool's liquidity (a crossing).
    after_a_crossing: u32,
    /// A call on a position wholly above, wholly below and straddling the price.
    above: u32,
    below: u32,
    straddling: u32,
}

/// Runs the zero-delta call on every opened position of `w`, in a twin world each for `increase 0` and `decrease 0`.
fn probe_zero_delta(w: &World, spacing: u16, opened: &[(usize, i32, i32)], emptied: &[(usize, i32, i32)], crossed: bool, rng: &mut Rng, got: &mut Reached) {
    let pre = w.view();
    let cur = pre.pool.as_ref().unwrap().cur;
    for &pos in opened {
        let (user, lo, hi) = pos;
        let (u, l, h) = (user.to_string(), lo.to_string(), hi.to_string());
        let bound = if rng.below(2) == 0 { "0" } else { U64_MAX };
        let (mut inc, mut dec) = (w.clone(), w.clone());
        let r_inc = inc.apply(&["increase", &u, &l, &h, "0", bound, bound, "auto"]);
        let r_dec = dec.apply(&["decrease", &u, &l, &h, "0", "0", "0", "auto"]);
        assert_eq!(r_inc, r_dec, "increase 0 and decrease 0 answer alike on {pos:?}");
        let (post, twin) = (inc.view(), dec.view());
        assert_eq!(post, twin, "increase 0 and decrease 0 end in the same full state on {pos:?}");
        got.probes += 1;
        match zero_delta_law(&pre, spacing, pos) {
            Some(expected) => {
                assert!(r_inc.is_ok(), "the law accepts {pos:?}, the program answered {r_inc:?}");
                assert_eq!(post, expected, "the law's state on {pos:?}");
                let (was, is) = (pre.positions[&pos], post.positions[&pos]);
                let tick_of = |v: &View, t: i32| {
                    let span = TICK_ARRAY_SIZE as i64 * spacing as i64;
                    v.arrays.get(&(((t as i64).div_euclid(span) * span) as i32)).and_then(|a| a.get(&t).copied()).unwrap_or_default()
                };
                let shares = [lo, hi].iter().any(|&t| tick_of(&pre, t).liquidity_gross > 0);
                if was == [0; 5] && !shares {
                    got.fresh_alone += 1;
                }
                if was[0] == 0 && shares {
                    got.empty_sharing_a_tick += 1;
                }
                if was[0] > 0 && (is[3] > was[3] || is[4] > was[4]) {
                    got.funded_credited += 1;
                }
                if was[0] == 0 && is[1..3] != was[1..3] {
                    got.empty_last_moved += 1;
                    if emptied.contains(&pos) {
                        got.emptied_stale_last_moved += 1;
                    }
                }
                got.seeded += (post.arrays != pre.arrays) as u32;
                got.after_a_crossing += crossed as u32;
                if cur < lo {
                    got.above += 1;
                } else if cur >= hi {
                    got.below += 1;
                } else {
                    got.straddling += 1;
                }
            }
            None => {
                assert!(r_inc.is_err(), "the law refuses {pos:?}, the program answered {r_inc:?}");
                assert_eq!(post, pre, "a refused call changes nothing");
                got.refused += 1;
            }
        }
        // No token or vault balance changes, whatever the position.
        assert_eq!((post.vaults, &post.users), (pre.vaults, &pre.users), "no token moves on {pos:?}");
    }
}

/// One scenario: a pool of a random tier, positions on a small grid of ticks (so that they share ticks), and a random run of opens, funded
/// increases, partial and full decreases, collects and swaps both ways (crossings included), with the zero-delta probe run on every opened
/// position at random points and at the end.
fn zero_delta_scenario(seed: u64, got: &mut Reached) {
    let mut rng = Rng(seed);
    let (fee, spacing) = POOL_TIERS[rng.below(3) as usize];
    let sp = spacing as i32;
    let span = TICK_ARRAY_SIZE as i32 * sp;
    let mut w = World::new(fee, spacing, &[[BIG, BIG]; 4]);
    w.apply(&["init_pool", &price_of((rng.below(41) as i32 - 20) * sp)]).unwrap();
    for k in -2..=1 {
        w.apply(&["init_array", &(k * span).to_string()]).unwrap();
    }
    let grid: Vec<i32> = [-60, -30, -10, -5, 0, 5, 10, 30, 60].iter().map(|k| k * sp).collect();
    let (mut opened, mut emptied): (Vec<(usize, i32, i32)>, Vec<(usize, i32, i32)>) = (Vec::new(), Vec::new());
    let mut crossed = false;
    for _ in 0..40 {
        match rng.below(20) {
            0..=3 => {
                let (a, b) = (rng.below(9) as usize, rng.below(9) as usize);
                if a != b {
                    let pos = (rng.below(4) as usize, grid[a.min(b)], grid[a.max(b)]);
                    if !opened.contains(&pos) {
                        w.apply(&["open", &pos.0.to_string(), &pos.1.to_string(), &pos.2.to_string()]).unwrap();
                        opened.push(pos);
                    }
                }
            }
            4..=8 if !opened.is_empty() => {
                let (u, l, h) = opened[rng.below(opened.len() as u64) as usize];
                let liquidity = 1_000_000u64 * 10u64.pow(rng.below(7) as u32 + 3);
                let _ = w.apply(&["increase", &u.to_string(), &l.to_string(), &h.to_string(), &liquidity.to_string(), U64_MAX, U64_MAX, "auto"]);
            }
            9..=11 if !opened.is_empty() => {
                let pos = opened[rng.below(opened.len() as u64) as usize];
                let held = w.view().positions[&pos][0];
                let part = if rng.below(2) == 0 { held } else { held / 3 };
                let (u, l, h) = (pos.0.to_string(), pos.1.to_string(), pos.2.to_string());
                if w.apply(&["decrease", &u, &l, &h, &part.to_string(), "0", "0", "auto"]).is_ok() && part == held && held > 0 && !emptied.contains(&pos) {
                    emptied.push(pos);
                }
            }
            12 if !opened.is_empty() => {
                let (u, l, h) = opened[rng.below(opened.len() as u64) as usize];
                let _ = w.apply(&["collect", &u.to_string(), &l.to_string(), &h.to_string()]);
            }
            13..=17 => {
                let zero_for_one = rng.below(2) == 0;
                let cur = w.view().pool.unwrap().cur;
                let first = (cur as i64).div_euclid(span as i64) as i32;
                let starts: Vec<String> = (0..3).map(|i| first + if zero_for_one { -i } else { i }).filter(|k| (-2..=1).contains(k)).map(|k| (k * span).to_string()).collect();
                let amount = 10u64.pow(rng.below(5) as u32 + 5) * (1 + rng.below(9));
                let liquidity = w.view().pool.unwrap().liq;
                let user = rng.below(4).to_string();
                if starts.is_empty() {
                    continue; // the price ran out of the arrays the scenario made
                }
                if w.apply(&["swap", &user, if zero_for_one { "1" } else { "0" }, &amount.to_string(), "0", "0", &starts.join(";")]).is_ok() {
                    crossed |= w.view().pool.unwrap().liq != liquidity;
                }
            }
            _ => {}
        }
        if rng.below(5) == 0 {
            probe_zero_delta(&w, spacing, &opened, &emptied, crossed, &mut rng, got);
        }
    }
    probe_zero_delta(&w, spacing, &opened, &emptied, crossed, &mut rng, got);
}

/// The general law of a zero liquidity delta, over many positions in many states. `IncreaseLiquidity` with a delta of 0 is, on every position,
/// the fee checkpoint of `DecreaseLiquidity` 0: `owed += liquidity * (inside - last) >> 64`, `last := inside`, after each empty boundary tick at
/// or below the price is seeded with the pool's growths; no token moves. Each scenario is a random run on a pool of a random tier (positions on
/// shared ticks, funded with fees accrued, emptied but open with a stale last-seen growth, before and after swaps and crossings), and at random
/// points every opened position gets the call in two twin worlds, `increase 0` in one and `decrease 0` in the other. They must answer alike and
/// end in identical full states (pool, every tick, every position, both vaults, every balance), and that state must equal the one the law gives,
/// worked out here from the rule by `zero_delta_law` and not by the program's functions. A refusal changes nothing.
#[test]
fn a_zero_liquidity_increase_is_the_fee_checkpoint_of_a_zero_decrease_on_every_position() {
    let mut got = Reached::default();
    for seed in 0..120 {
        zero_delta_scenario(seed, &mut got);
    }
    // A refusal: an array the position needs was never initialized (`open` takes no array). Nothing changes, in either twin.
    let mut w = pool_with_fees();
    w.apply(&["open", "1", "-640", "6400"]).unwrap();
    probe_zero_delta(&w, 64, &[(1, -640, 6400)], &[], false, &mut Rng(7), &mut got);
    assert!(got.refused > 0, "a position whose array is missing is refused");
    eprintln!("{got:?}");
    // The scenarios must reach each kind of state, or the law was only checked on easy ones.
    assert!(got.fresh_alone > 0, "{got:?}");
    assert!(got.empty_sharing_a_tick > 0, "{got:?}");
    assert!(got.funded_credited > 0, "{got:?}");
    assert!(got.emptied_stale_last_moved > 0, "{got:?}");
    assert!(got.empty_last_moved > 0, "{got:?}");
    assert!(got.seeded > 0, "{got:?}");
    assert!(got.after_a_crossing > 0, "{got:?}");
    assert!(got.above > 0 && got.below > 0 && got.straddling > 0, "{got:?}");
}
