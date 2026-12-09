//! Order account state and the pure helpers for fee split, timing and debit.

use {
    crate::error::OrderError,
    arrayref::{array_mut_ref, array_ref, array_refs, mut_array_refs},
    solana_program::{program_error::ProgramError, pubkey::Pubkey},
};

/// Serialized length of an [`Order`] account.
pub const ORDER_LEN: usize = 230;

/// Keeper fee cap in bps (0.50%), enforced at `Place`.
pub const MAX_KEEPER_FEE_BPS: u16 = 50;
/// Maximum DCA interval in seconds (1 year); keeps `interval_secs as i64` in `dca_ready` from wrapping.
pub const MAX_INTERVAL_SECS: u64 = 365 * 24 * 60 * 60;
/// Basis-point denominator.
pub const BPS_DENOM: u128 = 10_000;

/// Order status: open.
pub const STATUS_OPEN: u8 = 0;
/// Order status: `remaining_in` reached zero.
pub const STATUS_FILLED: u8 = 1;
/// Order status: cancelled (reserved; cancelling closes the account).
pub const STATUS_CANCELLED: u8 = 2;
/// Order status: expired (reserved; cranking closes the account).
pub const STATUS_EXPIRED: u8 = 3;

/// Conventionally a limit order (`tranche_in == amount_in_total`, `interval_secs == 0`) or a DCA order
/// (`tranche_in < amount_in_total`, `interval_secs > 0`).
#[derive(Clone, Debug, PartialEq)]
pub struct Order {
    /// Whether this account has been initialized.
    pub is_initialized: bool,
    /// Bump of the order PDA `[b"order", owner, nonce]`, which owns the escrow.
    pub bump: u8,
    /// Status (`STATUS_*`).
    pub status: u8,
    /// Owner: a Solana wallet or an EVM user's `external_auth` PDA.
    pub owner: Pubkey,
    /// The DEX pool (`swapState`) the order swaps through.
    pub pool: Pubkey,
    /// Escrow token account (owned by the order PDA) holding the unexecuted input.
    pub input_escrow: Pubkey,
    /// Unused: kept for layout stability, always the default key.
    pub output_escrow: Pubkey,
    /// The owner's output account.
    pub dst_ata: Pubkey,
    /// PDA nonce (with `owner`).
    pub nonce: u64,
    /// Swap direction (true = A→B).
    pub a_to_b: bool,
    /// Total input committed.
    pub amount_in_total: u64,
    /// Input not yet executed.
    pub remaining_in: u64,
    /// Input per execution.
    pub tranche_in: u64,
    /// Minimum net output per full tranche (above zero).
    pub min_out_per_tranche: u64,
    /// DCA interval in seconds (0 = limit order).
    pub interval_secs: u64,
    /// Unix time of the last execution (0 before the first).
    pub last_exec_ts: i64,
    /// Unix time from which the order is expired.
    pub expiry_ts: i64,
    /// Keeper fee in bps of the input tranche.
    pub keeper_fee_bps: u16,
}

impl Order {
    /// Unpack from a byte slice.
    pub fn unpack(input: &[u8]) -> Result<Order, ProgramError> {
        let input = array_ref![input, 0, ORDER_LEN];
        let (
            is_initialized,
            bump,
            status,
            owner,
            pool,
            input_escrow,
            output_escrow,
            dst_ata,
            nonce,
            a_to_b,
            amount_in_total,
            remaining_in,
            tranche_in,
            min_out_per_tranche,
            interval_secs,
            last_exec_ts,
            expiry_ts,
            keeper_fee_bps,
        ) = array_refs![input, 1, 1, 1, 32, 32, 32, 32, 32, 8, 1, 8, 8, 8, 8, 8, 8, 8, 2];
        Ok(Order {
            is_initialized: match is_initialized[0] {
                0 => false,
                1 => true,
                _ => return Err(ProgramError::InvalidAccountData),
            },
            bump: bump[0],
            status: status[0],
            owner: Pubkey::new_from_array(*owner),
            pool: Pubkey::new_from_array(*pool),
            input_escrow: Pubkey::new_from_array(*input_escrow),
            output_escrow: Pubkey::new_from_array(*output_escrow),
            dst_ata: Pubkey::new_from_array(*dst_ata),
            nonce: u64::from_le_bytes(*nonce),
            a_to_b: match a_to_b[0] {
                0 => false,
                1 => true,
                _ => return Err(ProgramError::InvalidAccountData),
            },
            amount_in_total: u64::from_le_bytes(*amount_in_total),
            remaining_in: u64::from_le_bytes(*remaining_in),
            tranche_in: u64::from_le_bytes(*tranche_in),
            min_out_per_tranche: u64::from_le_bytes(*min_out_per_tranche),
            interval_secs: u64::from_le_bytes(*interval_secs),
            last_exec_ts: i64::from_le_bytes(*last_exec_ts),
            expiry_ts: i64::from_le_bytes(*expiry_ts),
            keeper_fee_bps: u16::from_le_bytes(*keeper_fee_bps),
        })
    }

