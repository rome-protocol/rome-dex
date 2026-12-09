use super::*;

fn tier(trade_num: u64, owner_num: u64) -> Fees {
    Fees {
        trade_fee_numerator: trade_num,
        trade_fee_denominator: 10000,
        owner_trade_fee_numerator: owner_num,
        owner_trade_fee_denominator: 10000,
        owner_withdraw_fee_numerator: 0,
        owner_withdraw_fee_denominator: 0,
        host_fee_numerator: 0,
        host_fee_denominator: 0,
    }
}

/// The genesis-ceremony guard: every fee tier we actually run on mainnet
/// must clear BOTH the program's own `Fees::validate` and the production
/// constraint set's `validate_fees` — the intersection, not one validator.
#[test]
fn production_accepts_every_intended_tier() {
    let constraints = SWAP_CONSTRAINTS.as_ref().unwrap();
    for (trade_num, owner_num) in [(5u64, 0u64), (25, 5), (100, 0)] {
        let fees = tier(trade_num, owner_num);
        assert!(
            fees.validate().is_ok(),
            "tier {trade_num}/10000 failed Fees::validate"
        );
        assert!(
            constraints.validate_fees(&fees).is_ok(),
            "tier {trade_num}/10000 (owner {owner_num}/10000) failed validate_fees"
        );
    }
}

/// The tier table is the production policy: exact split per fee_bps,
/// nothing off-menu. 30 bps is 25/5 — a 30/0 split (same sum) and a
/// 7-bps tier are both `FeeTierMismatch`.
#[test]
fn production_pins_exact_tier_splits() {
    let constraints = SWAP_CONSTRAINTS.as_ref().unwrap();
    for (bps, trade_num, owner_num) in [(5u16, 5u64, 0u64), (30, 25, 5), (100, 100, 0)] {
        assert_eq!(
            constraints.validate_fee_tier(bps, &tier(trade_num, owner_num)),
            Ok(()),
            "curated tier {bps} bps ({trade_num}/{owner_num}) must be accepted"
        );
    }
    assert_eq!(
        constraints.validate_fee_tier(30, &tier(30, 0)),
        Err(SwapError::FeeTierMismatch.into())
    );
    assert_eq!(
        constraints.validate_fee_tier(30, &tier(5, 25)),
        Err(SwapError::FeeTierMismatch.into())
    );
    assert_eq!(
        constraints.validate_fee_tier(7, &tier(7, 0)),
        Err(SwapError::FeeTierMismatch.into())
    );
    assert_eq!(constraints.fee_tiers.len(), 3);
}

/// Proves the trade-fee floor is live: 0/10000 must be rejected.
#[test]
fn production_rejects_zero_trade_fee() {
    let constraints = SWAP_CONSTRAINTS.as_ref().unwrap();
    let fees = tier(0, 0);
    assert!(constraints.validate_fees(&fees).is_err());
}

/// Pins the encoding fix: the legacy 0/10000 withdraw+host encoding must be
/// rejected now that the constant requires exact-equal 0/0.
#[test]
fn production_rejects_legacy_denominator_encoding() {
    let constraints = SWAP_CONSTRAINTS.as_ref().unwrap();
    let mut fees = tier(25, 5);
    fees.owner_withdraw_fee_denominator = 10000;
    fees.host_fee_denominator = 10000;
    assert!(constraints.validate_fees(&fees).is_err());
}
