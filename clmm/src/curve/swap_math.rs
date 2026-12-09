//! Exact-in swap step within one tick range. Input rounds up, output rounds down.

use {
    super::{
        liquidity_math::{get_amount_0_delta, get_amount_1_delta},
        mul_div_ceil, mul_div_floor, u512_div_ceil, U512, FEE_DENOM,
    },
    crate::error::ClmmError,
};

/// Sqrt-price after `amount` of token0 comes in (falls); rounds up.
pub fn next_sqrt_price_from_amount_0_in(
    sqrt_price: u128,
    liquidity: u128,
    amount: u128,
) -> Result<u128, ClmmError> {
    if amount == 0 {
        return Ok(sqrt_price);
    }
    if liquidity == 0 {
        return Err(ClmmError::ZeroLiquidity);
    }
    let numerator1 = U512::from(liquidity) << 64;
    let denom = numerator1 + U512::from(amount) * U512::from(sqrt_price);
    let num = numerator1 * U512::from(sqrt_price);
    u512_div_ceil(num, denom)
}

/// Sqrt-price after `amount` of token1 comes in (rises); rounds down.
pub fn next_sqrt_price_from_amount_1_in(
    sqrt_price: u128,
    liquidity: u128,
    amount: u128,
) -> Result<u128, ClmmError> {
    if amount == 0 {
        return Ok(sqrt_price);
    }
    if liquidity == 0 {
        return Err(ClmmError::ZeroLiquidity);
    }
    let quotient = mul_div_floor(amount, 1u128 << 64, liquidity)?;
    sqrt_price.checked_add(quotient).ok_or(ClmmError::MathOverflow)
}

/// Result of one swap step.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SwapStep {
    /// Sqrt-price after the step.
    pub sqrt_price_next: u128,
    /// Input consumed (excludes fee).
    pub amount_in: u128,
    /// Output produced.
    pub amount_out: u128,
    /// Fee taken (input token).
    pub fee_amount: u128,
}

/// Steps from `sqrt_current` toward `sqrt_target`, consuming at most `amount_remaining` (fee included).
/// Direction: `sqrt_current >= sqrt_target` is token0 in.
pub fn compute_swap_step(
    sqrt_current: u128,
    sqrt_target: u128,
    liquidity: u128,
    amount_remaining: u128,
    fee_pips: u32,
) -> Result<SwapStep, ClmmError> {
    let zero_for_one = sqrt_current >= sqrt_target;
    let fee = fee_pips as u128;
    if fee >= FEE_DENOM {
        return Err(ClmmError::MathOverflow);
    }

    let amount_less_fee = mul_div_floor(amount_remaining, FEE_DENOM - fee, FEE_DENOM)?;
    let amount_in_to_target = if zero_for_one {
        get_amount_0_delta(sqrt_target, sqrt_current, liquidity, true)?
    } else {
        get_amount_1_delta(sqrt_current, sqrt_target, liquidity, true)?
    };

    let reached_target = amount_less_fee >= amount_in_to_target;
    let sqrt_price_next = if reached_target {
        sqrt_target
    } else if zero_for_one {
        next_sqrt_price_from_amount_0_in(sqrt_current, liquidity, amount_less_fee)?
    } else {
        next_sqrt_price_from_amount_1_in(sqrt_current, liquidity, amount_less_fee)?
    };

    let (amount_in, amount_out) = if zero_for_one {
        let ain = if reached_target {
            amount_in_to_target
        } else {
            get_amount_0_delta(sqrt_price_next, sqrt_current, liquidity, true)?
        };
        let aout = get_amount_1_delta(sqrt_price_next, sqrt_current, liquidity, false)?;
        (ain, aout)
    } else {
        let ain = if reached_target {
            amount_in_to_target
        } else {
            get_amount_1_delta(sqrt_current, sqrt_price_next, liquidity, true)?
        };
        let aout = get_amount_0_delta(sqrt_current, sqrt_price_next, liquidity, false)?;
        (ain, aout)
    };

    // Short of the target the fee is the rest of the input; at the target it is pro rata, rounded up.
    let fee_amount = if !reached_target {
        amount_remaining.checked_sub(amount_in).ok_or(ClmmError::MathOverflow)?
    } else {
        mul_div_ceil(amount_in, fee, FEE_DENOM - fee)?
    };

    Ok(SwapStep { sqrt_price_next, amount_in, amount_out, fee_amount })
}

#[cfg(test)] mod tests;
