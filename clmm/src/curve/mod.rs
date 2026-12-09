//! CLMM math: Q64.64 helpers, tick and sqrt-price conversion, amount deltas, swap step, fee growth.

// `construct_uint!` expands to code that trips these lints.
#![allow(clippy::assign_op_pattern, clippy::manual_div_ceil)]

pub mod fee_math;
pub mod liquidity_math;
pub mod swap_math;
pub mod tick_math;

#[cfg(test)] mod lean_vectors;
#[cfg(test)] mod props;

use {crate::error::ClmmError, spl_math::uint::U256, uint::construct_uint};

construct_uint! {
    /// 512-bit unsigned: the intermediate for the `amount0` delta, which reaches ~320 bits.
    pub struct U512(8);
}

/// `floor(num / denom)`; errors if `denom` is zero or the quotient exceeds `u128`.
pub fn u512_div_floor(num: U512, denom: U512) -> Result<u128, ClmmError> {
    if denom.is_zero() {
        return Err(ClmmError::MathOverflow);
    }
    let q = num / denom;
    if q > U512::from(u128::MAX) {
        return Err(ClmmError::MathOverflow);
    }
    Ok(q.low_u128())
}

/// `ceil(num / denom)`; errors if `denom` is zero or the quotient exceeds `u128`.
pub fn u512_div_ceil(num: U512, denom: U512) -> Result<u128, ClmmError> {
    if denom.is_zero() {
        return Err(ClmmError::MathOverflow);
    }
    let q = (num + (denom - U512::from(1u8))) / denom;
    if q > U512::from(u128::MAX) {
        return Err(ClmmError::MathOverflow);
    }
    Ok(q.low_u128())
}

/// Fractional bits of a Q64.64 price.
pub const Q64_RESOLUTION: u32 = 64;
/// `1.0` in Q64.64.
pub const Q64: u128 = 1u128 << 64;
/// Fee denominator: fees are in pips (1e-6).
pub const FEE_DENOM: u128 = 1_000_000;

/// `floor(a * b / 2^64)` with a 256-bit intermediate.
pub fn mul_shift_q64(a: u128, b: u128) -> Result<u128, ClmmError> {
    let p = (U256::from(a) * U256::from(b)) >> Q64_RESOLUTION;
    u128::try_from(p).map_err(|_| ClmmError::MathOverflow)
}

/// `floor(a * b / denom)` with a 256-bit intermediate.
pub fn mul_div_floor(a: u128, b: u128, denom: u128) -> Result<u128, ClmmError> {
    if denom == 0 {
        return Err(ClmmError::MathOverflow);
    }
    let q = (U256::from(a) * U256::from(b)) / U256::from(denom);
    u128::try_from(q).map_err(|_| ClmmError::MathOverflow)
}

/// `ceil(a * b / denom)` with a 256-bit intermediate.
pub fn mul_div_ceil(a: u128, b: u128, denom: u128) -> Result<u128, ClmmError> {
    if denom == 0 {
        return Err(ClmmError::MathOverflow);
    }
    let num = U256::from(a) * U256::from(b);
    let d = U256::from(denom);
    let q = (num + (d - U256::from(1u8))) / d;
    u128::try_from(q).map_err(|_| ClmmError::MathOverflow)
}
