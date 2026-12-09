use super::*;
use crate::state::{pack_tick_array_header, Tick, BITMAP_LEN, TICK_ARRAY_LEN};
use solana_program::pubkey::Pubkey;

const SPACING: u16 = 64;
const SPAN: i32 = TICK_ARRAY_SIZE as i32 * SPACING as i32; // 5632

fn pool_at(tick: i32, liquidity: u128) -> Pool {
    Pool {
        is_initialized: true,
        bump: 255,
        mint_0: Pubkey::new_unique(),
        mint_1: Pubkey::new_unique(),
        vault_0: Pubkey::new_unique(),
        vault_1: Pubkey::new_unique(),
        fee_pips: 3000,
        tick_spacing: SPACING,
        current_tick: tick,
        sqrt_price: get_sqrt_price_at_tick(tick).unwrap(),
        liquidity,
        position_liquidity: liquidity,
        fee_growth_global_0: 0,
        fee_growth_global_1: 0,
        tick_array_bitmap: [0; BITMAP_LEN],
    }
}

/// `swap` over arrays whose ticks were written by hand: the bitmap `modify_position` would have kept is
/// set from what each provided array holds.
fn swap_marked(
    pool: &Pool,
    arrays: &mut [ArrayRefMut],
    zero_for_one: bool,
    amount_in: u64,
    limit: u128,
) -> Result<SwapOutcome, ClmmError> {
    let mut marked = pool.clone();
    for a in arrays.iter() {
        if array_has_initialized_tick(a.data) {
            marked.set_array_initialized(a.start, true).unwrap();
        }
    }
    swap(&marked, arrays, zero_for_one, amount_in, limit)
}

fn empty_array(start: i32) -> Vec<u8> {
    let mut data = vec![0u8; TICK_ARRAY_LEN];
    pack_tick_array_header(&mut data, 255, &Pubkey::new_unique(), start);
    data
}

fn with_tick(start: i32, tick: i32, t: &Tick) -> Vec<u8> {
    let mut data = empty_array(start);
    set_tick(&mut data, start, SPACING, tick, t).unwrap();
    data
}

// ── amounts_for_liquidity ───────────────────────────────────────────────

#[test]
fn amounts_below_range_all_token0() {
    let (a0, a1) =
        amounts_for_liquidity(get_sqrt_price_at_tick(-1000).unwrap(), -1000, 0, 1280, 1 << 40, true)
            .unwrap();
    assert!(a0 > 0);
    assert_eq!(a1, 0);
}

#[test]
fn amounts_above_range_all_token1() {
    let (a0, a1) =
        amounts_for_liquidity(get_sqrt_price_at_tick(2000).unwrap(), 2000, 0, 1280, 1 << 40, true)
            .unwrap();
    assert_eq!(a0, 0);
    assert!(a1 > 0);
}

#[test]
fn amounts_in_range_both_and_split_at_price() {
    let sqrt = get_sqrt_price_at_tick(640).unwrap();
    let l = 1u128 << 40;
    let (a0, a1) = amounts_for_liquidity(sqrt, 640, 0, 1280, l, true).unwrap();
    assert!(a0 > 0 && a1 > 0);
    // token0 spans [price, upper], token1 spans [lower, price].
    let want0 =
        get_amount_0_delta(sqrt, get_sqrt_price_at_tick(1280).unwrap(), l, true).unwrap();
    let want1 =
        get_amount_1_delta(get_sqrt_price_at_tick(0).unwrap(), sqrt, l, true).unwrap();
    assert_eq!((a0, a1), (want0, want1));
}

#[test]
fn amounts_round_up_geq_round_down() {
    let sqrt = get_sqrt_price_at_tick(37).unwrap(); // in range, off-grid price
    let (up0, up1) = amounts_for_liquidity(sqrt, 37, -1280, 1280, 999_999_999, true).unwrap();
    let (dn0, dn1) = amounts_for_liquidity(sqrt, 37, -1280, 1280, 999_999_999, false).unwrap();
    assert!(up0 >= dn0 && up1 >= dn1);
    assert!(up0 - dn0 <= 1 && up1 - dn1 <= 1);
}

// At the exact lower boundary the position is IN range (tick convention:
// lower <= current < upper), so both sides can be non-zero-token1 is zero
// exactly at the boundary price.
#[test]
fn amounts_at_lower_boundary_in_range() {
    let sqrt = get_sqrt_price_at_tick(0).unwrap();
    let (a0, a1) = amounts_for_liquidity(sqrt, 0, 0, 1280, 1 << 40, true).unwrap();
    assert!(a0 > 0);
    assert_eq!(a1, 0, "no token1 span at the exact lower bound");
}

// ── modify_position ─────────────────────────────────────────────────────

/// Two-array window for a [-128, 128] position (bounds straddle array 0).
fn straddle_window() -> (Vec<u8>, Vec<u8>, i32, i32) {
    let lstart = tick_array_start_index(-128, SPACING); // -5632
    let ustart = tick_array_start_index(128, SPACING); // 0
    (empty_array(lstart), empty_array(ustart), lstart, ustart)
}

#[test]
fn increase_updates_ticks_position_and_pool_liquidity() {
    let mut pool = pool_at(0, 0);
    let mut pos = Position {
        is_initialized: true,
        bump: 1,
        pool: Pubkey::new_unique(),
        owner: Pubkey::new_unique(),
        tick_lower: -128,
        tick_upper: 128,
        ..Position::default()
    };
    let (mut lower, mut upper, lstart, ustart) = straddle_window();
    let mut arrays = [
        ArrayRefMut { start: lstart, data: &mut lower },
        ArrayRefMut { start: ustart, data: &mut upper },
    ];
    let (a0, a1) = modify_position(&mut pool, &mut pos, &mut arrays, 1 << 30).unwrap();
    assert!(a0 > 0 && a1 > 0, "in-range add needs both tokens");
    assert_eq!(pool.liquidity, 1 << 30, "in-range add activates liquidity");
    assert_eq!(pos.liquidity, 1 << 30);
    let lt = get_tick(&lower, lstart, SPACING, -128).unwrap();
    let ut = get_tick(&upper, ustart, SPACING, 128).unwrap();
    assert_eq!(lt.liquidity_net, 1 << 30);
    assert_eq!(ut.liquidity_net, -(1 << 30));
    assert_eq!(lt.liquidity_gross, 1 << 30);
}

#[test]
fn out_of_range_add_does_not_activate_pool_liquidity() {
    let mut pool = pool_at(-2000, 77);
    let mut pos = Position {
        is_initialized: true,
        tick_lower: 0,
        tick_upper: 128,
        ..Position::default()
    };
    // both bounds live in the array starting at 0 — single-entry window.
    let mut arr = empty_array(0);
    let mut arrays = [ArrayRefMut { start: 0, data: &mut arr }];
    let (a0, a1) = modify_position(&mut pool, &mut pos, &mut arrays, 500).unwrap();
    assert!(a0 > 0 && a1 == 0, "below-range add is all token0");
    assert_eq!(pool.liquidity, 77, "pool liquidity untouched");
    // both bounds recorded in the one shared array.
    assert_eq!(get_tick(&arr, 0, SPACING, 0).unwrap().liquidity_net, 500);
    assert_eq!(get_tick(&arr, 0, SPACING, 128).unwrap().liquidity_net, -500);
}

#[test]
fn decrease_returns_amounts_and_deactivates() {
    let mut pool = pool_at(0, 0);
    let mut pos = Position {
        is_initialized: true,
        tick_lower: -128,
        tick_upper: 128,
        ..Position::default()
    };
    let (mut lower, mut upper, lstart, ustart) = straddle_window();
    let l = 1u128 << 30;
    let mut arrays = [
        ArrayRefMut { start: lstart, data: &mut lower },
        ArrayRefMut { start: ustart, data: &mut upper },
    ];
    let (in0, in1) = modify_position(&mut pool, &mut pos, &mut arrays, l as i128).unwrap();
    let (out0, out1) = modify_position(&mut pool, &mut pos, &mut arrays, -(l as i128)).unwrap();
    assert_eq!(pool.liquidity, 0);
    assert_eq!(pos.liquidity, 0);
    assert!(out0 <= in0 && out1 <= in1, "pool-favor: out <= in");
    // both boundary ticks flip back to empty.
    assert!(!get_tick(&lower, lstart, SPACING, -128).unwrap().is_initialized());
    assert!(!get_tick(&upper, ustart, SPACING, 128).unwrap().is_initialized());
}

#[test]
fn fees_accrue_to_position_on_modify() {
    let mut pool = pool_at(0, 0);
    let mut pos = Position {
        is_initialized: true,
        tick_lower: -128,
        tick_upper: 128,
        ..Position::default()
    };
    let (mut lower, mut upper, lstart, ustart) = straddle_window();
    let mut arrays = [
        ArrayRefMut { start: lstart, data: &mut lower },
        ArrayRefMut { start: ustart, data: &mut upper },
    ];
    modify_position(&mut pool, &mut pos, &mut arrays, 100).unwrap();
    // fees accrue globally while in range: 2.0 per unit liquidity.
    pool.fee_growth_global_0 = 2 << 64;
    modify_position(&mut pool, &mut pos, &mut arrays, 1).unwrap();
    assert_eq!(pos.tokens_owed_0, 200, "100 liquidity x 2.0 growth");
}

#[test]
fn modify_rejects_removing_more_than_position() {
    let mut pool = pool_at(0, 0);
    let mut pos = Position {
        is_initialized: true,
        tick_lower: -128,
        tick_upper: 128,
        ..Position::default()
    };
    let (mut lower, mut upper, lstart, ustart) = straddle_window();
    let mut arrays = [
        ArrayRefMut { start: lstart, data: &mut lower },
        ArrayRefMut { start: ustart, data: &mut upper },
    ];
    modify_position(&mut pool, &mut pos, &mut arrays, 100).unwrap();
    assert!(modify_position(&mut pool, &mut pos, &mut arrays, -101).is_err());
}

/// Fee over-credit: opening an in-range position in a pool
/// that already carries accrued fees, then immediately removing it in full,
/// must credit ZERO fees — the position earned nothing over zero duration.
/// A premature `fee_growth_outside` clear (inside Tick::update, before the
/// fee snapshot) would instead mint ≈ L·fee_growth_global/2^64 from nothing,
/// drainable via Collect. The clear must happen AFTER the snapshot (UV3).
#[test]
fn no_fee_overcredit_on_open_then_immediate_full_decrease() {
    let mut pool = pool_at(0, 0);
    // Any live pool carries accrued global fee growth.
    pool.fee_growth_global_0 = 5u128 << 64;
    pool.fee_growth_global_1 = 3u128 << 64;
    let mut pos = Position {
        is_initialized: true,
        tick_lower: -128,
        tick_upper: 128,
        ..Position::default()
    };
    let (mut lower, mut upper, lstart, ustart) = straddle_window();
    let mut arrays = [
        ArrayRefMut { start: lstart, data: &mut lower },
        ArrayRefMut { start: ustart, data: &mut upper },
    ];
    let l = 1_000_000_000i128;
    modify_position(&mut pool, &mut pos, &mut arrays, l).unwrap(); // open in-range
    modify_position(&mut pool, &mut pos, &mut arrays, -l).unwrap(); // immediate full remove
    assert_eq!(pos.tokens_owed_0, 0, "zero-duration position must earn nothing (token0)");
    assert_eq!(pos.tokens_owed_1, 0, "zero-duration position must earn nothing (token1)");
}

