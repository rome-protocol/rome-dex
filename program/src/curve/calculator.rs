//! Swap calculations

use crate::error::SwapError;
#[cfg(any(test, not(feature = "production")))]
use spl_math::precise_number::PreciseNumber;

/// Initial pool token supply for a new swap.
pub const INITIAL_SWAP_POOL_AMOUNT: u128 = 1_000_000_000;

/// Virtual LP lock: counted in the effective LP supply (mint supply + this) but never minted.
/// `CreatePool` mints `INITIAL_SWAP_POOL_AMOUNT - MINIMUM_LP_SUPPLY`.
pub const MINIMUM_LP_SUPPLY: u64 = 1_000;

/// Maps 0 to `None` (calculation failure).
pub fn map_zero_to_none(x: u128) -> Option<u128> {
    if x == 0 {
        None
    } else {
        Some(x)
    }
}

/// Trade direction; curves may treat each token differently.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum TradeDirection {
    /// Input A, output B.
    AtoB,
    /// Input B, output A.
    BtoA,
}

/// Rounding direction, chosen so users never gain value.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum RoundDirection {
    /// Round down.
    Floor,
    /// Round up.
    Ceiling,
}

/// Results of swapping a source token for a destination token.
#[derive(Debug, PartialEq)]
pub struct SwapWithoutFeesResult {
    /// Source amount swapped.
    pub source_amount_swapped: u128,
    /// Destination amount swapped.
    pub destination_amount_swapped: u128,
}

/// Results of depositing both tokens.
#[derive(Debug, PartialEq)]
pub struct TradingTokenResult {
    /// Token A amount.
    pub token_a_amount: u128,
    /// Token B amount.
    pub token_b_amount: u128,
}

/// Packing for trait objects (`Pack` cannot be used as `dyn Pack`).
pub trait DynPack {
    /// Packs the trait object.
    fn pack_into_slice(&self, dst: &mut [u8]);
}

/// Operations a swap curve provides.
pub trait CurveCalculator: DynPack {
    /// Destination amount for a source amount.
    fn swap_without_fees(
        &self,
        source_amount: u128,
        swap_source_amount: u128,
        swap_destination_amount: u128,
        trade_direction: TradeDirection,
    ) -> Option<SwapWithoutFeesResult>;

    /// Source amount for an exact destination amount; `None` = unsupported.
    fn swap_to_exact_out(
        &self,
        destination_amount: u128,
        swap_source_amount: u128,
        swap_destination_amount: u128,
        trade_direction: TradeDirection,
    ) -> Option<SwapWithoutFeesResult>;

    /// Initial pool token supply; the default is a fixed Balancer-style amount.
    fn new_pool_supply(&self) -> u128 {
        INITIAL_SWAP_POOL_AMOUNT
    }

    /// Trading tokens for an amount of pool tokens.
    fn pool_tokens_to_trading_tokens(
        &self,
        pool_tokens: u128,
        pool_token_supply: u128,
        swap_token_a_amount: u128,
        swap_token_b_amount: u128,
        round_direction: RoundDirection,
    ) -> Option<TradingTokenResult>;

    /// Pool tokens for a single-token deposit (a swap plus a deposit).
    fn deposit_single_token_type(
        &self,
        source_amount: u128,
        swap_token_a_amount: u128,
        swap_token_b_amount: u128,
        pool_supply: u128,
        trade_direction: TradeDirection,
    ) -> Option<u128>;

    /// Pool tokens for a single-token withdrawal (a withdrawal plus a swap).
    fn withdraw_single_token_type_exact_out(
        &self,
        source_amount: u128,
        swap_token_a_amount: u128,
        swap_token_b_amount: u128,
        pool_supply: u128,
        trade_direction: TradeDirection,
        round_direction: RoundDirection,
    ) -> Option<u128>;

    /// Checks the curve parameters.
    fn validate(&self) -> Result<(), SwapError>;

    /// Checks the initial supply; constant product needs both sides non-zero.
    fn validate_supply(&self, token_a_amount: u64, token_b_amount: u64) -> Result<(), SwapError> {
        if token_a_amount == 0 {
            return Err(SwapError::EmptySupply);
        }
        if token_b_amount == 0 {
            return Err(SwapError::EmptySupply);
        }
        Ok(())
    }

    /// Whether deposits are allowed after init; offset curves refuse (the creator could steal).
    #[cfg(not(feature = "production"))]
    fn allows_deposits(&self) -> bool {
        true
    }

    /// Curve value in `tokens^1` dimension (sqrt of a product invariant), for value-preservation
    /// checks.
    #[cfg(any(test, not(feature = "production")))]
    fn normalized_value(
        &self,
        swap_token_a_amount: u128,
        swap_token_b_amount: u128,
    ) -> Option<PreciseNumber>;
}

#[cfg(test)]
pub mod test;

// ---
// Derived from spl-token-swap (Solana Program Library), Copyright Solana Labs,
// licensed under the Apache License, Version 2.0 (see LICENSES/Apache-2.0.txt).
// Modified by Rome Protocol. Rome's modifications are under the Rome Protocol
// licence (see LICENSE); the upstream portions remain under Apache-2.0. See NOTICE.
