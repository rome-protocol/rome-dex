use super::*;

fn sample_pool() -> Pool {
    Pool {
        is_initialized: true,
        bump: 252,
        mint_0: Pubkey::new_unique(),
        mint_1: Pubkey::new_unique(),
        vault_0: Pubkey::new_unique(),
        vault_1: Pubkey::new_unique(),
        fee_pips: 3000,
        tick_spacing: 64,
        current_tick: -7,
        sqrt_price: 18446744073709551616,
        liquidity: 123456789012345678901234567890,
        fee_growth_global_0: u128::MAX - 5,
        fee_growth_global_1: 42,
        position_liquidity: 987654321098765432109876543210,
        tick_array_bitmap: std::array::from_fn(|i| (i as u8).wrapping_mul(37)),
    }
}

fn sample_position() -> Position {
    Position {
        is_initialized: true,
        bump: 254,
        pool: Pubkey::new_unique(),
        owner: Pubkey::new_unique(),
        tick_lower: -1280,
        tick_upper: 1280,
        liquidity: 5_000_000_000,
        fee_growth_inside_0_last: 1 << 70,
        fee_growth_inside_1_last: u128::MAX - 1,
        tokens_owed_0: 17,
        tokens_owed_1: 0,
    }
}

#[test]
fn pool_pack_roundtrip() {
    let p = sample_pool();
    let mut buf = [0u8; POOL_LEN];
    p.pack(&mut buf);
    assert_eq!(Pool::unpack(&buf).unwrap(), p);
}

#[test]
fn pool_is_378_bytes_and_the_older_layouts_are_refused() {
    assert_eq!(BITMAP_LEN, 158);
    assert_eq!(POOL_LEN, 378);
    assert!(Pool::unpack(&[0u8; 204]).is_err());
    assert!(Pool::unpack(&[0u8; 220]).is_err());
}

#[test]
fn pool_position_liquidity_is_appended_after_the_fee_growths() {
    let p = sample_pool();
    let mut buf = [0u8; POOL_LEN];
    p.pack(&mut buf);
    assert_eq!(buf[172..188], p.fee_growth_global_0.to_le_bytes());
    assert_eq!(buf[188..204], p.fee_growth_global_1.to_le_bytes());
    assert_eq!(buf[204..220], p.position_liquidity.to_le_bytes());
}

#[test]
fn pool_rejects_bad_init_flag() {
    let p = sample_pool();
    let mut buf = [0u8; POOL_LEN];
    p.pack(&mut buf);
    buf[0] = 2;
    assert!(Pool::unpack(&buf).is_err());
}

#[test]
fn position_pack_roundtrip() {
    let p = sample_position();
    let mut buf = [0u8; POSITION_LEN];
    p.pack(&mut buf);
    assert_eq!(Position::unpack(&buf).unwrap(), p);
}

#[test]
fn tick_pack_roundtrip_negative_net() {
    let t = Tick {
        liquidity_gross: 999,
        liquidity_net: -12345678901234567890i128,
        fee_growth_outside_0: u128::MAX,
        fee_growth_outside_1: 1,
    };
    let mut buf = [0u8; TICK_LEN];
    t.pack(&mut buf);
    assert_eq!(Tick::unpack(&buf), t);
}

// ── tick array geometry ─────────────────────────────────────────────────

#[test]
fn start_index_floor_aligns_negatives() {
    // span = 88 * 64 = 5632
    assert_eq!(tick_array_start_index(0, 64), 0);
    assert_eq!(tick_array_start_index(5631, 64), 0);
    assert_eq!(tick_array_start_index(5632, 64), 5632);
    assert_eq!(tick_array_start_index(-1, 64), -5632);
    assert_eq!(tick_array_start_index(-5632, 64), -5632);
    assert_eq!(tick_array_start_index(-5633, 64), -11264);
}

