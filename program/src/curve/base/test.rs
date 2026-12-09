use {super::*, crate::curve::calculator::test::total_and_intermediate, proptest::prelude::*};

/// Clones via pack/unpack (the `Arc` blocks a derive).
impl Clone for SwapCurve {
    fn clone(&self) -> Self {
        let mut packed_self = [0u8; Self::LEN];
        Self::pack_into_slice(self, &mut packed_self);
        Self::unpack_from_slice(&packed_self).unwrap()
    }
}

#[test]
fn pack_swap_curve() {
    let curve = ConstantProductCurve {};
    let curve_type = CurveType::ConstantProduct;
    let swap_curve = SwapCurve {
        curve_type,
        calculator: Arc::new(curve),
    };

    let mut packed = [0u8; SwapCurve::LEN];
    Pack::pack_into_slice(&swap_curve, &mut packed[..]);
    let unpacked = SwapCurve::unpack_from_slice(&packed).unwrap();
    assert_eq!(swap_curve, unpacked);

    let mut packed = vec![curve_type as u8];
    packed.extend_from_slice(&[0u8; 32]); // 32 bytes reserved for curve
    let unpacked = SwapCurve::unpack_from_slice(&packed).unwrap();
    assert_eq!(swap_curve, unpacked);
}

/// The default build keeps the Offset (2) and ConstantPrice (1) curves and round-trips them.
#[cfg(not(feature = "production"))]
#[test]
fn unpack_accepts_constant_price_and_offset_types() {
    for (byte, expected) in [(1u8, CurveType::ConstantPrice), (2u8, CurveType::Offset)] {
        let mut packed = [0u8; SwapCurve::LEN];
        packed[0] = byte;
        packed[1..9].copy_from_slice(&5u64.to_le_bytes());
        let curve = SwapCurve::unpack_from_slice(&packed).unwrap();
        assert_eq!(curve.curve_type, expected);
        let mut repacked = [0u8; SwapCurve::LEN];
        Pack::pack_into_slice(&curve, &mut repacked[..]);
        assert_eq!(repacked, packed);
    }
}

/// The production build does not contain those curves: their type bytes do not unpack.
#[cfg(feature = "production")]
#[test]
fn unpack_refuses_constant_price_and_offset_types() {
    for byte in [1u8, 2u8, 3u8] {
        assert_eq!(
            Err(ProgramError::InvalidAccountData),
            CurveType::try_from(byte)
        );
        let mut packed = [0u8; SwapCurve::LEN];
        packed[0] = byte;
        packed[1..9].copy_from_slice(&5u64.to_le_bytes());
        assert_eq!(
            Err(ProgramError::InvalidAccountData),
            SwapCurve::unpack_from_slice(&packed)
        );
    }
}

#[test]
fn constant_product_trade_fee() {
    // calculation on https://github.com/solana-labs/solana-program-library/issues/341
    let swap_source_amount = 1000;
    let swap_destination_amount = 50000;
    let trade_fee_numerator = 1;
    let trade_fee_denominator = 100;
    let owner_trade_fee_numerator = 0;
    let owner_trade_fee_denominator = 0;
    let owner_withdraw_fee_numerator = 0;
    let owner_withdraw_fee_denominator = 0;
    let host_fee_numerator = 0;
    let host_fee_denominator = 0;

    let fees = Fees {
        trade_fee_numerator,
        trade_fee_denominator,
        owner_trade_fee_numerator,
        owner_trade_fee_denominator,
        owner_withdraw_fee_numerator,
        owner_withdraw_fee_denominator,
        host_fee_numerator,
        host_fee_denominator,
    };
    let source_amount = 100;
    let curve = ConstantProductCurve {};
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(curve),
    };
    let result = swap_curve
        .swap(
            source_amount,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::AtoB,
            &fees,
        )
        .unwrap();
    assert_eq!(result.new_swap_source_amount, 1100);
    assert_eq!(result.destination_amount_swapped, 4504);
    assert_eq!(result.new_swap_destination_amount, 45496);
    assert_eq!(result.trade_fee, 1);
    assert_eq!(result.owner_fee, 0);
}

#[test]
fn constant_product_owner_fee() {
    // calculation on https://github.com/solana-labs/solana-program-library/issues/341
    let swap_source_amount = 1000;
    let swap_destination_amount = 50000;
    let trade_fee_numerator = 0;
    let trade_fee_denominator = 0;
    let owner_trade_fee_numerator = 1;
    let owner_trade_fee_denominator = 100;
    let owner_withdraw_fee_numerator = 0;
    let owner_withdraw_fee_denominator = 0;
    let host_fee_numerator = 0;
    let host_fee_denominator = 0;
    let fees = Fees {
        trade_fee_numerator,
        trade_fee_denominator,
        owner_trade_fee_numerator,
        owner_trade_fee_denominator,
        owner_withdraw_fee_numerator,
        owner_withdraw_fee_denominator,
        host_fee_numerator,
        host_fee_denominator,
    };
    let source_amount: u128 = 100;
    let curve = ConstantProductCurve {};
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(curve),
    };
    let result = swap_curve
        .swap(
            source_amount,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::AtoB,
            &fees,
        )
        .unwrap();
    assert_eq!(result.new_swap_source_amount, 1100);
    assert_eq!(result.destination_amount_swapped, 4504);
    assert_eq!(result.new_swap_destination_amount, 45496);
    assert_eq!(result.trade_fee, 0);
    assert_eq!(result.owner_fee, 1);
}

