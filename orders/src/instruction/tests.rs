use super::*;

#[test]
fn place_roundtrip_fields() {
    let mut data = vec![0u8]; // tag
    data.extend_from_slice(&7u64.to_le_bytes()); // nonce
    data.push(254); // bump
    data.push(1); // a_to_b
    data.extend_from_slice(&1_000_000u64.to_le_bytes()); // amount_in_total
    data.extend_from_slice(&250_000u64.to_le_bytes()); // tranche_in
    data.extend_from_slice(&990_000u64.to_le_bytes()); // min_out
    data.extend_from_slice(&3_600u64.to_le_bytes()); // interval
    data.extend_from_slice(&1_700_600_000i64.to_le_bytes()); // expiry
    data.extend_from_slice(&10u16.to_le_bytes()); // keeper_fee_bps
    match OrderInstruction::unpack(&data).unwrap() {
        OrderInstruction::Place {
            nonce,
            bump,
            a_to_b,
            amount_in_total,
            tranche_in,
            min_out_per_tranche,
            interval_secs,
            expiry_ts,
            keeper_fee_bps,
        } => {
            assert_eq!(nonce, 7);
            assert_eq!(bump, 254);
            assert!(a_to_b);
            assert_eq!(amount_in_total, 1_000_000);
            assert_eq!(tranche_in, 250_000);
            assert_eq!(min_out_per_tranche, 990_000);
            assert_eq!(interval_secs, 3_600);
            assert_eq!(expiry_ts, 1_700_600_000);
            assert_eq!(keeper_fee_bps, 10);
        }
        other => panic!("expected Place, got {other:?}"),
    }
}

#[test]
fn tags_map_to_variants() {
    assert_eq!(OrderInstruction::unpack(&[1]).unwrap(), OrderInstruction::Execute);
    assert_eq!(OrderInstruction::unpack(&[2]).unwrap(), OrderInstruction::Cancel);
    assert_eq!(
        OrderInstruction::unpack(&[3]).unwrap(),
        OrderInstruction::CrankExpired
    );
    assert_eq!(
        OrderInstruction::unpack(&[4]).unwrap(),
        OrderInstruction::CloseFilled
    );
}

#[test]
fn empty_and_unknown_tag_rejected() {
    assert!(OrderInstruction::unpack(&[]).is_err());
    assert!(OrderInstruction::unpack(&[9]).is_err());
}

#[test]
fn truncated_place_rejected() {
    assert!(OrderInstruction::unpack(&[0, 1, 2, 3]).is_err());
}
