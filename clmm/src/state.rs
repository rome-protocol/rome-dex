//! Account layouts (fixed-width little-endian) and tick bookkeeping.
//!
//! Ticks live in tick arrays of [`TICK_ARRAY_SIZE`] slots, read and written in place by byte offset.
//! A tick is initialized iff `liquidity_gross != 0`. The pool keeps a bitmap of the tick arrays that hold
//! at least one initialized tick, so a swap passes over arrays that hold none without their accounts.

use {
    crate::{
        curve::{
            fee_math::{fee_growth_inside, fees_owed},
            liquidity_math::add_liquidity_delta,
            tick_math::{MAX_TICK, MIN_TICK},
        },
        error::ClmmError,
    },
    arrayref::{array_mut_ref, array_ref, array_refs, mut_array_refs},
    solana_program::{program_error::ProgramError, pubkey::Pubkey},
};

/// PDA seed prefix for a pool: `[b"pool", mint_0, mint_1, fee_pips_le]`.
pub const POOL_SEED: &[u8] = b"pool";
/// PDA seed prefix for a tick array: `[b"tick_array", pool, start_tick_index_le]`.
pub const TICK_ARRAY_SEED: &[u8] = b"tick_array";
/// PDA seed prefix for a position: `[b"position", pool, owner, lower_le, upper_le]`.
pub const POSITION_SEED: &[u8] = b"position";

/// Smallest tick spacing of any pool tier; it sets the bitmap size.
pub const MIN_TIER_SPACING: u16 = 8;
/// Bytes of the tick-array bitmap: one bit per array start in `[MIN_TICK, MAX_TICK]` at [`MIN_TIER_SPACING`].
pub const BITMAP_LEN: usize = tick_array_count(MIN_TIER_SPACING).div_ceil(8);
/// Serialized length of a [`Pool`] account.
pub const POOL_LEN: usize = 220 + BITMAP_LEN;
/// Serialized length of a [`Position`] account.
pub const POSITION_LEN: usize = 138;
/// Serialized length of one [`Tick`].
pub const TICK_LEN: usize = 64;
/// Tick slots per tick array.
pub const TICK_ARRAY_SIZE: usize = 88;
/// Header bytes before the tick slots.
pub const TICK_ARRAY_HEADER_LEN: usize = 38;
/// Serialized length of a tick-array account.
pub const TICK_ARRAY_LEN: usize = TICK_ARRAY_HEADER_LEN + TICK_ARRAY_SIZE * TICK_LEN;

/// Number of tick arrays whose start lies in `[MIN_TICK, MAX_TICK]` at `tick_spacing`.
pub const fn tick_array_count(tick_spacing: u16) -> usize {
    let span = TICK_ARRAY_SIZE as i32 * tick_spacing as i32;
    ((MAX_TICK.div_euclid(span) - MIN_TICK.div_euclid(span)) + 1) as usize
}

/// A pool over an ordered mint pair (`mint_0 < mint_1`, price = token1 / token0). The pool PDA owns both vaults.
#[derive(Clone, Debug, PartialEq)]
pub struct Pool {
    /// Whether this account has been initialized.
    pub is_initialized: bool,
    /// Bump for the pool PDA `[b"pool", mint_0, mint_1, fee_pips_le]`.
    pub bump: u8,
    /// Token-0 mint.
    pub mint_0: Pubkey,
    /// Token-1 mint.
    pub mint_1: Pubkey,
    /// Token-0 vault: the pool PDA's ATA for `mint_0`.
    pub vault_0: Pubkey,
    /// Token-1 vault: the pool PDA's ATA for `mint_1`.
    pub vault_1: Pubkey,
    /// Swap fee in pips (1e-6).
    pub fee_pips: u32,
    /// Tick spacing; positions and initialized ticks align to it.
    pub tick_spacing: u16,
    /// Current tick: largest tick with `sqrt_price(tick) <= sqrt_price`, except `next_tick - 1` after a zero-for-one swap ends on a tick.
    pub current_tick: i32,
    /// Current sqrt-price, Q64.64.
    pub sqrt_price: u128,
    /// Liquidity in range at the current price.
    pub liquidity: u128,
    /// Cumulative fee growth per unit of liquidity, token 0 (Q64.64, wrapping).
    pub fee_growth_global_0: u128,
    /// Cumulative fee growth per unit of liquidity, token 1 (Q64.64, wrapping).
    pub fee_growth_global_1: u128,
    /// Sum of every position's liquidity, in range or not; `SetPrice` needs it to be zero.
    pub position_liquidity: u128,
    /// Bit `i` is set iff the tick array starting at `first_start + i * span` holds an initialized tick (LSB first).
    pub tick_array_bitmap: [u8; BITMAP_LEN],
}