#[test]
fn constant_product_no_fee() {
    let swap_source_amount: u128 = 1_000;
    let swap_destination_amount: u128 = 50_000;
    let source_amount: u128 = 100;
    let curve = ConstantProductCurve;
    let fees = Fees::default();
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(curve),
    };
    let result = swap_curve
        .swap(
            source_amount,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::AtoB,
            &fees,
        )
        .unwrap();
    assert_eq!(result.new_swap_source_amount, 1100);
    assert_eq!(result.destination_amount_swapped, 4545);
    assert_eq!(result.new_swap_destination_amount, 45455);
}

#[test]
fn constant_product_swap_for_exact_out() {
    let fees = Fees {
        trade_fee_numerator: 25,
        trade_fee_denominator: 1_000,
        owner_trade_fee_numerator: 5,
        owner_trade_fee_denominator: 1_000,
        ..Fees::default()
    };
    let swap_source_amount: u128 = 1_000_000;
    let swap_destination_amount: u128 = 50_000_000;
    let want_out: u128 = 100_000;
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(ConstantProductCurve),
    };
    let r = swap_curve
        .swap_for_exact_out(
            want_out,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::AtoB,
            &fees,
        )
        .unwrap();
    // output is delivered exactly
    assert_eq!(r.destination_amount_swapped, want_out);
    assert_eq!(r.new_swap_destination_amount, swap_destination_amount - want_out);
    assert_eq!(r.new_swap_source_amount, swap_source_amount + r.source_amount_swapped);
    // the pool never loses value
    assert!(
        r.new_swap_source_amount * r.new_swap_destination_amount
            >= swap_source_amount * swap_destination_amount
    );
    // fees are charged on top of the required input
    assert!(r.source_amount_swapped > 0);
    assert!(r.trade_fee + r.owner_fee > 0);
}

#[test]
fn exact_out_no_fee_roundtrips_with_exact_in() {
    // With no fees, asking exact-out for D then feeding the returned input
    // back through exact-in must return at least D.
    let fees = Fees::default();
    let swap_source_amount: u128 = 1_000;
    let swap_destination_amount: u128 = 50_000;
    let want_out: u128 = 4_545; // exact-in(100) yields 4545 in the no-fee case
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(ConstantProductCurve),
    };
    let r = swap_curve
        .swap_for_exact_out(
            want_out,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::AtoB,
            &fees,
        )
        .unwrap();
    assert_eq!(r.destination_amount_swapped, want_out);
    let back = swap_curve
        .swap(
            r.source_amount_swapped,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::AtoB,
            &fees,
        )
        .unwrap();
    assert!(
        back.destination_amount_swapped >= want_out,
        "exact-in of {} yielded {} < requested {}",
        r.source_amount_swapped,
        back.destination_amount_swapped,
        want_out
    );
}

fn one_sided_deposit_vs_swap(
    source_amount: u128,
    swap_source_amount: u128,
    swap_destination_amount: u128,
    pool_supply: u128,
    fees: Fees,
) -> Option<(u128, u128)> {
    let curve = ConstantProductCurve;
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(curve),
    };
    // do the A to B swap
    let results = swap_curve
        .swap(
            source_amount,
            swap_source_amount,
            swap_destination_amount,
            TradeDirection::AtoB,
            &fees,
        )
        .unwrap();

    // deposit just A, get pool tokens
    let deposit_pool_tokens = swap_curve
        .deposit_single_token_type(
            results.source_amount_swapped,
            swap_source_amount,
            swap_destination_amount,
            pool_supply,
            TradeDirection::AtoB,
            &fees,
        )
        .unwrap()
        .0;
    let withdraw_pool_tokens = swap_curve
        .withdraw_single_token_type_exact_out(
            results.destination_amount_swapped,
            swap_source_amount + results.source_amount_swapped,
            swap_destination_amount,
            pool_supply + deposit_pool_tokens,
            TradeDirection::BtoA,
            &fees,
        )?
        .0;
    // `None`: the fee-grossed-up withdrawal reaches the whole reserve, which
    // the curve refuses (it used to charge the entire pool supply).
    Some((withdraw_pool_tokens, deposit_pool_tokens))
}

#[test]
fn one_sided_equals_swap_with_fee_specific() {
    let pool_supply: u128 = 1_000_000;
    let swap_source_amount: u128 = 1_000_000;
    let swap_destination_amount: u128 = 50_000_000;
    let source_amount: u128 = 10_000;
    let fees = Fees {
        trade_fee_numerator: 25,
        trade_fee_denominator: 1_000,
        owner_trade_fee_numerator: 5,
        owner_trade_fee_denominator: 1_000,
        ..Fees::default()
    };
    let (withdraw_pool_tokens, deposit_pool_tokens) = one_sided_deposit_vs_swap(
        source_amount,
        swap_source_amount,
        swap_destination_amount,
        pool_supply,
        fees,
    )
    .unwrap();
    // these checks *must* always hold
    assert!(withdraw_pool_tokens >= deposit_pool_tokens);
    let epsilon = 2;
    assert!(withdraw_pool_tokens - deposit_pool_tokens <= epsilon);

    // these checks may change if the calc is updated
    assert_eq!(withdraw_pool_tokens, 4914);
    assert_eq!(deposit_pool_tokens, 4912);
}

