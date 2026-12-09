use super::*;

fn sample() -> Order {
    Order {
        is_initialized: true,
        bump: 253,
        status: STATUS_OPEN,
        owner: Pubkey::new_unique(),
        pool: Pubkey::new_unique(),
        input_escrow: Pubkey::new_unique(),
        output_escrow: Pubkey::new_unique(),
        dst_ata: Pubkey::new_unique(),
        nonce: 7,
        a_to_b: true,
        amount_in_total: 1_000_000,
        remaining_in: 1_000_000,
        tranche_in: 250_000,
        min_out_per_tranche: 990_000,
        interval_secs: 3_600,
        last_exec_ts: 1_700_000_000,
        expiry_ts: 1_700_600_000,
        keeper_fee_bps: 10,
    }
}

// The account layout is frozen: orders already on chain must keep parsing
// after a program upgrade. Pin the length and every field offset.
#[test]
fn order_layout_is_unchanged() {
    assert_eq!(ORDER_LEN, 230);
    let o = sample();
    let mut buf = [0u8; ORDER_LEN];
    o.pack(&mut buf);
    assert_eq!(buf[0], 1); // is_initialized
    assert_eq!(buf[1], o.bump);
    assert_eq!(buf[2], o.status);
    assert_eq!(&buf[3..35], o.owner.as_ref());
    assert_eq!(&buf[35..67], o.pool.as_ref());
    assert_eq!(&buf[67..99], o.input_escrow.as_ref());
    assert_eq!(&buf[99..131], o.output_escrow.as_ref());
    assert_eq!(&buf[131..163], o.dst_ata.as_ref());
    assert_eq!(&buf[163..171], &o.nonce.to_le_bytes());
    assert_eq!(buf[171], 1); // a_to_b
    assert_eq!(&buf[172..180], &o.amount_in_total.to_le_bytes());
    assert_eq!(&buf[180..188], &o.remaining_in.to_le_bytes());
    assert_eq!(&buf[188..196], &o.tranche_in.to_le_bytes());
    assert_eq!(&buf[196..204], &o.min_out_per_tranche.to_le_bytes());
    assert_eq!(&buf[204..212], &o.interval_secs.to_le_bytes());
    assert_eq!(&buf[212..220], &o.last_exec_ts.to_le_bytes());
    assert_eq!(&buf[220..228], &o.expiry_ts.to_le_bytes());
    assert_eq!(&buf[228..230], &o.keeper_fee_bps.to_le_bytes());
}

#[test]
fn pack_roundtrip() {
    let o = sample();
    let mut buf = [0u8; ORDER_LEN];
    o.pack(&mut buf);
    assert_eq!(Order::unpack(&buf).unwrap(), o);
}

// Fee-from-input split: keeper fee rounds DOWN (owner's favor) and the fee +
// swapped remainder always reconstruct the tranche exactly, for every fee
// within the cap. The owner nets the full swap output of `swap_in`.
#[test]
fn split_conserves_tranche_and_rounds_down() {
    for &tranche in &[1u64, 100, 100_000, 1_000_000_000, u64::MAX] {
        for &bps in &[0u16, 1, 10, 25, MAX_KEEPER_FEE_BPS] {
            let (fee, swap_in) = split_output(tranche, bps).unwrap();
            assert_eq!(fee.checked_add(swap_in), Some(tranche), "fee + swap_in must equal the tranche");
            // Rounded-down fee never exceeds the exact proportional fee.
            assert!((fee as u128) <= (tranche as u128) * bps as u128 / BPS_DENOM + 1);
        }
    }
}

#[test]
fn split_zero_fee_swaps_whole_tranche() {
    assert_eq!(split_output(1_000_000, 0).unwrap(), (0, 1_000_000));
}

#[test]
fn debit_effects_first_and_fills_at_zero() {
    let mut o = sample();
    o.remaining_in = 250_000;
    o.debit(100_000).unwrap();
    assert_eq!(o.remaining_in, 150_000);
    assert_eq!(o.status, STATUS_OPEN);
    o.debit(150_000).unwrap();
    assert_eq!(o.remaining_in, 0);
    assert_eq!(o.status, STATUS_FILLED, "drains to Filled");
}