#[test]
fn check_tick_alignment_and_bounds() {
    assert!(check_tick(128, 64).is_ok());
    assert!(check_tick(-128, 64).is_ok());
    assert_eq!(check_tick(65, 64), Err(ClmmError::InvalidTickRange));
    assert_eq!(check_tick(-65, 64), Err(ClmmError::InvalidTickRange));
    assert_eq!(check_tick(MAX_TICK + 1, 1), Err(ClmmError::TickOutOfBounds));
    assert_eq!(check_tick(MIN_TICK - 1, 1), Err(ClmmError::TickOutOfBounds));
}

#[test]
fn tick_offset_within_window() {
    // window [5632, 5632 + 88*64)
    assert_eq!(tick_offset(5632, 64, 5632).unwrap(), TICK_ARRAY_HEADER_LEN);
    assert_eq!(
        tick_offset(5632, 64, 5632 + 64).unwrap(),
        TICK_ARRAY_HEADER_LEN + TICK_LEN
    );
    assert_eq!(
        tick_offset(5632, 64, 5632 + 87 * 64).unwrap(),
        TICK_ARRAY_HEADER_LEN + 87 * TICK_LEN
    );
    // misaligned
    assert!(tick_offset(5632, 64, 5633).is_err());
    // outside window (one past the last slot)
    assert!(tick_offset(5632, 64, 5632 + 88 * 64).is_err());
    // below window
    assert!(tick_offset(5632, 64, 5632 - 64).is_err());
}

#[test]
fn get_set_tick_in_account_data() {
    let mut data = vec![0u8; TICK_ARRAY_LEN];
    let start = -5632;
    let t = Tick {
        liquidity_gross: 7,
        liquidity_net: -7,
        fee_growth_outside_0: 3,
        fee_growth_outside_1: 4,
    };
    set_tick(&mut data, start, 64, -64, &t).unwrap();
    assert_eq!(get_tick(&data, start, 64, -64).unwrap(), t);
    // untouched slots stay default
    assert_eq!(get_tick(&data, start, 64, -128).unwrap(), Tick::default());
}

#[test]
fn tick_array_header_roundtrip() {
    let mut data = vec![0u8; TICK_ARRAY_LEN];
    let pool = Pubkey::new_unique();
    pack_tick_array_header(&mut data, 251, &pool, -11264);
    let (bump, got_pool, start) = unpack_tick_array_header(&data).unwrap();
    assert_eq!((bump, got_pool, start), (251, pool, -11264));
}

#[test]
fn tick_array_header_uninitialized_rejected() {
    let data = vec![0u8; TICK_ARRAY_LEN];
    assert!(unpack_tick_array_header(&data).is_err());
}

// ── tick update / cross semantics (UV3) ────────────────────────────────

#[test]
fn update_seeds_outside_growth_iff_at_or_below_current() {
    // tick <= current_tick → outside seeded with global on first init.
    let mut t = Tick::default();
    let flipped = t.update(100, false, -64, 0, 111, 222).unwrap();
    assert!(flipped, "0 → nonzero flips");
    assert_eq!(t.fee_growth_outside_0, 111);
    assert_eq!(t.fee_growth_outside_1, 222);

    // tick > current_tick → outside stays 0.
    let mut t = Tick::default();
    t.update(100, true, 64, 0, 111, 222).unwrap();
    assert_eq!(t.fee_growth_outside_0, 0);
    assert_eq!(t.fee_growth_outside_1, 0);
}

#[test]
fn update_does_not_reseed_when_already_initialized() {
    let mut t = Tick::default();
    t.update(100, false, -64, 0, 111, 222).unwrap();
    // second position on the same tick: outside must NOT re-seed.
    let flipped = t.update(50, false, -64, 0, 999, 999).unwrap();
    assert!(!flipped, "nonzero → nonzero does not flip");
    assert_eq!(t.fee_growth_outside_0, 111);
    assert_eq!(t.liquidity_gross, 150);
}

