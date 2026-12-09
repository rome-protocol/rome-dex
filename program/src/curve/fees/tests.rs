use super::*;

#[test]
fn pack_fees() {
    let trade_fee_numerator = 1;
    let trade_fee_denominator = 4;
    let owner_trade_fee_numerator = 2;
    let owner_trade_fee_denominator = 5;
    let owner_withdraw_fee_numerator = 4;
    let owner_withdraw_fee_denominator = 10;
    let host_fee_numerator = 7;
    let host_fee_denominator = 100;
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

    let mut packed = [0u8; Fees::LEN];
    Pack::pack_into_slice(&fees, &mut packed[..]);
    let unpacked = Fees::unpack_from_slice(&packed).unwrap();
    assert_eq!(fees, unpacked);

    let mut packed = vec![];
    packed.extend_from_slice(&trade_fee_numerator.to_le_bytes());
    packed.extend_from_slice(&trade_fee_denominator.to_le_bytes());
    packed.extend_from_slice(&owner_trade_fee_numerator.to_le_bytes());
    packed.extend_from_slice(&owner_trade_fee_denominator.to_le_bytes());
    packed.extend_from_slice(&owner_withdraw_fee_numerator.to_le_bytes());
    packed.extend_from_slice(&owner_withdraw_fee_denominator.to_le_bytes());
    packed.extend_from_slice(&host_fee_numerator.to_le_bytes());
    packed.extend_from_slice(&host_fee_denominator.to_le_bytes());
    let unpacked = Fees::unpack_from_slice(&packed).unwrap();
    assert_eq!(fees, unpacked);
}

/// The gross-up leaves at least `post` after the trade and owner fees, each at least 1.
#[test]
fn pre_trading_fee_amount_funds_min_one_fees() {
    for (_, f) in crate::constraints::CURATED_FEE_TIERS {
        for post in 1..=5000u128 {
            let s = f.pre_trading_fee_amount(post).unwrap();
            let net = s - f.trading_fee(s).unwrap() - f.owner_trading_fee(s).unwrap();
            assert!(net >= post, "post {post}: gross {s} nets {net}");
        }
    }
    assert_eq!(
        crate::constraints::CURATED_FEE_TIERS[1].1.pre_trading_fee_amount(0),
        Some(0)
    );
}

/// `validate_fraction` accepts 0/0 and any numerator below its denominator, and refuses everything else, an n/0 included.
#[test]
fn validate_fraction_accepts_only_disabled_or_below_one() {
    let ok = [(0, 0), (0, 1), (1, 2), (1, 10000), (25, 10000), (u64::MAX - 1, u64::MAX), (0, u64::MAX)];
    for (n, d) in ok {
        assert_eq!(validate_fraction(n, d), Ok(()), "{n}/{d}");
    }
    let refused = [(1, 0), (u64::MAX, 0), (1, 1), (2, 1), (5, 3), (u64::MAX, u64::MAX)];
    for (n, d) in refused {
        assert_eq!(validate_fraction(n, d), Err(SwapError::InvalidFee), "{n}/{d}");
    }
}

/// `Fees::validate` checks each of the four fractions: one bad fraction, in any slot, refuses the fees.
#[test]
fn validate_checks_every_fraction() {
    let good = Fees::default();
    assert_eq!(good.validate(), Ok(()));
    for (_, tier) in crate::constraints::CURATED_FEE_TIERS {
        assert_eq!(tier.validate(), Ok(()));
    }
    for (n, d) in [(1, 0), (1, 1), (2, 1)] {
        let mut f = good.clone();
        f.trade_fee_numerator = n;
        f.trade_fee_denominator = d;
        assert_eq!(f.validate(), Err(SwapError::InvalidFee), "trade {n}/{d}");
        let mut f = good.clone();
        f.owner_trade_fee_numerator = n;
        f.owner_trade_fee_denominator = d;
        assert_eq!(f.validate(), Err(SwapError::InvalidFee), "owner trade {n}/{d}");
        let mut f = good.clone();
        f.owner_withdraw_fee_numerator = n;
        f.owner_withdraw_fee_denominator = d;
        assert_eq!(f.validate(), Err(SwapError::InvalidFee), "owner withdraw {n}/{d}");
        let mut f = good.clone();
        f.host_fee_numerator = n;
        f.host_fee_denominator = d;
        assert_eq!(f.validate(), Err(SwapError::InvalidFee), "host {n}/{d}");
    }
}
