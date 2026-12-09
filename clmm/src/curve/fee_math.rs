//! Fee growth per unit of liquidity (Q64.64). Counters wrap by design: only wrapped deltas are meaningful.

use {super::mul_div_floor, crate::error::ClmmError};

/// Growth added by `fee_amount` over `liquidity`; rounds down.
pub fn fee_growth_delta(fee_amount: u128, liquidity: u128) -> Result<u128, ClmmError> {
    if liquidity == 0 {
        return Err(ClmmError::ZeroLiquidity);
    }
    mul_div_floor(fee_amount, 1u128 << 64, liquidity)
}

/// Growth inside `[tick_lower, tick_upper]` at `tick_current`: `global - below - above`, wrapping.
pub fn fee_growth_inside(
    tick_lower: i32,
    tick_upper: i32,
    tick_current: i32,
    fee_growth_global: u128,
    lower_fee_growth_outside: u128,
    upper_fee_growth_outside: u128,
) -> u128 {
    let below = if tick_current >= tick_lower {
        lower_fee_growth_outside
    } else {
        fee_growth_global.wrapping_sub(lower_fee_growth_outside)
    };
    let above = if tick_current < tick_upper {
        upper_fee_growth_outside
    } else {
        fee_growth_global.wrapping_sub(upper_fee_growth_outside)
    };
    fee_growth_global.wrapping_sub(below).wrapping_sub(above)
}

/// Tokens owed since the last checkpoint: `liquidity * (now - last) / 2^64`, rounded down.
pub fn fees_owed(
    liquidity: u128,
    fee_growth_inside_now: u128,
    fee_growth_inside_last: u128,
) -> Result<u128, ClmmError> {
    let delta = fee_growth_inside_now.wrapping_sub(fee_growth_inside_last);
    mul_div_floor(liquidity, delta, 1u128 << 64)
}

#[cfg(test)] mod tests;
