#![deny(missing_docs)]

//! Rome DEX concentrated-liquidity AMM. Positions are PDAs, not NFTs, and every owner-gated
//! instruction takes the owner as one signer, so a Solana wallet and an EVM user's `external_auth` PDA use it alike.
//!
//! Prices are Q64.64: `sqrt_price = floor(sqrt(token1 / token0) * 2^64)`; tick `t` is price `1.0001^t`.
//! Rounding always favors the pool.

pub mod curve;
pub mod engine;
pub mod error;
pub mod instruction;
pub mod processor;
pub mod state;

#[cfg(not(feature = "no-entrypoint"))]
mod entrypoint;

pub use solana_program;

#[cfg(not(feature = "mainnet"))]
solana_program::declare_id!("cLMnFFfMWiY2112VJ57PjBmYRZkSBLxPnpd7DuzMS5i");
#[cfg(feature = "mainnet")]
solana_program::declare_id!("EwfV96mJEe1qoYa3J6H2B1BvUV61DiTUDspDUsEZABPv");

#[cfg(test)]
mod declared_id_tests {
    #[cfg(not(feature = "mainnet"))]
    #[test]
    fn declared_id_is_the_devnet_clmm() {
        assert_eq!(crate::id().to_string(), "cLMnFFfMWiY2112VJ57PjBmYRZkSBLxPnpd7DuzMS5i");
    }

    #[cfg(feature = "mainnet")]
    #[test]
    fn declared_id_is_the_mainnet_clmm() {
        assert_eq!(crate::id().to_string(), "EwfV96mJEe1qoYa3J6H2B1BvUV61DiTUDspDUsEZABPv");
    }
}

#[cfg(test)] mod overflow_canary;