#[test]
fn update_net_sign_lower_adds_upper_subtracts() {
    let mut t = Tick::default();
    t.update(100, false, 0, 0, 0, 0).unwrap(); // lower bound
    assert_eq!(t.liquidity_net, 100);
    let mut t = Tick::default();
    t.update(100, true, 0, 0, 0, 0).unwrap(); // upper bound
    assert_eq!(t.liquidity_net, -100);
}

#[test]
fn update_flip_to_empty_on_full_removal() {
    let mut t = Tick::default();
    t.update(100, false, 0, 0, 0, 0).unwrap();
    let flipped = t.update(-100, false, 0, 0, 0, 0).unwrap();
    assert!(flipped, "nonzero → 0 flips");
    assert!(!t.is_initialized());
    assert_eq!(t.liquidity_net, 0);
}

#[test]
fn flip_to_empty_does_not_clear_outside_growth_in_update() {
    // Tick::update must NOT clear a flipped-empty tick's outside growth —
    // the removing position still needs to snapshot its fees from these
    // values. Clearing is done by the caller AFTER the snapshot (see
    // engine::modify_position, UV3 clear-after). Clearing here would
    // over-credit the removal (a critical bug).
    let mut t = Tick::default();
    t.update(100, false, -64, 0, 111, 222).unwrap(); // seeded (111, 222)
    let flipped = t.update(-100, false, -64, 0, 500, 600).unwrap(); // flips to empty
    assert!(flipped, "nonzero → 0 flips");
    assert!(!t.is_initialized());
    assert_eq!(t.fee_growth_outside_0, 111, "outside RETAINED until caller clears");
    assert_eq!(t.fee_growth_outside_1, 222);
    // The explicit clear zeroes it (what modify_position calls post-snapshot).
    t.clear();
    assert_eq!(t.fee_growth_outside_0, 0);
    assert_eq!(t.fee_growth_outside_1, 0);
}

#[test]
fn update_rejects_removing_more_than_gross() {
    let mut t = Tick::default();
    t.update(100, false, 0, 0, 0, 0).unwrap();
    assert!(t.update(-101, false, 0, 0, 0, 0).is_err());
}

#[test]
fn cross_flips_outside_and_returns_net() {
    let mut t = Tick::default();
    t.update(100, false, -64, 0, 40, 60).unwrap(); // seeded outside = (40, 60)
    let net = t.cross(100, 200);
    assert_eq!(net, 100);
    assert_eq!(t.fee_growth_outside_0, 60, "global - outside");
    assert_eq!(t.fee_growth_outside_1, 140);
    // crossing back restores the original values.
    t.cross(100, 200);
    assert_eq!(t.fee_growth_outside_0, 40);
    assert_eq!(t.fee_growth_outside_1, 60);
}

// ── position fee accrual ────────────────────────────────────────────────

#[test]
fn position_update_fees_accrues_and_checkpoints() {
    let mut p = sample_position();
    p.liquidity = 50;
    p.fee_growth_inside_0_last = 0;
    p.fee_growth_inside_1_last = 0;
    p.tokens_owed_0 = 0;
    p.tokens_owed_1 = 0;
    // Δinside_0 = 2.0/liq → owed_0 = 100; Δinside_1 = 0.5/liq → owed_1 = 25.
    p.update_fees(2 << 64, 1 << 63).unwrap();
    assert_eq!(p.tokens_owed_0, 100);
    assert_eq!(p.tokens_owed_1, 25);
    assert_eq!(p.fee_growth_inside_0_last, 2 << 64);
    assert_eq!(p.fee_growth_inside_1_last, 1 << 63);
    // idempotent at the same growth: no double-accrual.
    p.update_fees(2 << 64, 1 << 63).unwrap();
    assert_eq!(p.tokens_owed_0, 100);
    assert_eq!(p.tokens_owed_1, 25);
}