impl Default for Pool {
    fn default() -> Self {
        Pool {
            is_initialized: false,
            bump: 0,
            mint_0: Pubkey::default(),
            mint_1: Pubkey::default(),
            vault_0: Pubkey::default(),
            vault_1: Pubkey::default(),
            fee_pips: 0,
            tick_spacing: 0,
            current_tick: 0,
            sqrt_price: 0,
            liquidity: 0,
            fee_growth_global_0: 0,
            fee_growth_global_1: 0,
            position_liquidity: 0,
            tick_array_bitmap: [0; BITMAP_LEN],
        }
    }
}

impl Pool {
    /// Unpack from a byte slice of exactly [`POOL_LEN`].
    pub fn unpack(input: &[u8]) -> Result<Pool, ProgramError> {
        if input.len() != POOL_LEN {
            return Err(ProgramError::InvalidAccountData);
        }
        let input = array_ref![input, 0, POOL_LEN];
        let (
            is_initialized,
            bump,
            mint_0,
            mint_1,
            vault_0,
            vault_1,
            fee_pips,
            tick_spacing,
            current_tick,
            sqrt_price,
            liquidity,
            fee_growth_global_0,
            fee_growth_global_1,
            position_liquidity,
            tick_array_bitmap,
        ) = array_refs![input, 1, 1, 32, 32, 32, 32, 4, 2, 4, 16, 16, 16, 16, 16, BITMAP_LEN];
        Ok(Pool {
            is_initialized: unpack_bool(is_initialized[0])?,
            bump: bump[0],
            mint_0: Pubkey::new_from_array(*mint_0),
            mint_1: Pubkey::new_from_array(*mint_1),
            vault_0: Pubkey::new_from_array(*vault_0),
            vault_1: Pubkey::new_from_array(*vault_1),
            fee_pips: u32::from_le_bytes(*fee_pips),
            tick_spacing: u16::from_le_bytes(*tick_spacing),
            current_tick: i32::from_le_bytes(*current_tick),
            sqrt_price: u128::from_le_bytes(*sqrt_price),
            liquidity: u128::from_le_bytes(*liquidity),
            position_liquidity: u128::from_le_bytes(*position_liquidity),
            fee_growth_global_0: u128::from_le_bytes(*fee_growth_global_0),
            fee_growth_global_1: u128::from_le_bytes(*fee_growth_global_1),
            tick_array_bitmap: *tick_array_bitmap,
        })
    }

    /// Pack into a byte slice.
    pub fn pack(&self, output: &mut [u8]) {
        let output = array_mut_ref![output, 0, POOL_LEN];
        let (
            is_initialized,
            bump,
            mint_0,
            mint_1,
            vault_0,
            vault_1,
            fee_pips,
            tick_spacing,
            current_tick,
            sqrt_price,
            liquidity,
            fee_growth_global_0,
            fee_growth_global_1,
            position_liquidity,
            tick_array_bitmap,
        ) = mut_array_refs![output, 1, 1, 32, 32, 32, 32, 4, 2, 4, 16, 16, 16, 16, 16, BITMAP_LEN];
        is_initialized[0] = self.is_initialized as u8;
        bump[0] = self.bump;
        mint_0.copy_from_slice(self.mint_0.as_ref());
        mint_1.copy_from_slice(self.mint_1.as_ref());
        vault_0.copy_from_slice(self.vault_0.as_ref());
        vault_1.copy_from_slice(self.vault_1.as_ref());
        *fee_pips = self.fee_pips.to_le_bytes();
        *tick_spacing = self.tick_spacing.to_le_bytes();
        *current_tick = self.current_tick.to_le_bytes();
        *sqrt_price = self.sqrt_price.to_le_bytes();
        *liquidity = self.liquidity.to_le_bytes();
        *position_liquidity = self.position_liquidity.to_le_bytes();
        *fee_growth_global_0 = self.fee_growth_global_0.to_le_bytes();
        *fee_growth_global_1 = self.fee_growth_global_1.to_le_bytes();
        *tick_array_bitmap = self.tick_array_bitmap;
    }

    /// Start of the first tick array of the band at this pool's spacing.
    fn first_array_start(&self) -> i64 {
        let span = TICK_ARRAY_SIZE as i64 * self.tick_spacing as i64;
        (MIN_TICK as i64).div_euclid(span) * span
    }

