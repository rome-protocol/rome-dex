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

// ── the byte layer, over every placement ────────────────────────────────
//
// The two tests below take a while in a debug build, so they are `#[ignore]`d and run in release by an explicit CI step. The slot test covers
// every placement (every slot of every array of the band at each tier). The bitmap test covers the listed bitmap families, not all bitmaps.
// The Lean model of the state machine takes as given what they check: that a tick slot reads back what was written and nothing else moves,
// and that the bitmap lookups are the nearest set bit of a plain scan.

const TIER_SPACINGS: [u16; 3] = [8, 64, 128];

/// The starts of every tick array of the band at `spacing`.
fn array_starts(spacing: u16) -> Vec<i32> {
    let span = TICK_ARRAY_SIZE as i64 * spacing as i64;
    let first = (MIN_TICK as i64).div_euclid(span) * span;
    (0..tick_array_count(spacing)).map(|i| (first + i as i64 * span) as i32).collect()
}

/// A tick whose every byte is non-zero, with a negative net.
fn full_tick() -> Tick {
    Tick {
        liquidity_gross: u128::from_le_bytes(std::array::from_fn(|i| 0x10 + i as u8)),
        liquidity_net: i128::from_le_bytes(std::array::from_fn(|i| 0xA0 + i as u8)),
        fee_growth_outside_0: u128::from_le_bytes(std::array::from_fn(|i| 0x30 + i as u8)),
        fee_growth_outside_1: u128::from_le_bytes(std::array::from_fn(|i| 0x50 + i as u8)),
    }
}

/// A tick with no liquidity and everything else non-zero: not initialized, but not all zero.
fn dead_tick() -> Tick {
    Tick { liquidity_gross: 0, ..full_tick() }
}

/// The tick every slot holds before the one under test is written: distinct per slot, initialized.
fn background(slot: usize) -> Tick {
    Tick {
        liquidity_gross: slot as u128 + 1,
        liquidity_net: -(slot as i128) - 1,
        fee_growth_outside_0: ((slot as u128) << 70) | 0x0101,
        fee_growth_outside_1: u128::MAX - slot as u128,
    }
}

/// For each tier, each array of the band and each of its 88 slots: a tick written through `set_tick` reads back through `get_tick`; no other byte of the
/// account changes (the header and the other 87 slots included); `slot_initialized` is whether the written liquidity is non-zero; and `tick_offset` accepts
/// exactly the aligned ticks of the array, refusing every misaligned tick near it and every aligned tick of the band outside it.
#[test]
#[ignore = "exhaustive (132,000 placements): run by the explicit CI step, not by the default test run"]
fn exhaustive_byte_layer_slots() {
    let started = std::time::Instant::now();
    let pool = Pubkey::new_unique();
    let (mut placements, mut offsets) = (0u64, 0u64);
    for spacing in TIER_SPACINGS {
        let sp = spacing as i32;
        let span = TICK_ARRAY_SIZE as i32 * sp;
        let starts = array_starts(spacing);
        assert_eq!(starts.len(), tick_array_count(spacing));
        let aligned_band: Vec<i32> =
            ((MIN_TICK.div_euclid(sp) - 1)..=(MAX_TICK.div_euclid(sp) + 1)).map(|k| k * sp).collect();
        for &start in &starts {
            let mut base = vec![0u8; TICK_ARRAY_LEN];
            pack_tick_array_header(&mut base, 7, &pool, start);
            for j in 0..TICK_ARRAY_SIZE {
                set_tick(&mut base, start, spacing, start + j as i32 * sp, &background(j)).unwrap();
            }
            for slot in 0..TICK_ARRAY_SIZE {
                let tick = start + slot as i32 * sp;
                let off = TICK_ARRAY_HEADER_LEN + slot * TICK_LEN;
                for written in [full_tick(), dead_tick(), Tick::default()] {
                    let mut data = base.clone();
                    set_tick(&mut data, start, spacing, tick, &written).unwrap();
                    assert_eq!(get_tick(&data, start, spacing, tick), Ok(written), "spacing {spacing} start {start} slot {slot}");
                    assert_eq!(data[..off], base[..off], "bytes before slot {slot} of {start} at spacing {spacing}");
                    assert_eq!(data[off + TICK_LEN..], base[off + TICK_LEN..], "bytes after slot {slot} of {start} at spacing {spacing}");
                    assert_eq!(slot_initialized(&data, slot), written.liquidity_gross != 0);
                    assert_eq!(unpack_tick_array_header(&data).unwrap(), (7, pool, start));
                    placements += 1;
                }
                assert_eq!(tick_offset(start, spacing, tick), Ok(off));
            }
            // Every aligned tick of the band: inside the array it has its slot's offset, outside it is out of bounds.
            for &t in &aligned_band {
                let want = if (start..start + span).contains(&t) {
                    Ok(TICK_ARRAY_HEADER_LEN + ((t - start) / sp) as usize * TICK_LEN)
                } else {
                    Err(ClmmError::TickOutOfBounds)
                };
                assert_eq!(tick_offset(start, spacing, t), want, "spacing {spacing} start {start} tick {t}");
                offsets += 1;
            }
            // Every misaligned tick from one slot before the array to one after it.
            for t in (start - sp)..=(start + span + sp) {
                if (t - start) % sp != 0 {
                    assert_eq!(tick_offset(start, spacing, t), Err(ClmmError::InvalidTickRange), "spacing {spacing} start {start} tick {t}");
                    offsets += 1;
                }
            }
        }
    }
    assert_eq!(placements, 3 * 132_000);
    println!(
        "exhaustive_byte_layer_slots: {placements} slot writes over 1,500 arrays, {offsets} offsets checked, {:.1?}",
        started.elapsed()
    );
}

