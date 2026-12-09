#[cfg(feature = "production")]
use crate::curve::constant_product::ConstantProductCurve;
#[cfg(not(feature = "production"))]
use crate::curve::offset::OffsetCurve;
use {super::*, std::convert::TryInto};

const TEST_FEES: Fees = Fees {
    trade_fee_numerator: 1,
    trade_fee_denominator: 4,
    owner_trade_fee_numerator: 3,
    owner_trade_fee_denominator: 10,
    owner_withdraw_fee_numerator: 2,
    owner_withdraw_fee_denominator: 7,
    host_fee_numerator: 5,
    host_fee_denominator: 20,
};

const TEST_BUMP_SEED: u8 = 255;
const TEST_TOKEN_PROGRAM_ID: Pubkey = Pubkey::new_from_array([1u8; 32]);
const TEST_TOKEN_A: Pubkey = Pubkey::new_from_array([2u8; 32]);
const TEST_TOKEN_B: Pubkey = Pubkey::new_from_array([3u8; 32]);
const TEST_POOL_MINT: Pubkey = Pubkey::new_from_array([4u8; 32]);
const TEST_TOKEN_A_MINT: Pubkey = Pubkey::new_from_array([5u8; 32]);
const TEST_TOKEN_B_MINT: Pubkey = Pubkey::new_from_array([6u8; 32]);
const TEST_PROTOCOL_FEES_A: u64 = 111_222;
const TEST_PROTOCOL_FEES_B: u64 = 333_444;

// The default build packs an offset curve; production has constant product only (no parameters).
#[cfg(not(feature = "production"))]
const TEST_CURVE_TYPE: u8 = 2;
#[cfg(not(feature = "production"))]
const TEST_CURVE: OffsetCurve = OffsetCurve {
    token_b_offset: 1_000_000_000,
};
#[cfg(not(feature = "production"))]
const TEST_CURVE_PARAMS: [u8; 8] = 1_000_000_000u64.to_le_bytes();
#[cfg(feature = "production")]
const TEST_CURVE_TYPE: u8 = 0;
#[cfg(feature = "production")]
const TEST_CURVE: ConstantProductCurve = ConstantProductCurve {};
#[cfg(feature = "production")]
const TEST_CURVE_PARAMS: [u8; 0] = [];

#[test]
fn swap_version_pack() {
    let curve_type = TEST_CURVE_TYPE.try_into().unwrap();
    let calculator = Arc::new(TEST_CURVE);
    let swap_curve = SwapCurve {
        curve_type,
        calculator,
    };
    let swap_info = SwapVersion::SwapV2(SwapV2 {
        is_initialized: true,
        bump_seed: TEST_BUMP_SEED,
        token_program_id: TEST_TOKEN_PROGRAM_ID,
        token_a: TEST_TOKEN_A,
        token_b: TEST_TOKEN_B,
        pool_mint: TEST_POOL_MINT,
        token_a_mint: TEST_TOKEN_A_MINT,
        token_b_mint: TEST_TOKEN_B_MINT,
        fees: TEST_FEES,
        swap_curve: swap_curve.clone(),
        protocol_fees_a: TEST_PROTOCOL_FEES_A,
        protocol_fees_b: TEST_PROTOCOL_FEES_B,
    });

    let mut packed = [0u8; SwapVersion::LATEST_LEN];
    SwapVersion::pack(swap_info, &mut packed).unwrap();
    assert_eq!(packed[0], 2);
    let unpacked = SwapVersion::unpack(&packed).unwrap();

    assert!(unpacked.is_initialized());
    assert_eq!(unpacked.bump_seed(), TEST_BUMP_SEED);
    assert_eq!(*unpacked.token_program_id(), TEST_TOKEN_PROGRAM_ID);
    assert_eq!(*unpacked.token_a_account(), TEST_TOKEN_A);
    assert_eq!(*unpacked.token_b_account(), TEST_TOKEN_B);
    assert_eq!(*unpacked.pool_mint(), TEST_POOL_MINT);
    assert_eq!(*unpacked.token_a_mint(), TEST_TOKEN_A_MINT);
    assert_eq!(*unpacked.token_b_mint(), TEST_TOKEN_B_MINT);
    assert_eq!(unpacked.protocol_fees_a(), TEST_PROTOCOL_FEES_A);
    assert_eq!(unpacked.protocol_fees_b(), TEST_PROTOCOL_FEES_B);
    assert_eq!(*unpacked.fees(), TEST_FEES);
    assert_eq!(*unpacked.swap_curve(), swap_curve);
}

