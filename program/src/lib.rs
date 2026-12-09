#![cfg_attr(not(test), deny(missing_docs))]

//! Rome DEX: a constant-product AMM (fork of spl-token-swap).

pub mod config;
pub mod constraints;
pub mod curve;
pub mod error;
pub mod instruction;
pub mod processor;
pub mod state;

#[cfg(not(feature = "no-entrypoint"))]
mod entrypoint;

#[cfg(not(feature = "mainnet"))]
solana_program::declare_id!("6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey");
#[cfg(feature = "mainnet")]
solana_program::declare_id!("396y8Z3JwZ24mJ14uzbsFNsLRvPd4SkG7kicRu3MkZFN");

#[cfg(test)]
mod declared_id_tests {
    #[cfg(not(feature = "mainnet"))]
    #[test]
    fn declared_id_is_the_devnet_dex() {
        assert_eq!(crate::id().to_string(), "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey");
    }

    #[cfg(feature = "mainnet")]
    #[test]
    fn declared_id_is_the_mainnet_dex() {
        assert_eq!(crate::id().to_string(), "396y8Z3JwZ24mJ14uzbsFNsLRvPd4SkG7kicRu3MkZFN");
    }
}

#[cfg(test)]
mod overflow_canary;

// ---
// Derived from spl-token-swap (Solana Program Library), Copyright Solana Labs,
// licensed under the Apache License, Version 2.0 (see LICENSES/Apache-2.0.txt).
// Modified by Rome Protocol. Rome's modifications are under the Rome Protocol
// licence (see LICENSE); the upstream portions remain under Apache-2.0. See NOTICE.
