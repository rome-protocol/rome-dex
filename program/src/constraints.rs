//! Fee and curve constraints for production builds.

#[cfg(not(feature = "production"))]
use crate::curve::base::{CurveType, SwapCurve};
use {
    crate::{curve::fees::Fees, error::SwapError},
    solana_program::program_error::ProgramError,
};

/// Fee and curve policy for pool creation.
pub struct SwapConstraints<'a> {
    /// Allowed curve types. The production build has one curve type, so it has no such check.
    #[cfg(not(feature = "production"))]
    pub valid_curve_types: &'a [CurveType],
    /// Fee minimums; denominators must match exactly.
    pub fees: &'a Fees,
    /// Exact `(fee_bps, Fees)` tiers `CreatePool` must match; empty = no tier policy.
    pub fee_tiers: &'a [(u16, Fees)],
}

impl<'a> SwapConstraints<'a> {
    /// Checks the curve type is allowed.
    #[cfg(not(feature = "production"))]
    pub fn validate_curve(&self, swap_curve: &SwapCurve) -> Result<(), ProgramError> {
        if self.valid_curve_types.contains(&swap_curve.curve_type) {
            Ok(())
        } else {
            Err(SwapError::UnsupportedCurveType.into())
        }
    }

    /// Checks the fees meet the minimums.
    pub fn validate_fees(&self, fees: &Fees) -> Result<(), ProgramError> {
        if fees.trade_fee_numerator >= self.fees.trade_fee_numerator
            && fees.trade_fee_denominator == self.fees.trade_fee_denominator
            && fees.owner_trade_fee_numerator >= self.fees.owner_trade_fee_numerator
            && fees.owner_trade_fee_denominator == self.fees.owner_trade_fee_denominator
            && fees.owner_withdraw_fee_numerator >= self.fees.owner_withdraw_fee_numerator
            && fees.owner_withdraw_fee_denominator == self.fees.owner_withdraw_fee_denominator
            && fees.host_fee_numerator == self.fees.host_fee_numerator
            && fees.host_fee_denominator == self.fees.host_fee_denominator
        {
            Ok(())
        } else {
            Err(SwapError::InvalidFee.into())
        }
    }

    /// `fee_bps` must be a curated tier and `fees` its exact split; no-op if the table is empty.
    pub fn validate_fee_tier(&self, fee_bps: u16, fees: &Fees) -> Result<(), ProgramError> {
        if self.fee_tiers.is_empty() {
            return Ok(());
        }
        match self.fee_tiers.iter().find(|(bps, _)| *bps == fee_bps) {
            Some((_, tier)) if tier == fees => Ok(()),
            _ => Err(SwapError::FeeTierMismatch.into()),
        }
    }
}

/// One tier: trade and owner cut over 10000, no withdraw or host fee.
const fn curated_tier(fee_bps: u16, trade_num: u64, owner_num: u64) -> (u16, Fees) {
    (
        fee_bps,
        Fees {
            trade_fee_numerator: trade_num,
            trade_fee_denominator: 10000,
            owner_trade_fee_numerator: owner_num,
            owner_trade_fee_denominator: 10000,
            owner_withdraw_fee_numerator: 0,
            owner_withdraw_fee_denominator: 0,
            host_fee_numerator: 0,
            host_fee_denominator: 0,
        },
    )
}

/// The curated tiers and exact splits. `fee_bps` is also the pool PDA seed; a new tier is a program
/// upgrade. Mirrored by app/lib/createPool.ts CREATE_FEE_TIERS; change both.
pub const CURATED_FEE_TIERS: &[(u16, Fees)] = &[
    curated_tier(5, 5, 0),    // 0.05%: all to LPs
    curated_tier(30, 25, 5),  // 0.30%: 0.25% LPs + 0.05% protocol
    curated_tier(100, 100, 0), // 1.00%: all to LPs
];

// `validate_fees` uses `>=` on numerators but exact equality on denominators and host fee.
#[cfg(feature = "production")]
const FEES: &Fees = &Fees {
    // Floor of 1/10000 so every pool pays LPs; `>=` admits higher tiers.
    trade_fee_numerator: 1,
    trade_fee_denominator: 10000,
    // 0: two of three tiers have no owner cut; any minimum above 0 would reject them.
    owner_trade_fee_numerator: 0,
    owner_trade_fee_denominator: 10000,
    // {0/0} is the only pair that enforces zero ({0/10000} would admit up to 9999 via `>=`).
    owner_withdraw_fee_numerator: 0,
    owner_withdraw_fee_denominator: 0,
    host_fee_numerator: 0,
    host_fee_denominator: 0,
};

/// Production: fee minimums and curated tiers (the build has ConstantProduct only); `None` in test/dev builds.
pub const SWAP_CONSTRAINTS: Option<SwapConstraints> = {
    #[cfg(feature = "production")]
    {
        Some(SwapConstraints {
            fees: FEES,
            fee_tiers: CURATED_FEE_TIERS,
        })
    }
    #[cfg(not(feature = "production"))]
    {
        None
    }
};

#[cfg(test)]
mod tests;

#[cfg(all(test, feature = "production"))]
mod production_tests;

// ---
// Derived from spl-token-swap (Solana Program Library), Copyright Solana Labs,
// licensed under the Apache License, Version 2.0 (see LICENSES/Apache-2.0.txt).
// Modified by Rome Protocol. Rome's modifications are under the Rome Protocol
// licence (see LICENSE); the upstream portions remain under Apache-2.0. See NOTICE.
