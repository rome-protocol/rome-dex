//! Instruction data, wire format and builders.

#![allow(clippy::too_many_arguments)]

use {
    crate::{
        curve::{base::SwapCurve, fees::Fees},
        error::SwapError,
    },
    solana_program::{program_error::ProgramError, program_pack::Pack, pubkey::Pubkey},
    std::convert::TryInto,
};

#[cfg(any(test, not(feature = "production")))]
use {
    solana_program::instruction::{AccountMeta, Instruction},
    std::mem::size_of,
};

/// `CreatePool` data. No bumps are carried: PDAs are derived canonically in-program.
#[repr(C)]
#[cfg_attr(any(test, not(feature = "production")), derive(Debug, PartialEq))]
pub struct CreatePool {
    /// All swap fees.
    pub fees: Fees,
    /// Swap curve (ConstantProduct).
    pub swap_curve: SwapCurve,
    /// Fee tier in basis points; part of the pool PDA seed.
    pub fee_bps: u16,
    /// Token A moved from the creator into vault A (must be > 0).
    pub seed_a: u64,
    /// Token B moved from the creator into vault B (must be > 0).
    pub seed_b: u64,
    /// Most the payer accepts as the creation fee; `u64::MAX` = no bound (the 116-byte form).
    pub max_create_fee_lamports: u64,
}

/// Swap data.
#[repr(C)]
#[derive(Clone, Debug, PartialEq)]
pub struct Swap {
    /// SOURCE amount in.
    pub amount_in: u64,
    /// Minimum DESTINATION amount out.
    pub minimum_amount_out: u64,
}

/// SwapExactOut data.
#[repr(C)]
#[derive(Clone, Debug, PartialEq)]
pub struct SwapExactOut {
    /// Exact DESTINATION amount to receive.
    pub amount_out: u64,
    /// Maximum SOURCE amount in.
    pub maximum_amount_in: u64,
}

/// DepositAllTokenTypes data.
#[repr(C)]
#[derive(Clone, Debug, PartialEq)]
pub struct DepositAllTokenTypes {
    /// Pool tokens to mint at the pool ratio.
    pub pool_token_amount: u64,
    /// Maximum token A to deposit.
    pub maximum_token_a_amount: u64,
    /// Maximum token B to deposit.
    pub maximum_token_b_amount: u64,
}

/// WithdrawAllTokenTypes data.
#[repr(C)]
#[derive(Clone, Debug, PartialEq)]
pub struct WithdrawAllTokenTypes {
    /// Pool tokens to burn at the pool ratio.
    pub pool_token_amount: u64,
    /// Minimum token A out.
    pub minimum_token_a_amount: u64,
    /// Minimum token B out.
    pub minimum_token_b_amount: u64,
}

/// DepositSingleTokenTypeExactAmountIn data.
#[repr(C)]
#[derive(Clone, Debug, PartialEq)]
pub struct DepositSingleTokenTypeExactAmountIn {
    /// Token amount to deposit.
    pub source_token_amount: u64,
    /// Minimum pool tokens to receive.
    pub minimum_pool_token_amount: u64,
}

/// WithdrawSingleTokenTypeExactAmountOut data.
#[repr(C)]
#[derive(Clone, Debug, PartialEq)]
pub struct WithdrawSingleTokenTypeExactAmountOut {
    /// Token A or B amount to receive.
    pub destination_token_amount: u64,
    /// Maximum pool tokens to burn.
    pub maximum_pool_token_amount: u64,
}

/// `InitializeConfig` data (tag 8).
#[repr(C)]
#[derive(Clone, Debug, PartialEq)]
pub struct InitializeConfig {
    /// Initial admin.
    pub admin: Pubkey,
    /// Initial treasury.
    pub treasury: Pubkey,
    /// Initial `pool_creation_mode` (0 = admin-only, 1 = permissionless).
    pub mode: u8,
}