/// The set bits of `pool`'s bitmap below the band's bit count, ascending: the plain reading the lookups are held to.
fn set_bits(pool: &Pool) -> Vec<usize> {
    let n = tick_array_count(pool.tick_spacing);
    (0..n).filter(|b| (pool.tick_array_bitmap[b / 8] >> (b % 8)) & 1 == 1).collect()
}

/// Checks `array_initialized` for every bit and `next_initialized_array` for each of `probes` (any `start`, in both directions) against a scan of the set
/// bits. A probe's array is the one that holds it, or the one just below the band or just above it. Returns the number of lookups made.
fn check_against_a_scan(pool: &Pool, probes: &[i64]) -> u64 {
    let spacing = pool.tick_spacing;
    let span = TICK_ARRAY_SIZE as i64 * spacing as i64;
    let first = (MIN_TICK as i64).div_euclid(span) * span;
    let n = tick_array_count(spacing);
    let set = set_bits(pool);
    let mut is_set = vec![false; n];
    for b in &set {
        is_set[*b] = true;
    }
    for b in 0..n {
        assert_eq!(pool.array_initialized((first + b as i64 * span) as i32), is_set[b], "spacing {spacing} bit {b}");
    }
    let mut lookups = n as u64;
    for &start in probes {
        // The array holding `start`, as an index; -1 below the band and n above it.
        let holder: i64 = if start < first {
            -1
        } else if start >= first + n as i64 * span {
            n as i64
        } else {
            (start - first) / span
        };
        let down = (0..holder.clamp(0, n as i64) as usize).rev().find(|b| is_set[*b]);
        let up = ((holder + 1).max(0) as usize..n).find(|b| is_set[*b]);
        let at = |b: Option<usize>| b.map(|b| (first + b as i64 * span) as i32);
        assert_eq!(pool.next_initialized_array(start as i32, true), at(down), "spacing {spacing} down from {start}");
        assert_eq!(pool.next_initialized_array(start as i32, false), at(up), "spacing {spacing} up from {start}");
        lookups += 2;
    }
    lookups
}

/// Probe starts: the array start of each bit from just below the band to just above it, and for the bits `near` the same with the starts one unit and one
/// span-minus-one unit into the array (a start that is not an array start), and the extremes of `i32`.
fn probe_starts(spacing: u16, bits: std::ops::RangeInclusive<i64>, offsets_too: bool) -> Vec<i64> {
    let span = TICK_ARRAY_SIZE as i64 * spacing as i64;
    let first = (MIN_TICK as i64).div_euclid(span) * span;
    let n = tick_array_count(spacing) as i64;
    let mut v = Vec::new();
    for h in bits {
        let base = first + h * span;
        v.push(base);
        if offsets_too && (0..n).contains(&h) {
            v.extend([base + 1, base + span - 1]);
        }
    }
    v.extend([i32::MIN as i64, i32::MAX as i64, first - 1, first + n * span]);
    v.retain(|s| (i32::MIN as i64..=i32::MAX as i64).contains(s));
    v
}

