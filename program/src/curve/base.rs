//! Base curve implementation

#[cfg(not(feature = "production"))]
use crate::curve::{constant_price::ConstantPriceCurve, offset::OffsetCurve};
use {
    crate::curve::{
        calculator::{CurveCalculator, RoundDirection, SwapWithoutFeesResult, TradeDirection},
        constant_product::ConstantProductCurve,
        fees::Fees,
    },
    arrayref::{array_mut_ref, array_ref, array_refs, mut_array_refs},
    solana_program::{
        program_error::ProgramError,
        program_pack::{Pack, Sealed},
    },
    std::{
        convert::{TryFrom, TryInto},
        sync::Arc,
    },
};

/// Curve types supported by the program; the production build has `ConstantProduct` only.
#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
#[cfg_attr(any(test, not(feature = "production")), derive(Default))]
pub enum CurveType {
    /// Constant product: invariant = token_a * token_b.
    #[cfg_attr(any(test, not(feature = "production")), default)]
    ConstantProduct,
    /// Flat line, 1:1.
    #[cfg(not(feature = "production"))]
    ConstantPrice,
    /// Constant product with a faked offset on the token B side.
    #[cfg(not(feature = "production"))]
    Offset,
}

/// Results of swapping a source token for a destination token.
#[derive(Debug, PartialEq)]
pub struct SwapResult {
    /// New source amount.
    pub new_swap_source_amount: u128,
    /// New destination amount.
    pub new_swap_destination_amount: u128,
    /// Source amount swapped (includes fees).
    pub source_amount_swapped: u128,
    /// Destination amount swapped.
    pub destination_amount_swapped: u128,
    /// Source tokens going to pool holders.
    pub trade_fee: u128,
    /// Source tokens going to the owner.
    pub owner_fee: u128,
}

/// Wraps the calculator trait object.
#[repr(C)]
pub struct SwapCurve {
    /// Curve type of the calculator.
    pub curve_type: CurveType,
    /// The calculator.
    pub calculator: Arc<dyn CurveCalculator + Sync + Send>,
}

impl SwapCurve {
    /// Subtracts fees, then computes the destination amount for a source amount.
    pub fn swap(
        &self,
        source_amount: u128,
        swap_source_amount: u128,
        swap_destination_amount: u128,
        trade_direction: TradeDirection,
        fees: &Fees,
    ) -> Option<SwapResult> {
        let trade_fee = fees.trading_fee(source_amount)?;
        let owner_fee = fees.owner_trading_fee(source_amount)?;

        let total_fees = trade_fee.checked_add(owner_fee)?;
        let source_amount_less_fees = source_amount.checked_sub(total_fees)?;

        let SwapWithoutFeesResult {
            source_amount_swapped,
            destination_amount_swapped,
        } = self.calculator.swap_without_fees(
            source_amount_less_fees,
            swap_source_amount,
            swap_destination_amount,
            trade_direction,
        )?;

        let source_amount_swapped = source_amount_swapped.checked_add(total_fees)?;
        Some(SwapResult {
            new_swap_source_amount: swap_source_amount.checked_add(source_amount_swapped)?,
            new_swap_destination_amount: swap_destination_amount
                .checked_sub(destination_amount_swapped)?,
            source_amount_swapped,
            destination_amount_swapped,
            trade_fee,
            owner_fee,
        })
    }

    /// Exact-output swap: source amount for a desired destination amount, rounded up so pool value
    /// never decreases.
    pub fn swap_for_exact_out(
        &self,
        destination_amount: u128,
        swap_source_amount: u128,
        swap_destination_amount: u128,
        trade_direction: TradeDirection,
        fees: &Fees,
    ) -> Option<SwapResult> {
        let SwapWithoutFeesResult {
            source_amount_swapped: pool_input,
            destination_amount_swapped,
        } = self.calculator.swap_to_exact_out(
            destination_amount,
            swap_source_amount,
            swap_destination_amount,
            trade_direction,
        )?;

        // Gross up for fees so `pool_input` still reaches the curve.
        let source_amount_swapped = fees.pre_trading_fee_amount(pool_input)?;

        let trade_fee = fees.trading_fee(source_amount_swapped)?;
        let owner_fee = fees.owner_trading_fee(source_amount_swapped)?;

        Some(SwapResult {
            new_swap_source_amount: swap_source_amount.checked_add(source_amount_swapped)?,
            new_swap_destination_amount: swap_destination_amount
                .checked_sub(destination_amount_swapped)?,
            source_amount_swapped,
            destination_amount_swapped,
            trade_fee,
            owner_fee,
        })
    }

    /// Pool tokens and the owner fee for a single-token deposit of A or B.
    pub fn deposit_single_token_type(
        &self,
        source_amount: u128,
        swap_token_a_amount: u128,
        swap_token_b_amount: u128,
        pool_supply: u128,
        trade_direction: TradeDirection,
        fees: &Fees,
    ) -> Option<(u128, u128)> {
        if source_amount == 0 {
            return Some((0, 0));
        }
        // Trading fee on swapping *half* the source amount (Balancer BMath.sol#L117).
        let half_source_amount = std::cmp::max(1, source_amount.checked_div(2)?);
        let trade_fee = fees.trading_fee(half_source_amount)?;
        let owner_fee = fees.owner_trading_fee(half_source_amount)?;
        let total_fees = trade_fee.checked_add(owner_fee)?;
        let source_amount = source_amount.checked_sub(total_fees)?;
        let pool_tokens = self.calculator.deposit_single_token_type(
            source_amount,
            swap_token_a_amount,
            swap_token_b_amount,
            pool_supply,
            trade_direction,
        )?;
        Some((pool_tokens, owner_fee))
    }