/// `SetTreasury` data (tag 9).
#[repr(C)]
#[derive(Clone, Debug, PartialEq)]
pub struct SetTreasury {
    /// New treasury.
    pub treasury: Pubkey,
}

/// `TransferAdmin` data (tag 10): step 1 of 2.
#[repr(C)]
#[derive(Clone, Debug, PartialEq)]
pub struct TransferAdmin {
    /// Proposed admin; the default pubkey cancels.
    pub pending_admin: Pubkey,
}

/// `SetPoolCreation` data (tag 13).
#[repr(C)]
#[derive(Clone, Debug, PartialEq)]
pub struct SetPoolCreation {
    /// New `pool_creation_mode` (0 or 1).
    pub mode: u8,
}

/// `SetCreateFee` data (tag 14).
#[repr(C)]
#[derive(Clone, Debug, PartialEq)]
pub struct SetCreateFee {
    /// New pool creation fee in lamports; 0 turns the fee off.
    pub create_fee_lamports: u64,
}

/// Instructions supported by the program.
#[repr(C)]
#[cfg_attr(any(test, not(feature = "production")), derive(Debug, PartialEq))]
pub enum SwapInstruction {
    ///   Reserved: tag 0 is retired for good; never reassign it. Dispatch returns
    ///   `InstructionRetired`.
    Initialize,

    ///   Swaps tokens; accrues the owner's fee cut to the `protocol_fees_*` counter (so Token-swap
    ///   is writable).
    ///
    ///   0. `[writable]` Token-swap
    ///   1. `[]` swap authority
    ///   2. `[]` user transfer authority
    ///   3. `[writable]` SOURCE account
    ///   4. `[writable]` pool vault of the SOURCE token
    ///   5. `[writable]` pool vault of the DESTINATION token
    ///   6. `[writable]` DESTINATION account
    ///   7. `[writable]` Pool token mint
    ///   8. `[]` SOURCE mint  9. `[]` DESTINATION mint
    ///   10. `[]` SOURCE token program  11. `[]` DESTINATION token program
    ///   12. `[]` Pool token program
    Swap(Swap),

    ///   Deposits both tokens at the current ratio for pool tokens.
    ///
    ///   0. `[]` Token-swap
    ///   1. `[]` swap authority
    ///   2. `[]` user transfer authority
    ///   3. `[writable]` user token_a  4. `[writable]` user token_b
    ///   5. `[writable]` pool token_a vault  6. `[writable]` pool token_b vault
    ///   7. `[writable]` Pool mint
    ///   8. `[writable]` user pool token account
    ///   9. `[]` Token A mint  10. `[]` Token B mint
    ///   11. `[]` Token A program  12. `[]` Token B program
    ///   13. `[]` Pool token program
    DepositAllTokenTypes(DepositAllTokenTypes),

    ///   Burns pool tokens for token A and B at the current ratio.
    ///
    ///   0. `[]` Token-swap
    ///   1. `[]` swap authority
    ///   2. `[]` user transfer authority
    ///   3. `[writable]` Pool mint
    ///   4. `[writable]` user pool token account
    ///   5. `[writable]` pool token_a vault  6. `[writable]` pool token_b vault
    ///   7. `[writable]` user token_a  8. `[writable]` user token_b
    ///   9. `[]` Token A mint  10. `[]` Token B mint
    ///   11. `[]` Pool token program
    ///   12. `[]` Token A program  13. `[]` Token B program
    WithdrawAllTokenTypes(WithdrawAllTokenTypes),

    ///   Deposits one token (priced as a swap plus a deposit) for pool tokens.
    ///
    ///   0. `[writable]` Token-swap
    ///   1. `[]` swap authority
    ///   2. `[]` user transfer authority
    ///   3. `[writable]` user SOURCE account
    ///   4. `[writable]` pool token_a vault  5. `[writable]` pool token_b vault
    ///   6. `[writable]` Pool mint
    ///   7. `[writable]` user pool token account
    ///   8. `[]` SOURCE mint  9. `[]` SOURCE token program
    ///   10. `[]` Pool token program
    DepositSingleTokenTypeExactAmountIn(DepositSingleTokenTypeExactAmountIn),

