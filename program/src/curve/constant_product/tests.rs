use {
    super::*,
    crate::curve::calculator::{
        test::{
            check_curve_value_from_swap, check_deposit_token_conversion,
            check_pool_value_from_deposit, check_pool_value_from_withdraw,
            check_withdraw_token_conversion, total_and_intermediate,
            CONVERSION_BASIS_POINTS_GUARANTEE,
        },
        RoundDirection, INITIAL_SWAP_POOL_AMOUNT,
    },
    proptest::prelude::*,
};

#[test]
fn initial_pool_amount() {
    let calculator = ConstantProductCurve {};
    assert_eq!(calculator.new_pool_supply(), INITIAL_SWAP_POOL_AMOUNT);
}

fn check_pool_token_rate(
    token_a: u128,
    token_b: u128,
    deposit: u128,
    supply: u128,
    expected_a: u128,
    expected_b: u128,
) {
    let calculator = ConstantProductCurve {};
    let results = calculator
        .pool_tokens_to_trading_tokens(
            deposit,
            supply,
            token_a,
            token_b,
            RoundDirection::Ceiling,
        )
        .unwrap();
    assert_eq!(results.token_a_amount, expected_a);
    assert_eq!(results.token_b_amount, expected_b);
}

#[test]
fn trading_token_conversion() {
    check_pool_token_rate(2, 49, 5, 10, 1, 25);
    check_pool_token_rate(100, 202, 5, 101, 5, 10);
    check_pool_token_rate(5, 501, 2, 10, 1, 101);
}

#[test]
fn fail_trading_token_conversion() {
    let calculator = ConstantProductCurve {};
    let results =
        calculator.pool_tokens_to_trading_tokens(5, 10, u128::MAX, 0, RoundDirection::Floor);
    assert!(results.is_none());
    let results =
        calculator.pool_tokens_to_trading_tokens(5, 10, 0, u128::MAX, RoundDirection::Floor);
    assert!(results.is_none());
}

#[test]
fn pack_constant_product_curve() {
    let curve = ConstantProductCurve {};

    let mut packed = [0u8; ConstantProductCurve::LEN];
    Pack::pack_into_slice(&curve, &mut packed[..]);
    let unpacked = ConstantProductCurve::unpack(&packed).unwrap();
    assert_eq!(curve, unpacked);

    let packed = vec![];
    let unpacked = ConstantProductCurve::unpack(&packed).unwrap();
    assert_eq!(curve, unpacked);
}

fn test_truncation(
    curve: &ConstantProductCurve,
    source_amount: u128,
    swap_source_amount: u128,
    swap_destination_amount: u128,
    expected_source_amount_swapped: u128,
    expected_destination_amount_swapped: u128,
) {
    let invariant = swap_source_amount * swap_destination_amount;
    let result = curve
        .swap_without_fees(
            source_amount,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::AtoB,
        )
        .unwrap();
    assert_eq!(result.source_amount_swapped, expected_source_amount_swapped);
    assert_eq!(
        result.destination_amount_swapped,
        expected_destination_amount_swapped
    );
    let new_invariant = (swap_source_amount + result.source_amount_swapped)
        * (swap_destination_amount - result.destination_amount_swapped);
    assert!(new_invariant >= invariant);
}

fn test_exact_out(
    curve: &ConstantProductCurve,
    destination_amount: u128,
    swap_source_amount: u128,
    swap_destination_amount: u128,
    expected_source_amount_swapped: u128,
) {
    let invariant = swap_source_amount * swap_destination_amount;
    let result = curve
        .swap_to_exact_out(
            destination_amount,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::AtoB,
        )
        .unwrap();
    // Output is exactly what was asked for.
    assert_eq!(result.destination_amount_swapped, destination_amount);
    // Input is rounded UP so the pool never loses value.
    assert_eq!(result.source_amount_swapped, expected_source_amount_swapped);
    let new_invariant = (swap_source_amount + result.source_amount_swapped)
        * (swap_destination_amount - result.destination_amount_swapped);
    assert!(new_invariant >= invariant);
}

#[test]
fn constant_product_swap_to_exact_out() {
    let curve = ConstantProductCurve;
    // x=1000 y=1000, want 100 out: new_dest=900, ceil(1_000_000/900)=1112, in=112
    test_exact_out(&curve, 100, 1000, 1000, 112);
    // want 1 out of a deep pool: new_dest=999_999, ceil(1e12/999_999)=1_000_002, in=2
    test_exact_out(&curve, 1, 1_000_000, 1_000_000, 2);
    // symmetric-ish: x=4_000_000 y=70_000_000_000, want 174_999 out
    // (inverse of the exact-in rounding case above)
    test_exact_out(&curve, 174_999, 4_000_000, 70_000_000_000, 10);
}

#[test]
fn exact_out_cannot_drain_pool() {
    let curve = ConstantProductCurve;
    // asking for the entire (or more than the entire) destination reserve must fail
    assert!(curve
        .swap_to_exact_out(1000, 1000, 1000, TradeDirection::AtoB)
        .is_none());
    assert!(curve
        .swap_to_exact_out(1001, 1000, 1000, TradeDirection::AtoB)
        .is_none());
}

