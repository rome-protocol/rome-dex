use super::*;

// (tick, expected sqrt_price) — EXACT, from the ratios-path generator.
const VEC: &[(i32, u128)] = &[
    (0, 18446744073709551616),
    (1, 18447666387855959850),
    (-1, 18445821805675392312),
    (10, 18455969290605290415),
    (-10, 18437523468038800970),
    (100, 18539204128674405694),
    (-100, 18354745142194483680),
    (1000, 19392480388906835027),
    (-1000, 17547129613991599912),
    (10000, 30412779051191529115),
    (-10000, 11188795550323333171),
    (100000, 2737055259406564611100),
    (-100000, 124324258982888375),
    (443636, 79226673515399013880257568879),
    (-443636, 4295048016),
];

#[test]
fn exact_reference_vectors() {
    for &(t, want) in VEC {
        assert_eq!(get_sqrt_price_at_tick(t).unwrap(), want, "tick {t}");
    }
}

#[test]
fn tick_zero_is_one() {
    assert_eq!(get_sqrt_price_at_tick(0).unwrap(), Q64);
}

// GENUINELY independent oracle: f64 float math (`sqrt(1.0001^tick)·2^64`) is a
// different code path from the integer bit-decomposition, so agreement is
// NOT circular. The tolerance (1e-7 relative) sits far above f64's ~1e-10
// accumulation over |tick| up to 443636, yet far below the ≥1e-6 error a
// WRONG magic constant would produce — this is the real guard against a
// constant regression. (The prior VEC_INDEP was a second *integer* path that
// shared the code's floor-error and asserted a vacuous ppb bound; replaced.)
#[test]
fn matches_float_oracle() {
    for t in (MIN_TICK..=MAX_TICK).step_by(521) {
        let got = get_sqrt_price_at_tick(t).unwrap() as f64;
        let want = (1.0001_f64).powi(t).sqrt() * 2f64.powi(64);
        let rel = (got - want).abs() / want;
        assert!(rel < 1e-7, "tick {t}: got {got:.3e} vs oracle {want:.3e} rel {rel:.2e}");
    }
}

#[test]
fn bounds_and_out_of_range() {
    assert_eq!(get_sqrt_price_at_tick(MIN_TICK).unwrap(), MIN_SQRT_PRICE);
    assert_eq!(get_sqrt_price_at_tick(MAX_TICK).unwrap(), MAX_SQRT_PRICE);
    assert_eq!(get_sqrt_price_at_tick(MIN_TICK - 1), Err(ClmmError::TickOutOfBounds));
    assert_eq!(get_sqrt_price_at_tick(MAX_TICK + 1), Err(ClmmError::TickOutOfBounds));
}

#[test]
fn monotonic_increasing() {
    let mut prev = 0u128;
    let mut t = MIN_TICK;
    while t <= MAX_TICK {
        let v = get_sqrt_price_at_tick(t).unwrap();
        assert!(v > prev, "not monotonic at {t}");
        prev = v;
        t += 97;
    }
}

#[test]
fn symmetry_product_is_two_pow_128() {
    // sqrt(t) * sqrt(-t) ≈ 2^128 (price·1/price). Within rounding tolerance.
    for &t in &[1, 10, 100, 1000, 50000, 400000] {
        let a = get_sqrt_price_at_tick(t).unwrap();
        let b = get_sqrt_price_at_tick(-t).unwrap();
        let prod = U256::from(a) * U256::from(b);
        let target = U256::from(1u8) << 128;
        let diff = if prod > target { prod - target } else { target - prod };
        // relative tolerance ~1e-9 of 2^128
        let tol = target / U256::from(1_000_000_000u64);
        assert!(diff <= tol, "symmetry off at tick {t}");
    }
}

#[test]
fn tick_at_sqrt_price_round_trips() {
    for &t in &[MIN_TICK, -100000, -1000, -1, 0, 1, 1000, 100000, MAX_TICK - 1] {
        let sp = get_sqrt_price_at_tick(t).unwrap();
        let back = get_tick_at_sqrt_price(sp).unwrap();
        // back is the largest tick with sqrt<=sp, so it must equal t.
        assert_eq!(back, t, "round-trip tick {t}");
        // and one above must exceed sp.
        if t < MAX_TICK {
            assert!(get_sqrt_price_at_tick(t + 1).unwrap() > sp);
        }
    }
}

/// Monotonicity, the band edges and the exact inverse over EVERY tick of the band (887,273 of them), not a sample: `get_sqrt_price_at_tick` is
/// strictly increasing, hits both band-edge constants, and `get_tick_at_sqrt_price` is its exact inverse
/// (`t` at `sqrt(t)` and at `sqrt(t+1) - 1`, so `sqrt(t) <= p < sqrt(t+1)` selects `t`). The sweep runs on
/// all cores; the CI step runs it in release mode and reports the runtime:
/// `cargo test --lib --locked --release exhaustive_tick_sweep -- --ignored --nocapture`.
#[test]
#[ignore = "exhaustive (887,273 ticks): run by the explicit CI step, not by the default test run"]
fn exhaustive_tick_sweep() {
    let started = std::time::Instant::now();
    assert_eq!(MAX_TICK - MIN_TICK + 1, 887_273);
    assert_eq!(get_sqrt_price_at_tick(MIN_TICK).unwrap(), MIN_SQRT_PRICE);
    assert_eq!(get_sqrt_price_at_tick(MAX_TICK).unwrap(), MAX_SQRT_PRICE);
    assert_eq!(get_tick_at_sqrt_price(MIN_SQRT_PRICE), Ok(MIN_TICK));
    assert_eq!(get_tick_at_sqrt_price(MAX_SQRT_PRICE), Ok(MAX_TICK));
    assert_eq!(get_tick_at_sqrt_price(MIN_SQRT_PRICE - 1), Err(ClmmError::SqrtPriceOutOfBounds));
    assert_eq!(get_tick_at_sqrt_price(MAX_SQRT_PRICE + 1), Err(ClmmError::SqrtPriceOutOfBounds));

    let threads = std::thread::available_parallelism().map_or(4, |n| n.get()) as i32;
    let total = MAX_TICK - MIN_TICK; // the number of adjacent pairs
    let chunk = total / threads + 1;
    let checked: i64 = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..threads)
            .map(|i| {
                scope.spawn(move || {
                    // Pairs (t, t+1) for t in [lo, hi): each thread owns its pairs, so every pair is checked once.
                    let lo = MIN_TICK + i * chunk;
                    let hi = (lo + chunk).min(MAX_TICK);
                    let mut count = 0i64;
                    let mut prev = if lo < hi { get_sqrt_price_at_tick(lo).unwrap() } else { 0 };
                    for t in lo..hi {
                        let next = get_sqrt_price_at_tick(t + 1).unwrap();
                        assert!(next > prev, "not strictly increasing between {t} and {}", t + 1);
                        // The inverse at the tick's own price and at the last price before the next tick.
                        assert_eq!(get_tick_at_sqrt_price(prev), Ok(t), "tick at sqrt({t})");
                        assert_eq!(get_tick_at_sqrt_price(next - 1), Ok(t), "tick at sqrt({}) - 1", t + 1);
                        prev = next;
                        count += 1;
                    }
                    count
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).sum()
    });
    assert_eq!(checked, total as i64, "every adjacent pair of ticks was checked");
    // The last tick has no successor: its own price maps back to it (checked above at the band top).
    eprintln!(
        "exhaustive_tick_sweep: {} ticks, {} threads, {:.1?}",
        total + 1,
        threads,
        started.elapsed()
    );
}