    /// Pool tokens and the owner fee for a single-token withdrawal of A or B.
    pub fn withdraw_single_token_type_exact_out(
        &self,
        source_amount: u128,
        swap_token_a_amount: u128,
        swap_token_b_amount: u128,
        pool_supply: u128,
        trade_direction: TradeDirection,
        fees: &Fees,
    ) -> Option<(u128, u128)> {
        if source_amount == 0 {
            return Some((0, 0));
        }
        // Inverse trading fee on *half* the source amount (Balancer BMath.sol#L117).
        let half_source_amount = source_amount.checked_add(1)?.checked_div(2)?; // round up
        let pre_fee_source_amount = fees.pre_trading_fee_amount(half_source_amount)?;
        let source_amount = source_amount
            .checked_sub(half_source_amount)?
            .checked_add(pre_fee_source_amount)?;
        // A grossed-up amount reaching the reserve returns `None` (refused), not the whole supply.
        let pool_tokens = self.calculator.withdraw_single_token_type_exact_out(
            source_amount,
            swap_token_a_amount,
            swap_token_b_amount,
            pool_supply,
            trade_direction,
            RoundDirection::Ceiling,
        )?;
        Some((pool_tokens, fees.owner_trading_fee(pre_fee_source_amount)?))
    }
}

/// Prints the type and the packed parameter bytes (the calculator trait object has no `Debug`).
#[cfg(any(test, not(feature = "production")))]
impl std::fmt::Debug for SwapCurve {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let mut packed = [0u8; Self::LEN];
        Self::pack_into_slice(self, &mut packed);
        f.debug_struct("SwapCurve")
            .field("curve_type", &self.curve_type)
            .field("calculator", &&packed[1..])
            .finish()
    }
}

/// Not derivable because of the `Arc`.
#[cfg(any(test, not(feature = "production")))]
impl Default for SwapCurve {
    fn default() -> Self {
        let curve_type: CurveType = Default::default();
        let calculator: ConstantProductCurve = Default::default();
        Self {
            curve_type,
            calculator: Arc::new(calculator),
        }
    }
}

/// Equal when the packed bytes are equal.
#[cfg(any(test, not(feature = "production")))]
impl PartialEq for SwapCurve {
    fn eq(&self, other: &Self) -> bool {
        let mut packed_self = [0u8; Self::LEN];
        Self::pack_into_slice(self, &mut packed_self);
        let mut packed_other = [0u8; Self::LEN];
        Self::pack_into_slice(other, &mut packed_other);
        packed_self[..] == packed_other[..]
    }
}

impl Sealed for SwapCurve {}
impl Pack for SwapCurve {
    /// Packed size: 1 type byte plus the calculator's parameter area.
    const LEN: usize = 33;

    fn unpack_from_slice(input: &[u8]) -> Result<Self, ProgramError> {
        let input = array_ref![input, 0, 33];
        let (curve_type, calculator) = array_refs![input, 1, 32];
        let curve_type = curve_type[0].try_into()?;
        Ok(Self {
            curve_type,
            calculator: match curve_type {
                CurveType::ConstantProduct => {
                    Arc::new(ConstantProductCurve::unpack_from_slice(calculator)?)
                }
                #[cfg(not(feature = "production"))]
                CurveType::ConstantPrice => {
                    Arc::new(ConstantPriceCurve::unpack_from_slice(calculator)?)
                }
                #[cfg(not(feature = "production"))]
                CurveType::Offset => Arc::new(OffsetCurve::unpack_from_slice(calculator)?),
            },
        })
    }

    fn pack_into_slice(&self, output: &mut [u8]) {
        let output = array_mut_ref![output, 0, 33];
        let (curve_type, calculator) = mut_array_refs![output, 1, 32];
        curve_type[0] = self.curve_type as u8;
        self.calculator.pack_into_slice(&mut calculator[..]);
    }
}

impl TryFrom<u8> for CurveType {
    type Error = ProgramError;

    fn try_from(curve_type: u8) -> Result<Self, Self::Error> {
        match curve_type {
            0 => Ok(CurveType::ConstantProduct),
            #[cfg(not(feature = "production"))]
            1 => Ok(CurveType::ConstantPrice),
            #[cfg(not(feature = "production"))]
            2 => Ok(CurveType::Offset),
            _ => Err(ProgramError::InvalidAccountData),
        }
    }
}

#[cfg(test)]
mod test;

// ---
// Derived from spl-token-swap (Solana Program Library), Copyright Solana Labs,
// licensed under the Apache License, Version 2.0 (see LICENSES/Apache-2.0.txt).
// Modified by Rome Protocol. Rome's modifications are under the Rome Protocol
// licence (see LICENSE); the upstream portions remain under Apache-2.0. See NOTICE.