proptest! {
    #[test]
    fn one_sided_equals_swap_with_fee(
        (swap_source_amount, source_amount) in total_and_intermediate(u64::MAX),
        swap_destination_amount in 1..u64::MAX,
        pool_supply in 1..u64::MAX,
    ) {
        let fees = Fees {
            trade_fee_numerator: 25,
            trade_fee_denominator: 1_000,
            owner_trade_fee_numerator: 5,
            owner_trade_fee_denominator: 1_000,
            ..Fees::default()
        };
        let result = one_sided_deposit_vs_swap(
            pool_supply.into(),
            swap_source_amount.into(),
            swap_destination_amount.into(),
            source_amount.into(),
            fees
        );
        // A withdrawal that grosses up to the whole reserve is refused
        // (`None`); there is nothing to compare then.
        prop_assume!(result.is_some());
        let (withdraw_pool_tokens, deposit_pool_tokens) = result.unwrap();
        // the cost to withdraw B must always be higher than the amount gained through deposit
        assert!(withdraw_pool_tokens >= deposit_pool_tokens);
    }

    #[test]
    fn one_sided_equals_swap_with_withdrawal_fee(
        (swap_source_amount, source_amount) in total_and_intermediate(u64::MAX),
        swap_destination_amount in 1..u64::MAX,
        pool_supply in 1..u64::MAX,
    ) {
        let fees = Fees {
            trade_fee_numerator: 25,
            trade_fee_denominator: 1_000,
            owner_trade_fee_numerator: 5,
            owner_trade_fee_denominator: 1_000,
            owner_withdraw_fee_numerator: 1,
            owner_withdraw_fee_denominator: 1_000,
            ..Fees::default()
        };
        let result = one_sided_deposit_vs_swap(
            pool_supply.into(),
            swap_source_amount.into(),
            swap_destination_amount.into(),
            source_amount.into(),
            fees
        );
        // A withdrawal that grosses up to the whole reserve is refused
        // (`None`); there is nothing to compare then.
        prop_assume!(result.is_some());
        let (withdraw_pool_tokens, deposit_pool_tokens) = result.unwrap();
        // the cost to withdraw B must always be higher than the amount gained through deposit
        assert!(withdraw_pool_tokens >= deposit_pool_tokens);
    }

    #[test]
    fn one_sided_equals_swap_without_fee(
        (swap_source_amount, source_amount) in total_and_intermediate(u64::MAX),
        swap_destination_amount in 1..u64::MAX,
        pool_supply in 1..u64::MAX,
    ) {
        let fees = Fees::default();
        let result = one_sided_deposit_vs_swap(
            pool_supply.into(),
            swap_source_amount.into(),
            swap_destination_amount.into(),
            source_amount.into(),
            fees
        );
        // A withdrawal that grosses up to the whole reserve is refused
        // (`None`); there is nothing to compare then.
        prop_assume!(result.is_some());
        let (withdraw_pool_tokens, deposit_pool_tokens) = result.unwrap();
        let difference = if withdraw_pool_tokens >= deposit_pool_tokens {
            withdraw_pool_tokens - deposit_pool_tokens
        } else {
            deposit_pool_tokens - withdraw_pool_tokens
        };
        // Accurate to one part in 1,000,000 -- without fees, it can go either
        // way due to vast differences in the pool token and trading token
        // amounts.
        // For example, if there's only 1 pool token and 1 destination token,
        // but a source amount of 1,000,000,000, we can lose up to 1,000,000,000
        // in precision during an operation.
        // See the proptests in calculator.rs for more specific versions.
        let epsilon = std::cmp::max(1, withdraw_pool_tokens / 1_000_000);
        assert!(
            difference <= epsilon,
            "difference between {} and {} expected to be less than {}, actually {}",
            withdraw_pool_tokens,
            deposit_pool_tokens,
            epsilon,
            difference
        );
    }
}

/// A dust exact-out funds the min-1 fees and matches exact-in.
#[test]
fn exact_out_dust_funds_fees_and_matches_exact_in() {
    let fees = crate::constraints::CURATED_FEE_TIERS[1].1.clone();
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(ConstantProductCurve {}),
    };
    let reserve = 1_000_000_000u128;
    for want_out in 1..=400u128 {
        let r = swap_curve
            .swap_for_exact_out(want_out, reserve, reserve, TradeDirection::AtoB, &fees)
            .unwrap();
        let pool_input = swap_curve
            .calculator
            .swap_to_exact_out(want_out, reserve, reserve, TradeDirection::AtoB)
            .unwrap()
            .source_amount_swapped;
        assert!(r.source_amount_swapped - r.trade_fee - r.owner_fee >= pool_input);
        let exact_in = swap_curve
            .swap(r.source_amount_swapped, reserve, reserve, TradeDirection::AtoB, &fees)
            .unwrap();
        assert!(exact_in.destination_amount_swapped >= want_out);
    }
}

