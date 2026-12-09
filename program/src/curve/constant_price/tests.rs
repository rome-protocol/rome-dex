use {
    super::*,
    crate::curve::calculator::{
        test::{
            check_curve_value_from_swap, check_deposit_token_conversion,
            check_withdraw_token_conversion, total_and_intermediate,
            CONVERSION_BASIS_POINTS_GUARANTEE,
        },
        INITIAL_SWAP_POOL_AMOUNT,
    },
    proptest::prelude::*,
};

#[test]
fn swap_calculation_no_price() {
    let swap_source_amount: u128 = 0;
    let swap_destination_amount: u128 = 0;
    let source_amount: u128 = 100;
    let token_b_price = 1;
    let curve = ConstantPriceCurve { token_b_price };

    let expected_result = SwapWithoutFeesResult {
        source_amount_swapped: source_amount,
        destination_amount_swapped: source_amount,
    };

    let result = curve
        .swap_without_fees(
            source_amount,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::AtoB,
        )
        .unwrap();
    assert_eq!(result, expected_result);

    let result = curve
        .swap_without_fees(
            source_amount,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::BtoA,
        )
        .unwrap();
    assert_eq!(result, expected_result);
}

#[test]
fn pack_flat_curve() {
    let token_b_price = 1_251_258;
    let curve = ConstantPriceCurve { token_b_price };

    let mut packed = [0u8; ConstantPriceCurve::LEN];
    Pack::pack_into_slice(&curve, &mut packed[..]);
    let unpacked = ConstantPriceCurve::unpack(&packed).unwrap();
    assert_eq!(curve, unpacked);

    let mut packed = vec![];
    packed.extend_from_slice(&token_b_price.to_le_bytes());
    let unpacked = ConstantPriceCurve::unpack(&packed).unwrap();
    assert_eq!(curve, unpacked);
}

#[test]
fn swap_calculation_large_price() {
    let token_b_price = 1123513u128;
    let curve = ConstantPriceCurve {
        token_b_price: token_b_price as u64,
    };
    let token_b_amount = 500u128;
    let token_a_amount = token_b_amount * token_b_price;
    let bad_result = curve.swap_without_fees(
        token_b_price - 1u128,
        token_a_amount,
        token_b_amount,
        TradeDirection::AtoB,
    );
    assert!(bad_result.is_none());
    let bad_result =
        curve.swap_without_fees(1u128, token_a_amount, token_b_amount, TradeDirection::AtoB);
    assert!(bad_result.is_none());
    let result = curve
        .swap_without_fees(
            token_b_price,
            token_a_amount,
            token_b_amount,
            TradeDirection::AtoB,
        )
        .unwrap();
    assert_eq!(result.source_amount_swapped, token_b_price);
    assert_eq!(result.destination_amount_swapped, 1u128);
}

#[test]
fn swap_calculation_max_min() {
    let token_b_price = u64::MAX as u128;
    let curve = ConstantPriceCurve {
        token_b_price: token_b_price as u64,
    };
    let token_b_amount = 1u128;
    let token_a_amount = token_b_price;
    let bad_result = curve.swap_without_fees(
        token_b_price - 1u128,
        token_a_amount,
        token_b_amount,
        TradeDirection::AtoB,
    );
    assert!(bad_result.is_none());
    let bad_result =
        curve.swap_without_fees(1u128, token_a_amount, token_b_amount, TradeDirection::AtoB);
    assert!(bad_result.is_none());
    let bad_result =
        curve.swap_without_fees(0u128, token_a_amount, token_b_amount, TradeDirection::AtoB);
    assert!(bad_result.is_none());
    let result = curve
        .swap_without_fees(
            token_b_price,
            token_a_amount,
            token_b_amount,
            TradeDirection::AtoB,
        )
        .unwrap();
    assert_eq!(result.source_amount_swapped, token_b_price);
    assert_eq!(result.destination_amount_swapped, 1u128);
}

proptest! {
    #[test]
    fn deposit_token_conversion_a_to_b(
        // in the pool token conversion calcs, we simulate trading half of
        // source_token_amount, so this needs to be at least 2
        source_token_amount in 2..u64::MAX,
        swap_source_amount in 1..u64::MAX,
        swap_destination_amount in 1..u64::MAX,
        pool_supply in INITIAL_SWAP_POOL_AMOUNT..u64::MAX as u128,
        token_b_price in 1..u64::MAX,
    ) {
        let traded_source_amount = source_token_amount / 2;
        // Make sure that the trade yields at least 1 token B
        prop_assume!(traded_source_amount / token_b_price >= 1);
        // Make sure there's enough tokens to get back on the other side
        prop_assume!(traded_source_amount / token_b_price <= swap_destination_amount);

        let curve = ConstantPriceCurve {
            token_b_price,
        };
        check_deposit_token_conversion(
            &curve,
            source_token_amount as u128,
            swap_source_amount as u128,
            swap_destination_amount as u128,
            TradeDirection::AtoB,
            pool_supply,
            CONVERSION_BASIS_POINTS_GUARANTEE,
        );
    }
}

