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
