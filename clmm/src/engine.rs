//! Swap loop and position-modify transition, over plain state structs and raw tick-array buffers.

use {
    crate::{
        curve::{
            fee_math::fee_growth_delta,
            liquidity_math::{add_liquidity_delta, get_amount_0_delta, get_amount_1_delta},
            swap_math::compute_swap_step,
            tick_math::{
                get_sqrt_price_at_tick, get_tick_at_sqrt_price, MAX_SQRT_PRICE, MAX_TICK,
                MIN_SQRT_PRICE, MIN_TICK,
            },
        },
        error::ClmmError,
        state::{
            array_has_initialized_tick, fee_growth_inside_from_ticks, get_tick, set_tick,
            slot_initialized, tick_array_start_index, Pool, Position, Tick, TICK_ARRAY_SIZE,
        },
    },
};

/// A mutable view of one tick-array account's data (header and ticks).
pub struct ArrayRefMut<'a> {
    /// The array's start tick index, validated by the caller.
    pub start: i32,
    /// The account data.
    pub data: &'a mut [u8],
}

/// Outcome of an exact-in swap over the pool.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SwapOutcome {
    /// Input consumed, excluding the fee.
    pub amount_in: u64,
    /// Fee taken, in the input token.
    pub fee: u64,
    /// Output produced.
    pub amount_out: u64,
    /// Pool sqrt-price after the swap.
    pub sqrt_price: u128,
    /// Pool current tick after the swap.
    pub current_tick: i32,
    /// In-range liquidity after the swap.
    pub liquidity: u128,
    /// Updated `fee_growth_global` for the INPUT-side token (wrapping).
    pub fee_growth_global_in: u128,
}

/// Cap on initialized ticks crossed in one swap; reaching it may end the swap with input left.
const MAX_CROSSINGS_PER_SWAP: u32 = 16;

/// Exact-in swap across ticks. `arrays` holds the tick arrays the path reads, in any order: the pool's bitmap
/// says which arrays hold an initialized tick, and the swap moves over the rest without them (liquidity is
/// constant there). An array with its bit set that the walk needs and `arrays` lacks is
/// [`ClmmError::InvalidTickArraySequence`], so no initialized tick is skipped; an array wholly past
/// `sqrt_price_limit` is not needed. Stops early at
/// `sqrt_price_limit` or [`MAX_CROSSINGS_PER_SWAP`].
pub fn swap(
    pool: &Pool,
    arrays: &mut [ArrayRefMut],
    zero_for_one: bool,
    amount_in: u64,
    sqrt_price_limit: u128,
) -> Result<SwapOutcome, ClmmError> {
    if amount_in == 0 {
        return Err(ClmmError::ZeroLiquidity);
    }
    // The limit lies strictly on the swap's side of the price, inside the band.
    let valid_limit = if zero_for_one {
        (MIN_SQRT_PRICE..pool.sqrt_price).contains(&sqrt_price_limit)
    } else {
        sqrt_price_limit > pool.sqrt_price && sqrt_price_limit <= MAX_SQRT_PRICE
    };
    if !valid_limit {
        return Err(ClmmError::SqrtPriceOutOfBounds);
    }

    let spacing = pool.tick_spacing;

    let mut sqrt_price = pool.sqrt_price;
    let mut tick = pool.current_tick;
    let mut liquidity = pool.liquidity;
    let mut fee_growth_in = if zero_for_one {
        pool.fee_growth_global_0
    } else {
        pool.fee_growth_global_1
    };
    let mut remaining = amount_in as u128;
    let mut total_in = 0u128;
    let mut total_out = 0u128;
    let mut total_fee = 0u128;
    let mut crossings = 0u32;

    while remaining > 0 && sqrt_price != sqrt_price_limit {
        let step_start = sqrt_price;
        let (next_tick, initialized) = next_target(pool, arrays, tick, zero_for_one, sqrt_price_limit)?;
        let target_sqrt = get_sqrt_price_at_tick(next_tick.clamp(MIN_TICK, MAX_TICK))?;
        let clamped = if zero_for_one {
            target_sqrt.max(sqrt_price_limit)
        } else {
            target_sqrt.min(sqrt_price_limit)
        };

        if liquidity == 0 {
            // No liquidity: the price jumps to the target and nothing fills.
            sqrt_price = clamped;
        } else {
            let step = compute_swap_step(sqrt_price, clamped, liquidity, remaining, pool.fee_pips)?;
            remaining = remaining
                .checked_sub(
                    step.amount_in
                        .checked_add(step.fee_amount)
                        .ok_or(ClmmError::MathOverflow)?,
                )
                .ok_or(ClmmError::MathOverflow)?;
            total_in = total_in.checked_add(step.amount_in).ok_or(ClmmError::MathOverflow)?;
            total_out = total_out.checked_add(step.amount_out).ok_or(ClmmError::MathOverflow)?;
            total_fee = total_fee.checked_add(step.fee_amount).ok_or(ClmmError::MathOverflow)?;
            if step.fee_amount > 0 {
                fee_growth_in =
                    fee_growth_in.wrapping_add(fee_growth_delta(step.fee_amount, liquidity)?);
            }
            sqrt_price = step.sqrt_price_next;
        }

        if sqrt_price == target_sqrt {
            if initialized {
                let arr = array_for(arrays, next_tick, spacing)?;
                let mut t = get_tick(arr.data, arr.start, spacing, next_tick)?;
                let (g0, g1) = if zero_for_one {
                    (fee_growth_in, pool.fee_growth_global_1)
                } else {
                    (pool.fee_growth_global_0, fee_growth_in)
                };
                let net = t.cross(g0, g1);
                set_tick(arr.data, arr.start, spacing, next_tick, &t)?;
                let signed = if zero_for_one {
                    net.checked_neg().ok_or(ClmmError::MathOverflow)?
                } else {
                    net
                };
                liquidity = add_liquidity_delta(liquidity, signed)?;
                crossings += 1;
            }
            tick = if zero_for_one { next_tick - 1 } else { next_tick };
            // Break only after the cross, so the price never rests on an uncrossed tick.
            if crossings >= MAX_CROSSINGS_PER_SWAP {
                break;
            }
        } else if sqrt_price != step_start {
            // A step that did not move keeps the tick the last crossing set.
            tick = get_tick_at_sqrt_price(sqrt_price)?;
        }
    }

    Ok(SwapOutcome {
        amount_in: u64::try_from(total_in).map_err(|_| ClmmError::MathOverflow)?,
        fee: u64::try_from(total_fee).map_err(|_| ClmmError::MathOverflow)?,
        amount_out: u64::try_from(total_out).map_err(|_| ClmmError::MathOverflow)?,
        sqrt_price,
        // At the band edges the boundary can lie past the usable range; keep the stored tick in it.
        current_tick: tick.clamp(MIN_TICK, MAX_TICK),
        liquidity,
        fee_growth_global_in: fee_growth_in,
    })
}