/// Pins the offset table exactly: LEN/LATEST_LEN and the tail
/// counters at account-relative bytes 292/300 (the router reads
/// these two u64s directly).
#[test]
fn swap_v2_offsets_pinned() {
    assert_eq!(SwapV2::LEN, 307);
    assert_eq!(SwapVersion::LATEST_LEN, 308);

    let curve_type = TEST_CURVE_TYPE.try_into().unwrap();
    let calculator = Arc::new(TEST_CURVE);
    let swap_curve = SwapCurve {
        curve_type,
        calculator,
    };
    let swap_info = SwapV2 {
        is_initialized: true,
        bump_seed: TEST_BUMP_SEED,
        token_program_id: TEST_TOKEN_PROGRAM_ID,
        token_a: TEST_TOKEN_A,
        token_b: TEST_TOKEN_B,
        pool_mint: TEST_POOL_MINT,
        token_a_mint: TEST_TOKEN_A_MINT,
        token_b_mint: TEST_TOKEN_B_MINT,
        fees: TEST_FEES,
        swap_curve,
        protocol_fees_a: TEST_PROTOCOL_FEES_A,
        protocol_fees_b: TEST_PROTOCOL_FEES_B,
    };
    let mut packed = [0u8; SwapVersion::LATEST_LEN];
    SwapVersion::pack(SwapVersion::SwapV2(swap_info), &mut packed).unwrap();

    // account-relative offsets (version byte included at 0)
    assert_eq!(
        u64::from_le_bytes(packed[292..300].try_into().unwrap()),
        TEST_PROTOCOL_FEES_A
    );
    assert_eq!(
        u64::from_le_bytes(packed[300..308].try_into().unwrap()),
        TEST_PROTOCOL_FEES_B
    );
}

#[test]
fn swap_v2_pack() {
    let curve_type = TEST_CURVE_TYPE.try_into().unwrap();
    let calculator = Arc::new(TEST_CURVE);
    let swap_curve = SwapCurve {
        curve_type,
        calculator,
    };
    let swap_info = SwapV2 {
        is_initialized: true,
        bump_seed: TEST_BUMP_SEED,
        token_program_id: TEST_TOKEN_PROGRAM_ID,
        token_a: TEST_TOKEN_A,
        token_b: TEST_TOKEN_B,
        pool_mint: TEST_POOL_MINT,
        token_a_mint: TEST_TOKEN_A_MINT,
        token_b_mint: TEST_TOKEN_B_MINT,
        fees: TEST_FEES,
        swap_curve,
        protocol_fees_a: TEST_PROTOCOL_FEES_A,
        protocol_fees_b: TEST_PROTOCOL_FEES_B,
    };

    let mut packed = [0u8; SwapV2::LEN];
    SwapV2::pack_into_slice(&swap_info, &mut packed);
    let unpacked = SwapV2::unpack(&packed).unwrap();
    assert_eq!(swap_info, unpacked);

    let mut packed = vec![1u8, TEST_BUMP_SEED];
    packed.extend_from_slice(&TEST_TOKEN_PROGRAM_ID.to_bytes());
    packed.extend_from_slice(&TEST_TOKEN_A.to_bytes());
    packed.extend_from_slice(&TEST_TOKEN_B.to_bytes());
    packed.extend_from_slice(&TEST_POOL_MINT.to_bytes());
    packed.extend_from_slice(&TEST_TOKEN_A_MINT.to_bytes());
    packed.extend_from_slice(&TEST_TOKEN_B_MINT.to_bytes());
    packed.extend_from_slice(&TEST_FEES.trade_fee_numerator.to_le_bytes());
    packed.extend_from_slice(&TEST_FEES.trade_fee_denominator.to_le_bytes());
    packed.extend_from_slice(&TEST_FEES.owner_trade_fee_numerator.to_le_bytes());
    packed.extend_from_slice(&TEST_FEES.owner_trade_fee_denominator.to_le_bytes());
    packed.extend_from_slice(&TEST_FEES.owner_withdraw_fee_numerator.to_le_bytes());
    packed.extend_from_slice(&TEST_FEES.owner_withdraw_fee_denominator.to_le_bytes());
    packed.extend_from_slice(&TEST_FEES.host_fee_numerator.to_le_bytes());
    packed.extend_from_slice(&TEST_FEES.host_fee_denominator.to_le_bytes());
    packed.push(TEST_CURVE_TYPE);
    packed.extend_from_slice(&TEST_CURVE_PARAMS);
    packed.extend_from_slice(&[0u8; 32][TEST_CURVE_PARAMS.len()..]);
    packed.extend_from_slice(&TEST_PROTOCOL_FEES_A.to_le_bytes());
    packed.extend_from_slice(&TEST_PROTOCOL_FEES_B.to_le_bytes());
    let unpacked = SwapV2::unpack(&packed).unwrap();
    assert_eq!(swap_info, unpacked);

    let packed = [0u8; SwapV2::LEN];
    let swap_info: SwapV2 = Default::default();
    let unpack_unchecked = SwapV2::unpack_unchecked(&packed).unwrap();
    assert_eq!(unpack_unchecked, swap_info);
    let err = SwapV2::unpack(&packed).unwrap_err();
    assert_eq!(err, ProgramError::UninitializedAccount);
}

