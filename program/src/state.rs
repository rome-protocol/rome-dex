//! State transition types

use {
    crate::curve::{base::SwapCurve, fees::Fees},
    arrayref::{array_mut_ref, array_ref, array_refs, mut_array_refs},
    solana_program::{
        program_error::ProgramError,
        program_pack::{IsInitialized, Pack, Sealed},
        pubkey::Pubkey,
    },
    std::sync::Arc,
};

/// Access to swap state across versions.
pub trait SwapState {
    /// Is the swap initialized.
    fn is_initialized(&self) -> bool;
    /// Bump seed of the pool authority PDA.
    fn bump_seed(&self) -> u8;
    /// Token program of the pool's tokens.
    fn token_program_id(&self) -> &Pubkey;
    /// Token A vault.
    fn token_a_account(&self) -> &Pubkey;
    /// Token B vault.
    fn token_b_account(&self) -> &Pubkey;
    /// Pool token mint.
    fn pool_mint(&self) -> &Pubkey;

    /// Token A mint.
    fn token_a_mint(&self) -> &Pubkey;
    /// Token B mint.
    fn token_b_mint(&self) -> &Pubkey;

    /// Protocol fee counter for A-source swaps (not a spendable account).
    fn protocol_fees_a(&self) -> u64;
    /// Protocol fee counter for B-source swaps.
    fn protocol_fees_b(&self) -> u64;

    /// Fee schedule.
    fn fees(&self) -> &Fees;
    /// Curve parameters.
    fn swap_curve(&self) -> &SwapCurve;
}

/// All state versions.
pub enum SwapVersion {
    /// Latest version, used for new pools.
    SwapV2(SwapV2),
}

/// Custom pack/unpack: `Pack`'s size checks would break version compatibility.
impl SwapVersion {
    /// Size of the latest version, with its version byte.
    pub const LATEST_LEN: usize = 1 + SwapV2::LEN;

    /// Packs a swap by version.
    pub fn pack(src: Self, dst: &mut [u8]) -> Result<(), ProgramError> {
        match src {
            Self::SwapV2(swap_info) => {
                dst[0] = 2;
                SwapV2::pack(swap_info, &mut dst[1..])
            }
        }
    }

    /// Unpacks a swap account into a `SwapState` object.
    pub fn unpack(input: &[u8]) -> Result<Arc<dyn SwapState>, ProgramError> {
        let (&version, rest) = input
            .split_first()
            .ok_or(ProgramError::InvalidAccountData)?;
        match version {
            2 => Ok(Arc::new(SwapV2::unpack(rest)?)),
            // Unknown versions (including retired v1) read as uninitialized.
            _ => Err(ProgramError::UninitializedAccount),
        }
    }

    /// Checks initialization before any instruction runs, for all versions.
    pub fn is_initialized(input: &[u8]) -> bool {
        match Self::unpack(input) {
            Ok(swap) => swap.is_initialized(),
            Err(_) => false,
        }
    }
}

/// v2 layout; the two protocol fee counters sit at the tail (the router reads them).
#[repr(C)]
#[cfg_attr(any(test, not(feature = "production")), derive(Debug, Default, PartialEq))]
pub struct SwapV2 {
    /// Initialized flag.
    pub is_initialized: bool,
    /// Bump seed of the pool authority PDA (owns both vaults and the pool mint).
    pub bump_seed: u8,

    /// Token program of the pool's tokens.
    pub token_program_id: Pubkey,

    /// Token A.
    pub token_a: Pubkey,
    /// Token B.
    pub token_b: Pubkey,

    /// Pool token mint.
    pub pool_mint: Pubkey,

    /// Token A mint.
    pub token_a_mint: Pubkey,
    /// Token B mint.
    pub token_b_mint: Pubkey,

    /// Fee schedule.
    pub fees: Fees,

    /// Curve parameters.
    pub swap_curve: SwapCurve,

    /// Protocol fee counter, A-source swaps (token A units); in the vault, not LP-owned.
    pub protocol_fees_a: u64,
    /// Protocol fee counter, B-source swaps (token B units).
    pub protocol_fees_b: u64,
}

impl SwapState for SwapV2 {
    fn is_initialized(&self) -> bool {
        self.is_initialized
    }

    fn bump_seed(&self) -> u8 {
        self.bump_seed
    }