    ///   Burns pool tokens for an exact amount of one token.
    ///
    ///   0. `[writable]` Token-swap
    ///   1. `[]` swap authority
    ///   2. `[]` user transfer authority
    ///   3. `[writable]` Pool mint
    ///   4. `[writable]` user pool token account
    ///   5. `[writable]` pool token_a vault  6. `[writable]` pool token_b vault
    ///   7. `[writable]` user DESTINATION account
    ///   8. `[]` DESTINATION mint
    ///   9. `[]` Pool token program  10. `[]` DESTINATION token program
    WithdrawSingleTokenTypeExactAmountOut(WithdrawSingleTokenTypeExactAmountOut),

    ///   Swaps for an exact `amount_out`, paying at most `maximum_amount_in`. Same accounts as
    ///   `Swap`.
    SwapExactOut(SwapExactOut),

    ///   Creates and seeds a constant-product pool; the only creation path. Every check runs
    ///   before the first CPI and the seeds move before pool init, so it creates a funded pool or
    ///   moves nothing.
    ///
    ///   0. `[signer, writable]` Creator: payer and seed authority (a Solana wallet, or an EVM
    ///      user's external_auth PDA signed by the CPI precompile)
    ///   1. `[writable]` Pool PDA `[b"cp_pool", mint_a, mint_b, fee_bps_le]`
    ///   2. `[]` Pool authority PDA `[pool]`
    ///   3. `[]` Token A mint  4. `[]` Token B mint (must differ from A)
    ///   5. `[writable]` Vault A: authority's pre-created (normally empty) token account for mint A
    ///      (mint MUST equal 3)
    ///   6. `[writable]` Vault B: same for mint B (mint MUST equal 4)
    ///   7. `[writable]` LP mint PDA `[b"cp_lp", pool]` (created here)
    ///   8. `[writable]` Destination LP PDA `[b"cp_dest", pool]` (created here, creator-owned)
    ///   9. `[]` Pool (LP) token program  10. `[]` System program
    ///   11. `[writable]` Config PDA `[b"config"]` (the creation fee is paid into it): absent fails closed
    ///       (`PoolCreationNotConfigured`); mode 0 requires payer == config.admin (`PoolCreationRestricted`)
    ///   12. `[writable]` Creator's source account for mint A (mint MUST equal 3)
    ///   13. `[writable]` Creator's source account for mint B
    ///   14. `[]` Token program owning mint A (`spl-token` or Token-2022)
    ///   15. `[]` Token program owning mint B
    CreatePool(CreatePool),

    ///   One-shot, upgrade-authority-gated: creates `[b"config"]` with the initial
    ///   admin/treasury/mode.
    ///
    ///   0. `[signer, writable]` Payer
    ///   1. `[signer]` Upgrade authority (must match the one in account 3)
    ///   2. `[writable]` Config PDA `[b"config"]` (created here)
    ///   3. `[]` This program's ProgramData account (verified, never trusted)
    ///   4. `[]` System program
    InitializeConfig(InitializeConfig),

    ///   Admin only: sets the treasury (read live by `CollectProtocolFees`).
    ///
    ///   0. `[writable]` Config PDA  1. `[signer]` Admin
    SetTreasury(SetTreasury),

    ///   Admin only, step 1 of 2: sets `pending_admin`.
    ///
    ///   0. `[writable]` Config PDA  1. `[signer]` Current admin
    TransferAdmin(TransferAdmin),

    ///   Pending admin only, step 2 of 2: promotes `pending_admin`.
    ///
    ///   0. `[writable]` Config PDA  1. `[signer]` Pending admin
    AcceptAdmin,