/// The provided array holding `tick`.
fn array_for<'a, 'b>(
    arrays: &'a mut [ArrayRefMut<'b>],
    tick: i32,
    spacing: u16,
) -> Result<&'a mut ArrayRefMut<'b>, ClmmError> {
    let start = tick_array_start_index(tick, spacing);
    arrays
        .iter_mut()
        .find(|a| a.start == start)
        .ok_or(ClmmError::InvalidTickArraySequence)
}

/// Next spacing-aligned tick to step toward from `tick` (exclusive going up, inclusive going down), and
/// whether it is initialized. With no initialized tick left in the direction it is the band edge, not
/// initialized. The array under the price is read only if its bit is set; every later array is found
/// through the bitmap, and one that is needed but not provided is [`ClmmError::InvalidTickArraySequence`],
/// unless it lies wholly past `sqrt_price_limit`.
fn next_target(
    pool: &Pool,
    arrays: &[ArrayRefMut],
    tick: i32,
    zero_for_one: bool,
    sqrt_price_limit: u128,
) -> Result<(i32, bool), ClmmError> {
    let sp = pool.tick_spacing as i32;
    let span = TICK_ARRAY_SIZE as i32 * sp;
    let aligned = tick.div_euclid(sp) * sp;
    let mut cand = if zero_for_one { aligned } else { aligned + sp };
    let mut start = tick_array_start_index(cand, pool.tick_spacing);
    loop {
        if pool.array_initialized(start) {
            let Some(arr) = arrays.iter().find(|a| a.start == start) else {
                let near = get_sqrt_price_at_tick(cand.clamp(MIN_TICK, MAX_TICK))?;
                if (zero_for_one && near < sqrt_price_limit) || (!zero_for_one && near > sqrt_price_limit) {
                    return Ok((if zero_for_one { MIN_TICK } else { MAX_TICK }, false));
                }
                return Err(ClmmError::InvalidTickArraySequence);
            };
            let slot = ((cand - start) / sp) as usize;
            let found = if zero_for_one {
                (0..=slot).rev().find(|s| slot_initialized(arr.data, *s))
            } else {
                (slot..TICK_ARRAY_SIZE).find(|s| slot_initialized(arr.data, *s))
            };
            if let Some(s) = found {
                return Ok((start + s as i32 * sp, true));
            }
        }
        match pool.next_initialized_array(start, zero_for_one) {
            Some(next) => {
                start = next;
                cand = if zero_for_one { next + span - sp } else { next };
            }
            None => return Ok((if zero_for_one { MIN_TICK } else { MAX_TICK }, false)),
        }
    }
}