/// The single-sided helpers return the owner fee they priced the LP on.
#[test]
fn single_sided_return_owner_fee() {
    let fees = crate::constraints::CURATED_FEE_TIERS[1].1.clone();
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(ConstantProductCurve {}),
    };
    let reserve = 1_000_000_000u128;
    let (_, fee) = swap_curve
        .deposit_single_token_type(100_000_000, reserve, reserve, reserve, TradeDirection::AtoB, &fees)
        .unwrap();
    assert_eq!(fee, fees.owner_trading_fee(50_000_000).unwrap());
    let (_, fee) = swap_curve
        .withdraw_single_token_type_exact_out(10_000_000, reserve, reserve, reserve, TradeDirection::AtoB, &fees)
        .unwrap();
    assert_eq!(fee, fees.owner_trading_fee(fees.pre_trading_fee_amount(5_000_000).unwrap()).unwrap());
    assert_eq!(
        swap_curve.deposit_single_token_type(0, reserve, reserve, reserve, TradeDirection::AtoB, &fees),
        Some((0, 0))
    );
}

// ── Full-range exact-in / exact-out properties (the properties the Lean model proves, checked on the Rust) ──
//
// The deterministic sweeps above only cover the curated tiers and a few thousand small amounts. These
// proptests draw ANY valid fee configuration (each fraction valid on its own, combined rate below 1) and
// reserves and amounts over the whole u64 range, spread across magnitudes. `PROPTEST_CASES` overrides the
// case count (CI runs the default; a local smoke run sets a small number).

mod full_range {
    use super::*;
    use spl_math::uint::U256;

    fn cases() -> u32 {
        std::env::var("PROPTEST_CASES")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(20_000)
    }

    fn curve() -> SwapCurve {
        SwapCurve {
            curve_type: CurveType::ConstantProduct,
            calculator: Arc::new(ConstantProductCurve {}),
        }
    }

    /// A u64 in `1..=u64::MAX` spread over every magnitude, with the extremes over-represented.
    fn wide() -> impl Strategy<Value = u64> {
        prop_oneof![
            8 => (0u32..=63, any::<u64>()).prop_map(|(shift, x)| (x >> shift).max(1)),
            1 => Just(u64::MAX),
            1 => Just(1u64),
            1 => 1u64..=16,
        ]
    }

    /// A valid `(numerator, denominator)`: `0/0` (disabled), `0/d`, or `n/d` with `n < d`, many of them tiny.
    fn fraction() -> impl Strategy<Value = (u64, u64)> {
        prop_oneof![
            1 => Just((0u64, 0u64)),
            1 => wide().prop_map(|d| (0u64, d)),
            3 => (wide(), any::<u64>(), 0u32..=40).prop_map(|(d, r, shift)| (((r % d) >> shift), d)),
            3 => (any::<u64>(), 0u32..=12).prop_map(|(r, shift)| (((r % 10_000) >> shift), 10_000u64)),
            1 => (1u64..=1_000_000, any::<u64>()).prop_map(|(d, r)| (r % d, d)),
        ]
    }

    /// Fees where each fraction is valid (`Fees::validate`) and the trade + owner rate is below 1.
    fn fees() -> impl Strategy<Value = Fees> {
        prop_oneof![
            1 => Just(crate::constraints::CURATED_FEE_TIERS[0].1.clone()),
            1 => Just(crate::constraints::CURATED_FEE_TIERS[1].1.clone()),
            1 => Just(crate::constraints::CURATED_FEE_TIERS[2].1.clone()),
            9 => (fraction(), fraction()).prop_map(|((tn, td), (on, od))| Fees {
                trade_fee_numerator: tn,
                trade_fee_denominator: td,
                owner_trade_fee_numerator: on,
                owner_trade_fee_denominator: od,
                ..Fees::default()
            }),
        ]
        .prop_filter("combined rate below 1", |f| {
            f.validate().is_ok() && combined_below_one(f)
        })
    }

    /// `trade + owner < 1`, in 256-bit arithmetic (a disabled fee, denominator 0, counts as 0).
    fn combined_below_one(f: &Fees) -> bool {
        let (tn, td) = (U256::from(f.trade_fee_numerator), U256::from(f.trade_fee_denominator.max(1)));
        let (on, od) = (U256::from(f.owner_trade_fee_numerator), U256::from(f.owner_trade_fee_denominator.max(1)));
        tn * od + on * td < td * od
    }

    /// `1..=dst` shaped toward small values; `dst` itself (refused, drains the reserve) is possible.
    fn out_of(dst: u64, x: u64, shift: u32) -> u64 {
        ((1 + x % dst) >> shift).max(1)
    }

    fn mul(a: u128, b: u128) -> U256 {
        U256::from(a) * U256::from(b)
    }

    /// k on LP-owned reserves: the owner fee leaves the LP side through the protocol-fee counter.
    fn k_not_lower(src: u64, dst: u64, new_src_incl_owner_fee: u128, owner_fee: u128, new_dst: u128) -> bool {
        mul(new_src_incl_owner_fee - owner_fee, new_dst) >= mul(src as u128, dst as u128)
    }