    ///   Permissionless, no instruction data: amount and destination owner come from state,
    ///   never the caller. Moves the counters from the vaults to treasury-owned destinations, then
    ///   zeroes them. Account 10 is appended so a mixed-vault pool (e.g. one side Token-2022) gets
    ///   a token program per side while indices 0-9 stay stable.
    ///
    ///   0. `[writable]` Pool  1. `[]` Pool authority
    ///   2. `[writable]` Vault A  3. `[writable]` Vault B
    ///   4. `[writable]` Destination A  5. `[writable]` Destination B
    ///      (owners MUST equal config.treasury)
    ///   6. `[]` Mint A  7. `[]` Mint B
    ///   8. `[]` Config PDA
    ///   9. `[]` Token program A (owns Vault A)  10. `[]` Token program B (owns Vault B)
    CollectProtocolFees,

    ///   Admin only: sets `pool_creation_mode` (0 or 1).
    ///
    ///   0. `[writable]` Config PDA  1. `[signer]` Admin
    SetPoolCreation(SetPoolCreation),

    ///   Admin only: sets the pool creation fee that `CreatePool` moves from the payer to the config
    ///   PDA (0 = off; the admin as payer is always exempt). Grows a 98-byte config to 106 bytes
    ///   first, the admin paying the rent difference.
    ///
    ///   0. `[writable]` Config PDA  1. `[signer, writable]` Admin  2. `[]` System program
    SetCreateFee(SetCreateFee),

    ///   Permissionless, no instruction data: moves the config's lamports above its rent-exempt
    ///   floor to `config.treasury`. The destination is checked against state, never trusted.
    ///
    ///   0. `[writable]` Config PDA  1. `[writable]` Treasury (must equal config.treasury)
    CollectCreateFees,
}