/// A dead tick (flipped empty on a removal) must still be cleared so a later
/// re-initialization above the current tick starts from zero — but that
/// clear happens in modify_position AFTER the fee snapshot, so a subsequent
/// re-open reads clean outside values.
#[test]
fn dead_boundary_tick_is_cleared_after_removal() {
    let mut pool = pool_at(0, 0);
    pool.fee_growth_global_0 = 9u128 << 64;
    let mut pos = Position { is_initialized: true, tick_lower: -128, tick_upper: 128, ..Position::default() };
    let (mut lower, mut upper, lstart, ustart) = straddle_window();
    let mut arrays = [
        ArrayRefMut { start: lstart, data: &mut lower },
        ArrayRefMut { start: ustart, data: &mut upper },
    ];
    modify_position(&mut pool, &mut pos, &mut arrays, 1_000_000_000).unwrap();
    modify_position(&mut pool, &mut pos, &mut arrays, -1_000_000_000).unwrap();
    // lower (-128) was seeded with global at open; after full removal it is
    // dead and must be cleared (else a re-init above current inherits it).
    let lt = get_tick(&lower, lstart, SPACING, -128).unwrap();
    assert!(!lt.is_initialized());
    assert_eq!(lt.fee_growth_outside_0, 0, "dead tick outside cleared");
}

#[test]
fn modify_errors_when_window_misses_a_bound() {
    let mut pool = pool_at(0, 0);
    let mut pos = Position {
        is_initialized: true,
        tick_lower: -128,
        tick_upper: 128,
        ..Position::default()
    };
    // only the upper bound's array supplied.
    let mut arr = empty_array(0);
    let mut arrays = [ArrayRefMut { start: 0, data: &mut arr }];
    assert_eq!(
        modify_position(&mut pool, &mut pos, &mut arrays, 100).unwrap_err(),
        ClmmError::InvalidTickArraySequence
    );
}

// ── swap ────────────────────────────────────────────────────────────────

/// One array around tick 0, ample liquidity, small swap: no crossings.
#[test]
fn swap_within_tick_consumes_exactly_and_grows_fees() {
    // mid-array so a small move stays inside the single array's window.
    let pool = pool_at(100, 1u128 << 50);
    let mut a0 = empty_array(0);
    let mut arrays = [ArrayRefMut { start: 0, data: &mut a0 }];
    let amount = 1_000_000u64;
    let out = swap_marked(&pool, &mut arrays, true, amount, MIN_SQRT_PRICE).unwrap();
    assert_eq!(out.amount_in + out.fee, amount, "exact-in consumes all input");
    assert!(out.amount_out > 0);
    assert!(out.sqrt_price < pool.sqrt_price, "zero_for_one moves price down");
    assert!(out.liquidity == pool.liquidity, "no crossing");
    let expected_growth = fee_growth_delta(out.fee as u128, pool.liquidity).unwrap();
    assert_eq!(out.fee_growth_global_in, expected_growth);
}

#[test]
fn swap_one_for_zero_moves_price_up() {
    let pool = pool_at(100, 1u128 << 50);
    let mut a0 = empty_array(0);
    let mut arrays = [ArrayRefMut { start: 0, data: &mut a0 }];
    let out = swap_marked(&pool, &mut arrays, false, 1_000_000, MAX_SQRT_PRICE).unwrap();
    assert!(out.sqrt_price > pool.sqrt_price);
    assert!(out.amount_out > 0);
}

/// A rising swap must never move past an array that holds an initialized
/// tick without reading it, or pool liquidity desyncs from the tick. The bitmap says the array at SPAN
/// holds one, so the walk demands it even when the swap stops short of the tick because its input runs out.
#[test]
fn swap_one_for_zero_demands_the_next_set_array_even_when_the_swap_stops_short() {
    let t = Tick { liquidity_gross: 5, liquidity_net: 5, ..Tick::default() };
    let pool = pool_at(0, 1u128 << 45);
    let mut a0 = empty_array(0);
    let mut a1 = with_tick(SPAN, SPAN + 640, &t);
    let limit = MAX_SQRT_PRICE;
    swap_marked(&pool, &mut [ArrayRefMut { start: 0, data: &mut a0 }], false, 1_000, limit)
        .expect("no bit set: array 0 holds no tick, so no array is needed");
    let mut marked = pool.clone();
    marked.set_array_initialized(SPAN, true).unwrap();
    let err = swap(&marked, &mut [ArrayRefMut { start: 0, data: &mut a0 }], false, 1_000, limit).unwrap_err();
    assert_eq!(err, ClmmError::InvalidTickArraySequence, "the set bit demands array SPAN");
    let mut both = [
        ArrayRefMut { start: SPAN, data: &mut a1 },
        ArrayRefMut { start: 0, data: &mut a0 },
    ];
    swap(&marked, &mut both, false, 1_000, limit).unwrap();
}

/// The companion happy path: WITH the ceiling's array provided, the same
/// rising swap crosses an initialized tick sitting exactly at that boundary
/// and updates liquidity — proving the fix routes the caller correctly.
#[test]
fn swap_one_for_zero_crosses_tick_at_window_boundary_when_array_present() {
    let extra = 400_000u128;
    let base = 1u128 << 30;
    // A position LOWER bound exactly at SPAN (net = +extra): crossing it
    // going up adds liquidity. Liquidity is small enough that the input
    // pushes the price past tick SPAN (≈ +32.5% price).
    let t = Tick { liquidity_gross: extra, liquidity_net: extra as i128, ..Tick::default() };
    let pool = pool_at(0, base);
    let mut a0 = empty_array(0);
    let mut a1 = with_tick(SPAN, SPAN, &t);
    let mut arrays = [
        ArrayRefMut { start: 0, data: &mut a0 },
        ArrayRefMut { start: SPAN, data: &mut a1 },
    ];
    // Sized to cross tick SPAN but REST below the next ceiling (2·SPAN),
    // so it's a clean crossing, not a window-exhaustion error.
    let out = swap_marked(&pool, &mut arrays, false, 500_000_000, MAX_SQRT_PRICE).unwrap();
    assert!(out.current_tick >= SPAN, "price crossed up past the boundary tick");
    assert_eq!(out.liquidity, base + extra, "crossing up the lower bound adds its net");
}

/// Band-edge liveness: at the very top of the band the window
/// ceiling `last.start + span` exceeds MAX_TICK. No tick can live past
/// MAX_TICK, so a rising swap reaching the max must NOT spuriously error
/// (a window past MAX_TICK must not return PastWindow → InvalidTickArraySequence).
#[test]
fn swap_one_for_zero_rests_at_band_top_without_error() {
    // Array containing MAX_TICK: start = floor(MAX_TICK/SPAN)*SPAN.
    let start = (MAX_TICK / SPAN) * SPAN; // 439296; start + SPAN > MAX_TICK
    let pool = pool_at(start + 64, 1u128 << 40);
    let mut a0 = empty_array(start);
    let mut arrays = [ArrayRefMut { start, data: &mut a0 }];
    // Rising swap with no explicit limit (band edge) — must succeed, not err.
    let out = swap_marked(&pool, &mut arrays, false, 1_000_000, MAX_SQRT_PRICE).unwrap();
    assert!(out.sqrt_price > pool.sqrt_price, "price rose toward the band top");
    assert!(out.current_tick <= MAX_TICK, "tick stays representable");
}

/// Crossing left through a position's LOWER tick drops its liquidity.
#[test]
fn swap_crossing_removes_liquidity_and_flips_outside() {
    let extra = 500_000u128;
    let base = 1u128 << 40;
    // tick -128 is the lower bound of an in-range position: net = +extra.
    let t = Tick {
        liquidity_gross: extra,
        liquidity_net: extra as i128,
        fee_growth_outside_0: 7,
        fee_growth_outside_1: 11,
    };
    let mut pool = pool_at(0, base + extra);
    pool.fee_growth_global_1 = 1000;
    let mut a0 = empty_array(0);
    let mut a1 = with_tick(-SPAN, -128, &t);
    let mut arrays = [
        ArrayRefMut { start: 0, data: &mut a0 },
        ArrayRefMut { start: -SPAN, data: &mut a1 },
    ];
    // enough input to push well past tick -128 (Δsqrt ≈ in·2^64/L).
    let out = swap_marked(&pool, &mut arrays, true, 200_000_000_000, MIN_SQRT_PRICE).unwrap();
    assert!(out.current_tick < -128, "price crossed the tick");
    assert_eq!(out.liquidity, base, "crossing left removes the position's net");
    let crossed = get_tick(arrays[1].data, -SPAN, SPACING, -128).unwrap();
    // outside flipped against the globals AS OF cross time: the input-side
    // global at the cross (recovered as outside_0 + old outside) must be
    // positive and no larger than the final global (fees keep accruing
    // after the cross); the output-side global never moves in this swap.
    let g0_at_cross = crossed.fee_growth_outside_0.wrapping_add(7);
    assert!(g0_at_cross > 0 && g0_at_cross <= out.fee_growth_global_in);
    assert_eq!(crossed.fee_growth_outside_1, 1000u128.wrapping_sub(11));
}

/// Boundary case, settled analytically (see the CU rig's
/// `initialized_ticks_between`, and `next_target`/`compute_swap_step`
/// above): a tick sitting EXACTLY at the opening price is selected as
/// the first target and IS crossed — `sqrt_price == target_sqrt` from the
/// first iteration, `cross()` runs, and liquidity changes by its net.
#[test]
fn swap_crosses_tick_exactly_at_opening_price() {
    // tick 0 initialized: gross=1e9, net=+5e8 (crossing DOWN subtracts net).
    let t = Tick {
        liquidity_gross: 1_000_000_000,
        liquidity_net: 500_000_000,
        ..Tick::default()
    };
    let mut a0 = with_tick(0, 0, &t);
    let mut a1 = empty_array(-SPAN);
    let base = 2_000_000_000u128;
    let pool = pool_at(0, base); // sqrt_price EXACTLY price(tick 0)
    let mut arrays = [
        ArrayRefMut { start: 0, data: &mut a0 },
        ArrayRefMut { start: -SPAN, data: &mut a1 },
    ];
    let out = swap_marked(&pool, &mut arrays, true, 1_000_000, get_sqrt_price_at_tick(-SPAN).unwrap())
        .unwrap();
    assert!(out.current_tick < 0, "price moved below tick 0");
    assert_eq!(out.liquidity, base - 500_000_000, "tick 0 WAS crossed: net subtracted on the way down");
}

