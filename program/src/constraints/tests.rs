use super::*;

#[test]
fn validate_fees() {
    let trade_fee_numerator = 1;
    let trade_fee_denominator = 4;
    let owner_trade_fee_numerator = 2;
    let owner_trade_fee_denominator = 5;
    let owner_withdraw_fee_numerator = 4;
    let owner_withdraw_fee_denominator = 10;
    let host_fee_numerator = 10;
    let host_fee_denominator = 100;
    let valid_fees = Fees {
        trade_fee_numerator,
        trade_fee_denominator,
        owner_trade_fee_numerator,
        owner_trade_fee_denominator,
        owner_withdraw_fee_numerator,
        owner_withdraw_fee_denominator,
        host_fee_numerator,
        host_fee_denominator,
    };
    let constraints = SwapConstraints {
        #[cfg(not(feature = "production"))]
        valid_curve_types: &[],
        fees: &valid_fees,
        fee_tiers: &[],
    };

    constraints.validate_fees(&valid_fees).unwrap();
    // An EMPTY tier table means "no tier policy" — any bps/split passes
    // this check (the fee floor and the sum bind still apply elsewhere).
    constraints.validate_fee_tier(6000, &valid_fees).unwrap();

    let mut fees = valid_fees.clone();
    fees.trade_fee_numerator = trade_fee_numerator - 1;
    assert_eq!(
        Err(SwapError::InvalidFee.into()),
        constraints.validate_fees(&fees),
    );
    fees.trade_fee_numerator = trade_fee_numerator;

    // passing higher fee is ok
    fees.trade_fee_numerator = trade_fee_numerator - 1;
    assert_eq!(constraints.validate_fees(&valid_fees), Ok(()));
    fees.trade_fee_numerator = trade_fee_numerator;

    fees.trade_fee_denominator = trade_fee_denominator - 1;
    assert_eq!(
        Err(SwapError::InvalidFee.into()),
        constraints.validate_fees(&fees),
    );
    fees.trade_fee_denominator = trade_fee_denominator;

    fees.trade_fee_denominator = trade_fee_denominator + 1;
    assert_eq!(
        Err(SwapError::InvalidFee.into()),
        constraints.validate_fees(&fees),
    );
    fees.trade_fee_denominator = trade_fee_denominator;

    fees.owner_trade_fee_numerator = owner_trade_fee_numerator - 1;
    assert_eq!(
        Err(SwapError::InvalidFee.into()),
        constraints.validate_fees(&fees),
    );
    fees.owner_trade_fee_numerator = owner_trade_fee_numerator;

    // passing higher fee is ok
    fees.owner_trade_fee_numerator = owner_trade_fee_numerator - 1;
    assert_eq!(constraints.validate_fees(&valid_fees), Ok(()));
    fees.owner_trade_fee_numerator = owner_trade_fee_numerator;

    fees.owner_trade_fee_denominator = owner_trade_fee_denominator - 1;
    assert_eq!(
        Err(SwapError::InvalidFee.into()),
        constraints.validate_fees(&fees),
    );
}

/// Only the non-production build has a curve list: the production build has one curve type.
#[cfg(not(feature = "production"))]
#[test]
fn validate_curve() {
    use {
        crate::curve::{
            base::CurveType, constant_price::ConstantPriceCurve,
            constant_product::ConstantProductCurve,
        },
        std::sync::Arc,
    };

    let constraints = SwapConstraints {
        valid_curve_types: &[CurveType::ConstantProduct],
        fees: &Fees::default(),
        fee_tiers: &[],
    };
    let product = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(ConstantProductCurve {}),
    };
    constraints.validate_curve(&product).unwrap();

    let price = SwapCurve {
        curve_type: CurveType::ConstantPrice,
        calculator: Arc::new(ConstantPriceCurve { token_b_price: 1 }),
    };
    assert_eq!(
        Err(SwapError::UnsupportedCurveType.into()),
        constraints.validate_curve(&price),
    );
}