proptest! {
    #[test]
    fn deposit_token_conversion_b_to_a(
        // in the pool token conversion calcs, we simulate trading half of
        // source_token_amount, so this needs to be at least 2
        source_token_amount in 2..u32::MAX, // kept small to avoid proptest rejections
        swap_source_amount in 1..u64::MAX,
        swap_destination_amount in 1..u64::MAX,
        pool_supply in INITIAL_SWAP_POOL_AMOUNT..u64::MAX as u128,
        token_b_price in 1..u32::MAX, // kept small to avoid proptest rejections
    ) {
        let curve = ConstantPriceCurve {
            token_b_price: token_b_price as u64,
        };
        let token_b_price = token_b_price as u128;
        let source_token_amount = source_token_amount as u128;
        let swap_source_amount = swap_source_amount as u128;
        let swap_destination_amount = swap_destination_amount as u128;
        // The constant price curve needs to have enough destination amount
        // on the other side to complete the swap
        prop_assume!(token_b_price * source_token_amount / 2 <= swap_destination_amount);

        check_deposit_token_conversion(
            &curve,
            source_token_amount,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::BtoA,
            pool_supply,
            CONVERSION_BASIS_POINTS_GUARANTEE,
        );
    }
}

proptest! {
    #[test]
    fn withdraw_token_conversion(
        (pool_token_supply, pool_token_amount) in total_and_intermediate(u64::MAX),
        swap_token_a_amount in 1..u64::MAX,
        swap_token_b_amount in 1..u32::MAX, // kept small to avoid proptest rejections
        token_b_price in 1..u32::MAX, // kept small to avoid proptest rejections
    ) {
        let curve = ConstantPriceCurve {
            token_b_price: token_b_price as u64,
        };
        let token_b_price = token_b_price as u128;
        let pool_token_amount = pool_token_amount as u128;
        let pool_token_supply = pool_token_supply as u128;
        let swap_token_a_amount = swap_token_a_amount as u128;
        let swap_token_b_amount = swap_token_b_amount as u128;

        let value = curve.normalized_value(swap_token_a_amount, swap_token_b_amount).unwrap();

        // Make sure we trade at least one of each token
        prop_assume!(pool_token_amount * value.to_imprecise().unwrap() >= 2 * token_b_price * pool_token_supply);

        let withdraw_result = curve
            .pool_tokens_to_trading_tokens(
                pool_token_amount,
                pool_token_supply,
                swap_token_a_amount,
                swap_token_b_amount,
                RoundDirection::Floor,
            )
            .unwrap();
        prop_assume!(withdraw_result.token_a_amount <= swap_token_a_amount);
        prop_assume!(withdraw_result.token_b_amount <= swap_token_b_amount);

        check_withdraw_token_conversion(
            &curve,
            pool_token_amount,
            pool_token_supply,
            swap_token_a_amount,
            swap_token_b_amount,
            TradeDirection::AtoB,
            // TODO see why this needs to be so high
            CONVERSION_BASIS_POINTS_GUARANTEE * 20
        );
        check_withdraw_token_conversion(
            &curve,
            pool_token_amount,
            pool_token_supply,
            swap_token_a_amount,
            swap_token_b_amount,
            TradeDirection::BtoA,
            // TODO see why this needs to be so high
            CONVERSION_BASIS_POINTS_GUARANTEE * 20
        );
    }
}

proptest! {
    #[test]
    fn curve_value_does_not_decrease_from_swap_a_to_b(
        source_token_amount in 1..u64::MAX,
        swap_source_amount in 1..u64::MAX,
        swap_destination_amount in 1..u64::MAX,
        token_b_price in 1..u64::MAX,
    ) {
        // Make sure that the trade yields at least 1 token B
        prop_assume!(source_token_amount / token_b_price >= 1);
        // Make sure there's enough tokens to get back on the other side
        prop_assume!(source_token_amount / token_b_price <= swap_destination_amount);
        let curve = ConstantPriceCurve { token_b_price };
        check_curve_value_from_swap(
            &curve,
            source_token_amount as u128,
            swap_source_amount as u128,
            swap_destination_amount as u128,
            TradeDirection::AtoB
        );
    }
}

proptest! {
    #[test]
    fn curve_value_does_not_decrease_from_swap_b_to_a(
        source_token_amount in 1..u32::MAX, // kept small to avoid proptest rejections
        swap_source_amount in 1..u64::MAX,
        swap_destination_amount in 1..u64::MAX,
        token_b_price in 1..u32::MAX, // kept small to avoid proptest rejections
    ) {
        // The constant price curve needs to have enough destination amount
        // on the other side to complete the swap
        let curve = ConstantPriceCurve { token_b_price: token_b_price as u64 };
        let token_b_price = token_b_price as u128;
        let source_token_amount = source_token_amount as u128;
        let swap_destination_amount = swap_destination_amount as u128;
        let swap_source_amount = swap_source_amount as u128;
        // The constant price curve needs to have enough destination amount
        // on the other side to complete the swap
        prop_assume!(token_b_price * source_token_amount <= swap_destination_amount);
        check_curve_value_from_swap(
            &curve,
            source_token_amount,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::BtoA
        );
    }
}

