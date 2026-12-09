#![deny(missing_docs)]

//! Rome DEX limit-order and DCA program: escrowed orders executed by a permissionless keeper.
//! See the crate README for the trust model and invariants.

pub mod error;
pub mod instruction;
pub mod processor;
pub mod state;

#[cfg(not(feature = "no-entrypoint"))]
mod entrypoint;

pub use solana_program;

/// The Rome DEX program id on the devnet chains.
pub const DEVNET_DEX_PROGRAM_ID: solana_program::pubkey::Pubkey =
    solana_program::pubkey!("6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey");

/// Raw bytes of the mainnet DEX program id `396y8Z3JwZ24mJ14uzbsFNsLRvPd4SkG7kicRu3MkZFN`.
pub const MAINNET_DEX_PROGRAM_ID_BYTES: [u8; 32] = [
    31, 202, 196, 161, 234, 208, 232, 84, 138, 237, 4, 195, 38, 77, 236, 199, 255, 75, 154, 250, 101, 163, 91, 127, 110,
    121, 92, 84, 205, 71, 246, 249,
];

/// The Rome DEX program id on mainnet.
pub const MAINNET_DEX_PROGRAM_ID: solana_program::pubkey::Pubkey =
    solana_program::pubkey::Pubkey::new_from_array(MAINNET_DEX_PROGRAM_ID_BYTES);

/// True when the id is the all-zero placeholder.
pub const fn is_unset(id: &[u8; 32]) -> bool {
    let mut i = 0;
    while i < 32 {
        if id[i] != 0 {
            return false;
        }
        i += 1;
    }
    true
}

#[cfg(feature = "mainnet")]
const _: () = assert!(
    !is_unset(&MAINNET_DEX_PROGRAM_ID_BYTES),
    "MAINNET_DEX_PROGRAM_ID is still the placeholder: fill in the mainnet dex id before a mainnet build"
);

/// The one DEX program swaps are routed through (devnet id; the `mainnet` feature selects the mainnet id).
#[cfg(not(feature = "mainnet"))]
pub const DEX_PROGRAM_ID: solana_program::pubkey::Pubkey = DEVNET_DEX_PROGRAM_ID;
/// The one DEX program swaps are routed through (mainnet id).
#[cfg(feature = "mainnet")]
pub const DEX_PROGRAM_ID: solana_program::pubkey::Pubkey = MAINNET_DEX_PROGRAM_ID;

#[cfg(not(feature = "mainnet"))]
solana_program::declare_id!("ordWTztCBW7fpoq6eLHQBp2aeoB17CAbmAx6FjtfQ7C");
#[cfg(feature = "mainnet")]
solana_program::declare_id!("vGYV4JwdxwakJYGn2pZfEvuYK3itDGk1wLGNHHsynnN");

#[cfg(test)]
mod declared_id_tests {
    #[cfg(not(feature = "mainnet"))]
    #[test]
    fn declared_id_is_the_devnet_orders() {
        assert_eq!(crate::id().to_string(), "ordWTztCBW7fpoq6eLHQBp2aeoB17CAbmAx6FjtfQ7C");
    }

    #[cfg(feature = "mainnet")]
    #[test]
    fn declared_id_is_the_mainnet_orders() {
        assert_eq!(crate::id().to_string(), "vGYV4JwdxwakJYGn2pZfEvuYK3itDGk1wLGNHHsynnN");
    }
}

#[cfg(test)]
mod tests;