#[test]
fn position_update_fees_errors_on_owed_overflow() {
    let mut p = sample_position();
    p.liquidity = u64::MAX as u128;
    p.tokens_owed_0 = u64::MAX;
    p.fee_growth_inside_0_last = 0;
    p.fee_growth_inside_1_last = 0;
    assert!(p.update_fees(1 << 64, 0).is_err());
}

#[test]
fn fee_growth_inside_from_ticks_matches_fee_math() {
    // In-range, growth accrued outside both bounds is excluded.
    let lower = Tick { fee_growth_outside_0: 300, ..Tick::default() };
    let upper = Tick { fee_growth_outside_0: 200, ..Tick::default() };
    let (in0, in1) =
        fee_growth_inside_from_ticks(&lower, &upper, -100, 100, 0, 1000, 0);
    assert_eq!(in0, 500);
    assert_eq!(in1, 0);
}

#[test]
fn pool_bitmap_is_appended_after_position_liquidity() {
    let p = sample_pool();
    let mut buf = [0u8; POOL_LEN];
    p.pack(&mut buf);
    assert_eq!(buf[204..220], p.position_liquidity.to_le_bytes());
    assert_eq!(buf[220..], p.tick_array_bitmap);
}

#[test]
fn bitmap_covers_every_array_start_of_the_smallest_spacing() {
    // 8 * 88 = 704 ticks per array: starts -444224 ..= 443520.
    assert_eq!(tick_array_count(8), 1262);
    assert!(tick_array_count(8) <= BITMAP_LEN * 8);
    assert!(tick_array_count(64) < tick_array_count(8));
    let pool = Pool { tick_spacing: 8, ..Pool::default() };
    assert_eq!(pool.array_bit(-444224), Some(0));
    assert_eq!(pool.array_bit(443520), Some(1261));
    assert_eq!(pool.array_bit(-444224 - 704), None);
    assert_eq!(pool.array_bit(443520 + 704), None);
    assert_eq!(pool.array_bit(-444224 + 8), None, "not an array start");
}

#[test]
fn bitmap_set_and_clear_one_array() {
    let mut pool = Pool { tick_spacing: 64, ..Pool::default() };
    let start = 3 * 5632;
    assert!(!pool.array_initialized(start));
    pool.set_array_initialized(start, true).unwrap();
    assert!(pool.array_initialized(start));
    assert!(!pool.array_initialized(start + 5632) && !pool.array_initialized(start - 5632));
    assert_eq!(pool.tick_array_bitmap.iter().map(|b| b.count_ones()).sum::<u32>(), 1);
    pool.set_array_initialized(start, false).unwrap();
    assert_eq!(pool.tick_array_bitmap, [0; BITMAP_LEN]);
}

#[test]
fn bitmap_refuses_an_array_outside_the_band_and_a_spacing_it_cannot_cover() {
    let mut pool = Pool { tick_spacing: 64, ..Pool::default() };
    assert_eq!(pool.set_array_initialized(100 * 5632, true), Err(ClmmError::TickOutOfBounds));
    assert!(!pool.array_initialized(100 * 5632));
    let mut tight = Pool { tick_spacing: 1, ..Pool::default() };
    assert_eq!(tight.set_array_initialized(0, true), Err(ClmmError::TickOutOfBounds));
    let mut unset = Pool::default();
    assert_eq!(unset.set_array_initialized(0, true), Err(ClmmError::TickOutOfBounds));
    assert_eq!(unset.next_initialized_array(0, true), None);
}