/// Companion to the exact-open case: price starts strictly INSIDE the
/// interval above tick 0 (current_tick = 0, sqrt_price = price(tick 32)),
/// not spacing-aligned. A down-swap that reaches tick 0 must still cross
/// it, exactly once.
#[test]
fn swap_crosses_opening_index_tick_from_inside_interval() {
    let t = Tick {
        liquidity_gross: 1_000_000_000,
        liquidity_net: 500_000_000,
        ..Tick::default()
    };
    let mut a0 = with_tick(0, 0, &t);
    let mut a1 = empty_array(-SPAN);
    let base = 2_000_000_000u128;
    let mut pool = pool_at(0, base);
    pool.sqrt_price = get_sqrt_price_at_tick(32).unwrap(); // inside (0, 64)
    let mut arrays = [
        ArrayRefMut { start: 0, data: &mut a0 },
        ArrayRefMut { start: -SPAN, data: &mut a1 },
    ];
    let out = swap_marked(&pool, &mut arrays, true, 10_000_000, get_sqrt_price_at_tick(-SPAN).unwrap())
        .unwrap();
    assert!(out.current_tick < 0, "price moved below tick 0");
    assert_eq!(out.liquidity, base - 500_000_000, "tick 0 crossed once");
}

/// A tiny down-swap that RESTS above tick 0's price must NOT cross it:
/// liquidity unchanged, end tick stays at or above 0.
#[test]
fn swap_tiny_rests_without_crossing_opening_tick() {
    let t = Tick {
        liquidity_gross: 1_000_000_000,
        liquidity_net: 500_000_000,
        ..Tick::default()
    };
    let mut a0 = with_tick(0, 0, &t);
    let mut a1 = empty_array(-SPAN);
    let base = 2_000_000_000_000u128; // deep so a 10-unit input barely moves price
    let mut pool = pool_at(0, base);
    pool.sqrt_price = get_sqrt_price_at_tick(32).unwrap();
    let mut arrays = [
        ArrayRefMut { start: 0, data: &mut a0 },
        ArrayRefMut { start: -SPAN, data: &mut a1 },
    ];
    let out = swap_marked(&pool, &mut arrays, true, 10, get_sqrt_price_at_tick(-SPAN).unwrap()).unwrap();
    assert_eq!(out.liquidity, base, "no crossing");
    assert!(out.current_tick >= 0, "still at/above tick 0");
}

/// DECISIVE: observes `cross()`'s side effect on the tick itself, so the
/// proof doesn't route through a liquidity-delta that some other engine
/// bug could also produce. Pool opens with sqrt_price EXACTLY at tick 0's
/// price, tick 0 initialized with net = 0 (so liquidity is identical
/// whether or not it's crossed — that variable is neutralized), and
/// nonzero global fee growth. Only `Tick::cross` (`state.rs:343-347`)
/// touches `fee_growth_outside`, flipping it to
/// `global.wrapping_sub(outside)` = `global - 0` = `global` here. If the
/// engine "stepped past" the opening-price tick without crossing it,
/// `fee_growth_outside_0` would stay 0.
#[test]
fn swap_cross_flips_fee_growth_outside_at_opening_price_tick() {
    let t = Tick {
        liquidity_gross: 1, // initialized, but net = 0: zero liquidity impact
        liquidity_net: 0,
        ..Tick::default()
    };
    let mut a0 = with_tick(0, 0, &t);
    let mut a1 = empty_array(-SPAN);
    let base = 2_000_000_000u128;
    let mut pool = pool_at(0, base); // sqrt_price EXACTLY price(tick 0)
    pool.fee_growth_global_0 = 7u128 << 64;
    let mut arrays = [
        ArrayRefMut { start: 0, data: &mut a0 },
        ArrayRefMut { start: -SPAN, data: &mut a1 },
    ];
    let out = swap_marked(&pool, &mut arrays, true, 1_000_000, get_sqrt_price_at_tick(-SPAN).unwrap())
        .unwrap();
    let t0 = get_tick(&arrays[0].data, 0, SPACING, 0).unwrap();
    assert!(out.current_tick < 0);
    assert_eq!(
        t0.fee_growth_outside_0,
        7u128 << 64,
        "cross() ran on the tick at the opening price: outside flipped to global"
    );
}

/// A zero-liquidity gap is jumped without consuming input or output.
#[test]
fn swap_jumps_zero_liquidity_gap() {
    // No liquidity at current price; a position [(-∞ side)…] activates at
    // tick -256 when moving left: that's its UPPER bound, net = -800000.
    let t = Tick {
        liquidity_gross: 800_000,
        liquidity_net: -800_000,
        fee_growth_outside_0: 0,
        fee_growth_outside_1: 0,
    };
    let pool = pool_at(0, 0);
    let mut a0 = empty_array(0);
    let mut a1 = with_tick(-SPAN, -256, &t);
    let mut arrays = [
        ArrayRefMut { start: 0, data: &mut a0 },
        ArrayRefMut { start: -SPAN, data: &mut a1 },
    ];
    let out = swap_marked(&pool, &mut arrays, true, 10_000, MIN_SQRT_PRICE).unwrap();
    assert_eq!(out.liquidity, 800_000, "liquidity activates after the gap");
    assert!(out.amount_out > 0, "swap fills against the activated range");
    assert!(out.current_tick < -256);
    assert_eq!(out.amount_in + out.fee, 10_000);
}

#[test]
fn swap_partial_fill_stops_at_price_limit() {
    let pool = pool_at(100, 1u128 << 45);
    let limit = get_sqrt_price_at_tick(80).unwrap();
    let mut a0 = empty_array(0);
    let mut arrays = [ArrayRefMut { start: 0, data: &mut a0 }];
    let out = swap_marked(&pool, &mut arrays, true, u64::MAX / 2, limit).unwrap();
    assert_eq!(out.sqrt_price, limit, "stops exactly at the limit");
    assert!(
        (out.amount_in as u128) + (out.fee as u128) < (u64::MAX / 2) as u128,
        "partial fill"
    );
}

#[test]
fn swap_validates_limit_side() {
    let pool = pool_at(0, 1 << 20);
    let mut a = empty_array(0);
    // zero_for_one with a limit ABOVE the current price is invalid.
    let err = swap_marked(
        &pool,
        &mut [ArrayRefMut { start: 0, data: &mut a }],
        true,
        1000,
        MAX_SQRT_PRICE,
    )
    .unwrap_err();
    assert_eq!(err, ClmmError::SqrtPriceOutOfBounds);
    let mut a = empty_array(0);
    let err = swap_marked(
        &pool,
        &mut [ArrayRefMut { start: 0, data: &mut a }],
        true,
        1000,
        MIN_SQRT_PRICE - 1,
    )
    .unwrap_err();
    assert_eq!(err, ClmmError::SqrtPriceOutOfBounds);
}

#[test]
fn swap_rejects_zero_amount() {
    let pool = pool_at(0, 1 << 20);
    let mut a = empty_array(0);
    assert!(swap_marked(
        &pool,
        &mut [ArrayRefMut { start: 0, data: &mut a }],
        true,
        0,
        MIN_SQRT_PRICE
    )
    .is_err());
}

use proptest::prelude::*;

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]
    /// Fuzz the swap loop over an empty two-array window: the engine must
    /// never consume more than the given input, must move the price only
    /// in the swap direction, and must never invent liquidity. Window
    /// exhaustion is a safe rejection, never a mis-fill.
    #[test]
    fn prop_swap_never_over_consumes_or_reverses(
        l in 1u128..(1u128 << 64),
        amt in 1u64..(u64::MAX / 4),
        t0 in -300_000i32..300_000,
        zfo in proptest::bool::ANY,
    ) {
        let pool = pool_at(t0, l);
        let s0 = tick_array_start_index(t0, SPACING);
        let s1 = if zfo { s0 - SPAN } else { s0 + SPAN };
        let mut a = empty_array(s0);
        let mut b = empty_array(s1);
        let mut arrays = [
            ArrayRefMut { start: s0, data: &mut a },
            ArrayRefMut { start: s1, data: &mut b },
        ];
        let limit = if zfo { MIN_SQRT_PRICE } else { MAX_SQRT_PRICE };
        match swap_marked(&pool, &mut arrays, zfo, amt, limit) {
            Ok(o) => {
                prop_assert!((o.amount_in as u128) + (o.fee as u128) <= amt as u128);
                if zfo {
                    prop_assert!(o.sqrt_price <= pool.sqrt_price);
                } else {
                    prop_assert!(o.sqrt_price >= pool.sqrt_price);
                }
                prop_assert_eq!(o.liquidity, l, "no initialized tick to cross");
            }
            // Safe rejections: ran past the two-array window, or the
            // computed amounts exceed u64 (impossible with real vaults —
            // same skip convention as the audited curve props).
            Err(ClmmError::InvalidTickArraySequence) | Err(ClmmError::MathOverflow) => {}
            Err(e) => prop_assert!(false, "unexpected error {:?}", e),
        }
    }
}

/// Round-trip: swap left crossing a tick, then swap right back across it.
/// The pool must end with its original liquidity and a price at-or-below
/// the start (pool-favor rounding), never above.
#[test]
fn swap_round_trip_conserves_liquidity_and_pool_favor() {
    let extra = 1u128 << 38;
    let base = 1u128 << 40;
    let t = Tick {
        liquidity_gross: extra,
        liquidity_net: extra as i128,
        ..Tick::default()
    };
    let mut pool = pool_at(0, base + extra);
    pool.set_array_initialized(-SPAN, true).unwrap();
    // left leg
    let mut a0 = empty_array(0);
    let mut a1 = with_tick(-SPAN, -128, &t);
    let mut arrays = [
        ArrayRefMut { start: 0, data: &mut a0 },
        ArrayRefMut { start: -SPAN, data: &mut a1 },
    ];
    let left = swap(&pool, &mut arrays, true, 200_000_000_000, MIN_SQRT_PRICE).unwrap();
    assert!(left.current_tick < -128);
    pool.sqrt_price = left.sqrt_price;
    pool.current_tick = left.current_tick;
    pool.liquidity = left.liquidity;
    pool.fee_growth_global_0 = left.fee_growth_global_in;
    // right leg: swap the output back; the arrays go in any order
    let mut arrays = [
        ArrayRefMut { start: -SPAN, data: &mut a1 },
        ArrayRefMut { start: 0, data: &mut a0 },
    ];
    let right = swap(&pool, &mut arrays, false, left.amount_out, MAX_SQRT_PRICE).unwrap();
    assert_eq!(right.liquidity, base + extra, "net restored after re-cross");
    assert!(right.sqrt_price <= get_sqrt_price_at_tick(0).unwrap(), "pool never loses to a round trip");
}