#[test]
fn constant_product_swap_rounding() {
    let curve = ConstantProductCurve;

    // much too small
    assert!(curve
        .swap_without_fees(10, 70_000_000_000, 4_000_000, TradeDirection::AtoB)
        .is_none()); // spot: 10 * 4m / 70b = 0

    let tests: &[(u128, u128, u128, u128, u128)] = &[
        // spot: 10 * 70b / ~4m = 174,999.99
        (10, 4_000_000, 70_000_000_000, 10, 174_999),
        // spot: 20 * 1 / 3.000 = 6.6667 (source can be 18 to get 6 dest.)
        (20, 30_000 - 20, 10_000, 18, 6),
        // spot: 19 * 1 / 2.999 = 6.3334 (source can be 18 to get 6 dest.)
        (19, 30_000 - 20, 10_000, 18, 6),
        // spot: 18 * 1 / 2.999 = 6.0001
        (18, 30_000 - 20, 10_000, 18, 6),
        // spot: 10 * 3 / 2.0010 = 14.99
        (10, 20_000, 30_000, 10, 14),
        // spot: 10 * 3 / 2.0001 = 14.999
        (10, 20_000 - 9, 30_000, 10, 14),
        // spot: 10 * 3 / 2.0000 = 15
        (10, 20_000 - 10, 30_000, 10, 15),
        // spot: 100 * 3 / 6.001 = 49.99 (source can be 99 to get 49 dest.)
        (100, 60_000, 30_000, 99, 49),
        // spot: 99 * 3 / 6.001 = 49.49
        (99, 60_000, 30_000, 99, 49),
        // spot: 98 * 3 / 6.001 = 48.99 (source can be 97 to get 48 dest.)
        (98, 60_000, 30_000, 97, 48),
    ];
    for (
        source_amount,
        swap_source_amount,
        swap_destination_amount,
        expected_source_amount,
        expected_destination_amount,
    ) in tests.iter()
    {
        test_truncation(
            &curve,
            *source_amount,
            *swap_source_amount,
            *swap_destination_amount,
            *expected_source_amount,
            *expected_destination_amount,
        );
    }
}

proptest! {
    #[test]
    fn deposit_token_conversion(
        // in the pool token conversion calcs, we simulate trading half of
        // source_token_amount, so this needs to be at least 2
        source_token_amount in 2..u64::MAX,
        swap_source_amount in 1..u64::MAX,
        swap_destination_amount in 1..u64::MAX,
        pool_supply in INITIAL_SWAP_POOL_AMOUNT..u64::MAX as u128,
    ) {
        let curve = ConstantProductCurve {};
        check_deposit_token_conversion(
            &curve,
            source_token_amount as u128,
            swap_source_amount as u128,
            swap_destination_amount as u128,
            TradeDirection::AtoB,
            pool_supply,
            CONVERSION_BASIS_POINTS_GUARANTEE,
        );

        check_deposit_token_conversion(
            &curve,
            source_token_amount as u128,
            swap_source_amount as u128,
            swap_destination_amount as u128,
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
        swap_token_b_amount in 1..u64::MAX,
    ) {
        let curve = ConstantProductCurve {};
        check_withdraw_token_conversion(
            &curve,
            pool_token_amount as u128,
            pool_token_supply as u128,
            swap_token_a_amount as u128,
            swap_token_b_amount as u128,
            TradeDirection::AtoB,
            CONVERSION_BASIS_POINTS_GUARANTEE
        );
        check_withdraw_token_conversion(
            &curve,
            pool_token_amount as u128,
            pool_token_supply as u128,
            swap_token_a_amount as u128,
            swap_token_b_amount as u128,
            TradeDirection::BtoA,
            CONVERSION_BASIS_POINTS_GUARANTEE
        );
    }
}

proptest! {
    #[test]
    fn curve_value_does_not_decrease_from_swap(
        source_token_amount in 1..u64::MAX,
        swap_source_amount in 1..u64::MAX,
        swap_destination_amount in 1..u64::MAX,
    ) {
        let curve = ConstantProductCurve {};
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
    fn curve_value_does_not_decrease_from_deposit(
        pool_token_amount in 1..u64::MAX,
        pool_token_supply in 1..u64::MAX,
        swap_token_a_amount in 1..u64::MAX,
        swap_token_b_amount in 1..u64::MAX,
    ) {
        let pool_token_amount = pool_token_amount as u128;
        let pool_token_supply = pool_token_supply as u128;
        let swap_token_a_amount = swap_token_a_amount as u128;
        let swap_token_b_amount = swap_token_b_amount as u128;
        // Make sure we will get at least one trading token out for each
        // side, otherwise the calculation fails
        prop_assume!(pool_token_amount * swap_token_a_amount / pool_token_supply >= 1);
        prop_assume!(pool_token_amount * swap_token_b_amount / pool_token_supply >= 1);
        let curve = ConstantProductCurve {};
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
        swap_token_b_amount in 1..u64::MAX,
    ) {
        let pool_token_amount = pool_token_amount as u128;
        let pool_token_supply = pool_token_supply as u128;
        let swap_token_a_amount = swap_token_a_amount as u128;
        let swap_token_b_amount = swap_token_b_amount as u128;
        // Make sure we will get at least one trading token out for each
        // side, otherwise the calculation fails
        prop_assume!(pool_token_amount * swap_token_a_amount / pool_token_supply >= 1);
        prop_assume!(pool_token_amount * swap_token_b_amount / pool_token_supply >= 1);
        let curve = ConstantProductCurve {};
        check_pool_value_from_withdraw(
            &curve,
            pool_token_amount,
            pool_token_supply,
            swap_token_a_amount,
            swap_token_b_amount,
        );
    }
}
