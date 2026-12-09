//! Instruction set and wire format: a tag byte, then little-endian fields.

use {crate::error::ClmmError, solana_program::program_error::ProgramError};

/// Instructions accepted by the CLMM program. Owner-gated ones take the owner as one signer.
#[derive(Clone, Debug, PartialEq)]
pub enum ClmmInstruction {
    /// Create a pool for an ordered mint pair at a fee tier (tag 0, permissionless).
    ///
    /// Accounts: `[pool(w), mint_0, mint_1, vault_0, vault_1, payer(s,w), system_program]`.
    /// The vaults must already exist as the pool PDA's ATAs.
    InitPool {
        /// PDA bump for `[b"pool", mint_0, mint_1, fee_pips_le]`.
        bump: u8,
        /// Swap fee in pips (1e-6), e.g. 3000 = 0.30%.
        fee_pips: u32,
        /// Tick spacing for the pool's positions.
        tick_spacing: u16,
        /// Initial sqrt-price (Q64.64) — sets the opening tick.
        sqrt_price: u128,
    },
    /// Create one tick-array account (tag 1, permissionless).
    ///
    /// Accounts: `[pool, tick_array(w), payer(s,w), system_program]`.
    InitTickArray {
        /// Array start tick (aligned to `TICK_ARRAY_SIZE * tick_spacing`).
        start_tick_index: i32,
        /// PDA bump for `[b"tick_array", pool, start_le]`.
        bump: u8,
    },
    /// Create an empty position PDA for `(pool, owner, range)` (tag 2, permissionless; the owner need not sign).
    ///
    /// Accounts: `[pool, position(w), owner, payer(s,w), system_program]`.
    OpenPosition {
        /// Lower tick bound (spacing-aligned).
        tick_lower: i32,
        /// Upper tick bound (spacing-aligned, > lower).
        tick_upper: i32,
        /// PDA bump for `[b"position", pool, owner, lower_le, upper_le]`.
        bump: u8,
    },
    /// Add liquidity (tag 3); tokens flow owner to vaults.
    ///
    /// Accounts: `[pool(w), position(w), owner(s), owner_ata_0(w), owner_ata_1(w), vault_0(w),
    /// vault_1(w), token_program, tick_array_lower(w), tick_array_upper(w)]`.
    /// The two tick arrays may be the same account.
    IncreaseLiquidity {
        /// Liquidity to add (> 0).
        liquidity_delta: u128,
        /// Slippage cap on the token-0 amount paid in.
        amount_0_max: u64,
        /// Slippage cap on the token-1 amount paid in.
        amount_1_max: u64,
    },
    /// Remove liquidity (tag 4); principal flows vaults to owner ATAs and fees checkpoint into
    /// `tokens_owed`. A zero delta only checkpoints fees.
    ///
    /// Accounts: as `IncreaseLiquidity`.
    DecreaseLiquidity {
        /// Liquidity to remove (0 = poke).
        liquidity_delta: u128,
        /// Slippage floor on the token-0 amount paid out.
        amount_0_min: u64,
        /// Slippage floor on the token-1 amount paid out.
        amount_1_min: u64,
    },
    /// Pay out the position's checkpointed `tokens_owed` (tag 5).
    ///
    /// Accounts: `[pool, position(w), owner(s), owner_ata_0(w), owner_ata_1(w), vault_0(w), vault_1(w), token_program]`.
    Collect,
    /// Close a position with no liquidity and nothing owed; rent goes to the owner (tag 6).
    ///
    /// Accounts: `[position(w), owner(s,w)]`.
    ClosePosition,
    /// Exact-in swap (tag 7).
    ///
    /// Accounts: `[pool(w), authority(s), user_src(w), user_dst(w), vault_0(w), vault_1(w),
    /// token_program, tick_array_0(w)?, tick_array_1(w)?, tick_array_2(w)?]`.
    /// Zero to three distinct tick arrays in any order: only the arrays the walk reads, which are those whose bit is
    /// set in the pool's bitmap along the path (the one holding the current tick only if its bit is set).
    Swap {
        /// True for token0 in, token1 out.
        zero_for_one: bool,
        /// Exact input amount (before fee).
        amount_in: u64,
        /// Minimum acceptable output (slippage guard).
        min_amount_out: u64,
        /// Price bound; 0 means the band edge. Stopping at the limit is a partial fill.
        sqrt_price_limit: u128,
    },
    /// Move a pool no position holds liquidity in to a new price (tag 8, permissionless; no signer).
    /// Refused once any position holds liquidity, in range or not.
    ///
    /// Accounts: `[pool(w)]`.
    SetPrice {
        /// New sqrt-price (Q64.64), inside the band.
        sqrt_price: u128,
    },
}