    /// Pack into a byte slice.
    pub fn pack(&self, output: &mut [u8]) {
        let output = array_mut_ref![output, 0, ORDER_LEN];
        let (
            is_initialized,
            bump,
            status,
            owner,
            pool,
            input_escrow,
            output_escrow,
            dst_ata,
            nonce,
            a_to_b,
            amount_in_total,
            remaining_in,
            tranche_in,
            min_out_per_tranche,
            interval_secs,
            last_exec_ts,
            expiry_ts,
            keeper_fee_bps,
        ) = mut_array_refs![output, 1, 1, 1, 32, 32, 32, 32, 32, 8, 1, 8, 8, 8, 8, 8, 8, 8, 2];
        is_initialized[0] = self.is_initialized as u8;
        bump[0] = self.bump;
        status[0] = self.status;
        owner.copy_from_slice(self.owner.as_ref());
        pool.copy_from_slice(self.pool.as_ref());
        input_escrow.copy_from_slice(self.input_escrow.as_ref());
        output_escrow.copy_from_slice(self.output_escrow.as_ref());
        dst_ata.copy_from_slice(self.dst_ata.as_ref());
        *nonce = self.nonce.to_le_bytes();
        a_to_b[0] = self.a_to_b as u8;
        *amount_in_total = self.amount_in_total.to_le_bytes();
        *remaining_in = self.remaining_in.to_le_bytes();
        *tranche_in = self.tranche_in.to_le_bytes();
        *min_out_per_tranche = self.min_out_per_tranche.to_le_bytes();
        *interval_secs = self.interval_secs.to_le_bytes();
        *last_exec_ts = self.last_exec_ts.to_le_bytes();
        *expiry_ts = self.expiry_ts.to_le_bytes();
        *keeper_fee_bps = self.keeper_fee_bps.to_le_bytes();
    }

    /// Whether the order is open.
    pub fn is_open(&self) -> bool {
        self.status == STATUS_OPEN
    }

    /// Whether `now` has reached the expiry.
    pub fn is_expired(&self, now: i64) -> bool {
        now >= self.expiry_ts
    }

    /// Whether the DCA interval has elapsed (always true for a limit order).
    pub fn dca_ready(&self, now: i64) -> bool {
        now >= self.last_exec_ts.saturating_add(self.interval_secs as i64)
    }

    /// Input of the next execution: `min(tranche_in, remaining_in)`.
    pub fn next_tranche_in(&self) -> u64 {
        core::cmp::min(self.tranche_in, self.remaining_in)
    }

    /// Minimum net output for `tranche_in_used`: the full floor for a full tranche, else scaled
    /// proportionally and rounded up.
    pub fn effective_min_out(&self, tranche_in_used: u64) -> Result<u64, OrderError> {
        if tranche_in_used >= self.tranche_in {
            return Ok(self.min_out_per_tranche);
        }
        let num = (self.min_out_per_tranche as u128)
            .checked_mul(tranche_in_used as u128)
            .ok_or(OrderError::Overflow)?;
        let denom = self.tranche_in as u128;
        let scaled = num.div_ceil(denom);
        u64::try_from(scaled).map_err(|_| OrderError::Overflow)
    }

    /// Subtract executed input and set `STATUS_FILLED` at zero. Call before the swap CPI.
    pub fn debit(&mut self, amount: u64) -> Result<(), OrderError> {
        self.remaining_in = self
            .remaining_in
            .checked_sub(amount)
            .ok_or(OrderError::Overflow)?;
        if self.remaining_in == 0 {
            self.status = STATUS_FILLED;
        }
        Ok(())
    }
}

/// Split an input tranche into `(keeper_fee, swap_in)`: the fee is `floor(tranche * bps / 10_000)`
/// and the two sum to `tranche`.
pub fn split_output(tranche: u64, keeper_fee_bps: u16) -> Result<(u64, u64), OrderError> {
    let fee = (tranche as u128)
        .checked_mul(keeper_fee_bps as u128)
        .ok_or(OrderError::Overflow)?
        / BPS_DENOM;
    let fee = fee as u64;
    let swap_in = tranche.checked_sub(fee).ok_or(OrderError::Overflow)?;
    Ok((fee, swap_in))
}

#[cfg(test)]
mod tests;