/// Seeds 24 initialized ticks (net = +1000 each, so the swap direction's
/// sign-adjusted liquidity delta is observable per crossing) spread
/// across 3 populated tick arrays behind an empty current-tick array,
/// then drives a swap with far more input than 16 crossings need.
/// Uncapped, this fully fills (all 24 boundaries are reachable within
/// the window). Capped, it must stop after exactly
/// [`MAX_CROSSINGS_PER_SWAP`] crossings with input left over.
/// The 24 seeded boundary ticks in walk order (nearest-to-farthest from
/// tick 0): contiguous, one spacing (64) apart, ticks -5184..-6656. The
/// first 8 sit in array1 (down to its exact floor -5632); the remaining
/// 16 continue seamlessly into array2 — so the swap must cross an array
/// boundary partway through, with no artificial gap in the price walk.
fn tick_boundaries() -> [i32; 24] {
    std::array::from_fn(|i| -64 * (81 + i as i32))
}

/// Liquidity net seeded on every boundary tick in [`build_24_tick_window`].
/// Nonzero (rather than the net=0 used elsewhere) so a completed cross is
/// distinguishable from a counter that merely advanced past the tick.
const BOUNDARY_NET: i128 = 1000;

fn build_24_tick_window() -> (Pool, Vec<u8>, Vec<u8>, Vec<u8>, Vec<u8>) {
    let pool = pool_at(0, 1u128 << 40);
    let net = || Tick { liquidity_gross: BOUNDARY_NET as u128, liquidity_net: BOUNDARY_NET, ..Tick::default() };
    let a0 = empty_array(0);
    let mut a1 = empty_array(-SPAN);
    let mut a2 = empty_array(-2 * SPAN);
    let a3 = empty_array(-3 * SPAN); // headroom only, no ticks needed here
    for t in tick_boundaries() {
        let arr = if t < -SPAN { &mut a2 } else { &mut a1 };
        let start = if t < -SPAN { -2 * SPAN } else { -SPAN };
        set_tick(arr, start, SPACING, t, &net()).unwrap();
    }
    (pool, a0, a1, a2, a3)
}

/// Reads back the 16th and 17th boundary ticks (both land in array2 —
/// see [`build_24_tick_window`]) after a swap, so callers can assert on
/// crossed vs. untouched state directly rather than inferring it from
/// price alone.
fn read_16th_and_17th(a2: &[u8]) -> (Tick, Tick) {
    let boundaries = tick_boundaries();
    let sixteenth = get_tick(a2, -2 * SPAN, SPACING, boundaries[15]).unwrap();
    let seventeenth = get_tick(a2, -2 * SPAN, SPACING, boundaries[16]).unwrap();
    (sixteenth, seventeenth)
}

#[test]
fn swap_stops_at_crossing_cap() {
    let (pool, mut a0, mut a1, mut a2, mut a3) = build_24_tick_window();
    let mut arrays = [
        ArrayRefMut { start: 0, data: &mut a0 },
        ArrayRefMut { start: -SPAN, data: &mut a1 },
        ArrayRefMut { start: -2 * SPAN, data: &mut a2 },
        ArrayRefMut { start: -3 * SPAN, data: &mut a3 },
    ];
    // Uncapped today: enough input to cross all 24 boundaries and still
    // fully fill (liquidity is huge relative to the per-cross net, so
    // price barely moves per crossing — the window has ample room
    // before the band edge).
    let amount_in = 500_000_000_000u64;
    let out = swap_marked(&pool, &mut arrays, true, amount_in, MIN_SQRT_PRICE).unwrap();
    let boundaries = tick_boundaries();
    let sixteenth = boundaries[15];

    // zero_for_one negates net, so each of the 16 completed crosses
    // subtracts BOUNDARY_NET: exactly 16 applied, not 15 and not 17.
    assert_eq!(
        out.liquidity,
        pool.liquidity - 16 * BOUNDARY_NET as u128,
        "exactly 16 nets applied"
    );
    assert!(
        (out.amount_in as u128) + (out.fee as u128) < amount_in as u128,
        "capped swap must leave input unconsumed (partial fill)"
    );
    assert_eq!(
        out.sqrt_price,
        get_sqrt_price_at_tick(sixteenth).unwrap(),
        "price rests exactly on the 16th boundary, not part-way past it"
    );
    // Both of these are PERSISTED to the pool by processor.rs, so a wrong
    // value on the capped path corrupts pool state, not just the return.
    assert_eq!(out.current_tick, sixteenth - 1, "resting tick one below the 16th boundary");

    let (crossed_16th, untouched_17th) = read_16th_and_17th(&a2);
    assert_ne!(crossed_16th.fee_growth_outside_0, 0, "16th boundary's outside flipped on cross");
    assert_eq!(untouched_17th.fee_growth_outside_0, 0, "17th boundary never crossed, outside untouched");
    assert_eq!(untouched_17th.liquidity_net, BOUNDARY_NET, "17th boundary's net still unapplied");
    // The break is immediately after the 16th cross, and that tick's
    // outside started at 0, so cross() wrote outside = global-at-exit.
    assert_eq!(
        out.fee_growth_global_in, crossed_16th.fee_growth_outside_0,
        "returned fee growth consistent with the 16th cross flip"
    );
}

/// Boundary: exactly enough room to cross MAX_CROSSINGS_PER_SWAP (16)
/// ticks and no more. The input is the same oversized amount as its
/// sibling test — the discriminator proving "no more than 16" is the
/// cap itself, not a tightly-sized input running out of room.
#[test]
fn swap_crossing_cap_off_by_one() {
    let (pool, mut a0, mut a1, mut a2, mut a3) = build_24_tick_window();
    let mut arrays = [
        ArrayRefMut { start: 0, data: &mut a0 },
        ArrayRefMut { start: -SPAN, data: &mut a1 },
        ArrayRefMut { start: -2 * SPAN, data: &mut a2 },
        ArrayRefMut { start: -3 * SPAN, data: &mut a3 },
    ];
    let out = swap_marked(&pool, &mut arrays, true, 500_000_000_000u64, MIN_SQRT_PRICE).unwrap();
    let boundaries = tick_boundaries();
    let sixteenth = boundaries[15];
    let seventeenth = boundaries[16];
    assert!(out.current_tick < sixteenth, "swap must cross all first 16 boundaries");
    assert!(out.current_tick >= seventeenth, "swap crossed past the 16th boundary");
    assert_eq!(
        out.liquidity,
        pool.liquidity - 16 * BOUNDARY_NET as u128,
        "exactly 16 nets applied, none from the 17th"
    );
    assert_eq!(
        out.sqrt_price,
        get_sqrt_price_at_tick(sixteenth).unwrap(),
        "price rests exactly on the 16th boundary"
    );
    // Exact, not just inside the [seventeenth, sixteenth) bucket above:
    // processor.rs persists current_tick, so a wrong tick within the
    // bucket would still corrupt the pool.
    assert_eq!(out.current_tick, sixteenth - 1, "resting tick one below the 16th boundary");

    let (crossed_16th, untouched_17th) = read_16th_and_17th(&a2);
    assert_ne!(crossed_16th.fee_growth_outside_0, 0, "16th boundary's outside flipped on cross");
    assert_eq!(untouched_17th.fee_growth_outside_0, 0, "17th boundary never crossed, outside untouched");
    assert_eq!(
        out.fee_growth_global_in, crossed_16th.fee_growth_outside_0,
        "returned fee growth consistent with the 16th cross flip"
    );
}

// ── a zero-movement step must not undo a crossing ────────────────

use crate::curve::mul_div_ceil;

/// Input that exactly reaches `target` from the pool's price, gross of the 0.30% fee, plus `extra`.
fn amount_to_reach_down(pool: &Pool, target_tick: i32, extra: u64) -> u64 {
    let a = get_amount_0_delta(
        get_sqrt_price_at_tick(target_tick).unwrap(),
        pool.sqrt_price,
        pool.liquidity,
        true,
    )
    .unwrap();
    let fee = mul_div_ceil(a, 3000, 997_000).unwrap();
    (a + fee) as u64 + extra
}

/// The pool state a swap leaves behind.
fn after_swap(pool: &Pool, out: &SwapOutcome, zero_for_one: bool) -> Pool {
    let mut next = pool.clone();
    next.sqrt_price = out.sqrt_price;
    next.current_tick = out.current_tick;
    next.liquidity = out.liquidity;
    if zero_for_one {
        next.fee_growth_global_0 = out.fee_growth_global_in;
    } else {
        next.fee_growth_global_1 = out.fee_growth_global_in;
    }
    next
}

/// Cross tick -64 downward with exactly one unit of input left over.
#[test]
fn swap_zero_movement_step_keeps_downward_crossing() {
    let (base, extra) = (1u128 << 40, 500_000u128);
    let t = Tick { liquidity_gross: extra, liquidity_net: extra as i128, ..Tick::default() };
    let pool = pool_at(0, base + extra);
    let mut a0 = empty_array(0);
    let mut a1 = with_tick(-SPAN, -64, &t);
    let mut arrays = [
        ArrayRefMut { start: 0, data: &mut a0 },
        ArrayRefMut { start: -SPAN, data: &mut a1 },
    ];
    let amount = amount_to_reach_down(&pool, -64, 1);
    let out = swap_marked(&pool, &mut arrays, true, amount, MIN_SQRT_PRICE).unwrap();
    assert_eq!(out.sqrt_price, get_sqrt_price_at_tick(-64).unwrap());
    assert_eq!(out.current_tick, -65, "the crossing sets the tick below -64");
    assert_eq!(out.liquidity, base, "liquidity is the below side");
}