    /// Bits in use at this pool's spacing; none for a spacing the bitmap cannot cover.
    fn bitmap_bits(&self) -> usize {
        if self.tick_spacing < MIN_TIER_SPACING {
            return 0;
        }
        tick_array_count(self.tick_spacing)
    }

    /// Bit of the array starting at `start`, or `None` if no array of the band starts there.
    fn array_bit(&self, start: i32) -> Option<usize> {
        if self.bitmap_bits() == 0 {
            return None;
        }
        let span = TICK_ARRAY_SIZE as i64 * self.tick_spacing as i64;
        let rel = start as i64 - self.first_array_start();
        if rel < 0 || rel % span != 0 {
            return None;
        }
        let bit = (rel / span) as usize;
        (bit < self.bitmap_bits()).then_some(bit)
    }

    /// Whether the array starting at `start` holds an initialized tick.
    pub fn array_initialized(&self, start: i32) -> bool {
        self.array_bit(start)
            .is_some_and(|bit| (self.tick_array_bitmap[bit / 8] >> (bit % 8)) & 1 == 1)
    }

    /// Record whether the array starting at `start` holds an initialized tick.
    pub fn set_array_initialized(&mut self, start: i32, initialized: bool) -> Result<(), ClmmError> {
        let bit = self.array_bit(start).ok_or(ClmmError::TickOutOfBounds)?;
        let mask = 1u8 << (bit % 8);
        if initialized {
            self.tick_array_bitmap[bit / 8] |= mask;
        } else {
            self.tick_array_bitmap[bit / 8] &= !mask;
        }
        Ok(())
    }

    /// Start of the nearest array with its bit set, strictly below `start` going down or strictly above going up.
    /// `start` need not be an array start.
    pub fn next_initialized_array(&self, start: i32, zero_for_one: bool) -> Option<i32> {
        let bits = self.bitmap_bits() as i64;
        if bits == 0 {
            return None;
        }
        let span = TICK_ARRAY_SIZE as i64 * self.tick_spacing as i64;
        let at = (start as i64 - self.first_array_start()).div_euclid(span);
        let bit = if zero_for_one {
            let from = (at - 1).min(bits - 1);
            if from < 0 {
                return None;
            }
            self.set_bit_at_or_below(from as usize)?
        } else {
            let from = (at + 1).max(0);
            if from >= bits {
                return None;
            }
            self.set_bit_at_or_above(from as usize, bits as usize)?
        };
        Some((self.first_array_start() + bit as i64 * span) as i32)
    }

    fn set_bit_at_or_above(&self, from: usize, bits: usize) -> Option<usize> {
        let mut i = from;
        while i < bits {
            let rest = self.tick_array_bitmap[i / 8] >> (i % 8);
            if rest != 0 {
                let bit = i + rest.trailing_zeros() as usize;
                return (bit < bits).then_some(bit);
            }
            i = (i / 8 + 1) * 8;
        }
        None
    }

    fn set_bit_at_or_below(&self, from: usize) -> Option<usize> {
        let mut i = from as i64;
        while i >= 0 {
            let head = self.tick_array_bitmap[i as usize / 8] << (7 - i % 8);
            if head != 0 {
                return Some((i - head.leading_zeros() as i64) as usize);
            }
            i = i / 8 * 8 - 1;
        }
        None
    }
}

fn unpack_bool(b: u8) -> Result<bool, ProgramError> {
    match b {
        0 => Ok(false),
        1 => Ok(true),
        _ => Err(ProgramError::InvalidAccountData),
    }
}

/// One owner's liquidity over `[tick_lower, tick_upper]`, a PDA `[b"position", pool, owner, lower_le, upper_le]`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Position {
    /// Whether this account has been initialized.
    pub is_initialized: bool,
    /// Bump for the position PDA.
    pub bump: u8,
    /// The pool this position provides to.
    pub pool: Pubkey,
    /// Owner: a Solana wallet or an EVM user's `external_auth` PDA.
    pub owner: Pubkey,
    /// Lower tick bound (spacing-aligned).
    pub tick_lower: i32,
    /// Upper tick bound (spacing-aligned, > lower).
    pub tick_upper: i32,
    /// Liquidity currently provided.
    pub liquidity: u128,
    /// `fee_growth_inside` (token 0) at the last fee checkpoint (wrapping).
    pub fee_growth_inside_0_last: u128,
    /// `fee_growth_inside` (token 1) at the last fee checkpoint (wrapping).
    pub fee_growth_inside_1_last: u128,
    /// Collectable token-0 fees.
    pub tokens_owed_0: u64,
    /// Collectable token-1 fees.
    pub tokens_owed_1: u64,
}