/// Golden vector shared with the JS SwapV2 decoder
/// — packs a FIXED SwapV2 fixture
/// (every field distinct so an offset/endianness mutation can't hide)
/// and writes the 308-byte (version-prefixed) buffer to
/// `contracts/test/vectors/dex_swap_v2_state.hex`. The JS side decodes
/// this file and asserts every field — nothing is hand-authored on
/// either side, both are generated from / checked against the SAME
/// Rust struct definition.
#[cfg(not(feature = "production"))]
#[test]
fn golden_vector_swap_v2_state() {
    let curve_type = TEST_CURVE_TYPE.try_into().unwrap();
    let calculator = Arc::new(TEST_CURVE);
    let swap_curve = SwapCurve {
        curve_type,
        calculator,
    };
    let swap_info = SwapV2 {
        is_initialized: true,
        bump_seed: TEST_BUMP_SEED,
        token_program_id: TEST_TOKEN_PROGRAM_ID,
        token_a: TEST_TOKEN_A,
        token_b: TEST_TOKEN_B,
        pool_mint: TEST_POOL_MINT,
        token_a_mint: TEST_TOKEN_A_MINT,
        token_b_mint: TEST_TOKEN_B_MINT,
        fees: TEST_FEES,
        swap_curve,
        protocol_fees_a: TEST_PROTOCOL_FEES_A,
        protocol_fees_b: TEST_PROTOCOL_FEES_B,
    };
    let mut packed = [0u8; SwapVersion::LATEST_LEN];
    SwapVersion::pack(SwapVersion::SwapV2(swap_info), &mut packed).unwrap();

    let hex = format!("0x{}", packed.iter().map(|b| format!("{b:02x}")).collect::<String>());
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../contracts/test/vectors/dex_swap_v2_state.hex"
    );
    std::fs::write(path, &hex).expect("write dex_swap_v2_state.hex");

    // Round-trip through the file we just wrote — proves the write and
    // the pack are consistent, not just that the write succeeded.
    let read_back = std::fs::read_to_string(path).unwrap();
    assert_eq!(read_back, hex);
}

/// A hand-built v1-shaped buffer (version
/// byte 1) must be rejected now that SwapV1 is deleted and version 2 is
/// the only live shape. Built by hand (not via `SwapVersion::pack`) so
/// this test is meaningful even with `SwapV1` gone.
#[test]
fn swap_version_rejects_v1_bytes() {
    let mut buf = vec![1u8]; // version byte 1 (the retired SwapV1)
    buf.push(1); // is_initialized = true
    buf.push(TEST_BUMP_SEED); // bump_seed
    buf.extend_from_slice(TEST_TOKEN_PROGRAM_ID.as_ref());
    buf.extend_from_slice(TEST_TOKEN_A.as_ref());
    buf.extend_from_slice(TEST_TOKEN_B.as_ref());
    buf.extend_from_slice(TEST_POOL_MINT.as_ref());
    buf.extend_from_slice(TEST_TOKEN_A_MINT.as_ref());
    buf.extend_from_slice(TEST_TOKEN_B_MINT.as_ref());
    buf.extend_from_slice(&[7u8; 32]); // legacy pool_fee_account slot
    buf.extend_from_slice(&TEST_FEES.trade_fee_numerator.to_le_bytes());
    buf.extend_from_slice(&TEST_FEES.trade_fee_denominator.to_le_bytes());
    buf.extend_from_slice(&TEST_FEES.owner_trade_fee_numerator.to_le_bytes());
    buf.extend_from_slice(&TEST_FEES.owner_trade_fee_denominator.to_le_bytes());
    buf.extend_from_slice(&TEST_FEES.owner_withdraw_fee_numerator.to_le_bytes());
    buf.extend_from_slice(&TEST_FEES.owner_withdraw_fee_denominator.to_le_bytes());
    buf.extend_from_slice(&TEST_FEES.host_fee_numerator.to_le_bytes());
    buf.extend_from_slice(&TEST_FEES.host_fee_denominator.to_le_bytes());
    buf.push(TEST_CURVE_TYPE);
    buf.extend_from_slice(&TEST_CURVE_PARAMS);
    buf.extend_from_slice(&[0u8; 32][TEST_CURVE_PARAMS.len()..]);
    assert_eq!(buf.len(), 324); // 1 (version) + legacy SwapV1::LEN (323)

    let err = SwapVersion::unpack(&buf).map(|_| ()).unwrap_err();
    assert_eq!(err, ProgramError::UninitializedAccount);
}