/// After that swap, one more unit must not cross -64 a second time.
#[test]
fn swap_after_zero_movement_step_does_not_recross() {
    let (base, extra) = (1u128 << 40, 500_000u128);
    let t = Tick {
        liquidity_gross: extra,
        liquidity_net: extra as i128,
        fee_growth_outside_0: 7,
        fee_growth_outside_1: 11,
    };
    let pool = pool_at(0, base + extra);
    let mut a0 = empty_array(0);
    let mut a1 = with_tick(-SPAN, -64, &t);
    let amount = amount_to_reach_down(&pool, -64, 1);
    let out = {
        let mut arrays = [
            ArrayRefMut { start: 0, data: &mut a0 },
            ArrayRefMut { start: -SPAN, data: &mut a1 },
        ];
        swap_marked(&pool, &mut arrays, true, amount, MIN_SQRT_PRICE).unwrap()
    };
    let crossed = get_tick(&a1, -SPAN, SPACING, -64).unwrap();
    let pool2 = after_swap(&pool, &out, true);
    let mut a2 = empty_array(-2 * SPAN);
    let mut arrays = [
        ArrayRefMut { start: -SPAN, data: &mut a1 },
        ArrayRefMut { start: -2 * SPAN, data: &mut a2 },
    ];
    let out2 = swap_marked(&pool2, &mut arrays, true, 1, MIN_SQRT_PRICE).unwrap();
    assert_eq!(out2.liquidity, base, "-64 is not crossed again");
    assert_eq!(get_tick(arrays[0].data, -SPAN, SPACING, -64).unwrap(), crossed);
}

/// The upward crossing sets the tick to the crossed tick, so a zero-movement step is harmless.
#[test]
fn swap_zero_movement_step_keeps_upward_crossing() {
    let (base, extra) = (1u128 << 40, 500_000u128);
    let t = Tick { liquidity_gross: extra, liquidity_net: extra as i128, ..Tick::default() };
    let pool = pool_at(0, base);
    let mut a0 = with_tick(0, 64, &t);
    let mut a1 = empty_array(SPAN);
    let mut arrays = [
        ArrayRefMut { start: 0, data: &mut a0 },
        ArrayRefMut { start: SPAN, data: &mut a1 },
    ];
    let a = get_amount_1_delta(pool.sqrt_price, get_sqrt_price_at_tick(64).unwrap(), base, true)
        .unwrap();
    let amount = (a + mul_div_ceil(a, 3000, 997_000).unwrap()) as u64 + 1;
    let out = swap_marked(&pool, &mut arrays, false, amount, MAX_SQRT_PRICE).unwrap();
    assert_eq!(out.sqrt_price, get_sqrt_price_at_tick(64).unwrap());
    assert_eq!(out.current_tick, 64);
    assert_eq!(out.liquidity, base + extra);
    let crossed = get_tick(arrays[0].data, 0, SPACING, 64).unwrap();
    let pool2 = after_swap(&pool, &out, false);
    let out2 = swap_marked(&pool2, &mut arrays, false, 1, MAX_SQRT_PRICE).unwrap();
    assert_eq!(out2.liquidity, base + extra, "64 is not crossed again");
    assert_eq!(get_tick(arrays[0].data, 0, SPACING, 64).unwrap(), crossed);
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]
    /// With one initialized tick ahead, after any swap the tick agrees with the price and the
    /// liquidity agrees with the tick: the net is applied exactly when the tick is past it.
    #[test]
    fn prop_swap_tick_matches_price_and_liquidity(
        l in (1u128 << 20)..(1u128 << 64),
        net_frac in 1u128..=100,
        t0 in -300_000i32..300_000,
        steps in 1i32..20,
        zfo in proptest::bool::ANY,
        near in proptest::bool::ANY,
        extra in 0u64..4,
        random_amt in 1u64..(u64::MAX / 4),
    ) {
        let net = (l * net_frac / 100).max(1);
        let aligned = t0.div_euclid(SPACING as i32) * SPACING as i32;
        let tick_t = if zfo { aligned - steps * SPACING as i32 } else { aligned + steps * SPACING as i32 };
        let pool = pool_at(t0, l);
        let s0 = tick_array_start_index(t0, SPACING);
        let s1 = if zfo { s0 - SPAN } else { s0 + SPAN };
        let t = Tick { liquidity_gross: net, liquidity_net: net as i128, ..Tick::default() };
        let mut a = empty_array(s0);
        let mut b = empty_array(s1);
        let ts = tick_array_start_index(tick_t, SPACING);
        if ts == s0 {
            set_tick(&mut a, s0, SPACING, tick_t, &t).unwrap();
        } else {
            set_tick(&mut b, s1, SPACING, tick_t, &t).unwrap();
        }
        let amt = if near {
            let reach = if zfo {
                get_amount_0_delta(get_sqrt_price_at_tick(tick_t).unwrap(), pool.sqrt_price, l, true)
            } else {
                get_amount_1_delta(pool.sqrt_price, get_sqrt_price_at_tick(tick_t).unwrap(), l, true)
            };
            let Ok(reach) = reach else { return Ok(()) };
            let fee = mul_div_ceil(reach, 3000, 997_000).unwrap();
            match u64::try_from(reach + fee) {
                Ok(v) => v.saturating_add(extra),
                Err(_) => return Ok(()),
            }
        } else {
            random_amt
        };
        let mut arrays = [
            ArrayRefMut { start: s0, data: &mut a },
            ArrayRefMut { start: s1, data: &mut b },
        ];
        let limit = if zfo { MIN_SQRT_PRICE } else { MAX_SQRT_PRICE };
        let Ok(o) = swap_marked(&pool, &mut arrays, zfo, amt, limit) else { return Ok(()) };
        let want = get_tick_at_sqrt_price(o.sqrt_price).unwrap();
        let at_crossed_tick = zfo && o.sqrt_price == get_sqrt_price_at_tick(o.current_tick + 1).unwrap();
        prop_assert!(o.current_tick == want || at_crossed_tick, "tick {} price tick {}", o.current_tick, want);
        let crossed = if zfo { o.current_tick < tick_t } else { o.current_tick >= tick_t };
        let expect = match (crossed, zfo) {
            (false, _) => l,
            (true, true) => l - net,
            (true, false) => l + net,
        };
        prop_assert_eq!(o.liquidity, expect);
    }
}

// ── SetPrice: an empty pool can be repriced, a pool with liquidity cannot ──

fn open_pos(lower: i32, upper: i32) -> Position {
    Position { is_initialized: true, tick_lower: lower, tick_upper: upper, ..Position::default() }
}

fn empty_pool_at(tick: i32) -> Pool {
    Pool { position_liquidity: 0, ..pool_at(tick, 0) }
}

#[test]
fn set_price_from_the_band_floor_reaches_tick_zero_with_no_tick_arrays() {
    let mut pool = Pool {
        sqrt_price: MIN_SQRT_PRICE,
        current_tick: MIN_TICK,
        ..empty_pool_at(0)
    };
    set_price(&mut pool, get_sqrt_price_at_tick(0).unwrap()).unwrap();
    assert_eq!(pool.current_tick, 0);
    assert_eq!(pool.sqrt_price, 1 << 64);
    assert_eq!((pool.liquidity, pool.position_liquidity), (0, 0));
}

#[test]
fn set_price_sets_the_tick_like_init_pool() {
    let mut pool = empty_pool_at(0);
    for sqrt in [MIN_SQRT_PRICE, MAX_SQRT_PRICE, (1u128 << 64) + 1, get_sqrt_price_at_tick(-129).unwrap() - 1] {
        set_price(&mut pool, sqrt).unwrap();
        assert_eq!(pool.sqrt_price, sqrt);
        assert_eq!(pool.current_tick, get_tick_at_sqrt_price(sqrt).unwrap());
    }
}

#[test]
fn set_price_rejects_prices_outside_the_band() {
    let mut pool = empty_pool_at(0);
    for sqrt in [0, MIN_SQRT_PRICE - 1, MAX_SQRT_PRICE + 1, u128::MAX] {
        assert_eq!(set_price(&mut pool, sqrt), Err(ClmmError::SqrtPriceOutOfBounds));
    }
    assert_eq!(pool.sqrt_price, get_sqrt_price_at_tick(0).unwrap(), "a refused call changes nothing");
}

#[test]
fn set_price_is_refused_while_a_position_holds_liquidity_and_allowed_after_it_leaves() {
    let mut pool = empty_pool_at(0);
    let mut pos = open_pos(-128, 128);
    let (mut lower, mut upper, lstart, ustart) = straddle_window();
    let before = pool.clone();
    let mut arrays = [
        ArrayRefMut { start: lstart, data: &mut lower },
        ArrayRefMut { start: ustart, data: &mut upper },
    ];
    modify_position(&mut pool, &mut pos, &mut arrays, 1000).unwrap();
    assert_eq!(pool.position_liquidity, 1000);
    let held = pool.clone();
    assert_eq!(set_price(&mut pool, 1 << 65), Err(ClmmError::InvalidParams));
    assert_eq!(pool, held, "a refused call changes nothing");

    // Out-of-range liquidity counts too: the pool's in-range liquidity is zero there.
    let mut far = open_pos(640, 768);
    let mut arr = empty_array(0);
    let mut one = [ArrayRefMut { start: 0, data: &mut arr }];
    modify_position(&mut pool, &mut far, &mut one, 7).unwrap();
    modify_position(&mut pool, &mut pos, &mut arrays, -1000).unwrap();
    assert_eq!(pool.liquidity, 0);
    assert_eq!(set_price(&mut pool, 1 << 65), Err(ClmmError::InvalidParams), "the far position still holds liquidity");
    modify_position(&mut pool, &mut far, &mut one, -7).unwrap();
    assert_eq!(pool.position_liquidity, before.position_liquidity);
    set_price(&mut pool, 1 << 65).unwrap();
    assert_eq!(pool.sqrt_price, 1 << 65);
}

/// What the stale-tick scenario ends with: the fees one position is owed after a swap crosses into its range.
fn owed_after_swap_through_the_range(stale_ticks: bool) -> (u64, u64) {
    const G: u128 = 1 << 70;
    let mut pool = Pool { fee_growth_global_0: G, fee_growth_global_1: G, ..empty_pool_at(200) };
    let mut pos = open_pos(-128, 128);
    let (mut lower, mut upper, lstart, ustart) = straddle_window();
    macro_rules! arrays {
        () => {
            [
                ArrayRefMut { start: lstart, data: &mut lower },
                ArrayRefMut { start: ustart, data: &mut upper },
            ]
        };
    }
    if stale_ticks {
        // A zero-delta poke at a price above the range seeds both empty bounds with the globals and never clears them.
        modify_position(&mut pool, &mut pos, &mut arrays!(), 0).unwrap();
        assert_ne!(get_tick(&lower, lstart, SPACING, -128).unwrap().fee_growth_outside_0, 0);
    }
    // The empty pool is moved below the range, then the position is funded.
    set_price(&mut pool, get_sqrt_price_at_tick(-1000).unwrap()).unwrap();
    modify_position(&mut pool, &mut pos, &mut arrays!(), 1 << 40).unwrap();
    // A swap up crosses the lower bound and trades inside the range.
    let out = swap(&pool, &mut arrays!(), false, 1 << 30, MAX_SQRT_PRICE).unwrap();
    assert_eq!(out.liquidity, 1 << 40, "the swap crossed into the range");
    pool.sqrt_price = out.sqrt_price;
    pool.current_tick = out.current_tick;
    pool.liquidity = out.liquidity;
    pool.fee_growth_global_1 = out.fee_growth_global_in;
    modify_position(&mut pool, &mut pos, &mut arrays!(), 0).unwrap();
    (pos.tokens_owed_0, pos.tokens_owed_1)
}