#[test]
fn debit_rejects_over_remaining() {
    let mut o = sample();
    o.remaining_in = 100;
    assert_eq!(o.debit(101), Err(OrderError::Overflow));
}

#[test]
fn dca_ready_respects_interval() {
    let mut o = sample();
    o.last_exec_ts = 1_000;
    o.interval_secs = 60;
    assert!(!o.dca_ready(1_059), "before interval");
    assert!(o.dca_ready(1_060), "at interval");
}

#[test]
fn limit_order_always_ready() {
    let mut o = sample();
    o.interval_secs = 0;
    o.last_exec_ts = 5_000;
    assert!(o.dca_ready(5_000));
}

#[test]
fn next_tranche_drains_remainder() {
    let mut o = sample();
    o.tranche_in = 250_000;
    o.remaining_in = 100_000; // last partial tranche
    assert_eq!(o.next_tranche_in(), 100_000);
}

#[test]
fn effective_min_out_scales_partial_tranche() {
    let mut o = sample();
    o.tranche_in = 250_000;
    o.min_out_per_tranche = 1_000;
    // Full tranche → unchanged.
    assert_eq!(o.effective_min_out(250_000).unwrap(), 1_000);
    // Half tranche → half the floor.
    assert_eq!(o.effective_min_out(125_000).unwrap(), 500);
    // Rounds UP (owner's favor): 1000 * 1 / 250000 = 0.004 → 1.
    assert_eq!(o.effective_min_out(1).unwrap(), 1);
}

#[test]
fn expiry_boundary() {
    let o = sample();
    assert!(!o.is_expired(o.expiry_ts - 1));
    assert!(o.is_expired(o.expiry_ts));
}

// ── Full-range properties (the properties the Lean model proves, checked on the Rust) ──────────────────────────────────────
//
// Over the whole u64 range and every keeper fee the program accepts (0 to `MAX_KEEPER_FEE_BPS`).
// `PROPTEST_CASES` overrides the case count (CI runs the default; a local smoke run sets a small one).

mod full_range {
    use super::*;
    use proptest::prelude::*;

