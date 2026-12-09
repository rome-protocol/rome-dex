use {
    super::*,
    crate::curve::calculator::{
        test::{
            check_curve_value_from_swap, check_deposit_token_conversion,
            check_pool_value_from_deposit, check_pool_value_from_withdraw,
            check_withdraw_token_conversion, total_and_intermediate,
            CONVERSION_BASIS_POINTS_GUARANTEE,
        },
        INITIAL_SWAP_POOL_AMOUNT,
    },
    proptest::prelude::*,
};

#[test]
fn pack_curve() {
    let token_b_offset = u64::MAX;
    let curve = OffsetCurve { token_b_offset };

    let mut packed = [0u8; OffsetCurve::LEN];
    Pack::pack_into_slice(&curve, &mut packed[..]);
    let unpacked = OffsetCurve::unpack(&packed).unwrap();
    assert_eq!(curve, unpacked);

    let mut packed = vec![];
    packed.extend_from_slice(&token_b_offset.to_le_bytes());
    let unpacked = OffsetCurve::unpack(&packed).unwrap();
    assert_eq!(curve, unpacked);
}

#[test]
fn swap_no_offset() {
    let swap_source_amount: u128 = 1_000;
    let swap_destination_amount: u128 = 50_000;
    let source_amount: u128 = 100;
    let curve = OffsetCurve::default();
    let result = curve
        .swap_without_fees(
            source_amount,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::AtoB,
        )
        .unwrap();
    assert_eq!(result.source_amount_swapped, source_amount);
    assert_eq!(result.destination_amount_swapped, 4545);
    let result = curve
        .swap_without_fees(
            source_amount,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::BtoA,
        )
        .unwrap();
    assert_eq!(result.source_amount_swapped, source_amount);
    assert_eq!(result.destination_amount_swapped, 4545);
}

#[test]
fn swap_offset() {
    let swap_source_amount: u128 = 1_000_000;
    let swap_destination_amount: u128 = 0;
    let source_amount: u128 = 100;
    let token_b_offset = 1_000_000;
    let curve = OffsetCurve { token_b_offset };
    let result = curve
        .swap_without_fees(
            source_amount,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::AtoB,
        )
        .unwrap();
    assert_eq!(result.source_amount_swapped, source_amount);
    assert_eq!(result.destination_amount_swapped, source_amount - 1);

    let bad_result = curve.swap_without_fees(
        source_amount,
        swap_source_amount,
        swap_destination_amount,
        TradeDirection::BtoA,
    );
    assert!(bad_result.is_none());
}

#[test]
fn swap_a_to_b_max_offset() {
    let swap_source_amount: u128 = 10_000_000;
    let swap_destination_amount: u128 = 1_000;
    let source_amount: u128 = 1_000;
    let token_b_offset = u64::MAX;
    let curve = OffsetCurve { token_b_offset };
    let result = curve
        .swap_without_fees(
            source_amount,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::AtoB,
        )
        .unwrap();
    assert_eq!(result.source_amount_swapped, source_amount);
    assert_eq!(result.destination_amount_swapped, 1_844_489_958_375_117);
}

#[test]
fn swap_b_to_a_max_offset() {
    let swap_source_amount: u128 = 10_000_000;
    let swap_destination_amount: u128 = 1_000;
    let source_amount: u128 = u64::MAX.into();
    let token_b_offset = u64::MAX;
    let curve = OffsetCurve { token_b_offset };
    let result = curve
        .swap_without_fees(
            source_amount,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::BtoA,
        )
        .unwrap();
    assert_eq!(result.source_amount_swapped, 18_373_104_376_818_475_561);
    assert_eq!(result.destination_amount_swapped, 499);
}

