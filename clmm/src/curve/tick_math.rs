//! Tick and sqrt-price conversion (Q64.64): `sqrt_price(tick) = sqrt(1.0001)^tick`.

use {super::Q64, crate::error::ClmmError, spl_math::uint::U256};

/// Minimum usable tick.
pub const MIN_TICK: i32 = -443636;
/// Maximum usable tick.
pub const MAX_TICK: i32 = 443636;
/// `sqrt_price` at [`MIN_TICK`].
pub const MIN_SQRT_PRICE: u128 = 4295048016;
/// `sqrt_price` at [`MAX_TICK`].
pub const MAX_SQRT_PRICE: u128 = 79226673515399013880257568879;

/// `SQRT_RATIOS[0]` is `floor(sqrt(1.0001) * 2^64)`; each next entry is the one before it squared, divided by 2^64 and
/// rounded down. So entry `i` is a chain of `i` rounded-down squarings, at or below `sqrt(1.0001)^(2^i) * 2^64`, not that
/// value correctly rounded (`formal/README.md`, "What the table of constants is").
const SQRT_RATIOS: [u128; 20] = [
    18447666387855959850,
    18448588748116922569,
    18450433606991734259,
    18454123878217468671,
    18461506635090006683,
    18476281010653910107,
    18505865242158249966,
    18565175891880433370,
    18684368066214940275,
    18925053041275764047,
    19415764168677885645,
    20435687552633174797,
    22639080592224297029,
    27784196929998385068,
    41848122137994941923,
    94936283578220170147,
    488590176327620415397,
    12941056668319120408908,
    9078618265828695359366874,
    4468068147272989105925714484762,
];

#[inline]
fn mul_shift(acc: u128, ratio: u128) -> Result<u128, ClmmError> {
    let p = (U256::from(acc) * U256::from(ratio)) >> 64;
    u128::try_from(p).map_err(|_| ClmmError::MathOverflow)
}

/// `sqrt_price` at `tick`; `TickOutOfBounds` outside `[MIN_TICK, MAX_TICK]`.
pub fn get_sqrt_price_at_tick(tick: i32) -> Result<u128, ClmmError> {
    if !(MIN_TICK..=MAX_TICK).contains(&tick) {
        return Err(ClmmError::TickOutOfBounds);
    }
    let abs = tick.unsigned_abs();
    let mut r: u128 = Q64;
    let mut bit = 0u32;
    while bit < 20 {
        if (abs >> bit) & 1 == 1 {
            r = mul_shift(r, SQRT_RATIOS[bit as usize])?;
        }
        bit += 1;
    }
    if tick < 0 {
        // 2^128 does not fit u128, so divide in U256.
        let inv = (U256::from(1u8) << 128) / U256::from(r);
        r = u128::try_from(inv).map_err(|_| ClmmError::MathOverflow)?;
    }
    Ok(r)
}

/// Largest `tick` with `get_sqrt_price_at_tick(tick) <= sqrt_price`, by binary search.
pub fn get_tick_at_sqrt_price(sqrt_price: u128) -> Result<i32, ClmmError> {
    if !(MIN_SQRT_PRICE..=MAX_SQRT_PRICE).contains(&sqrt_price) {
        return Err(ClmmError::SqrtPriceOutOfBounds);
    }
    let (mut lo, mut hi) = (MIN_TICK, MAX_TICK);
    while lo < hi {
        // Upper midpoint: converges to the largest satisfying tick.
        let mid = lo + (hi - lo + 1) / 2;
        if get_sqrt_price_at_tick(mid)? <= sqrt_price {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    Ok(lo)
}

#[cfg(test)] mod tests;