    fn token_program_id(&self) -> &Pubkey {
        &self.token_program_id
    }

    fn token_a_account(&self) -> &Pubkey {
        &self.token_a
    }

    fn token_b_account(&self) -> &Pubkey {
        &self.token_b
    }

    fn pool_mint(&self) -> &Pubkey {
        &self.pool_mint
    }

    fn token_a_mint(&self) -> &Pubkey {
        &self.token_a_mint
    }

    fn token_b_mint(&self) -> &Pubkey {
        &self.token_b_mint
    }

    fn protocol_fees_a(&self) -> u64 {
        self.protocol_fees_a
    }

    fn protocol_fees_b(&self) -> u64 {
        self.protocol_fees_b
    }

    fn fees(&self) -> &Fees {
        &self.fees
    }

    fn swap_curve(&self) -> &SwapCurve {
        &self.swap_curve
    }
}

impl Sealed for SwapV2 {}
impl IsInitialized for SwapV2 {
    fn is_initialized(&self) -> bool {
        self.is_initialized
    }
}

impl Pack for SwapV2 {
    const LEN: usize = 307;

    fn pack_into_slice(&self, output: &mut [u8]) {
        let output = array_mut_ref![output, 0, 307];
        let (
            is_initialized,
            bump_seed,
            token_program_id,
            token_a,
            token_b,
            pool_mint,
            token_a_mint,
            token_b_mint,
            fees,
            swap_curve,
            protocol_fees_a,
            protocol_fees_b,
        ) = mut_array_refs![output, 1, 1, 32, 32, 32, 32, 32, 32, 64, 33, 8, 8];
        is_initialized[0] = self.is_initialized as u8;
        bump_seed[0] = self.bump_seed;
        token_program_id.copy_from_slice(self.token_program_id.as_ref());
        token_a.copy_from_slice(self.token_a.as_ref());
        token_b.copy_from_slice(self.token_b.as_ref());
        pool_mint.copy_from_slice(self.pool_mint.as_ref());
        token_a_mint.copy_from_slice(self.token_a_mint.as_ref());
        token_b_mint.copy_from_slice(self.token_b_mint.as_ref());
        self.fees.pack_into_slice(&mut fees[..]);
        self.swap_curve.pack_into_slice(&mut swap_curve[..]);
        *protocol_fees_a = self.protocol_fees_a.to_le_bytes();
        *protocol_fees_b = self.protocol_fees_b.to_le_bytes();
    }

    fn unpack_from_slice(input: &[u8]) -> Result<Self, ProgramError> {
        let input = array_ref![input, 0, 307];
        let (
            is_initialized,
            bump_seed,
            token_program_id,
            token_a,
            token_b,
            pool_mint,
            token_a_mint,
            token_b_mint,
            fees,
            swap_curve,
            protocol_fees_a,
            protocol_fees_b,
        ) = array_refs![input, 1, 1, 32, 32, 32, 32, 32, 32, 64, 33, 8, 8];
        Ok(Self {
            is_initialized: match is_initialized {
                [0] => false,
                [1] => true,
                _ => return Err(ProgramError::InvalidAccountData),
            },
            bump_seed: bump_seed[0],
            token_program_id: Pubkey::new_from_array(*token_program_id),
            token_a: Pubkey::new_from_array(*token_a),
            token_b: Pubkey::new_from_array(*token_b),
            pool_mint: Pubkey::new_from_array(*pool_mint),
            token_a_mint: Pubkey::new_from_array(*token_a_mint),
            token_b_mint: Pubkey::new_from_array(*token_b_mint),
            fees: Fees::unpack_from_slice(fees)?,
            swap_curve: SwapCurve::unpack_from_slice(swap_curve)?,
            protocol_fees_a: u64::from_le_bytes(*protocol_fees_a),
            protocol_fees_b: u64::from_le_bytes(*protocol_fees_b),
        })
    }
}

#[cfg(test)]
mod tests;

// ---
// Derived from spl-token-swap (Solana Program Library), Copyright Solana Labs,
// licensed under the Apache License, Version 2.0 (see LICENSES/Apache-2.0.txt).
// Modified by Rome Protocol. Rome's modifications are under the Rome Protocol
// licence (see LICENSE); the upstream portions remain under Apache-2.0. See NOTICE.