/// Token amounts for `liquidity` over `[tick_lower, tick_upper]` at the current price. `round_up`
/// is true for amounts paid in, false for amounts paid out.
pub fn amounts_for_liquidity(
    sqrt_price: u128,
    current_tick: i32,
    tick_lower: i32,
    tick_upper: i32,
    liquidity: u128,
    round_up: bool,
) -> Result<(u128, u128), ClmmError> {
    let sqrt_lower = get_sqrt_price_at_tick(tick_lower)?;
    let sqrt_upper = get_sqrt_price_at_tick(tick_upper)?;
    if current_tick < tick_lower {
        // Above the price: all token0.
        Ok((
            get_amount_0_delta(sqrt_lower, sqrt_upper, liquidity, round_up)?,
            0,
        ))
    } else if current_tick < tick_upper {
        // In range: token0 above the price, token1 below it.
        Ok((
            get_amount_0_delta(sqrt_price, sqrt_upper, liquidity, round_up)?,
            get_amount_1_delta(sqrt_lower, sqrt_price, liquidity, round_up)?,
        ))
    } else {
        // Below the price: all token1.
        Ok((
            0,
            get_amount_1_delta(sqrt_lower, sqrt_upper, liquidity, round_up)?,
        ))
    }
}

/// Move a pool that no position holds liquidity in to `sqrt_price`. With no liquidity no tick is
/// initialized, so no tick, fee or position state depends on the price.
pub fn set_price(pool: &mut Pool, sqrt_price: u128) -> Result<(), ClmmError> {
    if pool.position_liquidity != 0 {
        return Err(ClmmError::InvalidParams);
    }
    if !(MIN_SQRT_PRICE..=MAX_SQRT_PRICE).contains(&sqrt_price) {
        return Err(ClmmError::SqrtPriceOutOfBounds);
    }
    pool.current_tick = get_tick_at_sqrt_price(sqrt_price)?;
    pool.sqrt_price = sqrt_price;
    Ok(())
}

/// Apply a liquidity delta to a position and, if in range, the pool. Returns the token amounts to
/// move: in for a positive delta, out for a negative one.
///
/// `arrays` holds the array(s) containing the bounds, in any order: one if they share an array.
pub fn modify_position(
    pool: &mut Pool,
    position: &mut Position,
    arrays: &mut [ArrayRefMut],
    liquidity_delta: i128,
) -> Result<(u128, u128), ClmmError> {
    let spacing = pool.tick_spacing;
    let (tl, tu) = (position.tick_lower, position.tick_upper);

    // Fails before any tick changes if the delta removes more than the position holds.
    let new_position_liquidity = add_liquidity_delta(position.liquidity, liquidity_delta)?;

    let update_tick = |arrays: &mut [ArrayRefMut],
                           tick: i32,
                           is_upper: bool|
     -> Result<(Tick, bool), ClmmError> {
        let want = tick_array_start_index(tick, spacing);
        let arr = arrays
            .iter_mut()
            .find(|a| a.start == want)
            .ok_or(ClmmError::InvalidTickArraySequence)?;
        let mut t = get_tick(arr.data, arr.start, spacing, tick)?;
        let flipped = t.update(
            liquidity_delta,
            is_upper,
            tick,
            pool.current_tick,
            pool.fee_growth_global_0,
            pool.fee_growth_global_1,
        )?;
        set_tick(arr.data, arr.start, spacing, tick, &t)?;
        Ok((t, flipped))
    };
    let (lower, lower_flipped) = update_tick(arrays, tl, false)?;
    let (upper, upper_flipped) = update_tick(arrays, tu, true)?;

    // Fees are read before any tick is cleared; clearing first would over-credit the position.
    let (inside_0, inside_1) = fee_growth_inside_from_ticks(
        &lower,
        &upper,
        tl,
        tu,
        pool.current_tick,
        pool.fee_growth_global_0,
        pool.fee_growth_global_1,
    );
    position.update_fees(inside_0, inside_1)?;
    position.liquidity = new_position_liquidity;
    pool.position_liquidity = add_liquidity_delta(pool.position_liquidity, liquidity_delta)?;
    if tl <= pool.current_tick && pool.current_tick < tu {
        pool.liquidity = add_liquidity_delta(pool.liquidity, liquidity_delta)?;
    }

    // Clear boundary ticks that flipped empty, now that fees are checkpointed.
    for (tick, flipped, mut t) in [(tl, lower_flipped, lower), (tu, upper_flipped, upper)] {
        if flipped && !t.is_initialized() {
            t.clear();
            let want = tick_array_start_index(tick, spacing);
            let arr = arrays
                .iter_mut()
                .find(|a| a.start == want)
                .ok_or(ClmmError::InvalidTickArraySequence)?;
            set_tick(arr.data, arr.start, spacing, tick, &t)?;
        }
    }

    // A tick that flipped may have made its array's first or last initialized tick.
    let (lower_start, upper_start) = (
        tick_array_start_index(tl, spacing),
        tick_array_start_index(tu, spacing),
    );
    for (start, flipped) in [(lower_start, lower_flipped), (upper_start, upper_flipped)] {
        if flipped {
            let arr = arrays
                .iter()
                .find(|a| a.start == start)
                .ok_or(ClmmError::InvalidTickArraySequence)?;
            pool.set_array_initialized(start, array_has_initialized_tick(arr.data))?;
        }
    }

    let magnitude = liquidity_delta.unsigned_abs();
    amounts_for_liquidity(
        pool.sqrt_price,
        pool.current_tick,
        tl,
        tu,
        magnitude,
        liquidity_delta >= 0,
    )
}

#[cfg(test)] mod tests;