fn pool_with(spacing: u16, bytes: [u8; BITMAP_LEN]) -> Pool {
    Pool { tick_spacing: spacing, tick_array_bitmap: bytes, ..Pool::default() }
}

/// For each tier: the empty and the full bitmap; every single bit, set through `set_array_initialized` (the other bits and the refusals of a start that is no
/// array start or lies outside the band included); every value of every byte of the bitmap, with the probes around it; every pair of bits (all pairs at
/// the two wide tiers, pairs up to 17 apart at the narrow one). The lookups are the nearest set bit of a linear scan in each case.
#[test]
#[ignore = "the listed bitmap families (millions of lookups): run by the explicit CI step, not by the default test run"]
fn exhaustive_byte_layer_bitmap() {
    let started = std::time::Instant::now();
    let mut lookups = 0u64;
    for spacing in TIER_SPACINGS {
        let n = tick_array_count(spacing);
        let span = TICK_ARRAY_SIZE as i64 * spacing as i64;
        let first = (MIN_TICK as i64).div_euclid(span) * span;
        let start_of_bit = |b: usize| (first + b as i64 * span) as i32;
        let all = probe_starts(spacing, -1..=n as i64, true);
        let all_starts_only = probe_starts(spacing, -1..=n as i64, false);

        lookups += check_against_a_scan(&pool_with(spacing, [0; BITMAP_LEN]), &all);
        lookups += check_against_a_scan(&pool_with(spacing, [0xFF; BITMAP_LEN]), &all);

        // Every single bit, through the setter.
        for b in 0..n {
            let mut pool = pool_with(spacing, [0; BITMAP_LEN]);
            pool.set_array_initialized(start_of_bit(b), true).unwrap();
            let mut want = [0u8; BITMAP_LEN];
            want[b / 8] = 1 << (b % 8);
            assert_eq!(pool.tick_array_bitmap, want, "spacing {spacing} bit {b}");
            lookups += check_against_a_scan(&pool, &all_starts_only);
            let near = probe_starts(spacing, (b as i64 - 18)..=(b as i64 + 18), true);
            lookups += check_against_a_scan(&pool, &near);
            // A start that is no array start, and an array outside the band, are refused and change nothing.
            for bad in [start_of_bit(b) + 1, start_of_bit(b) + span as i32 - 1] {
                assert_eq!(pool.set_array_initialized(bad, true), Err(ClmmError::TickOutOfBounds));
                assert_eq!(pool.tick_array_bitmap, want);
            }
            // The setter clears it again, and setting it twice is the same as once.
            pool.set_array_initialized(start_of_bit(b), true).unwrap();
            assert_eq!(pool.tick_array_bitmap, want);
            pool.set_array_initialized(start_of_bit(b), false).unwrap();
            assert_eq!(pool.tick_array_bitmap, [0; BITMAP_LEN]);
            // The same bit in a full bitmap clears alone.
            let mut full = pool_with(spacing, [0xFF; BITMAP_LEN]);
            full.set_array_initialized(start_of_bit(b), false).unwrap();
            let mut want_full = [0xFFu8; BITMAP_LEN];
            want_full[b / 8] &= !(1 << (b % 8));
            assert_eq!(full.tick_array_bitmap, want_full);
        }
        for bad in [first as i32 - span as i32, start_of_bit(n - 1) + span as i32, i32::MIN, i32::MAX] {
            let mut pool = pool_with(spacing, [0; BITMAP_LEN]);
            assert_eq!(pool.set_array_initialized(bad, true), Err(ClmmError::TickOutOfBounds), "start {bad}");
            assert!(!pool.array_initialized(bad));
            assert_eq!(pool.tick_array_bitmap, [0; BITMAP_LEN], "start {bad} changes nothing");
            let mut full = pool_with(spacing, [0xFF; BITMAP_LEN]);
            assert_eq!(full.set_array_initialized(bad, false), Err(ClmmError::TickOutOfBounds), "start {bad}");
            assert_eq!(full.tick_array_bitmap, [0xFF; BITMAP_LEN], "start {bad} changes nothing");
        }

        // Every value of every byte (the bytes past the band's bits are read as zero bits there are no arrays for).
        for i in 0..BITMAP_LEN {
            for v in 0..=255u8 {
                let mut bytes = [0u8; BITMAP_LEN];
                bytes[i] = v;
                let around = probe_starts(spacing, (8 * i as i64 - 17)..=(8 * i as i64 + 24), true);
                lookups += check_against_a_scan(&pool_with(spacing, bytes), &around);
            }
        }

        // Every pair of bits.
        for b1 in 0..n {
            let last = if spacing == 8 { (b1 + 17).min(n - 1) } else { n - 1 };
            for b2 in (b1 + 1)..=last {
                let mut bytes = [0u8; BITMAP_LEN];
                bytes[b1 / 8] |= 1 << (b1 % 8);
                bytes[b2 / 8] |= 1 << (b2 % 8);
                let probes = if spacing == 8 {
                    probe_starts(spacing, (b1 as i64 - 18)..=(b2 as i64 + 18), true)
                } else {
                    all_starts_only.clone()
                };
                lookups += check_against_a_scan(&pool_with(spacing, bytes), &probes);
            }
        }
    }
    println!("exhaustive_byte_layer_bitmap: {lookups} lookups checked against a scan, {:.1?}", started.elapsed());
}

