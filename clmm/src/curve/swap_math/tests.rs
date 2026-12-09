use super::*;
use crate::curve::{tick_math::get_sqrt_price_at_tick, Q64};

#[test]
fn next_price_from_0_in_falls() {
    let n = next_sqrt_price_from_amount_0_in(Q64, Q64, 1000).unwrap();
    assert!(n < Q64, "adding token0 lowers price");
}

#[test]
fn next_price_from_1_in_rises() {
    let n = next_sqrt_price_from_amount_1_in(Q64, Q64, 1000).unwrap();
    assert!(n > Q64, "adding token1 raises price");
}

#[test]
fn next_price_zero_amount_is_noop() {
    assert_eq!(next_sqrt_price_from_amount_0_in(Q64, Q64, 0).unwrap(), Q64);
    assert_eq!(next_sqrt_price_from_amount_1_in(Q64, Q64, 0).unwrap(), Q64);
}

#[test]
fn step_reaches_target_when_input_ample() {
    // one_for_zero: current below target, plenty of token1 in.
    let cur = get_sqrt_price_at_tick(0).unwrap();
    let tgt = get_sqrt_price_at_tick(120).unwrap();
    let l = 1_000_000_000_000u128;
    let s = compute_swap_step(cur, tgt, l, u64::MAX as u128, 3000).unwrap();
    assert_eq!(s.sqrt_price_next, tgt, "ample input crosses to target");
    assert!(s.amount_in > 0 && s.amount_out > 0);
    // fee is the pro-rata fee on amount_in at 0.30%.
    assert!(s.fee_amount > 0);
}

#[test]
fn step_partial_consumes_all_remaining() {
    // Small input that can't reach the target: stops short, in+fee == remaining.
    let cur = get_sqrt_price_at_tick(0).unwrap();
    let tgt = get_sqrt_price_at_tick(10000).unwrap();
    let l = 1_000_000_000_000u128;
    let remaining = 1_000_000u128;
    let s = compute_swap_step(cur, tgt, l, remaining, 3000).unwrap();
    assert!(s.sqrt_price_next > cur && s.sqrt_price_next < tgt, "stops short of target");
    assert_eq!(s.amount_in + s.fee_amount, remaining, "partial step consumes all input");
    assert!(s.amount_out > 0);
}

#[test]
fn step_never_returns_more_out_than_reserves_allow() {
    // amount_out (round-down) must not exceed the exact amount1 over the move.
    let cur = get_sqrt_price_at_tick(0).unwrap();
    let tgt = get_sqrt_price_at_tick(60).unwrap();
    let l = 5_000_000_000u128;
    let s = compute_swap_step(cur, tgt, l, u64::MAX as u128, 500).unwrap();
    let exact_out = get_amount_1_delta(cur, s.sqrt_price_next, l, false).unwrap();
    assert!(s.amount_out <= exact_out, "pool never over-pays output");
}

#[test]
fn zero_for_one_direction_detected() {
    let hi = get_sqrt_price_at_tick(100).unwrap();
    let lo = get_sqrt_price_at_tick(-100).unwrap();
    // current above target → token0 in → price falls toward target.
    let s = compute_swap_step(hi, lo, 1_000_000_000u128, u64::MAX as u128, 3000).unwrap();
    assert_eq!(s.sqrt_price_next, lo);
    assert!(s.sqrt_price_next < hi);
}