impl ClmmInstruction {
    /// Parse instruction data.
    pub fn unpack(input: &[u8]) -> Result<Self, ProgramError> {
        let (&tag, rest) = input.split_first().ok_or(ClmmError::InvalidInstruction)?;
        Ok(match tag {
            0 => {
                if rest.len() < 23 {
                    return Err(ClmmError::InvalidInstruction.into());
                }
                ClmmInstruction::InitPool {
                    bump: rest[0],
                    fee_pips: u32::from_le_bytes(rest[1..5].try_into().unwrap()),
                    tick_spacing: u16::from_le_bytes(rest[5..7].try_into().unwrap()),
                    sqrt_price: u128::from_le_bytes(rest[7..23].try_into().unwrap()),
                }
            }
            1 => {
                if rest.len() < 5 {
                    return Err(ClmmError::InvalidInstruction.into());
                }
                ClmmInstruction::InitTickArray {
                    start_tick_index: i32::from_le_bytes(rest[0..4].try_into().unwrap()),
                    bump: rest[4],
                }
            }
            2 => {
                if rest.len() < 9 {
                    return Err(ClmmError::InvalidInstruction.into());
                }
                ClmmInstruction::OpenPosition {
                    tick_lower: i32::from_le_bytes(rest[0..4].try_into().unwrap()),
                    tick_upper: i32::from_le_bytes(rest[4..8].try_into().unwrap()),
                    bump: rest[8],
                }
            }
            3 | 4 => {
                if rest.len() < 32 {
                    return Err(ClmmError::InvalidInstruction.into());
                }
                let liquidity_delta = u128::from_le_bytes(rest[0..16].try_into().unwrap());
                let a = u64::from_le_bytes(rest[16..24].try_into().unwrap());
                let b = u64::from_le_bytes(rest[24..32].try_into().unwrap());
                if tag == 3 {
                    ClmmInstruction::IncreaseLiquidity {
                        liquidity_delta,
                        amount_0_max: a,
                        amount_1_max: b,
                    }
                } else {
                    ClmmInstruction::DecreaseLiquidity {
                        liquidity_delta,
                        amount_0_min: a,
                        amount_1_min: b,
                    }
                }
            }
            5 => ClmmInstruction::Collect,
            6 => ClmmInstruction::ClosePosition,
            7 => {
                if rest.len() < 33 {
                    return Err(ClmmError::InvalidInstruction.into());
                }
                let zero_for_one = match rest[0] {
                    0 => false,
                    1 => true,
                    _ => return Err(ClmmError::InvalidInstruction.into()),
                };
                ClmmInstruction::Swap {
                    zero_for_one,
                    amount_in: u64::from_le_bytes(rest[1..9].try_into().unwrap()),
                    min_amount_out: u64::from_le_bytes(rest[9..17].try_into().unwrap()),
                    sqrt_price_limit: u128::from_le_bytes(rest[17..33].try_into().unwrap()),
                }
            }
            8 => {
                if rest.len() < 16 {
                    return Err(ClmmError::InvalidInstruction.into());
                }
                ClmmInstruction::SetPrice { sqrt_price: u128::from_le_bytes(rest[0..16].try_into().unwrap()) }
            }
            _ => return Err(ClmmError::InvalidInstruction.into()),
        })
    }
}

#[cfg(test)] mod tests;