/// The lengths are the layout of the accounts that exist: a tick array of 38 header bytes and 88 slots of 64, a pool with its 158 bitmap bytes.
#[test]
fn account_lengths_are_the_deployed_layout() {
    assert_eq!(
        (BITMAP_LEN, POOL_LEN, POSITION_LEN, TICK_LEN, TICK_ARRAY_SIZE, TICK_ARRAY_HEADER_LEN, TICK_ARRAY_LEN),
        (158, 378, 138, 64, 88, 38, 5670)
    );
}

/// The initialized flag is one byte: 0 is an account that was never initialized (it decodes, as not initialized), 1 is initialized, anything else is not an account of this program.
#[test]
fn the_initialized_byte_is_zero_or_one() {
    let blank = vec![0u8; POOL_LEN];
    assert!(!Pool::unpack(&blank).unwrap().is_initialized);
    let blank = vec![0u8; POSITION_LEN];
    assert!(!Position::unpack(&blank).unwrap().is_initialized);
    let mut data = vec![0u8; POOL_LEN];
    data[0] = 1;
    assert!(Pool::unpack(&data).unwrap().is_initialized);
    data[0] = 2;
    assert_eq!(Pool::unpack(&data), Err(ProgramError::InvalidAccountData));
    let mut data = vec![0u8; POSITION_LEN];
    data[0] = 1;
    assert!(Position::unpack(&data).unwrap().is_initialized);
    data[0] = 255;
    assert_eq!(Position::unpack(&data), Err(ProgramError::InvalidAccountData));
}

/// A bitmap with every bit set, those past the band included (the program never sets them): no array is found past the last one of the band, in either direction, and a start far
/// beyond the band finds the last array.
#[test]
fn a_full_bitmap_has_no_array_past_the_band() {
    let pool = Pool { tick_spacing: 8, tick_array_bitmap: [0xFF; BITMAP_LEN], ..Pool::default() };
    let span = 704;
    let first = -444224;
    let at = |bit: i32| first + bit * span;
    let bits = tick_array_count(8) as i32;
    assert_eq!(pool.next_initialized_array(at(bits - 1), false), None);
    assert_eq!(pool.next_initialized_array(at(bits - 2), false), Some(at(bits - 1)));
    assert_eq!(pool.next_initialized_array(at(bits + 600), true), Some(at(bits - 1)));
    assert_eq!(pool.next_initialized_array(at(bits), true), Some(at(bits - 1)));
    assert_eq!(pool.next_initialized_array(at(0), false), Some(at(1)));
    assert_eq!(pool.next_initialized_array(at(0), true), None);
    assert!(!pool.array_initialized(at(bits)), "the first start past the band has no bit");

    // Only the first bit past the band is set (it shares a byte with the last bits of the band): it is not an array.
    let mut bitmap = [0u8; BITMAP_LEN];
    bitmap[bits as usize / 8] = 1 << (bits % 8);
    let pool = Pool { tick_spacing: 8, tick_array_bitmap: bitmap, ..Pool::default() };
    assert_eq!(pool.next_initialized_array(at(0), false), None);
    assert_eq!(pool.next_initialized_array(at(bits - 1), true), None);
}