#[test]
fn next_initialized_array_walks_both_ways_across_byte_edges() {
    let mut pool = Pool { tick_spacing: 8, ..Pool::default() };
    let span = 704;
    let first = -444224;
    let at = |bit: i32| first + bit * span;
    for bit in [0, 7, 8, 9, 63, 64, 700, 1253, 1261] {
        pool.set_array_initialized(at(bit), true).unwrap();
    }
    // Going up, strictly above `start`.
    assert_eq!(pool.next_initialized_array(at(0), false), Some(at(7)));
    assert_eq!(pool.next_initialized_array(at(7), false), Some(at(8)));
    assert_eq!(pool.next_initialized_array(at(9), false), Some(at(63)));
    assert_eq!(pool.next_initialized_array(at(64), false), Some(at(700)));
    assert_eq!(pool.next_initialized_array(at(1253), false), Some(at(1261)));
    assert_eq!(pool.next_initialized_array(at(1261), false), None);
    // Going down, strictly below `start`.
    assert_eq!(pool.next_initialized_array(at(1261), true), Some(at(1253)));
    assert_eq!(pool.next_initialized_array(at(700), true), Some(at(64)));
    assert_eq!(pool.next_initialized_array(at(9), true), Some(at(8)));
    assert_eq!(pool.next_initialized_array(at(8), true), Some(at(7)));
    assert_eq!(pool.next_initialized_array(at(0), true), None);
    // A start that is not an array start, or lies outside the band.
    assert_eq!(pool.next_initialized_array(at(7) + 8, true), Some(at(0)), "below the array holding it");
    assert_eq!(pool.next_initialized_array(at(7) + 8, false), Some(at(8)), "above the array holding it");
    assert_eq!(pool.next_initialized_array(at(-5), false), Some(at(0)));
    assert_eq!(pool.next_initialized_array(at(2000), true), Some(at(1261)));
    assert_eq!(pool.next_initialized_array(at(-5), true), None);
    assert_eq!(pool.next_initialized_array(at(2000), false), None);
}

#[test]
fn array_has_initialized_tick_sees_any_slot() {
    let mut data = vec![0u8; TICK_ARRAY_LEN];
    pack_tick_array_header(&mut data, 255, &Pubkey::new_unique(), 0);
    assert!(!array_has_initialized_tick(&data));
    for slot_tick in [0, 64 * 87] {
        let t = Tick { liquidity_gross: 1, ..Tick::default() };
        set_tick(&mut data, 0, 64, slot_tick, &t).unwrap();
        assert!(array_has_initialized_tick(&data));
        set_tick(&mut data, 0, 64, slot_tick, &Tick::default()).unwrap();
        assert!(!array_has_initialized_tick(&data));
    }
    // A tick with only a stale fee growth is not initialized.
    let stale = Tick { fee_growth_outside_0: 9, ..Tick::default() };
    set_tick(&mut data, 0, 64, 64, &stale).unwrap();
    assert!(!array_has_initialized_tick(&data));
}

use proptest::prelude::*;

proptest! {
    #![proptest_config(ProptestConfig::with_cases(512))]
    /// `next_initialized_array` and `array_initialized` agree with a plain scan of the set bits.
    #[test]
    fn prop_bitmap_lookups_match_a_scan(
        spacing in prop_oneof![Just(8u16), Just(64u16), Just(128u16)],
        bits in proptest::collection::vec(0usize..1262, 0..40),
        probe in -3i64..1300,
        zfo in proptest::bool::ANY,
    ) {
        let mut pool = Pool { tick_spacing: spacing, ..Pool::default() };
        let n = tick_array_count(spacing);
        let span = 88 * spacing as i64;
        let first = (MIN_TICK as i64).div_euclid(span) * span;
        let set: Vec<usize> = bits.into_iter().filter(|b| *b < n).collect();
        for b in &set {
            pool.set_array_initialized((first + *b as i64 * span) as i32, true).unwrap();
        }
        for b in 0..n {
            prop_assert_eq!(pool.array_initialized((first + b as i64 * span) as i32), set.contains(&b));
        }
        let want = if zfo {
            set.iter().filter(|b| (**b as i64) < probe).max()
        } else {
            set.iter().filter(|b| (**b as i64) > probe).min()
        };
        let got = pool.next_initialized_array((first + probe * span) as i32, zfo);
        prop_assert_eq!(got, want.map(|b| (first + *b as i64 * span) as i32));
    }
}
