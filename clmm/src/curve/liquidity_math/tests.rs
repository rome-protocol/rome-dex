use super::*;
use crate::curve::tick_math::get_sqrt_price_at_tick;

// At tick 0 (sqrt = 2^64), a full-width delta over exactly one Q64 unit of
// sqrt-price with L = 2^64 yields amount1 = (2^64 · Δ)/2^64 = Δ.
#[test]
fn amount1_basic() {
    let l = Q64; // liquidity 2^64
    let a = Q64;
    let b = Q64 + 1000; // Δsqrt = 1000
    // amount1 = L·Δ/2^64 = 2^64·1000/2^64 = 1000.
    assert_eq!(get_amount_1_delta(a, b, l, false).unwrap(), 1000);
    assert_eq!(get_amount_1_delta(a, b, l, true).unwrap(), 1000);
}

#[test]
fn amount1_rounding_is_pool_favor() {
    let l = 3; // tiny → forces a fractional result
    let a = Q64;
    let b = Q64 + 1; // Δ = 1; amount1 = 3·1/2^64 = 0.00…
    assert_eq!(get_amount_1_delta(a, b, l, false).unwrap(), 0, "floor pays out 0");
    assert_eq!(get_amount_1_delta(a, b, l, true).unwrap(), 1, "ceil charges 1");
}

#[test]
fn amount0_symmetry_and_rounding() {
    // amount0 = L·2^64·Δ/(a·b). With a=2^64,b=2^64+X, L=2^64:
    // = 2^64·2^64·X / (2^64·(2^64+X)) = 2^64·X/(2^64+X) ≈ X for small X.
    let l = Q64;
    let a = Q64;
    let x = 1_000_000u128;
    let b = Q64 + x;
    let down = get_amount_0_delta(a, b, l, false).unwrap();
    let up = get_amount_0_delta(a, b, l, true).unwrap();
    assert!(up >= down, "ceil >= floor");
    assert!(up - down <= 1, "ceil and floor differ by <= 1");
    // ≈ 2^64·X/(2^64+X): slightly below X.
    assert!(down <= x && down > x - 2, "amount0 ≈ X for small X (got {down})");
}

#[test]
fn zero_liquidity_and_equal_bounds() {
    assert_eq!(get_amount_0_delta(Q64, Q64 + 5, 0, true).unwrap(), 0);
    assert_eq!(get_amount_1_delta(Q64, Q64 + 5, 0, true).unwrap(), 0);
    assert_eq!(get_amount_0_delta(Q64, Q64, 100, true).unwrap(), 0);
    assert_eq!(get_amount_1_delta(Q64, Q64, 100, true).unwrap(), 0);
}

#[test]
fn bounds_order_insensitive() {
    let (a, b, l) = (get_sqrt_price_at_tick(-500).unwrap(), get_sqrt_price_at_tick(500).unwrap(), 1_000_000_000u128);
    assert_eq!(get_amount_0_delta(a, b, l, true), get_amount_0_delta(b, a, l, true));
    assert_eq!(get_amount_1_delta(a, b, l, false), get_amount_1_delta(b, a, l, false));
}

#[test]
fn add_delta_checked() {
    assert_eq!(add_liquidity_delta(100, 50).unwrap(), 150);
    assert_eq!(add_liquidity_delta(100, -40).unwrap(), 60);
    assert_eq!(add_liquidity_delta(100, -101), Err(ClmmError::MathOverflow));
    assert_eq!(add_liquidity_delta(u128::MAX, 1), Err(ClmmError::MathOverflow));
}