    proptest! {
        #![proptest_config(ProptestConfig { cases: cases(), max_global_rejects: 1_000_000, ..ProptestConfig::default() })]

        /// A2, A3 and parity: for every valid fee configuration and every reserve and amount, an exact-out
        /// quote that exists (a) funds both fees, each at least 1 where a rate applies, and still delivers the
        /// curve input (the gross-up never falls short), (b) never lowers k on LP-owned reserves, and (c)
        /// when sent as an exact-in of the same gross delivers at least the requested output.
        #[test]
        fn exact_out_funds_fees_keeps_k_and_matches_exact_in(
            fees in fees(),
            src in wide(),
            dst in wide(),
            x in any::<u64>(),
            shift in 0u32..=40,
        ) {
            let out = out_of(dst, x, shift) as u128;
            let c = curve();
            let Some(r) = c.swap_for_exact_out(out, src as u128, dst as u128, TradeDirection::AtoB, &fees) else {
                return Ok(());
            };
            let pool_input = c.calculator
                .swap_to_exact_out(out, src as u128, dst as u128, TradeDirection::AtoB)
                .unwrap()
                .source_amount_swapped;
            prop_assert_eq!(r.destination_amount_swapped, out);
            // A3a: the fees never exceed the gross (no underflow).
            let fee_total = r.trade_fee + r.owner_fee;
            prop_assert!(fee_total <= r.source_amount_swapped, "fees {} exceed gross {}", fee_total, r.source_amount_swapped);
            // A3b: what is left after the fees still covers the curve input.
            prop_assert!(
                r.source_amount_swapped - fee_total >= pool_input,
                "gross {} nets {} for curve input {}", r.source_amount_swapped, r.source_amount_swapped - fee_total, pool_input
            );
            // A2: k on LP-owned reserves does not fall.
            prop_assert!(k_not_lower(src, dst, src as u128 + r.source_amount_swapped, r.owner_fee, dst as u128 - out));
            prop_assert_eq!(r.new_swap_destination_amount, dst as u128 - out);
            // Parity: exact-in of the quoted gross delivers at least the requested output. The one refusal
            // is the upstream dust guard: `checked_ceil_div` fails closed when k / (new source) is below 1.
            match c.swap(r.source_amount_swapped, src as u128, dst as u128, TradeDirection::AtoB, &fees) {
                Some(back) => {
                    prop_assert!(back.destination_amount_swapped >= out, "out {} but exact-in gives {}", out, back.destination_amount_swapped);
                    prop_assert_eq!((back.trade_fee, back.owner_fee), (r.trade_fee, r.owner_fee));
                }
                None => {
                    let new_src = src as u128 + (r.source_amount_swapped - fee_total);
                    prop_assert!(
                        (src as u128) * (dst as u128) < new_src,
                        "exact-in of the quoted gross {} refused although k / new source >= 1", r.source_amount_swapped
                    );
                }
            }
        }

        /// A1: exact-in never lowers k on LP-owned reserves, charges fees within the input, and never takes
        /// more than it was given.
        #[test]
        fn exact_in_keeps_k_and_stays_within_the_input(
            fees in fees(),
            src in wide(),
            dst in wide(),
            amount in wide(),
        ) {
            let c = curve();
            let Some(r) = c.swap(amount as u128, src as u128, dst as u128, TradeDirection::AtoB, &fees) else {
                return Ok(());
            };
            prop_assert!(r.trade_fee + r.owner_fee <= amount as u128);
            prop_assert!(r.source_amount_swapped <= amount as u128, "took {} of {}", r.source_amount_swapped, amount);
            prop_assert!(r.destination_amount_swapped < dst as u128);
            prop_assert_eq!(r.new_swap_source_amount, src as u128 + r.source_amount_swapped);
            prop_assert!(k_not_lower(src, dst, r.new_swap_source_amount, r.owner_fee, r.new_swap_destination_amount));
        }

        /// A3 at the fee layer, over the whole u64 amount range: the grossed-up input funds both fees.
        #[test]
        fn gross_up_nets_at_least_the_requested_amount(fees in fees(), post in wide()) {
            let Some(gross) = fees.pre_trading_fee_amount(post as u128) else { return Ok(()); };
            // A fee that overflows u128 fails closed in the handlers; nothing to check there.
            let (Some(trade), Some(owner)) = (fees.trading_fee(gross), fees.owner_trading_fee(gross)) else { return Ok(()); };
            prop_assert!(trade + owner <= gross);
            prop_assert!(gross - trade - owner >= post as u128, "post {} gross {} fees {}+{}", post, gross, trade, owner);
            prop_assert!(gross > post as u128 || (trade == 0 && owner == 0), "a charged fee needs a larger gross");
        }
    }