impl Position {
    /// Unpack from a byte slice of exactly [`POSITION_LEN`].
    pub fn unpack(input: &[u8]) -> Result<Position, ProgramError> {
        if input.len() != POSITION_LEN {
            return Err(ProgramError::InvalidAccountData);
        }
        let input = array_ref![input, 0, POSITION_LEN];
        let (
            is_initialized,
            bump,
            pool,
            owner,
            tick_lower,
            tick_upper,
            liquidity,
            fee_growth_inside_0_last,
            fee_growth_inside_1_last,
            tokens_owed_0,
            tokens_owed_1,
        ) = array_refs![input, 1, 1, 32, 32, 4, 4, 16, 16, 16, 8, 8];
        Ok(Position {
            is_initialized: unpack_bool(is_initialized[0])?,
            bump: bump[0],
            pool: Pubkey::new_from_array(*pool),
            owner: Pubkey::new_from_array(*owner),
            tick_lower: i32::from_le_bytes(*tick_lower),
            tick_upper: i32::from_le_bytes(*tick_upper),
            liquidity: u128::from_le_bytes(*liquidity),
            fee_growth_inside_0_last: u128::from_le_bytes(*fee_growth_inside_0_last),
            fee_growth_inside_1_last: u128::from_le_bytes(*fee_growth_inside_1_last),
            tokens_owed_0: u64::from_le_bytes(*tokens_owed_0),
            tokens_owed_1: u64::from_le_bytes(*tokens_owed_1),
        })
    }

    /// Pack into a byte slice.
    pub fn pack(&self, output: &mut [u8]) {
        let output = array_mut_ref![output, 0, POSITION_LEN];
        let (
            is_initialized,
            bump,
            pool,
            owner,
            tick_lower,
            tick_upper,
            liquidity,
            fee_growth_inside_0_last,
            fee_growth_inside_1_last,
            tokens_owed_0,
            tokens_owed_1,
        ) = mut_array_refs![output, 1, 1, 32, 32, 4, 4, 16, 16, 16, 8, 8];
        is_initialized[0] = self.is_initialized as u8;
        bump[0] = self.bump;
        pool.copy_from_slice(self.pool.as_ref());
        owner.copy_from_slice(self.owner.as_ref());
        *tick_lower = self.tick_lower.to_le_bytes();
        *tick_upper = self.tick_upper.to_le_bytes();
        *liquidity = self.liquidity.to_le_bytes();
        *fee_growth_inside_0_last = self.fee_growth_inside_0_last.to_le_bytes();
        *fee_growth_inside_1_last = self.fee_growth_inside_1_last.to_le_bytes();
        *tokens_owed_0 = self.tokens_owed_0.to_le_bytes();
        *tokens_owed_1 = self.tokens_owed_1.to_le_bytes();
    }

    /// Accrue fees since the last checkpoint at the current inside growth, then re-checkpoint.
    /// Errors if owed fees overflow `u64`.
    pub fn update_fees(&mut self, inside_0: u128, inside_1: u128) -> Result<(), ClmmError> {
        let owed_0 = fees_owed(self.liquidity, inside_0, self.fee_growth_inside_0_last)?;
        let owed_1 = fees_owed(self.liquidity, inside_1, self.fee_growth_inside_1_last)?;
        let owed_0 = u64::try_from(owed_0).map_err(|_| ClmmError::MathOverflow)?;
        let owed_1 = u64::try_from(owed_1).map_err(|_| ClmmError::MathOverflow)?;
        self.tokens_owed_0 = self
            .tokens_owed_0
            .checked_add(owed_0)
            .ok_or(ClmmError::MathOverflow)?;
        self.tokens_owed_1 = self
            .tokens_owed_1
            .checked_add(owed_1)
            .ok_or(ClmmError::MathOverflow)?;
        self.fee_growth_inside_0_last = inside_0;
        self.fee_growth_inside_1_last = inside_1;
        Ok(())
    }
}

/// Per-tick bookkeeping stored in a tick-array slot.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Tick {
    /// Total liquidity referencing this tick (sum over positions).
    pub liquidity_gross: u128,
    /// Net liquidity added when the tick is crossed left→right.
    pub liquidity_net: i128,
    /// Fee growth (token 0) on the far side of this tick (wrapping).
    pub fee_growth_outside_0: u128,
    /// Fee growth (token 1) on the far side of this tick (wrapping).
    pub fee_growth_outside_1: u128,
}

