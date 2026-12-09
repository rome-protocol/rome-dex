//! Token amounts for a liquidity range. `round_up` is true for amounts paid in, false for amounts paid out.

use {
    super::{mul_shift_q64, u512_div_ceil, u512_div_floor, Q64, U512},
    crate::error::ClmmError,
};

/// `L * 2^64 * (hi - lo) / (lo * hi)`; the bounds may be in either order.
pub fn get_amount_0_delta(
    sqrt_a: u128,
    sqrt_b: u128,
    liquidity: u128,
    round_up: bool,
) -> Result<u128, ClmmError> {
    let (lo, hi) = if sqrt_a <= sqrt_b { (sqrt_a, sqrt_b) } else { (sqrt_b, sqrt_a) };
    if lo == 0 {
        return Err(ClmmError::SqrtPriceOutOfBounds);
    }
    if liquidity == 0 || hi == lo {
        return Ok(0);
    }
    let num = (U512::from(liquidity) << 64) * U512::from(hi - lo);
    let denom = U512::from(lo) * U512::from(hi);
    if round_up {
        u512_div_ceil(num, denom)
    } else {
        u512_div_floor(num, denom)
    }
}

/// `L * (hi - lo) / 2^64`; the bounds may be in either order.
pub fn get_amount_1_delta(
    sqrt_a: u128,
    sqrt_b: u128,
    liquidity: u128,
    round_up: bool,
) -> Result<u128, ClmmError> {
    let (lo, hi) = if sqrt_a <= sqrt_b { (sqrt_a, sqrt_b) } else { (sqrt_b, sqrt_a) };
    if liquidity == 0 || hi == lo {
        return Ok(0);
    }
    if round_up {
        let num = U512::from(liquidity) * U512::from(hi - lo);
        let denom = U512::from(Q64);
        u512_div_ceil(num, denom)
    } else {
        mul_shift_q64(liquidity, hi - lo)
    }
}

/// `liquidity + delta`, checked.
pub fn add_liquidity_delta(liquidity: u128, delta: i128) -> Result<u128, ClmmError> {
    if delta >= 0 {
        liquidity.checked_add(delta as u128).ok_or(ClmmError::MathOverflow)
    } else {
        liquidity
            .checked_sub(delta.unsigned_abs())
            .ok_or(ClmmError::MathOverflow)
    }
}

#[cfg(test)] mod tests;