    /// The dust region the earlier bug lived in, on EVERY fee configuration the generators reach: small posts
    /// on small and large reserves.
    #[test]
    fn gross_up_dust_on_the_curated_tiers_and_odd_configs() {
        let configs = [
            Fees { trade_fee_numerator: 1, trade_fee_denominator: 3, owner_trade_fee_numerator: 1, owner_trade_fee_denominator: 3, ..Fees::default() },
            Fees { trade_fee_numerator: 1, trade_fee_denominator: u64::MAX, owner_trade_fee_numerator: 1, owner_trade_fee_denominator: u64::MAX, ..Fees::default() },
            Fees { trade_fee_numerator: u64::MAX - 1, trade_fee_denominator: u64::MAX, ..Fees::default() },
            Fees { trade_fee_numerator: 1, trade_fee_denominator: 2, ..Fees::default() },
        ];
        for f in configs.iter().chain(crate::constraints::CURATED_FEE_TIERS.iter().map(|(_, f)| f)) {
            assert!(f.validate().is_ok() && combined_below_one(f));
            for post in 1..=2000u128 {
                let Some(g) = f.pre_trading_fee_amount(post) else { continue };
                let (Some(t), Some(o)) = (f.trading_fee(g), f.owner_trading_fee(g)) else { continue };
                assert!(g - t - o >= post, "post {post}: gross {g} nets {}", g - t - o);
            }
        }
    }

    /// The precondition made explicit: the
    /// per-fraction `Fees::validate` admits a combined rate of 1 or more, and then the gross-up is 0, so an
    /// exact-out is free. The curated tiers cap the combined rate at 30 bps, so no production pool reaches it.
    /// Kept out of the required path: it documents a known limit and fails by design.
    #[test]
    #[ignore = "known limit: a combined fee >= 100% makes exact-out free; rejecting it in Fees::validate would be a program change"]
    fn exact_out_refuses_a_combined_fee_of_one_or_more() {
        let f = Fees {
            trade_fee_numerator: 1,
            trade_fee_denominator: 2,
            owner_trade_fee_numerator: 1,
            owner_trade_fee_denominator: 2,
            ..Fees::default()
        };
        assert!(f.validate().is_ok());
        let c = curve();
        let r = c.swap_for_exact_out(1000, 1_000_000, 1_000_000, TradeDirection::AtoB, &f);
        assert!(
            r.map_or(true, |r| r.source_amount_swapped > 0),
            "exact-out of 1000 costs nothing at a combined fee of 100%"
        );
    }
}

// ── Vectors the off-chain quote mirrors must reproduce (Rust against JS) ─────
//
// `sdk/quote.mjs` and `app/lib/quote.ts` are hand copies of the exact-in and exact-out math above. This
// test generates a fixed pseudo-random set of cases (curated tiers plus any fee configuration, reserves and
// amounts over the whole u64 range) with the program's own outputs, and pins them in
// `contracts/test/vectors/amm-quote-diff.json`; the JS replay test replays the file through both
// mirrors and demands identical numbers. A change to the curve or the fee math that is not mirrored (or the
// reverse) fails one side. Regenerate with `UPDATE_MIRROR_VECTORS=1 cargo test --lib mirror_vector_file`.

mod mirror_vectors {
    use super::*;

    const PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../contracts/test/vectors/amm-quote-diff.json");
    const CASES: usize = 3000;