impl Tick {
    /// A tick is initialized iff any position references it.
    pub fn is_initialized(&self) -> bool {
        self.liquidity_gross != 0
    }

    /// Apply a position's `liquidity_delta` (`is_upper` selects the net sign). Returns whether the
    /// tick flipped between initialized and empty. On first initialization at or below the current
    /// tick, `fee_growth_outside` is seeded with the globals.
    pub fn update(
        &mut self,
        liquidity_delta: i128,
        is_upper: bool,
        tick_index: i32,
        current_tick: i32,
        fee_growth_global_0: u128,
        fee_growth_global_1: u128,
    ) -> Result<bool, ClmmError> {
        let gross_before = self.liquidity_gross;
        let gross_after = add_liquidity_delta(gross_before, liquidity_delta)?;
        if gross_before == 0 && tick_index <= current_tick {
            self.fee_growth_outside_0 = fee_growth_global_0;
            self.fee_growth_outside_1 = fee_growth_global_1;
        }
        self.liquidity_gross = gross_after;
        self.liquidity_net = if is_upper {
            self.liquidity_net.checked_sub(liquidity_delta)
        } else {
            self.liquidity_net.checked_add(liquidity_delta)
        }
        .ok_or(ClmmError::MathOverflow)?;
        // A flipped-empty tick keeps `fee_growth_outside` until the caller has checkpointed fees;
        // see `Tick::clear`.
        Ok((gross_after == 0) != (gross_before == 0))
    }

    /// Zero a dead tick's `fee_growth_outside`. Call only after the removing position has
    /// checkpointed its fees; clearing earlier over-credits it.
    pub fn clear(&mut self) {
        self.fee_growth_outside_0 = 0;
        self.fee_growth_outside_1 = 0;
    }

    /// Flip `fee_growth_outside`; return `liquidity_net` not sign-adjusted (caller negates it for zero-for-one).
    pub fn cross(&mut self, fee_growth_global_0: u128, fee_growth_global_1: u128) -> i128 {
        self.fee_growth_outside_0 = fee_growth_global_0.wrapping_sub(self.fee_growth_outside_0);
        self.fee_growth_outside_1 = fee_growth_global_1.wrapping_sub(self.fee_growth_outside_1);
        self.liquidity_net
    }

    /// Unpack one tick from a `TICK_LEN` slice.
    pub fn unpack(input: &[u8]) -> Tick {
        let input = array_ref![input, 0, TICK_LEN];
        let (liquidity_gross, liquidity_net, fee_growth_outside_0, fee_growth_outside_1) =
            array_refs![input, 16, 16, 16, 16];
        Tick {
            liquidity_gross: u128::from_le_bytes(*liquidity_gross),
            liquidity_net: i128::from_le_bytes(*liquidity_net),
            fee_growth_outside_0: u128::from_le_bytes(*fee_growth_outside_0),
            fee_growth_outside_1: u128::from_le_bytes(*fee_growth_outside_1),
        }
    }

    /// Pack into a `TICK_LEN` slice.
    pub fn pack(&self, output: &mut [u8]) {
        let output = array_mut_ref![output, 0, TICK_LEN];
        let (liquidity_gross, liquidity_net, fee_growth_outside_0, fee_growth_outside_1) =
            mut_array_refs![output, 16, 16, 16, 16];
        *liquidity_gross = self.liquidity_gross.to_le_bytes();
        *liquidity_net = self.liquidity_net.to_le_bytes();
        *fee_growth_outside_0 = self.fee_growth_outside_0.to_le_bytes();
        *fee_growth_outside_1 = self.fee_growth_outside_1.to_le_bytes();
    }
}

/// Fee growth inside a position's range, from its two boundary ticks.
pub fn fee_growth_inside_from_ticks(
    lower: &Tick,
    upper: &Tick,
    tick_lower: i32,
    tick_upper: i32,
    current_tick: i32,
    fee_growth_global_0: u128,
    fee_growth_global_1: u128,
) -> (u128, u128) {
    (
        fee_growth_inside(
            tick_lower,
            tick_upper,
            current_tick,
            fee_growth_global_0,
            lower.fee_growth_outside_0,
            upper.fee_growth_outside_0,
        ),
        fee_growth_inside(
            tick_lower,
            tick_upper,
            current_tick,
            fee_growth_global_1,
            lower.fee_growth_outside_1,
            upper.fee_growth_outside_1,
        ),
    )
}