prop_compose! {
    pub fn values_sum_within_u64()(total in 1..u64::MAX)
                    (amount in 1..total, total in Just(total))
                    -> (u64, u64) {
       (total - amount, amount)
   }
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
        token_b_offset in 1..u64::MAX,
    ) {
        let curve = OffsetCurve {
            token_b_offset,
        };
        // In order for the swap to succeed, we need to make
        // sure that we don't overdraw on the token B side, ie.
        // (B + offset) - (B + offset) * A / (A + A_in) <= B
        // which reduces to
        // A_in * offset <= A * B
        let source_token_amount = source_token_amount as u128;
        let swap_source_amount = swap_source_amount as u128;
        let swap_destination_amount = swap_destination_amount as u128;
        let token_b_offset = token_b_offset as u128;

        prop_assume!(
            (source_token_amount / 2 * token_b_offset) <=
            (swap_source_amount * swap_destination_amount));

        // The invariant needs to fit in a u128.
        // invariant = swap_source_amount * (swap_destination_amount + token_b_offset)
        prop_assume!(!(swap_destination_amount + token_b_offset).overflowing_mul(swap_source_amount).1);
        check_deposit_token_conversion(
            &curve,
            source_token_amount,
            swap_source_amount,
            swap_destination_amount,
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
        source_token_amount in 2..u64::MAX,
        swap_source_amount in 1..u64::MAX,
        swap_destination_amount in 1..u64::MAX,
        pool_supply in INITIAL_SWAP_POOL_AMOUNT..u64::MAX as u128,
        token_b_offset in 1..u64::MAX,
    ) {
        let curve = OffsetCurve {
            token_b_offset,
        };

        let source_token_amount = source_token_amount as u128;
        let swap_source_amount = swap_source_amount as u128;
        let swap_destination_amount = swap_destination_amount as u128;
        let token_b_offset = token_b_offset as u128;
        // The invariant needs to fit in a u128
        // invariant = swap_destination_amount * (swap_source_amount + token_b_offset)
        prop_assume!(!(swap_source_amount + token_b_offset).overflowing_mul(swap_destination_amount).1);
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
        (swap_token_b_amount, token_b_offset) in values_sum_within_u64(),
    ) {
        let curve = OffsetCurve {
            token_b_offset,
        };

        let swap_token_a_amount = swap_token_a_amount as u128;
        let swap_token_b_amount = swap_token_b_amount as u128;
        let token_b_offset = token_b_offset as u128;
        let pool_token_amount = pool_token_amount as u128;
        let pool_token_supply = pool_token_supply as u128;
        // The invariant needs to fit in a u128
        // invariant = swap_destination_amount * (swap_source_amount + token_b_offset)
        prop_assume!(!(swap_token_b_amount + token_b_offset).overflowing_mul(swap_token_a_amount).1);
        prop_assume!(pool_token_amount * swap_token_a_amount / pool_token_supply >= 1);
        prop_assume!(pool_token_amount * (swap_token_b_amount + token_b_offset) / pool_token_supply >= 1);
        // make sure we don't overdraw from either side
        let withdraw_result = curve
            .pool_tokens_to_trading_tokens(
                pool_token_amount,
                pool_token_supply,
                swap_token_a_amount,
                swap_token_b_amount,
                RoundDirection::Floor,
            )
            .unwrap();
        prop_assume!(withdraw_result.token_b_amount <= swap_token_b_amount); // avoid overdrawing to 0 for calc
        check_withdraw_token_conversion(
            &curve,
            pool_token_amount,
            pool_token_supply,
            swap_token_a_amount,
            swap_token_b_amount,
            TradeDirection::AtoB,
            CONVERSION_BASIS_POINTS_GUARANTEE
        );
        check_withdraw_token_conversion(
            &curve,
            pool_token_amount,
            pool_token_supply,
            swap_token_a_amount,
            swap_token_b_amount,
            TradeDirection::BtoA,
            CONVERSION_BASIS_POINTS_GUARANTEE
        );
    }
}