    fn cases() -> u32 {
        std::env::var("PROPTEST_CASES")
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(20_000)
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

    fn order(total: u64, tranche: u64, min_out: u64, bps: u16) -> Order {
        Order {
            amount_in_total: total,
            remaining_in: total,
            tranche_in: tranche,
            min_out_per_tranche: min_out,
            keeper_fee_bps: bps,
            ..sample()
        }
    }

    proptest! {
        #![proptest_config(ProptestConfig { cases: cases(), ..ProptestConfig::default() })]

        /// The keeper fee is `floor(tranche * bps / 10_000)`, never above the cap's share of the tranche,
        /// and the fee plus the swapped input is exactly the tranche.
        #[test]
        fn keeper_fee_split_conserves_and_stays_under_the_cap(
            tranche in wide(),
            bps in 0u16..=MAX_KEEPER_FEE_BPS,
        ) {
            let (fee, swap_in) = split_output(tranche, bps).unwrap();
            prop_assert_eq!(fee as u128, tranche as u128 * bps as u128 / BPS_DENOM);
            prop_assert_eq!(fee.checked_add(swap_in), Some(tranche));
            prop_assert!(fee as u128 * 10_000 <= tranche as u128 * MAX_KEEPER_FEE_BPS as u128);
            prop_assert!(swap_in >= tranche - tranche / 200, "the user keeps at least 99.5% of a tranche");
            if bps == 0 {
                prop_assert_eq!((fee, swap_in), (0, tranche));
            }
        }

        /// Running an order tranche by tranche spends exactly `amount_in_total`, `remaining_in` strictly
        /// decreases, every tranche but the last is full, the last is the remainder, and the order is FILLED
        /// exactly when `remaining_in` reaches 0.
        #[test]
        fn tranches_sum_to_the_total_and_fill_exactly_at_zero(
            total in wide(),
            parts in 1u64..=64,
            extra in 0u64..=7,
            bps in 0u16..=MAX_KEEPER_FEE_BPS,
        ) {
            // A tranche size giving at most about `2 * parts` executions, never above the total.
            let tranche = (total / parts).saturating_add(extra).clamp(1, total);
            let mut o = order(total, tranche, 1, bps);
            let (mut spent, mut runs, mut prev_remaining) = (0u128, 0u64, o.remaining_in);
            while o.remaining_in > 0 {
                prop_assert_eq!(o.status, STATUS_OPEN);
                let t = o.next_tranche_in();
                prop_assert!(t >= 1 && t <= o.tranche_in && t <= o.remaining_in);
                if o.remaining_in >= o.tranche_in {
                    prop_assert_eq!(t, o.tranche_in, "a full tranche while enough remains");
                } else {
                    prop_assert_eq!(t, o.remaining_in, "the last tranche is the remainder");
                }
                let (fee, swap_in) = split_output(t, bps).unwrap();
                prop_assert_eq!(fee as u128 + swap_in as u128, t as u128);
                o.debit(t).unwrap();
                prop_assert!(o.remaining_in < prev_remaining, "remaining strictly decreases");
                prop_assert_eq!(prev_remaining - o.remaining_in, t);
                prop_assert_eq!(o.status == STATUS_FILLED, o.remaining_in == 0);
                prev_remaining = o.remaining_in;
                spent += t as u128;
                runs += 1;
                prop_assert!(runs <= 200, "unbounded executions");
            }
            prop_assert_eq!(spent, total as u128);
            prop_assert_eq!(runs as u128, (total as u128).div_ceil(tranche as u128));
            prop_assert_eq!(o.status, STATUS_FILLED);
            prop_assert_eq!(o.debit(1), Err(OrderError::Overflow), "nothing is left to take");
        }

        /// The scaled floor survives. A full tranche keeps the whole floor; a partial one gets the
        /// proportional floor rounded UP, so it is positive for a positive floor, never above the full floor,
        /// and `eff * tranche_in >= floor * tranche` (the user's price is never below the floor), with the
        /// rounding at most one unit.
        #[test]
        fn scaled_min_out_is_positive_rounded_up_and_never_above_the_full_floor(
            tranche_in in wide(),
            min_out in wide(),
            used in wide(),
            bps in 0u16..=MAX_KEEPER_FEE_BPS,
        ) {
            let o = order(u64::MAX, tranche_in, min_out, bps);
            let tranche = used.min(tranche_in);
            let eff = o.effective_min_out(tranche).expect("the scaled floor never overflows u64");
            prop_assert!(eff >= 1, "a positive floor stays positive");
            prop_assert!(eff <= min_out);
            let lhs = eff as u128 * tranche_in as u128;
            let rhs = min_out as u128 * tranche as u128;
            prop_assert!(lhs >= rhs, "price below the floor: {} * {} < {} * {}", eff, tranche_in, min_out, tranche);
            // ceil: one unit less would fall below the floor, unless the floor is already at its minimum of 1.
            if tranche < tranche_in {
                prop_assert!(eff == 1 || (eff as u128 - 1) * (tranche_in as u128) < rhs, "not the smallest eff");
            } else {
                prop_assert_eq!(eff, min_out);
            }
        }

        /// Last tranche: for the final partial tranche the floor is the ceiling of the proportional floor.
        #[test]
        fn last_tranche_floor_is_the_ceiling_of_the_proportional_floor(
            total in wide(),
            parts in 1u64..=64,
            min_out in wide(),
        ) {
            let tranche = (total / parts).clamp(1, total);
            let o = order(total, tranche, min_out, 10);
            let last = total % tranche;
            if last != 0 {
                let want = (min_out as u128 * last as u128).div_ceil(tranche as u128);
                prop_assert_eq!(o.effective_min_out(last).unwrap() as u128, want);
            }
        }
    }

    /// The keeper fee cap: 50 bps is the most the program accepts, and it rounds toward the user.
    #[test]
    fn keeper_fee_cap_and_rounding_edges() {
        assert_eq!(MAX_KEEPER_FEE_BPS, 50);
        assert_eq!(split_output(u64::MAX, MAX_KEEPER_FEE_BPS).unwrap().0 as u128, u64::MAX as u128 * 50 / 10_000);
        for t in 1..200u64 {
            let (fee, swap_in) = split_output(t, MAX_KEEPER_FEE_BPS).unwrap();
            assert_eq!((fee, swap_in), (t / 200, t - t / 200));
        }
    }
}