/// Errors unless `tick` is within the band and a multiple of `tick_spacing`.
pub fn check_tick(tick: i32, tick_spacing: u16) -> Result<(), ClmmError> {
    if !(MIN_TICK..=MAX_TICK).contains(&tick) {
        return Err(ClmmError::TickOutOfBounds);
    }
    if tick % tick_spacing as i32 != 0 {
        return Err(ClmmError::InvalidTickRange);
    }
    Ok(())
}

/// Start index of the tick array holding `tick`, floor-aligned to `TICK_ARRAY_SIZE * tick_spacing`.
/// Computed in `i64` so an out-of-band `tick` cannot overflow.
pub fn tick_array_start_index(tick: i32, tick_spacing: u16) -> i32 {
    let span = TICK_ARRAY_SIZE as i64 * tick_spacing as i64;
    let start = (tick as i64).div_euclid(span) * span;
    start.clamp(i32::MIN as i64, i32::MAX as i64) as i32
}

/// Byte offset of `tick`'s slot in a tick-array account; errors if misaligned or outside the array.
pub fn tick_offset(start_tick_index: i32, tick_spacing: u16, tick: i32) -> Result<usize, ClmmError> {
    let spacing = tick_spacing as i32;
    let rel = tick - start_tick_index;
    if rel % spacing != 0 {
        return Err(ClmmError::InvalidTickRange);
    }
    let slot = rel / spacing;
    if !(0..TICK_ARRAY_SIZE as i32).contains(&slot) {
        return Err(ClmmError::TickOutOfBounds);
    }
    Ok(TICK_ARRAY_HEADER_LEN + slot as usize * TICK_LEN)
}

/// Whether slot `slot` of tick-array account data holds an initialized tick.
pub fn slot_initialized(data: &[u8], slot: usize) -> bool {
    let off = TICK_ARRAY_HEADER_LEN + slot * TICK_LEN;
    data[off..off + 16].iter().any(|b| *b != 0)
}

/// Whether any slot of tick-array account data holds an initialized tick.
pub fn array_has_initialized_tick(data: &[u8]) -> bool {
    (0..TICK_ARRAY_SIZE).any(|slot| slot_initialized(data, slot))
}

/// Read `tick` from tick-array account data.
pub fn get_tick(data: &[u8], start_tick_index: i32, tick_spacing: u16, tick: i32) -> Result<Tick, ClmmError> {
    let off = tick_offset(start_tick_index, tick_spacing, tick)?;
    Ok(Tick::unpack(&data[off..off + TICK_LEN]))
}

/// Write `tick` into tick-array account data.
pub fn set_tick(
    data: &mut [u8],
    start_tick_index: i32,
    tick_spacing: u16,
    tick: i32,
    value: &Tick,
) -> Result<(), ClmmError> {
    let off = tick_offset(start_tick_index, tick_spacing, tick)?;
    value.pack(&mut data[off..off + TICK_LEN]);
    Ok(())
}

/// Write a tick-array header: initialized flag, bump, pool, start index.
pub fn pack_tick_array_header(data: &mut [u8], bump: u8, pool: &Pubkey, start_tick_index: i32) {
    let header = array_mut_ref![data, 0, TICK_ARRAY_HEADER_LEN];
    let (is_initialized, bump_out, pool_out, start) = mut_array_refs![header, 1, 1, 32, 4];
    is_initialized[0] = 1;
    bump_out[0] = bump;
    pool_out.copy_from_slice(pool.as_ref());
    *start = start_tick_index.to_le_bytes();
}

/// Read a tick-array header as `(bump, pool, start_tick_index)`; errors if uninitialized or not exactly [`TICK_ARRAY_LEN`].
pub fn unpack_tick_array_header(data: &[u8]) -> Result<(u8, Pubkey, i32), ProgramError> {
    if data.len() != TICK_ARRAY_LEN {
        return Err(ProgramError::InvalidAccountData);
    }
    let header = array_ref![data, 0, TICK_ARRAY_HEADER_LEN];
    let (is_initialized, bump, pool, start) = array_refs![header, 1, 1, 32, 4];
    if !unpack_bool(is_initialized[0])? {
        return Err(ProgramError::UninitializedAccount);
    }
    Ok((
        bump[0],
        Pubkey::new_from_array(*pool),
        i32::from_le_bytes(*start),
    ))
}

#[cfg(test)] mod tests;