proptest! {
    #[test]
    fn curve_value_does_not_decrease_from_deposit(
        pool_token_amount in 2..u64::MAX, // minimum 2 to splitting on deposit
        pool_token_supply in INITIAL_SWAP_POOL_AMOUNT..u64::MAX as u128,
        swap_token_a_amount in 1..u64::MAX,
        swap_token_b_amount in 1..u32::MAX, // kept small to avoid proptest rejections
        token_b_price in 1..u32::MAX, // kept small to avoid proptest rejections
    ) {
        let curve = ConstantPriceCurve { token_b_price: token_b_price as u64 };
        let pool_token_amount = pool_token_amount as u128;
        let swap_token_a_amount = swap_token_a_amount as u128;
        let swap_token_b_amount = swap_token_b_amount as u128;
        let token_b_price = token_b_price as u128;

        let value = curve.normalized_value(swap_token_a_amount, swap_token_b_amount).unwrap();

        // Make sure we trade at least one of each token
        prop_assume!(pool_token_amount * value.to_imprecise().unwrap() >= 2 * token_b_price * pool_token_supply);
        let deposit_result = curve
            .pool_tokens_to_trading_tokens(
                pool_token_amount,
                pool_token_supply,
                swap_token_a_amount,
                swap_token_b_amount,
                RoundDirection::Ceiling
            )
            .unwrap();
        let new_swap_token_a_amount = swap_token_a_amount + deposit_result.token_a_amount;
        let new_swap_token_b_amount = swap_token_b_amount + deposit_result.token_b_amount;
        let new_pool_token_supply = pool_token_supply + pool_token_amount;

        let new_value = curve.normalized_value(new_swap_token_a_amount, new_swap_token_b_amount).unwrap();

        // the following inequality must hold:
        // new_value / new_pool_token_supply >= value / pool_token_supply
        // which reduces to:
        // new_value * pool_token_supply >= value * new_pool_token_supply

        let pool_token_supply = PreciseNumber::new(pool_token_supply).unwrap();
        let new_pool_token_supply = PreciseNumber::new(new_pool_token_supply).unwrap();
        //let value = U256::from(value);
        //let new_value = U256::from(new_value);

        assert!(new_value.checked_mul(&pool_token_supply).unwrap().greater_than_or_equal(&value.checked_mul(&new_pool_token_supply).unwrap()));
    }
}

proptest! {
    #[test]
    fn curve_value_does_not_decrease_from_withdraw(
        (pool_token_supply, pool_token_amount) in total_and_intermediate(u64::MAX),
        swap_token_a_amount in 1..u64::MAX,
        swap_token_b_amount in 1..u32::MAX, // kept small to avoid proptest rejections
        token_b_price in 1..u32::MAX, // kept small to avoid proptest rejections
    ) {
        let curve = ConstantPriceCurve { token_b_price: token_b_price as u64 };
        let pool_token_amount = pool_token_amount as u128;
        let pool_token_supply = pool_token_supply as u128;
        let swap_token_a_amount = swap_token_a_amount as u128;
        let swap_token_b_amount = swap_token_b_amount as u128;
        let token_b_price = token_b_price as u128;

        let value = curve.normalized_value(swap_token_a_amount, swap_token_b_amount).unwrap();

        // Make sure we trade at least one of each token
        prop_assume!(pool_token_amount * value.to_imprecise().unwrap() >= 2 * token_b_price * pool_token_supply);
        prop_assume!(pool_token_amount <= pool_token_supply);
        let withdraw_result = curve
            .pool_tokens_to_trading_tokens(
                pool_token_amount,
                pool_token_supply,
                swap_token_a_amount,
                swap_token_b_amount,
                RoundDirection::Floor,
            )
            .unwrap();
        prop_assume!(withdraw_result.token_a_amount <= swap_token_a_amount);
        prop_assume!(withdraw_result.token_b_amount <= swap_token_b_amount);
        let new_swap_token_a_amount = swap_token_a_amount - withdraw_result.token_a_amount;
        let new_swap_token_b_amount = swap_token_b_amount - withdraw_result.token_b_amount;
        let new_pool_token_supply = pool_token_supply - pool_token_amount;

        let new_value = curve.normalized_value(new_swap_token_a_amount, new_swap_token_b_amount).unwrap();

        // the following inequality must hold:
        // new_value / new_pool_token_supply >= value / pool_token_supply
        // which reduces to:
        // new_value * pool_token_supply >= value * new_pool_token_supply

        let pool_token_supply = PreciseNumber::new(pool_token_supply).unwrap();
        let new_pool_token_supply = PreciseNumber::new(new_pool_token_supply).unwrap();
        assert!(new_value.checked_mul(&pool_token_supply).unwrap().greater_than_or_equal(&value.checked_mul(&new_pool_token_supply).unwrap()));
    }
}