impl SwapInstruction {
    /// Unpacks a byte buffer into a `SwapInstruction`.
    pub fn unpack(input: &[u8]) -> Result<Self, ProgramError> {
        let (&tag, rest) = input.split_first().ok_or(SwapError::InvalidInstruction)?;
        Ok(match tag {
            // Tag 0 ignores trailing bytes so an old tag-0 payload gets the named
            // `InstructionRetired` error.
            0 => {
                let _ = rest;
                Self::Initialize
            }
            1 => {
                let (amount_in, rest) = Self::unpack_u64(rest)?;
                let (minimum_amount_out, _rest) = Self::unpack_u64(rest)?;
                Self::Swap(Swap {
                    amount_in,
                    minimum_amount_out,
                })
            }
            2 => {
                let (pool_token_amount, rest) = Self::unpack_u64(rest)?;
                let (maximum_token_a_amount, rest) = Self::unpack_u64(rest)?;
                let (maximum_token_b_amount, _rest) = Self::unpack_u64(rest)?;
                Self::DepositAllTokenTypes(DepositAllTokenTypes {
                    pool_token_amount,
                    maximum_token_a_amount,
                    maximum_token_b_amount,
                })
            }
            3 => {
                let (pool_token_amount, rest) = Self::unpack_u64(rest)?;
                let (minimum_token_a_amount, rest) = Self::unpack_u64(rest)?;
                let (minimum_token_b_amount, _rest) = Self::unpack_u64(rest)?;
                Self::WithdrawAllTokenTypes(WithdrawAllTokenTypes {
                    pool_token_amount,
                    minimum_token_a_amount,
                    minimum_token_b_amount,
                })
            }
            4 => {
                let (source_token_amount, rest) = Self::unpack_u64(rest)?;
                let (minimum_pool_token_amount, _rest) = Self::unpack_u64(rest)?;
                Self::DepositSingleTokenTypeExactAmountIn(DepositSingleTokenTypeExactAmountIn {
                    source_token_amount,
                    minimum_pool_token_amount,
                })
            }
            5 => {
                let (destination_token_amount, rest) = Self::unpack_u64(rest)?;
                let (maximum_pool_token_amount, _rest) = Self::unpack_u64(rest)?;
                Self::WithdrawSingleTokenTypeExactAmountOut(WithdrawSingleTokenTypeExactAmountOut {
                    destination_token_amount,
                    maximum_pool_token_amount,
                })
            }
            6 => {
                let (amount_out, rest) = Self::unpack_u64(rest)?;
                let (maximum_amount_in, _rest) = Self::unpack_u64(rest)?;
                Self::SwapExactOut(SwapExactOut {
                    amount_out,
                    maximum_amount_in,
                })
            }
            7 => {
                // Layout: [fee_bps u16][seed_a u64][seed_b u64][fees][swap_curve][max_fee u64?].
                let (fee_bps, rest) = Self::unpack_u16(rest)?;
                let (seed_a, rest) = Self::unpack_u64(rest)?;
                let (seed_b, rest) = Self::unpack_u64(rest)?;
                if rest.len() >= Fees::LEN {
                    let (fees, rest) = rest.split_at(Fees::LEN);
                    let fees = Fees::unpack_unchecked(fees)?;
                    let (curve, max_create_fee_lamports) = if rest.len() == SwapCurve::LEN + 8 {
                        let (curve, max) = rest.split_at(SwapCurve::LEN);
                        (curve, Self::unpack_u64(max)?.0)
                    } else {
                        (rest, u64::MAX)
                    };
                    let swap_curve = SwapCurve::unpack_unchecked(curve)?;
                    Self::CreatePool(CreatePool {
                        fees,
                        swap_curve,
                        fee_bps,
                        seed_a,
                        seed_b,
                        max_create_fee_lamports,
                    })
                } else {
                    return Err(SwapError::InvalidInstruction.into());
                }
            }
            8 => {
                let (admin, rest) = Self::unpack_pubkey(rest)?;
                let (treasury, rest) = Self::unpack_pubkey(rest)?;
                let (&mode, _rest) = rest.split_first().ok_or(SwapError::InvalidInstruction)?;
                Self::InitializeConfig(InitializeConfig { admin, treasury, mode })
            }
            9 => {
                let (treasury, _rest) = Self::unpack_pubkey(rest)?;
                Self::SetTreasury(SetTreasury { treasury })
            }
            10 => {
                let (pending_admin, _rest) = Self::unpack_pubkey(rest)?;
                Self::TransferAdmin(TransferAdmin { pending_admin })
            }
            11 => {
                let _ = rest;
                Self::AcceptAdmin
            }
            12 => {
                let _ = rest;
                Self::CollectProtocolFees
            }
            13 => {
                let (&mode, _rest) = rest.split_first().ok_or(SwapError::InvalidInstruction)?;
                Self::SetPoolCreation(SetPoolCreation { mode })
            }
            14 => {
                let (create_fee_lamports, _rest) = Self::unpack_u64(rest)?;
                Self::SetCreateFee(SetCreateFee { create_fee_lamports })
            }
            15 => {
                let _ = rest;
                Self::CollectCreateFees
            }
            _ => return Err(SwapError::InvalidInstruction.into()),
        })
    }

    fn unpack_pubkey(input: &[u8]) -> Result<(Pubkey, &[u8]), ProgramError> {
        if input.len() >= 32 {
            let (bytes, rest) = input.split_at(32);
            let pubkey = Pubkey::try_from(bytes).map_err(|_| SwapError::InvalidInstruction)?;
            Ok((pubkey, rest))
        } else {
            Err(SwapError::InvalidInstruction.into())
        }
    }

    fn unpack_u16(input: &[u8]) -> Result<(u16, &[u8]), ProgramError> {
        if input.len() >= 2 {
            let (bytes, rest) = input.split_at(2);
            let v = u16::from_le_bytes(bytes.try_into().map_err(|_| SwapError::InvalidInstruction)?);
            Ok((v, rest))
        } else {
            Err(SwapError::InvalidInstruction.into())
        }
    }