#[test]
fn stale_fee_growth_on_empty_ticks_does_not_change_what_a_position_earns() {
    let clean = owed_after_swap_through_the_range(false);
    assert!(clean.1 > 0, "the swap paid a fee into the range");
    assert_eq!(owed_after_swap_through_the_range(true), clean);
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]
    /// `position_liquidity` is exactly the sum of the positions' liquidity after every increase and decrease,
    /// and SetPrice is allowed exactly when that sum is zero.
    #[test]
    fn prop_position_liquidity_tracks_every_modify(
        ops in proptest::collection::vec((0usize..3, proptest::bool::ANY, 1u128..(1u128 << 60)), 1..24),
    ) {
        let bounds = [(-128, 128), (-256, 64), (0, 256)];
        let mut pool = empty_pool_at(0);
        let mut positions = bounds.map(|(l, u)| open_pos(l, u));
        let mut lower = empty_array(-SPAN);
        let mut upper = empty_array(0);
        for (i, add, amount) in ops {
            let held = positions[i].liquidity;
            let delta = if add { amount as i128 } else { -(amount.min(held) as i128) };
            let mut arrays = [
                ArrayRefMut { start: -SPAN, data: &mut lower },
                ArrayRefMut { start: 0, data: &mut upper },
            ];
            modify_position(&mut pool, &mut positions[i], &mut arrays, delta).unwrap();
            let total: u128 = positions.iter().map(|p| p.liquidity).sum();
            prop_assert_eq!(pool.position_liquidity, total);
            prop_assert_eq!(set_price(&mut pool.clone(), 1 << 65).is_ok(), total == 0);
        }
    }
}

// ── tick-array bitmap ───────────────────────────────────────────────────

fn start_of(tick: i32) -> i32 {
    tick_array_start_index(tick, SPACING)
}

/// Fund `lower..upper` with `delta`, over a map of arrays keyed by start (missing ones are created empty).
fn modify(
    pool: &mut Pool,
    arrays: &mut Vec<(i32, Vec<u8>)>,
    pos: &mut Position,
    delta: i128,
) -> Result<(u128, u128), ClmmError> {
    for tick in [pos.tick_lower, pos.tick_upper] {
        if !arrays.iter().any(|(s, _)| *s == start_of(tick)) {
            arrays.push((start_of(tick), empty_array(start_of(tick))));
        }
    }
    let wanted = [start_of(pos.tick_lower), start_of(pos.tick_upper)];
    let mut window: Vec<ArrayRefMut> = arrays
        .iter_mut()
        .filter(|(s, _)| wanted.contains(s))
        .map(|(s, d)| ArrayRefMut { start: *s, data: d })
        .collect();
    modify_position(pool, pos, &mut window, delta)
}

#[test]
fn bit_is_set_by_the_first_initialized_tick_and_cleared_by_the_last() {
    let mut pool = empty_pool_at(0);
    let mut arrays = Vec::new();
    let mut a = open_pos(-128, 128); // arrays -SPAN and 0
    let mut b = open_pos(0, 256); // array 0 only
    assert_eq!(pool.tick_array_bitmap, [0; BITMAP_LEN]);

    modify(&mut pool, &mut arrays, &mut a, 1000).unwrap();
    assert!(pool.array_initialized(-SPAN) && pool.array_initialized(0));
    modify(&mut pool, &mut arrays, &mut b, 500).unwrap();
    assert!(pool.array_initialized(-SPAN) && pool.array_initialized(0));

    // A partial decrease, a zero-delta poke and a second position in the array keep every bit.
    modify(&mut pool, &mut arrays, &mut a, -400).unwrap();
    modify(&mut pool, &mut arrays, &mut a, 0).unwrap();
    assert!(pool.array_initialized(-SPAN) && pool.array_initialized(0));

    // Removing `a` empties array -SPAN (its only tick, -128) but array 0 still holds b's ticks 0 and 256.
    modify(&mut pool, &mut arrays, &mut a, -600).unwrap();
    assert!(!pool.array_initialized(-SPAN));
    assert!(pool.array_initialized(0));
    // Removing `b` clears the last bit.
    modify(&mut pool, &mut arrays, &mut b, -500).unwrap();
    assert_eq!(pool.tick_array_bitmap, [0; BITMAP_LEN]);
}

#[test]
fn bit_stays_set_while_one_tick_of_the_array_is_initialized() {
    let mut pool = empty_pool_at(0);
    let mut arrays = Vec::new();
    // Both of a's ticks and one of b's sit in array 0.
    let mut a = open_pos(0, 128);
    let mut b = open_pos(128, 256);
    modify(&mut pool, &mut arrays, &mut a, 10).unwrap();
    modify(&mut pool, &mut arrays, &mut b, 10).unwrap();
    modify(&mut pool, &mut arrays, &mut a, -10).unwrap();
    assert!(pool.array_initialized(0), "tick 128 and 256 are still initialized");
    modify(&mut pool, &mut arrays, &mut b, -10).unwrap();
    assert!(!pool.array_initialized(0));
}

/// A pool at tick 0 with one position over `[lower, upper]` carrying `l`, plus its arrays.
fn pool_with_position(lower: i32, upper: i32, l: u128) -> (Pool, Vec<(i32, Vec<u8>)>, Position) {
    let mut pool = empty_pool_at(0);
    let mut arrays = Vec::new();
    let mut pos = open_pos(lower, upper);
    modify(&mut pool, &mut arrays, &mut pos, l as i128).unwrap();
    (pool, arrays, pos)
}

fn only<'a>(arrays: &'a mut [(i32, Vec<u8>)], starts: &[i32]) -> Vec<ArrayRefMut<'a>> {
    arrays
        .iter_mut()
        .filter(|(s, _)| starts.contains(s))
        .map(|(s, d)| ArrayRefMut { start: *s, data: d })
        .collect()
}

#[test]
fn swap_crosses_seventy_empty_arrays_without_their_accounts() {
    // The lower bound sits 70 arrays below the price; the 68 arrays between hold nothing.
    let lower = -70 * SPAN;
    let (pool, mut arrays, _) = pool_with_position(lower, 2 * SPAN, 1 << 20);
    assert_eq!(arrays.len(), 2);
    assert!(!pool.array_initialized(0), "the array under the price holds no tick");

    // Only the array of the far tick is passed.
    let mut one = only(&mut arrays, &[lower]);
    assert_eq!(one.len(), 1);
    let out = swap(&pool, &mut one, true, u64::MAX / 2, MIN_SQRT_PRICE).unwrap();
    assert_eq!(out.liquidity, 0, "crossed the lower bound: the range is left");
    assert_eq!(out.sqrt_price, MIN_SQRT_PRICE, "nothing is left to fill, the price runs to the floor");
    assert!(out.amount_out > 0);

    // The same swap with every array between present (empty) gives the same result.
    let mut full: Vec<(i32, Vec<u8>)> = (-70..=2).map(|k| (k * SPAN, empty_array(k * SPAN))).collect();
    for (s, d) in full.iter_mut() {
        if let Some((_, src)) = arrays.iter().find(|(a, _)| a == s) {
            *d = src.clone();
        }
    }
    let starts: Vec<i32> = full.iter().map(|(s, _)| *s).collect();
    let mut all = only(&mut full, &starts);
    assert_eq!(all.len(), 73);
    assert_eq!(swap(&pool, &mut all, true, u64::MAX / 2, MIN_SQRT_PRICE).unwrap(), out);
}

#[test]
fn swap_up_across_the_band_needs_only_the_array_with_the_tick() {
    let upper = 30 * SPAN;
    let (pool, mut arrays, _) = pool_with_position(-128, upper, 1 << 30);
    let mut a = only(&mut arrays, &[upper]);
    let out = swap(&pool, &mut a, false, 1 << 50, MAX_SQRT_PRICE).unwrap();
    assert_eq!(out.liquidity, 0);
    assert!(out.current_tick >= upper);
    assert!(out.amount_in > 0 && out.amount_out > 0);
}

#[test]
fn swap_refuses_when_an_array_with_its_bit_set_is_skipped() {
    // Two ranges below the price: ticks at -10 SPAN (near) and -20 SPAN (far); the near range is in range.
    let near = -10 * SPAN;
    let far = -20 * SPAN;
    let mut pool = empty_pool_at(0);
    let mut arrays = Vec::new();
    modify(&mut pool, &mut arrays, &mut open_pos(near, SPAN), 1 << 30).unwrap();
    modify(&mut pool, &mut arrays, &mut open_pos(far, near + 64), 1 << 30).unwrap();
    assert!(pool.array_initialized(near) && pool.array_initialized(far));
    assert!(!pool.array_initialized(0), "the array under the price holds no tick");

    // (arrays passed, amount): the next set array is needed whatever the amount; the far one once the near
    // array's ticks are crossed.
    let cases: [(&[i32], u64); 5] =
        [(&[], 1), (&[], 1 << 40), (&[far], 1), (&[far], 1 << 40), (&[near], 1 << 40)];
    for (starts, amount) in cases {
        let mut given = only(&mut arrays, starts);
        let err = swap(&pool, &mut given, true, amount, MIN_SQRT_PRICE).unwrap_err();
        assert_eq!(err, ClmmError::InvalidTickArraySequence, "{starts:?} amount {amount}");
    }
    // The array under the price, when its bit is set, is needed too.
    let mut with_current = pool.clone();
    with_current.set_array_initialized(0, true).unwrap();
    let mut given = only(&mut arrays, &[near, far]);
    assert_eq!(
        swap(&with_current, &mut given, true, 1, MIN_SQRT_PRICE).unwrap_err(),
        ClmmError::InvalidTickArraySequence
    );
    // With the arrays that hold ticks the swap runs.
    let mut given = only(&mut arrays, &[near, far]);
    swap(&pool, &mut given, true, 1 << 40, MIN_SQRT_PRICE).unwrap();
}

#[test]
fn crossing_cap_counts_initialized_ticks_only_across_many_arrays() {
    // 20 one-array-apart ticks, 16 allowed per swap: the swap stops after the 16th however many arrays lie between.
    let mut pool = empty_pool_at(0);
    let mut arrays = Vec::new();
    let mut ticks = Vec::new();
    for k in 1..=20 {
        let lower = -k * 3 * SPAN;
        ticks.push(lower);
        modify(&mut pool, &mut arrays, &mut open_pos(lower, 64), 1000).unwrap();
    }
    assert_eq!(pool.liquidity, 20_000);
    let starts: Vec<i32> = arrays.iter().map(|(s, _)| *s).collect();
    let mut given = only(&mut arrays, &starts);
    let out = swap(&pool, &mut given, true, u64::MAX / 2, MIN_SQRT_PRICE).unwrap();
    assert_eq!(out.liquidity, 20_000 - 16 * 1000, "exactly 16 initialized ticks crossed");
    assert_eq!(out.current_tick, ticks[15] - 1);
}