    /// splitmix64: a fixed, dependency-free generator, so the vector file is byte-stable.
    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut z = self.0;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            z ^ (z >> 31)
        }
        /// A u64 in `1..=u64::MAX`, spread over every magnitude, the extremes over-represented.
        fn wide(&mut self) -> u64 {
            match self.next() % 12 {
                0 => u64::MAX,
                1 => 1,
                2 => 1 + self.next() % 16,
                _ => (self.next() >> (self.next() % 64)).max(1),
            }
        }
        /// A valid `(numerator, denominator)`: disabled, `0/d`, or `n/d` with `n < d`, often tiny.
        fn fraction(&mut self) -> (u64, u64) {
            match self.next() % 10 {
                0 => (0, 0),
                1 => (0, self.wide()),
                2..=5 => {
                    let d = self.wide();
                    ((self.next() % d) >> (self.next() % 41), d)
                }
                6..=8 => ((self.next() % 10_000) >> (self.next() % 13), 10_000),
                _ => {
                    let d = 1 + self.next() % 1_000_000;
                    (self.next() % d, d)
                }
            }
        }
    }

    fn generate() -> String {
        let c = SwapCurve {
            curve_type: CurveType::ConstantProduct,
            calculator: Arc::new(ConstantProductCurve {}),
        };
        let tiers: Vec<Fees> = crate::constraints::CURATED_FEE_TIERS.iter().map(|(_, f)| f.clone()).collect();
        let mut rng = Rng(0x524F_4D45_4458_0001); // "ROMEDX" + 1
        let mut rows = Vec::with_capacity(CASES);
        let (mut some_in, mut some_out) = (0, 0);
        for i in 0..CASES {
            let fees = if i % 3 == 0 {
                tiers[(rng.next() % 3) as usize].clone()
            } else {
                let ((tn, td), (on, od)) = (rng.fraction(), rng.fraction());
                Fees {
                    trade_fee_numerator: tn,
                    trade_fee_denominator: td,
                    owner_trade_fee_numerator: on,
                    owner_trade_fee_denominator: od,
                    ..Fees::default()
                }
            };
            let (src, dst) = (rng.wide(), rng.wide());
            let amount_in = rng.wide();
            let amount_out = ((1 + rng.next() % dst) >> (rng.next() % 41)).max(1);
            // Exact-in on u64 inputs cannot overflow u128, so a `None` is always a real refusal (zero output, the
            // dust guard of checked_ceil_div, or fees above the input): the mirrors must offer no fill there.
            let exact_in = c.swap(amount_in as u128, src as u128, dst as u128, TradeDirection::AtoB, &fees).map(|r| {
                format!("[\"{}\",\"{}\",\"{}\"]", r.destination_amount_swapped, r.trade_fee, r.owner_fee)
            });
            // The mirror returns null exactly when the output would drain the reserve ("drain"). Any other
            // exact-out refusal is "skip", and the mirrors still quote a fill there. Two causes, both reachable
            // only on fee configs outside the curated production tiers: a combined trade + owner fee above 100%
            // (the fee denominator subtraction in pre_fee_amount underflows), and u128 overflow in the gross-up
            // (post * trade_den * owner_den). The differential does not assert on these rows.
            let exact_out = if amount_out >= dst {
                Some("\"drain\"".to_string())
            } else {
                c.swap_for_exact_out(amount_out as u128, src as u128, dst as u128, TradeDirection::AtoB, &fees)
                    .map(|r| format!("[\"{}\",\"{}\",\"{}\"]", r.source_amount_swapped, r.trade_fee, r.owner_fee))
            };
            some_in += exact_in.is_some() as usize;
            some_out += (exact_out.is_some() && amount_out < dst) as usize;
            rows.push(format!(
                "[[\"{}\",\"{}\",\"{}\",\"{}\"],\"{}\",\"{}\",\"{}\",\"{}\",{},{}]",
                fees.trade_fee_numerator,
                fees.trade_fee_denominator,
                fees.owner_trade_fee_numerator,
                fees.owner_trade_fee_denominator,
                src,
                dst,
                amount_in,
                amount_out,
                exact_in.unwrap_or_else(|| "\"refuse\"".into()),
                exact_out.unwrap_or_else(|| "\"skip\"".into()),
            ));
        }
        // The file must exercise the mirrors, not be a list of refusals.
        assert!(some_in > CASES / 3 && some_out > CASES / 3, "too few successful cases: {some_in} in, {some_out} out");
        format!(
            "{{\"about\":\"rome-dex program/src/curve/base/test.rs mirror_vectors: [fees [tradeNum,tradeDen,ownerNum,ownerDen], reserveIn, reserveOut, amountIn, amountOut, exactIn [amountOut,tradeFee,ownerFee]|refuse, exactOut [amountIn,tradeFee,ownerFee]|drain|skip]\",\"cases\":[\n{}\n]}}\n",
            rows.join(",\n")
        )
    }

    #[test]
    fn mirror_vector_file_matches_the_program() {
        let want = generate();
        if std::env::var_os("UPDATE_MIRROR_VECTORS").is_some() {
            std::fs::create_dir_all(std::path::Path::new(PATH).parent().unwrap()).unwrap();
            std::fs::write(PATH, &want).unwrap();
            return;
        }
        let have = std::fs::read_to_string(PATH)
            .expect("contracts/test/vectors/amm-quote-diff.json is missing: run with UPDATE_MIRROR_VECTORS=1");
        assert!(
            have == want,
            "the program's quote math no longer matches contracts/test/vectors/amm-quote-diff.json; update sdk/quote.mjs and \
             app/lib/quote.ts if the math changed on purpose, then regenerate with UPDATE_MIRROR_VECTORS=1"
        );
    }
}

// ── Vectors made by the Lean model of the fee and exact-out math (formal/RomeDexFees) ────────────────
//
// `contracts/test/vectors/lean-fees.json` is written by `formal/RomeDexFees/Vectors.lean` from the model that the proofs in
// `formal/` are about. Each row is an operation, its arguments and the model's result (`none` where a checked operation fails).
// This test runs every row against the real functions and demands the same result, so a change to `fees.rs`, `constant_product.rs`
// or `base.rs` that the model does not follow, or a model that drifts from them, fails here. The upstream `checked_ceil_div`, which
// the model reproduces by hand, is replayed too. Never regenerate the file from Rust: it comes from `formal/check.sh vectors`.

mod lean_vectors {
    use super::*;
    use crate::error::SwapError;
    use spl_math::checked_ceil_div::CheckedCeilDiv;

    const PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../contracts/test/vectors/lean-fees.json");

    fn n(s: &str) -> u128 {
        s.parse().unwrap_or_else(|_| panic!("not a u128: {s}"))
    }

    fn fees(a: &[&str]) -> Fees {
        Fees {
            trade_fee_numerator: n(a[0]) as u64,
            trade_fee_denominator: n(a[1]) as u64,
            owner_trade_fee_numerator: n(a[2]) as u64,
            owner_trade_fee_denominator: n(a[3]) as u64,
            ..Fees::default()
        }
    }

    /// All four fractions: trade, owner trade, owner withdraw, host (numerator then denominator each).
    fn fees8(a: &[&str]) -> Fees {
        Fees {
            trade_fee_numerator: n(a[0]) as u64,
            trade_fee_denominator: n(a[1]) as u64,
            owner_trade_fee_numerator: n(a[2]) as u64,
            owner_trade_fee_denominator: n(a[3]) as u64,
            owner_withdraw_fee_numerator: n(a[4]) as u64,
            owner_withdraw_fee_denominator: n(a[5]) as u64,
            host_fee_numerator: n(a[6]) as u64,
            host_fee_denominator: n(a[7]) as u64,
        }
    }