    fn unpack_u64(input: &[u8]) -> Result<(u64, &[u8]), ProgramError> {
        if input.len() >= 8 {
            let (amount, rest) = input.split_at(8);
            let amount = amount
                .get(..8)
                .and_then(|slice| slice.try_into().ok())
                .map(u64::from_le_bytes)
                .ok_or(SwapError::InvalidInstruction)?;
            Ok((amount, rest))
        } else {
            Err(SwapError::InvalidInstruction.into())
        }
    }

    /// Packs a `SwapInstruction` into a byte buffer.
    #[cfg(any(test, not(feature = "production")))]
    pub fn pack(&self) -> Vec<u8> {
        let mut buf = Vec::with_capacity(size_of::<Self>());
        match self {
            Self::Initialize => {
                buf.push(0);
            }
            Self::Swap(Swap {
                amount_in,
                minimum_amount_out,
            }) => {
                buf.push(1);
                buf.extend_from_slice(&amount_in.to_le_bytes());
                buf.extend_from_slice(&minimum_amount_out.to_le_bytes());
            }
            Self::DepositAllTokenTypes(DepositAllTokenTypes {
                pool_token_amount,
                maximum_token_a_amount,
                maximum_token_b_amount,
            }) => {
                buf.push(2);
                buf.extend_from_slice(&pool_token_amount.to_le_bytes());
                buf.extend_from_slice(&maximum_token_a_amount.to_le_bytes());
                buf.extend_from_slice(&maximum_token_b_amount.to_le_bytes());
            }
            Self::WithdrawAllTokenTypes(WithdrawAllTokenTypes {
                pool_token_amount,
                minimum_token_a_amount,
                minimum_token_b_amount,
            }) => {
                buf.push(3);
                buf.extend_from_slice(&pool_token_amount.to_le_bytes());
                buf.extend_from_slice(&minimum_token_a_amount.to_le_bytes());
                buf.extend_from_slice(&minimum_token_b_amount.to_le_bytes());
            }
            Self::DepositSingleTokenTypeExactAmountIn(DepositSingleTokenTypeExactAmountIn {
                source_token_amount,
                minimum_pool_token_amount,
            }) => {
                buf.push(4);
                buf.extend_from_slice(&source_token_amount.to_le_bytes());
                buf.extend_from_slice(&minimum_pool_token_amount.to_le_bytes());
            }
            Self::WithdrawSingleTokenTypeExactAmountOut(
                WithdrawSingleTokenTypeExactAmountOut {
                    destination_token_amount,
                    maximum_pool_token_amount,
                },
            ) => {
                buf.push(5);
                buf.extend_from_slice(&destination_token_amount.to_le_bytes());
                buf.extend_from_slice(&maximum_pool_token_amount.to_le_bytes());
            }
            Self::SwapExactOut(SwapExactOut {
                amount_out,
                maximum_amount_in,
            }) => {
                buf.push(6);
                buf.extend_from_slice(&amount_out.to_le_bytes());
                buf.extend_from_slice(&maximum_amount_in.to_le_bytes());
            }
            Self::CreatePool(CreatePool {
                fees,
                swap_curve,
                fee_bps,
                seed_a,
                seed_b,
                max_create_fee_lamports,
            }) => {
                buf.push(7);
                buf.extend_from_slice(&fee_bps.to_le_bytes());
                buf.extend_from_slice(&seed_a.to_le_bytes());
                buf.extend_from_slice(&seed_b.to_le_bytes());
                let mut fees_slice = [0u8; Fees::LEN];
                Pack::pack_into_slice(fees, &mut fees_slice[..]);
                buf.extend_from_slice(&fees_slice);
                let mut swap_curve_slice = [0u8; SwapCurve::LEN];
                Pack::pack_into_slice(swap_curve, &mut swap_curve_slice[..]);
                buf.extend_from_slice(&swap_curve_slice);
                if *max_create_fee_lamports != u64::MAX {
                    buf.extend_from_slice(&max_create_fee_lamports.to_le_bytes());
                }
            }
            Self::InitializeConfig(InitializeConfig { admin, treasury, mode }) => {
                buf.push(8);
                buf.extend_from_slice(admin.as_ref());
                buf.extend_from_slice(treasury.as_ref());
                buf.push(*mode);
            }
            Self::SetTreasury(SetTreasury { treasury }) => {
                buf.push(9);
                buf.extend_from_slice(treasury.as_ref());
            }
            Self::TransferAdmin(TransferAdmin { pending_admin }) => {
                buf.push(10);
                buf.extend_from_slice(pending_admin.as_ref());
            }
            Self::AcceptAdmin => {
                buf.push(11);
            }
            Self::CollectProtocolFees => {
                buf.push(12);
            }
            Self::SetPoolCreation(SetPoolCreation { mode }) => {
                buf.push(13);
                buf.push(*mode);
            }
            Self::SetCreateFee(SetCreateFee { create_fee_lamports }) => {
                buf.push(14);
                buf.extend_from_slice(&create_fee_lamports.to_le_bytes());
            }
            Self::CollectCreateFees => {
                buf.push(15);
            }
        }
        buf
    }
}