#[test]
fn a_pool_at_the_band_floor_with_a_dust_position_is_repaired_by_one_swap_with_one_array() {
    // The squatter: InitPool at the floor, then a dust position just above it, so SetPrice is refused.
    let lower = -443_584;
    let upper = lower + 64;
    let mut pool = Pool {
        sqrt_price: MIN_SQRT_PRICE,
        current_tick: MIN_TICK,
        ..empty_pool_at(0)
    };
    let mut arrays = Vec::new();
    modify(&mut pool, &mut arrays, &mut open_pos(lower, upper), 1).unwrap();
    assert_eq!(set_price(&mut pool, 1 << 64), Err(ClmmError::InvalidParams));
    assert_eq!(arrays.len(), 1, "both dust ticks share the first array of the band");

    // Roughly 78 arrays lie between the floor and the market price; none of them exists, one is passed.
    let market = get_sqrt_price_at_tick(0).unwrap();
    let mut one = only(&mut arrays, &[start_of(lower)]);
    let out = swap(&pool, &mut one, false, 1_000, market).unwrap();
    assert_eq!(out.sqrt_price, market, "the price reaches the market");
    assert_eq!(out.current_tick, 0);
    assert_eq!(out.liquidity, 0, "the dust range was crossed and left");
    assert!(out.amount_in + out.fee < 10, "the cost is a few units of input, not rent");
}

#[test]
fn repair_past_a_position_above_the_market_crosses_nothing() {
    // The only position sits above the market price: the repair needs its array (the next one with a tick)
    // and crosses no tick.
    let mut pool = Pool {
        sqrt_price: MIN_SQRT_PRICE,
        current_tick: MIN_TICK,
        ..empty_pool_at(0)
    };
    let mut arrays = Vec::new();
    let far = 40 * SPAN;
    modify(&mut pool, &mut arrays, &mut open_pos(far, far + 64), 1).unwrap();
    let market = get_sqrt_price_at_tick(0).unwrap();
    let none = swap(&pool, &mut [], false, 1, market).unwrap();
    let mut one = only(&mut arrays, &[far]);
    let out = swap(&pool, &mut one, false, 1, market).unwrap();
    assert_eq!(none, out, "the array wholly past the limit is not needed");
    assert_eq!((out.sqrt_price, out.current_tick, out.amount_in, out.fee, out.liquidity), (market, 0, 0, 0, 0));
}

#[test]
fn swap_needs_no_array_wholly_past_the_price_limit() {
    // Ranges with ticks in arrays 0, -SPAN and -2 SPAN; a dust range in the top slots of array -4 SPAN.
    let mut pool = empty_pool_at(0);
    let mut arrays = Vec::new();
    modify(&mut pool, &mut arrays, &mut open_pos(-SPAN, 64), 1 << 30).unwrap();
    modify(&mut pool, &mut arrays, &mut open_pos(-2 * SPAN, 64), 1 << 30).unwrap();
    modify(&mut pool, &mut arrays, &mut open_pos(-3 * SPAN - 128, -3 * SPAN - 64), 1).unwrap();
    let (near, all) = ([0, -SPAN, -2 * SPAN], [0, -SPAN, -2 * SPAN, -4 * SPAN]);
    let dust_top = get_sqrt_price_at_tick(-3 * SPAN - 64).unwrap();
    // Limit just above the dust: never reached, so the three arrays one swap can carry suffice.
    let with_far = swap(&pool, &mut only(&mut arrays.clone(), &all), true, 1 << 40, dust_top + 1).unwrap();
    assert_eq!(with_far.sqrt_price, dust_top + 1);
    assert_eq!(swap(&pool, &mut only(&mut arrays.clone(), &near), true, 1 << 40, dust_top + 1), Ok(with_far));
    // Limit on the dust tick: the swap crosses it, so its array is still needed.
    assert_eq!(swap(&pool, &mut only(&mut arrays, &near), true, 1 << 40, dust_top), Err(ClmmError::InvalidTickArraySequence));
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]
    /// After any sequence of position changes the bitmap is exactly "this array holds an initialized tick",
    /// for every array that exists and no other.
    #[test]
    fn prop_bitmap_equals_array_has_an_initialized_tick(
        ops in proptest::collection::vec((0usize..6, proptest::bool::ANY, 1u128..(1u128 << 50), proptest::bool::ANY), 1..40),
    ) {
        // Six positions over five arrays; a, b, c share ticks or arrays on purpose.
        let bounds = [(-128, 128), (0, 256), (-2 * SPAN, -SPAN + 64), (-SPAN - 64, 3 * SPAN), (3 * SPAN, 3 * SPAN + 128), (-2 * SPAN + 64, 3 * SPAN + 64)];
        let mut pool = empty_pool_at(0);
        let mut positions = bounds.map(|(l, u)| open_pos(l, u));
        let mut arrays: Vec<(i32, Vec<u8>)> = Vec::new();
        for (i, add, amount, poke) in ops {
            let held = positions[i].liquidity;
            let delta = if poke { 0 } else if add { amount as i128 } else { -(amount.min(held) as i128) };
            modify(&mut pool, &mut arrays, &mut positions[i], delta).unwrap();
            for (start, data) in &arrays {
                prop_assert_eq!(pool.array_initialized(*start), array_has_initialized_tick(data), "array {}", start);
            }
            let set_bits: u32 = pool.tick_array_bitmap.iter().map(|b| b.count_ones()).sum();
            let expected = arrays.iter().filter(|(_, d)| array_has_initialized_tick(d)).count() as u32;
            prop_assert_eq!(set_bits, expected, "no bit is set for an array without a tick");
        }
    }
}

// ── vectors the client quote mirrors must reproduce ─────────────────────

/// `(amount_in, fee, amount_out, sqrt_price, current_tick, liquidity)` of one swap over `positions` (lower,
/// upper, liquidity) funded through `modify_position` on a pool at `tick`, passing only the arrays starting at `given`.
fn mirror_vector(
    pool: Pool,
    positions: &[(i32, i32, u128)],
    given: &[i32],
    zero_for_one: bool,
    amount: u64,
    limit: u128,
) -> (u64, u64, u64, u128, i32, u128) {
    let mut pool = pool;
    let mut arrays = Vec::new();
    for (lower, upper, l) in positions {
        modify(&mut pool, &mut arrays, &mut open_pos(*lower, *upper), *l as i128).unwrap();
    }
    let mut window = only(&mut arrays, given);
    let o = swap(&pool, &mut window, zero_for_one, amount, limit).unwrap();
    (o.amount_in, o.fee, o.amount_out, o.sqrt_price, o.current_tick, o.liquidity)
}

#[test]
fn mirror_vectors() {
    let at = |tick| empty_pool_at(tick);
    let floor = Pool { sqrt_price: MIN_SQRT_PRICE, current_tick: MIN_TICK, ..empty_pool_at(0) };
    let market = get_sqrt_price_at_tick(0).unwrap();
    let far = [(-10 * SPAN, SPAN, 1u128 << 30), (-20 * SPAN, -10 * SPAN + 64, 1 << 30)];
    let many: Vec<(i32, i32, u128)> = (1..=20).map(|k| (-k * 3 * SPAN, 64, 1000)).collect();
    let many_starts: Vec<i32> = (0..=20).map(|k| -k * 3 * SPAN).collect();
    let v = |pool, positions: &[(i32, i32, u128)], given: &[i32], zfo, amount, limit| {
        mirror_vector(pool, positions, given, zfo, amount, limit)
    };
    // seventy empty arrays between the price and the one tick that matters
    assert_eq!(
        v(at(0), &[(-70 * SPAN, 2 * SPAN, 1 << 20)], &[-70 * SPAN], true, u64::MAX / 2, MIN_SQRT_PRICE),
        (381052422770450, 1146597059490, 1048575, MIN_SQRT_PRICE, MIN_TICK, 0),
    );
    // the squatted floor pool repaired to the market price
    assert_eq!(
        v(floor, &[(-443_584, -443_520, 1)], &[-79 * SPAN], false, 1_000, market),
        (1, 1, 13685358, 1 << 64, 0, 0),
    );
    // up to the band top across one far tick
    assert_eq!(
        v(at(0), &[(-128, 30 * SPAN, 1 << 30)], &[30 * SPAN], false, 1 << 50, MAX_SQRT_PRICE),
        (5006602227171, 15065001687, 1073511593, MAX_SQRT_PRICE, MAX_TICK, 0),
    );
    // twenty ticks three arrays apart: the cap stops the swap at the sixteenth
    assert_eq!(
        v(at(0), &many, &many_starts, true, u64::MAX / 2, MIN_SQRT_PRICE),
        (4264776966, 12832836, 19241, 24885224527041, -270337, 4000),
    );
    // two ranges below the price, swept to the floor, and a swap that ends between them
    assert_eq!(
        v(at(0), &far, &[-10 * SPAN, -20 * SPAN], true, 1 << 40, MIN_SQRT_PRICE),
        (298709352774, 898824534, 1070101208, MIN_SQRT_PRICE, MIN_TICK, 0),
    );
    assert_eq!(
        v(at(0), &far, &[-10 * SPAN, -20 * SPAN], true, 3_000_000_000, MIN_SQRT_PRICE),
        (2991000000, 9000000, 790102283, 4872890207101646513, -26626, 1 << 30),
    );
    // a dust range in an array wholly past the limit: the three near arrays are enough
    let past = [(-SPAN, 64, 1u128 << 30), (-2 * SPAN, 64, 1 << 30), (-3 * SPAN - 128, -3 * SPAN - 64, 1)];
    let dust_top = get_sqrt_price_at_tick(-3 * SPAN - 64).unwrap();
    assert_eq!(
        v(at(0), &past, &[0, -SPAN, -2 * SPAN], true, 1 << 40, dust_top + 1),
        (1161213160, 3494123, 725864260, 7900533423197629529, -16960, 0),
    );
}

// ── Vectors for the quote mirrors, generated over random pools (Rust against JS) ──
//
// `mirror_vectors` above pins six hand-built states. This test builds a fixed pseudo-random set of pools
// (random positions in up to three tick arrays, near the price or far from it, random fee, a price inside a
// tick or on one, whole-band or random limits, sometimes a missing array) through `modify_position`, runs
// `swap` on each, and pins the pool bytes, the initialized ticks and the outcome in
// `contracts/test/vectors/clmm-quote-diff.json`. The JS replay test decodes the same pool bytes and
// replays every swap through `sdk/clmm-quote.mjs` and `app/lib/clmm-quote.ts`, demanding identical numbers
// (or a refusal where the program refuses). Regenerate with
// `UPDATE_MIRROR_VECTORS=1 cargo test --lib mirror_vector_file`.