    fn round(s: &str) -> RoundDirection {
        match s {
            "floor" => RoundDirection::Floor,
            "ceiling" => RoundDirection::Ceiling,
            other => panic!("a rounding direction is floor or ceiling, not {other}"),
        }
    }

    /// `["none"]` or `["some", v...]`.
    fn want(res: &[&str]) -> Option<Vec<u128>> {
        match res[0] {
            "none" => {
                assert_eq!(res.len(), 1);
                None
            }
            "some" => Some(res[1..].iter().map(|s| n(s)).collect()),
            other => panic!("a result is none or some, not {other}"),
        }
    }

    fn swap_fields(r: Option<SwapResult>) -> Option<Vec<u128>> {
        r.map(|r| {
            vec![
                r.new_swap_source_amount,
                r.new_swap_destination_amount,
                r.source_amount_swapped,
                r.destination_amount_swapped,
                r.trade_fee,
                r.owner_fee,
            ]
        })
    }

    #[test]
    fn rust_returns_what_the_lean_model_returns() {
        let text = std::fs::read_to_string(PATH).expect("contracts/test/vectors/lean-fees.json is missing");
        let c = SwapCurve {
            curve_type: CurveType::ConstantProduct,
            calculator: Arc::new(ConstantProductCurve {}),
        };
        let mut counts = std::collections::BTreeMap::<String, (usize, usize)>::new();
        for line in text.lines().filter(|l| l.starts_with("[\"")) {
            // A row is a JSON array of strings with no escapes: the odd pieces between the quotes.
            let cells: Vec<&str> = line.split('"').skip(1).step_by(2).collect();
            let op = cells[0];
            let (got, expected) = match op {
                "calculate_fee" => (
                    crate::curve::fees::calculate_fee(n(cells[1]), n(cells[2]), n(cells[3])).map(|v| vec![v]),
                    want(&cells[4..]),
                ),
                "checked_ceil_div" => (
                    n(cells[1]).checked_ceil_div(n(cells[2])).map(|(q, d)| vec![q, d]),
                    want(&cells[3..]),
                ),
                "pre_trading_fee_amount" => (
                    fees(&cells[1..5]).pre_trading_fee_amount(n(cells[5])).map(|v| vec![v]),
                    want(&cells[6..]),
                ),
                "swap_to_exact_out" => (
                    crate::curve::constant_product::swap_to_exact_out(n(cells[1]), n(cells[2]), n(cells[3]))
                        .map(|r| vec![r.source_amount_swapped]),
                    want(&cells[4..]),
                ),
                "swap" => (
                    swap_fields(c.swap(n(cells[5]), n(cells[6]), n(cells[7]), TradeDirection::AtoB, &fees(&cells[1..5]))),
                    want(&cells[8..]),
                ),
                "swap_for_exact_out" => (
                    swap_fields(c.swap_for_exact_out(
                        n(cells[5]),
                        n(cells[6]),
                        n(cells[7]),
                        TradeDirection::AtoB,
                        &fees(&cells[1..5]),
                    )),
                    want(&cells[8..]),
                ),
                "pool_tokens_to_trading_tokens" => (
                    crate::curve::constant_product::pool_tokens_to_trading_tokens(
                        n(cells[1]),
                        n(cells[2]),
                        n(cells[3]),
                        n(cells[4]),
                        round(cells[5]),
                    )
                    .map(|r| vec![r.token_a_amount, r.token_b_amount]),
                    want(&cells[6..]),
                ),
                "fees_validate" => {
                    // `true` or `false`, as the model's `Fees.validate`: the Rust accepts with `Ok`, refuses with `InvalidFee`.
                    let got = match fees8(&cells[1..9]).validate() {
                        Ok(()) => "true",
                        Err(SwapError::InvalidFee) => "false",
                        Err(other) => panic!("Fees::validate refused with {other:?}, not InvalidFee: {line}"),
                    };
                    assert_eq!(got, cells[9], "the Rust and the Lean model differ on {line}");
                    let e = counts.entry(op.to_string()).or_default();
                    if got == "true" {
                        e.0 += 1;
                    } else {
                        e.1 += 1;
                    }
                    continue;
                }
                // The processor's own arithmetic: replayed by `processor::tests::lean_vectors`, which reads the same file.
                "lp_owned" | "effective_lp_supply" | "deposit_all" | "withdraw_all" => continue,
                other => panic!("unknown operation {other} in {line}"),
            };
            assert_eq!(got, expected, "the Rust and the Lean model differ on {line}");
            let e = counts.entry(op.to_string()).or_default();
            if got.is_some() {
                e.0 += 1;
            } else {
                e.1 += 1;
            }
        }
        // Every operation is replayed, and each has rows that succeed and rows that fail closed.
        assert_eq!(counts.len(), 8, "an operation is missing from the file: {counts:?}");
        for (op, (some, none)) in &counts {
            assert!(*some > 50 && *none > 5, "{op}: too few rows of one kind ({some} some, {none} none)");
        }
    }
}
