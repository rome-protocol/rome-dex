//! Order instructions + their wire encoding.

use {crate::error::OrderError, solana_program::program_error::ProgramError};

/// Instructions accepted by the orders program.
#[derive(Clone, Debug, PartialEq)]
pub enum OrderInstruction {
    /// Place a limit or DCA order and fund the input escrow from the owner's account.
    ///
    /// Accounts: `[order(w), owner(s), input_escrow(w), owner_src(w), dst_ata,
    /// src_mint, dst_mint, pool, payer(s,w), token_program, system_program]`.
    Place {
        /// PDA nonce (with `owner`).
        nonce: u64,
        /// PDA bump for `[b"order", owner, nonce]`.
        bump: u8,
        /// Swap direction (true = A→B).
        a_to_b: bool,
        /// Total input committed.
        amount_in_total: u64,
        /// Input per execution (equal to the total for a limit order).
        tranche_in: u64,
        /// Minimum net output per full tranche (above zero).
        min_out_per_tranche: u64,
        /// DCA interval in seconds (0 = limit order).
        interval_secs: u64,
        /// Absolute unix expiry.
        expiry_ts: i64,
        /// Keeper fee in bps of the input tranche (at most `MAX_KEEPER_FEE_BPS`).
        keeper_fee_bps: u16,
    },
    /// Execute the next tranche (permissionless): pay the keeper fee from the input, then swap the rest
    /// into the owner's account through the DEX.
    ///
    /// Accounts (13): `[order(w), input_escrow(w), dst_ata(w), keeper_fee(w), dex_program, pool(w),
    /// pool_authority, src_vault(w), dst_vault(w), pool_mint(w), src_mint, dst_mint, token_program]`.
    ///
    /// For a native SOL output with no account at `dst_ata`, three more follow: `[temp_wsol(w),
    /// keeper_rent(w), owner(w)]`. The swap pays `temp_wsol` (an order-PDA wSOL account funded by the
    /// keeper); the program closes it, pays the owner plain lamports and returns the rent to
    /// `keeper_rent`. When `dst_ata` exists they are not read.
    Execute,
    /// Cancel an open order (owner signs): refund the escrow and return all rent to the owner.
    /// A wSOL escrow is refunded as lamports only when `owner_src` is the owner's empty canonical wSOL
    /// address; otherwise it goes to the owner's wSOL account.
    ///
    /// Accounts: `[order(w), owner(s,w), input_escrow(w), owner_src(w),
    /// token_program]`.
    Cancel,
    /// Refund and close an expired order (permissionless); funds and rent go only to the owner.
    ///
    /// Accounts: `[order(w), owner(w), input_escrow(w), owner_src(w),
    /// token_program]`.
    CrankExpired,
    /// Close a filled order (permissionless): refund any escrow residue, then return all rent to the owner.
    ///
    /// Accounts: `[order(w), owner(w), input_escrow(w), owner_src(w),
    /// token_program]`.
    CloseFilled,
}

impl OrderInstruction {
    /// Parse instruction data (tag byte + little-endian fields).
    pub fn unpack(input: &[u8]) -> Result<Self, ProgramError> {
        let (&tag, rest) = input
            .split_first()
            .ok_or(OrderError::InvalidInstruction)?;
        Ok(match tag {
            0 => {
                if rest.len() < 52 {
                    return Err(OrderError::InvalidInstruction.into());
                }
                let nonce = u64::from_le_bytes(rest[0..8].try_into().unwrap());
                let bump = rest[8];
                let a_to_b = match rest[9] {
                    0 => false,
                    1 => true,
                    _ => return Err(OrderError::InvalidInstruction.into()),
                };
                let amount_in_total = u64::from_le_bytes(rest[10..18].try_into().unwrap());
                let tranche_in = u64::from_le_bytes(rest[18..26].try_into().unwrap());
                let min_out_per_tranche = u64::from_le_bytes(rest[26..34].try_into().unwrap());
                let interval_secs = u64::from_le_bytes(rest[34..42].try_into().unwrap());
                let expiry_ts = i64::from_le_bytes(rest[42..50].try_into().unwrap());
                let keeper_fee_bps = u16::from_le_bytes(rest[50..52].try_into().unwrap());
                OrderInstruction::Place {
                    nonce,
                    bump,
                    a_to_b,
                    amount_in_total,
                    tranche_in,
                    min_out_per_tranche,
                    interval_secs,
                    expiry_ts,
                    keeper_fee_bps,
                }
            }
            1 => OrderInstruction::Execute,
            2 => OrderInstruction::Cancel,
            3 => OrderInstruction::CrankExpired,
            4 => OrderInstruction::CloseFilled,
            _ => return Err(OrderError::InvalidInstruction.into()),
        })
    }
}

#[cfg(test)]
mod tests;