proptest! {
    #[test]
    fn curve_value_does_not_decrease_from_swap_a_to_b(
        source_token_amount in 1..u64::MAX,
        swap_source_amount in 1..u64::MAX,
        swap_destination_amount in 1..u64::MAX,
        token_b_offset in 1..u64::MAX,
    ) {
        let curve = OffsetCurve { token_b_offset };

        let source_token_amount = source_token_amount as u128;
        let swap_source_amount = swap_source_amount as u128;
        let swap_destination_amount = swap_destination_amount as u128;
        let token_b_offset = token_b_offset as u128;

        // The invariant needs to fit in a u128
        // invariant = swap_source_amount * (swap_destination_amount + token_b_offset)
        prop_assume!(!(swap_destination_amount + token_b_offset).overflowing_mul(swap_source_amount).1);

        // In order for the swap to succeed, we need to make
        // sure that we don't overdraw on the token B side, ie.
        // (B + offset) - (B + offset) * A / (A + A_in) <= B
        // which reduces to
        // A_in * offset <= A * B
        prop_assume!(
            (source_token_amount * token_b_offset) <=
            (swap_source_amount * swap_destination_amount));
        check_curve_value_from_swap(
            &curve,
            source_token_amount,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::AtoB
        );
    }
}

proptest! {
    #[test]
    fn curve_value_does_not_decrease_from_swap_b_to_a(
        source_token_amount in 1..u64::MAX,
        swap_source_amount in 1..u64::MAX,
        swap_destination_amount in 1..u64::MAX,
        token_b_offset in 1..u64::MAX,
    ) {
        let curve = OffsetCurve { token_b_offset };

        let source_token_amount = source_token_amount as u128;
        let swap_source_amount = swap_source_amount as u128;
        let swap_destination_amount = swap_destination_amount as u128;
        let token_b_offset = token_b_offset as u128;

        // The invariant needs to fit in a u128
        // invariant = swap_destination_amount * (swap_source_amount + token_b_offset)
        prop_assume!(!(swap_source_amount + token_b_offset).overflowing_mul(swap_destination_amount).1);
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
        pool_token_amount in 1..u64::MAX,
        pool_token_supply in 1..u64::MAX,
        swap_token_a_amount in 1..u64::MAX,
        (swap_token_b_amount, token_b_offset) in values_sum_within_u64(),
    ) {
        let curve = OffsetCurve { token_b_offset };
        let pool_token_amount = pool_token_amount as u128;
        let pool_token_supply = pool_token_supply as u128;
        let swap_token_a_amount = swap_token_a_amount as u128;
        let swap_token_b_amount = swap_token_b_amount as u128;
        let token_b_offset = token_b_offset as u128;

        // Make sure we will get at least one trading token out for each
        // side, otherwise the calculation fails
        prop_assume!(pool_token_amount * swap_token_a_amount / pool_token_supply >= 1);
        prop_assume!(pool_token_amount * (swap_token_b_amount + token_b_offset) / pool_token_supply >= 1);
        check_pool_value_from_deposit(
            &curve,
            pool_token_amount,
            pool_token_supply,
            swap_token_a_amount,
            swap_token_b_amount,
        );
    }
}

proptest! {
    #[test]
    fn curve_value_does_not_decrease_from_withdraw(
        (pool_token_supply, pool_token_amount) in total_and_intermediate(u64::MAX),
        swap_token_a_amount in 1..u64::MAX,
        (swap_token_b_amount, token_b_offset) in values_sum_within_u64(),
    ) {
        let curve = OffsetCurve { token_b_offset };
        let pool_token_amount = pool_token_amount as u128;
        let pool_token_supply = pool_token_supply as u128;
        let swap_token_a_amount = swap_token_a_amount as u128;
        let swap_token_b_amount = swap_token_b_amount as u128;
        let token_b_offset = token_b_offset as u128;

        // Make sure we will get at least one trading token out for each
        // side, otherwise the calculation fails
        prop_assume!(pool_token_amount * swap_token_a_amount / pool_token_supply >= 1);
        prop_assume!(pool_token_amount * (swap_token_b_amount + token_b_offset) / pool_token_supply >= 1);

        // make sure we don't overdraw from either side
        let withdraw_result = curve
            .pool_tokens_to_trading_tokens(
                pool_token_amount,
                pool_token_supply,
                swap_token_a_amount,
                swap_token_b_amount,
                RoundDirection::Floor,
            )
            .unwrap();
        prop_assume!(withdraw_result.token_b_amount <= swap_token_b_amount); // avoid overdrawing to 0 for calc

        check_pool_value_from_withdraw(
            &curve,
            pool_token_amount,
            pool_token_supply,
            swap_token_a_amount,
            swap_token_b_amount,
        );
    }
}