/// Creates a `swap` instruction.
#[cfg(any(test, not(feature = "production")))]
pub fn swap(
    program_id: &Pubkey,
    source_token_program_id: &Pubkey,
    destination_token_program_id: &Pubkey,
    pool_token_program_id: &Pubkey,
    swap_pubkey: &Pubkey,
    authority_pubkey: &Pubkey,
    user_transfer_authority_pubkey: &Pubkey,
    source_pubkey: &Pubkey,
    swap_source_pubkey: &Pubkey,
    swap_destination_pubkey: &Pubkey,
    destination_pubkey: &Pubkey,
    pool_mint_pubkey: &Pubkey,
    source_mint_pubkey: &Pubkey,
    destination_mint_pubkey: &Pubkey,
    instruction: Swap,
) -> Result<Instruction, ProgramError> {
    let data = SwapInstruction::Swap(instruction).pack();

    // Meta 0 (swap state) is writable: the swap writes the fee counter.
    let accounts = vec![
        AccountMeta::new(*swap_pubkey, false),
        AccountMeta::new_readonly(*authority_pubkey, false),
        AccountMeta::new_readonly(*user_transfer_authority_pubkey, true),
        AccountMeta::new(*source_pubkey, false),
        AccountMeta::new(*swap_source_pubkey, false),
        AccountMeta::new(*swap_destination_pubkey, false),
        AccountMeta::new(*destination_pubkey, false),
        AccountMeta::new(*pool_mint_pubkey, false),
        AccountMeta::new_readonly(*source_mint_pubkey, false),
        AccountMeta::new_readonly(*destination_mint_pubkey, false),
        AccountMeta::new_readonly(*source_token_program_id, false),
        AccountMeta::new_readonly(*destination_token_program_id, false),
        AccountMeta::new_readonly(*pool_token_program_id, false),
    ];

    Ok(Instruction {
        program_id: *program_id,
        accounts,
        data,
    })
}

#[cfg(test)]
mod builders;
#[cfg(test)]
pub use builders::*;

#[cfg(test)]
mod tests;

// ---
// Derived from spl-token-swap (Solana Program Library), Copyright Solana Labs,
// licensed under the Apache License, Version 2.0 (see LICENSES/Apache-2.0.txt).
// Modified by Rome Protocol. Rome's modifications are under the Rome Protocol
// licence (see LICENSE); the upstream portions remain under Apache-2.0. See NOTICE.
