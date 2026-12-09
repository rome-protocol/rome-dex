//! Protocol config: the `[b"config"]` PDA (admin, treasury, pool-creation mode, pool creation fee);
//! `version` is byte 0.

use {
    arrayref::{array_mut_ref, array_ref, array_refs, mut_array_refs},
    solana_program::{program_error::ProgramError, pubkey::Pubkey},
};
#[cfg(any(test, not(feature = "production")))]
use solana_program::program_pack::{IsInitialized, Pack, Sealed};

/// Seed of the config PDA.
pub const CONFIG_SEED: &[u8] = b"config";

/// `pool_creation_mode`: only the admin may create pools.
#[cfg(any(test, not(feature = "production")))]
pub const MODE_ADMIN_ONLY: u8 = 0;
/// `pool_creation_mode`: anyone may create pools.
pub const MODE_PERMISSIONLESS: u8 = 1;

/// Live version tag; any other byte (incl. 0) means uninitialized.
pub const CONFIG_VERSION: u8 = 1;

/// Protocol-wide authority + policy config. One PDA, never per-pool.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ProtocolConfig {
    /// 1 = initialized; any other byte is refused like 0.
    pub version: u8,
    /// Signs admin ops; payer for `CreatePool` in mode 0.
    pub admin: Pubkey,
    /// In-flight `TransferAdmin` target; default = none.
    pub pending_admin: Pubkey,
    /// Owner of `CollectProtocolFees` destinations; read live.
    pub treasury: Pubkey,
    /// 0 = admin-only, 1 = permissionless; any other byte acts as admin-only.
    pub pool_creation_mode: u8,
    /// Lamports `CreatePool` moves from the payer to this PDA (admin exempt); 0 = off. Stored at
    /// offset 98; a 98-byte (v1) account reads 0.
    pub create_fee_lamports: u64,
}

impl ProtocolConfig {
    /// Account-absolute layout length (head + `create_fee_lamports`).
    pub const LEN: usize = 106;
    /// Length of the original layout (no fee field). Such an account reads fee 0 and keeps this
    /// length until `SetCreateFee` grows it.
    pub const LEN_V1: usize = 98;

    /// Reads the config from an account of at least `LEN_V1` bytes; the fee is read only when the
    /// account is at least `LEN` bytes, else it is 0.
    pub fn unpack_from_slice(input: &[u8]) -> Result<Self, ProgramError> {
        if input.len() < Self::LEN_V1 {
            return Err(ProgramError::InvalidAccountData);
        }
        let head = array_ref![input, 0, ProtocolConfig::LEN_V1];
        let (version, admin, pending_admin, treasury, pool_creation_mode) =
            array_refs![head, 1, 32, 32, 32, 1];
        let create_fee_lamports = if input.len() >= Self::LEN {
            u64::from_le_bytes(*array_ref![input, ProtocolConfig::LEN_V1, 8])
        } else {
            0
        };
        Ok(Self {
            version: version[0],
            admin: Pubkey::new_from_array(*admin),
            pending_admin: Pubkey::new_from_array(*pending_admin),
            treasury: Pubkey::new_from_array(*treasury),
            pool_creation_mode: pool_creation_mode[0],
            create_fee_lamports,
        })
    }

    /// Writes the config into an account of at least `LEN_V1` bytes: always the 98-byte head, and
    /// the fee only when the account is at least `LEN` bytes. Used by every admin write so a v1
    /// account keeps working at its own length.
    pub fn store(&self, output: &mut [u8]) -> Result<(), ProgramError> {
        if output.len() < Self::LEN_V1 {
            return Err(ProgramError::AccountDataTooSmall);
        }
        let head = array_mut_ref![output, 0, ProtocolConfig::LEN_V1];
        let (version, admin, pending_admin, treasury, pool_creation_mode) =
            mut_array_refs![head, 1, 32, 32, 32, 1];
        version[0] = self.version;
        admin.copy_from_slice(self.admin.as_ref());
        pending_admin.copy_from_slice(self.pending_admin.as_ref());
        treasury.copy_from_slice(self.treasury.as_ref());
        pool_creation_mode[0] = self.pool_creation_mode;
        if output.len() >= Self::LEN {
            output[Self::LEN_V1..Self::LEN].copy_from_slice(&self.create_fee_lamports.to_le_bytes());
        }
        Ok(())
    }

    /// Derives the config PDA.
    pub fn find_address(program_id: &Pubkey) -> (Pubkey, u8) {
        Pubkey::find_program_address(&[CONFIG_SEED], program_id)
    }

    /// Fail-closed: only `MODE_PERMISSIONLESS` lifts the admin-only gate.
    pub fn is_permissionless(&self) -> bool {
        self.pool_creation_mode == MODE_PERMISSIONLESS
    }
}

#[cfg(any(test, not(feature = "production")))]
impl Sealed for ProtocolConfig {}

#[cfg(any(test, not(feature = "production")))]
impl IsInitialized for ProtocolConfig {
    fn is_initialized(&self) -> bool {
        self.version == CONFIG_VERSION
    }
}

#[cfg(any(test, not(feature = "production")))]
impl Pack for ProtocolConfig {
    const LEN: usize = ProtocolConfig::LEN;

    fn pack_into_slice(&self, output: &mut [u8]) {
        self.store(output).expect("config output too small");
    }

    fn unpack_from_slice(input: &[u8]) -> Result<Self, ProgramError> {
        ProtocolConfig::unpack_from_slice(input)
    }
}

#[cfg(test)]
mod tests;