mod random_mirror_vectors {
    use super::*;
    use crate::state::{slot_initialized, Tick, POOL_LEN};

    const PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../contracts/test/vectors/clmm-quote-diff.json");
    const CASES: usize = 500;

    /// splitmix64: a fixed, dependency-free generator, so the vector file is byte-stable.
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
        /// A u64 in `1..=u64::MAX`, spread over every magnitude.
        fn wide(&mut self) -> u64 {
            match self.below(12) {
                0 => u64::MAX,
                1 => 1 + self.below(16),
                _ => (self.next() >> self.below(64)).max(1),
            }
        }
        /// A liquidity in `1..2^113`, spread over every magnitude.
        fn liquidity(&mut self) -> u128 {
            (((self.next() as u128) | 1) << self.below(50)) >> self.below(64)
        }
    }

    fn tick_in_band(t: i64) -> Option<i32> {
        (t >= MIN_TICK as i64 && t <= MAX_TICK as i64).then_some(t as i32)
    }

    struct Case {
        pool: Pool,
        arrays: Vec<(i32, Vec<u8>)>,
    }

    /// A random pool with random positions, or `None` when any position could not be funded.
    fn build(rng: &mut Rng) -> Option<Case> {
        // One case in eight is dense: a run of adjacent single-spacing positions, so a long swap crosses
        // more than the cap of sixteen initialized ticks.
        if rng.below(8) == 0 {
            let base = (rng.below(12 * SPAN as u64) as i32 - 6 * SPAN) / SPACING as i32 * SPACING as i32;
            let n = 36 + rng.below(25) as i32; // at least 18 ticks on each side of the price
            let mut pool = empty_pool_at(base + rng.below(SPACING as u64) as i32);
            pool.fee_pips = [500, 3000, 10_000][rng.below(3) as usize];
            let mut arrays = Vec::new();
            for k in 0..n {
                let lower = base + (k - n / 2) * SPACING as i32;
                let liquidity = (1u128 << (10 + rng.below(30))) | rng.below(1000) as u128;
                modify(&mut pool, &mut arrays, &mut open_pos(lower, lower + SPACING as i32), liquidity as i128).ok()?;
            }
            return Some(Case { pool, arrays });
        }
        // The (at most three) arrays that hold ticks: near the price, or scattered over the whole band.
        let anchor = if rng.below(3) == 0 {
            (rng.below((MAX_TICK - MIN_TICK) as u64) as i64) + MIN_TICK as i64
        } else {
            rng.below(12 * SPAN as u64) as i64 - 6 * SPAN as i64
        };
        let first = start_of(tick_in_band(anchor.clamp(MIN_TICK as i64, MAX_TICK as i64))?);
        let mut starts = vec![first];
        for _ in 0..rng.below(3) {
            let next = if rng.below(4) == 0 {
                start_of((rng.below((MAX_TICK - MIN_TICK) as u64) as i64 + MIN_TICK as i64) as i32)
            } else {
                first + (rng.below(7) as i32 - 3) * SPAN
            };
            if !starts.contains(&next) {
                starts.push(next);
            }
        }
        let slot_tick = |rng: &mut Rng, starts: &[i32]| {
            let s = starts[rng.below(starts.len() as u64) as usize];
            tick_in_band(s as i64 + rng.below(TICK_ARRAY_SIZE as u64) as i64 * SPACING as i64)
        };

        // Where the price sits: inside one of the arrays' ticks, or anywhere.
        let tick = if rng.below(4) == 0 {
            tick_in_band(rng.below((MAX_TICK - MIN_TICK) as u64) as i64 + MIN_TICK as i64)?
        } else {
            slot_tick(rng, &starts)? + rng.below(3) as i32 * 7 - 7
        };
        let tick = tick.clamp(MIN_TICK, MAX_TICK - 1);
        let mut pool = empty_pool_at(tick);
        pool.fee_pips = [500, 3000, 10_000, 1 + rng.below(100_000) as u32][rng.below(4) as usize];
        // The price may sit anywhere inside the tick, not only on it.
        let (lo, hi) = (get_sqrt_price_at_tick(tick).unwrap(), get_sqrt_price_at_tick(tick + 1).unwrap());
        if rng.below(2) == 0 {
            pool.sqrt_price = lo + (rng.next() as u128) % (hi - lo);
        }

        let mut arrays = Vec::new();
        for _ in 0..1 + rng.below(6) {
            let (a, b) = (slot_tick(rng, &starts)?, slot_tick(rng, &starts)?);
            if a == b {
                continue;
            }
            let (lower, upper) = (a.min(b), a.max(b));
            let liquidity = rng.liquidity();
            modify(&mut pool, &mut arrays, &mut open_pos(lower, upper), liquidity as i128).ok()?;
        }
        (!arrays.is_empty()).then_some(Case { pool, arrays })
    }

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    fn generate() -> String {
        let mut rng = Rng(0x524F_4D45_434C_0001); // "ROMECL" + 1
        let mut rows = Vec::with_capacity(CASES);
        let (mut ok, mut crossed, mut refused, mut capped) = (0usize, 0usize, 0usize, 0usize);
        while rows.len() < CASES {
            let Some(Case { pool, mut arrays }) = build(&mut rng) else { continue };
            let zero_for_one = rng.below(2) == 0;
            let amount = rng.wide();
            let limit = match rng.below(10) {
                0..=3 => if zero_for_one { MIN_SQRT_PRICE } else { MAX_SQRT_PRICE },
                4..=8 => {
                    // A random price on the swap's side of the current one, a tick or between ticks.
                    let t = if zero_for_one {
                        MIN_TICK as i64 + rng.below((pool.current_tick - MIN_TICK + 1) as u64) as i64
                    } else {
                        pool.current_tick as i64 + rng.below((MAX_TICK - pool.current_tick + 1) as u64) as i64
                    };
                    let p = get_sqrt_price_at_tick(t as i32).unwrap();
                    (p + rng.below(3) as u128).clamp(MIN_SQRT_PRICE, MAX_SQRT_PRICE)
                }
                // Sometimes on the wrong side or at the price itself: the program refuses.
                _ => pool.sqrt_price + rng.below(3) as u128 - 1,
            };
            // Sometimes leave one array out: the swap fails if it needs it, runs if it does not.
            let mut given: Vec<i32> = arrays.iter().map(|(s, _)| *s).collect();
            if rng.below(7) == 0 && given.len() > 1 {
                given.remove(rng.below(given.len() as u64) as usize);
            }
            let outcome = swap(&pool, &mut only(&mut arrays.clone(), &given), zero_for_one, amount, limit);
            let expected = match outcome {
                Ok(o) => {
                    ok += 1;
                    crossed += (o.liquidity != pool.liquidity) as usize;
                    // Input left although the limit was not reached: the crossing cap ended the swap.
                    capped += (amount as u128 > o.amount_in as u128 + o.fee as u128 && o.sqrt_price != limit) as usize;
                    format!(
                        "[\"{}\",\"{}\",\"{}\",\"{}\",{},\"{}\"]",
                        o.amount_in, o.fee, o.amount_out, o.sqrt_price, o.current_tick, o.liquidity
                    )
                }
                // The mirrors are BigInt: they have no u64/u128 overflow to refuse, so those cases carry no claim.
                Err(ClmmError::MathOverflow) => "\"skip\"".to_string(),
                Err(e) => {
                    refused += 1;
                    format!("\"{e:?}\"")
                }
            };
            // `Pubkey::new_unique` depends on test order: fixed keys keep the file byte-stable.
            let pool = Pool {
                mint_0: Pubkey::new_from_array([1; 32]),
                mint_1: Pubkey::new_from_array([2; 32]),
                vault_0: Pubkey::new_from_array([3; 32]),
                vault_1: Pubkey::new_from_array([4; 32]),
                ..pool
            };
            let mut pool_bytes = vec![0u8; POOL_LEN];
            pool.pack(&mut pool_bytes);
            let arrays_json: Vec<String> = given
                .iter()
                .map(|s| {
                    let data = &arrays.iter().find(|(a, _)| a == s).unwrap().1;
                    let ticks: Vec<String> = (0..TICK_ARRAY_SIZE)
                        .filter(|slot| slot_initialized(data, *slot))
                        .map(|slot| {
                            let t: Tick = get_tick(data, *s, SPACING, *s + slot as i32 * SPACING as i32).unwrap();
                            format!("[{slot},\"{}\",\"{}\"]", t.liquidity_gross, t.liquidity_net)
                        })
                        .collect();
                    format!("[{s},[{}]]", ticks.join(","))
                })
                .collect();
            rows.push(format!(
                "[\"{}\",[{}],{},\"{}\",\"{}\",{}]",
                hex(&pool_bytes),
                arrays_json.join(","),
                zero_for_one as u8,
                amount,
                limit,
                expected
            ));
        }
        // The file must exercise the walkers: many fills, many crossings, some refusals.
        assert!(ok > CASES / 2, "only {ok} of {CASES} swaps succeeded");
        assert!(crossed > CASES / 10, "only {crossed} swaps crossed a tick");
        assert!(refused > 5, "only {refused} refusals");
        assert!(capped > 10, "only {capped} swaps stopped at the crossing cap with input left");
        format!(
            "{{\"about\":\"rome-dex clmm/src/engine/tests.rs random_mirror_vectors: [pool bytes (hex), arrays [[start, [[slot, liquidityGross, liquidityNet]]]], zeroForOne, amountIn, sqrtPriceLimit, expected [amountIn, fee, amountOut, sqrtPrice, tick, liquidity] | ErrorName | skip]\",\"cases\":[\n{}\n]}}\n",
            rows.join(",\n")
        )
    }

    #[test]
    fn mirror_vector_file_matches_the_engine() {
        let want = generate();
        if std::env::var_os("UPDATE_MIRROR_VECTORS").is_some() {
            std::fs::create_dir_all(std::path::Path::new(PATH).parent().unwrap()).unwrap();
            std::fs::write(PATH, &want).unwrap();
            return;
        }
        let have = std::fs::read_to_string(PATH)
            .expect("contracts/test/vectors/clmm-quote-diff.json is missing: run with UPDATE_MIRROR_VECTORS=1");
        assert!(
            have == want,
            "the engine no longer matches contracts/test/vectors/clmm-quote-diff.json; update sdk/clmm-quote.mjs and \
             app/lib/clmm-quote.ts if the math changed on purpose, then regenerate with UPDATE_MIRROR_VECTORS=1"
        );
    }
}

mod stateful;
