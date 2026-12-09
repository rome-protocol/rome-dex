use {super::*, crate::curve::base::CurveType, std::sync::Arc};

/// Tag 0 is a reserved unit variant: `pack` emits just
/// the tag byte; `unpack` ignores any trailing bytes (so an old-format
/// tag-0 payload — fees + curve, the retired `Initialize` shape —
/// still unpacks into `Self::Initialize`, letting the processor return
/// the NAMED error `InstructionRetired` downstream instead of a generic
/// unpack failure).
#[test]
fn tag0_reserved() {
    let check = SwapInstruction::Initialize;
    assert_eq!(check.pack(), vec![0u8]);
    assert_eq!(SwapInstruction::unpack(&[0u8]).unwrap(), check);

    // Old-format payload (arbitrary trailing bytes) still unpacks as the
    // reserved variant — trailing bytes are ignored, never rejected.
    let mut legacy_tag0 = vec![0u8];
    legacy_tag0.extend_from_slice(&[0xAAu8; 97]); // Fees::LEN + SwapCurve::LEN-ish junk
    assert_eq!(SwapInstruction::unpack(&legacy_tag0).unwrap(), check);
}

#[test]
fn pack_create_pool() {
    let fees = Fees {
        trade_fee_numerator: 25,
        trade_fee_denominator: 10_000,
        owner_trade_fee_numerator: 5,
        owner_trade_fee_denominator: 10_000,
        owner_withdraw_fee_numerator: 0,
        owner_withdraw_fee_denominator: 10_000,
        host_fee_numerator: 0,
        host_fee_denominator: 10_000,
    };
    let curve_type = CurveType::ConstantProduct;
    let calculator = Arc::new(crate::curve::constant_product::ConstantProductCurve {});
    let swap_curve = SwapCurve {
        curve_type,
        calculator,
    };
    let fee_bps: u16 = 30;
    let seed_a: u64 = 1_000_000;
    let seed_b: u64 = 2_000_000;
    let check = SwapInstruction::CreatePool(CreatePool {
        fees: fees.clone(),
        swap_curve: swap_curve.clone(),
        fee_bps,
        seed_a,
        seed_b,
        max_create_fee_lamports: u64::MAX,
    });
    let packed = check.pack();
    // [7][fee_bps u16][seed_a u64][seed_b u64][fees(Fees::LEN)][swap_curve(SwapCurve::LEN)]
    let mut expect = vec![7u8];
    expect.extend_from_slice(&fee_bps.to_le_bytes());
    expect.extend_from_slice(&seed_a.to_le_bytes());
    expect.extend_from_slice(&seed_b.to_le_bytes());
    let mut fees_slice = [0u8; Fees::LEN];
    Pack::pack_into_slice(&fees, &mut fees_slice[..]);
    expect.extend_from_slice(&fees_slice);
    let mut curve_slice = [0u8; SwapCurve::LEN];
    Pack::pack_into_slice(&swap_curve, &mut curve_slice[..]);
    expect.extend_from_slice(&curve_slice);
    assert_eq!(packed, expect);
    let unpacked = SwapInstruction::unpack(&packed).unwrap();
    assert_eq!(unpacked, check);
}

#[test]
fn pack_swap() {
    let amount_in: u64 = 2;
    let minimum_amount_out: u64 = 10;
    let check = SwapInstruction::Swap(Swap {
        amount_in,
        minimum_amount_out,
    });
    let packed = check.pack();
    let mut expect = vec![1];
    expect.extend_from_slice(&amount_in.to_le_bytes());
    expect.extend_from_slice(&minimum_amount_out.to_le_bytes());
    assert_eq!(packed, expect);
    let unpacked = SwapInstruction::unpack(&expect).unwrap();
    assert_eq!(unpacked, check);
}

#[test]
fn pack_deposit() {
    let pool_token_amount: u64 = 5;
    let maximum_token_a_amount: u64 = 10;
    let maximum_token_b_amount: u64 = 20;
    let check = SwapInstruction::DepositAllTokenTypes(DepositAllTokenTypes {
        pool_token_amount,
        maximum_token_a_amount,
        maximum_token_b_amount,
    });
    let packed = check.pack();
    let mut expect = vec![2];
    expect.extend_from_slice(&pool_token_amount.to_le_bytes());
    expect.extend_from_slice(&maximum_token_a_amount.to_le_bytes());
    expect.extend_from_slice(&maximum_token_b_amount.to_le_bytes());
    assert_eq!(packed, expect);
    let unpacked = SwapInstruction::unpack(&expect).unwrap();
    assert_eq!(unpacked, check);
}

#[test]
fn pack_withdraw() {
    let pool_token_amount: u64 = 1212438012089;
    let minimum_token_a_amount: u64 = 102198761982612;
    let minimum_token_b_amount: u64 = 2011239855213;
    let check = SwapInstruction::WithdrawAllTokenTypes(WithdrawAllTokenTypes {
        pool_token_amount,
        minimum_token_a_amount,
        minimum_token_b_amount,
    });
    let packed = check.pack();
    let mut expect = vec![3];
    expect.extend_from_slice(&pool_token_amount.to_le_bytes());
    expect.extend_from_slice(&minimum_token_a_amount.to_le_bytes());
    expect.extend_from_slice(&minimum_token_b_amount.to_le_bytes());
    assert_eq!(packed, expect);
    let unpacked = SwapInstruction::unpack(&expect).unwrap();
    assert_eq!(unpacked, check);
}

#[test]
fn pack_deposit_one_exact_in() {
    let source_token_amount: u64 = 10;
    let minimum_pool_token_amount: u64 = 5;
    let check = SwapInstruction::DepositSingleTokenTypeExactAmountIn(
        DepositSingleTokenTypeExactAmountIn {
            source_token_amount,
            minimum_pool_token_amount,
        },
    );
    let packed = check.pack();
    let mut expect = vec![4];
    expect.extend_from_slice(&source_token_amount.to_le_bytes());
    expect.extend_from_slice(&minimum_pool_token_amount.to_le_bytes());
    assert_eq!(packed, expect);
    let unpacked = SwapInstruction::unpack(&expect).unwrap();
    assert_eq!(unpacked, check);
}

/// Golden-vector fixtures shared with the Solidity router tests
/// (contracts/test/vectors/*.hex) — see docs on `golden_vectors` below.
fn decode_hex_vector(s: &str) -> Vec<u8> {
    let s = s.trim().trim_start_matches("0x");
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

/// Pins the router's CPI byte encoding against the SAME file the
/// Solidity `RomeDexRouter` recorder tests assert against — a mismatch
/// here means the router encodes a different instruction than this
/// program parses, independent of which side is "wrong".
#[test]
fn golden_vectors() {
    let dex_swap = decode_hex_vector(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../contracts/test/vectors/dex_swap.hex"
    )));
    let check = SwapInstruction::Swap(Swap {
        amount_in: 0x0102030405060708,
        minimum_amount_out: 0x1112131415161718,
    });
    assert_eq!(check.pack(), dex_swap);
    assert_eq!(SwapInstruction::unpack(&dex_swap).unwrap(), check);

    let dex_exact_out = decode_hex_vector(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../contracts/test/vectors/dex_exact_out.hex"
    )));
    let check = SwapInstruction::SwapExactOut(SwapExactOut {
        amount_out: 0x6162636465666768,
        maximum_amount_in: 0x7172737475767778,
    });
    assert_eq!(check.pack(), dex_exact_out);
    assert_eq!(SwapInstruction::unpack(&dex_exact_out).unwrap(), check);

    let dex_deposit = decode_hex_vector(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../contracts/test/vectors/dex_deposit.hex"
    )));
    let check = SwapInstruction::DepositAllTokenTypes(DepositAllTokenTypes {
        pool_token_amount: 0x0102030405060708,
        maximum_token_a_amount: 0x1112131415161718,
        maximum_token_b_amount: 0x2122232425262728,
    });
    assert_eq!(check.pack(), dex_deposit);
    assert_eq!(SwapInstruction::unpack(&dex_deposit).unwrap(), check);

    let dex_withdraw = decode_hex_vector(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../contracts/test/vectors/dex_withdraw.hex"
    )));
    let check = SwapInstruction::WithdrawAllTokenTypes(WithdrawAllTokenTypes {
        pool_token_amount: 0x3132333435363738,
        minimum_token_a_amount: 0x4142434445464748,
        minimum_token_b_amount: 0x5152535455565758,
    });
    assert_eq!(check.pack(), dex_withdraw);
    assert_eq!(SwapInstruction::unpack(&dex_withdraw).unwrap(), check);

    // u64::MAX / 0 boundary — an endianness or off-by-one mutation on the
    // top byte can hide in a mid-range value; the all-0xFF pattern can't.
    let dex_swap_boundary = decode_hex_vector(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../contracts/test/vectors/dex_swap_boundary.hex"
    )));
    let check = SwapInstruction::Swap(Swap {
        amount_in: u64::MAX,
        minimum_amount_out: 0,
    });
    assert_eq!(check.pack(), dex_swap_boundary);
    assert_eq!(SwapInstruction::unpack(&dex_swap_boundary).unwrap(), check);
}

// `golden_vector_genesis_initialize` (tag-0 Initialize genesis-ceremony
// encoding, and its fixture `contracts/test/vectors/dex_genesis_initialize.hex`)
// deleted for real: the JS ceremony it
// mirrored is rebuilt on CreatePool + InitializeConfig — see
// `golden_vector_create_pool_data` / `golden_vector_initialize_config_data`
// below, which are the live replacements.

/// `CreatePool` carrying the Offset (2) or ConstantPrice (1) curve byte unpacks in the default
/// build and is refused (`InvalidAccountData`) in production, as is any unknown byte.
#[test]
fn create_pool_curve_type_bytes() {
    let fees = Fees {
        trade_fee_numerator: 25,
        trade_fee_denominator: 10_000,
        owner_trade_fee_numerator: 5,
        owner_trade_fee_denominator: 10_000,
        owner_withdraw_fee_numerator: 0,
        owner_withdraw_fee_denominator: 0,
        host_fee_numerator: 0,
        host_fee_denominator: 0,
    };
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(crate::curve::constant_product::ConstantProductCurve {}),
    };
    let mut data = SwapInstruction::CreatePool(CreatePool {
        fees,
        swap_curve,
        fee_bps: 30,
        seed_a: 1,
        seed_b: 1,
        max_create_fee_lamports: u64::MAX,
    })
    .pack();
    let curve_at = data.len() - SwapCurve::LEN;
    data[curve_at + 1..curve_at + 9].copy_from_slice(&5u64.to_le_bytes());
    for byte in [1u8, 2u8] {
        data[curve_at] = byte;
        let result = SwapInstruction::unpack(&data);
        #[cfg(feature = "production")]
        assert_eq!(result, Err(ProgramError::InvalidAccountData));
        #[cfg(not(feature = "production"))]
        assert!(matches!(result, Ok(SwapInstruction::CreatePool(_))));
    }
    data[curve_at] = 3;
    assert_eq!(
        SwapInstruction::unpack(&data),
        Err(ProgramError::InvalidAccountData)
    );
}

/// Golden vector shared with the JS genesis codec
/// (`encodeCreatePoolData`) — packs a FIXED
/// `CreatePool` instruction and writes it to
/// `contracts/test/vectors/dex_create_pool_data.hex`. Layout:
/// `[7][fee_bps u16][seed_a u64][seed_b u64][fees(64)][swap_curve(33)]`
/// = 116 bytes. Fixture seeds: 50_000_000 / 50_000_000.
#[test]
fn golden_vector_create_pool_data() {
    let fees = Fees {
        trade_fee_numerator: 25,
        trade_fee_denominator: 10_000,
        owner_trade_fee_numerator: 5,
        owner_trade_fee_denominator: 10_000,
        owner_withdraw_fee_numerator: 0,
        owner_withdraw_fee_denominator: 0,
        host_fee_numerator: 0,
        host_fee_denominator: 0,
    };
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(crate::curve::constant_product::ConstantProductCurve {}),
    };
    let check = SwapInstruction::CreatePool(CreatePool {
        fees,
        swap_curve,
        fee_bps: 30,
        seed_a: 50_000_000,
        seed_b: 50_000_000,
        max_create_fee_lamports: u64::MAX,
    });
    let packed = check.pack();
    assert_eq!(packed.len(), 116);

    let hex = format!("0x{}", packed.iter().map(|b| format!("{b:02x}")).collect::<String>());
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../contracts/test/vectors/dex_create_pool_data.hex"
    );
    std::fs::write(path, &hex).expect("write dex_create_pool_data.hex");
    let read_back = std::fs::read_to_string(path).unwrap();
    assert_eq!(read_back, hex);

    assert_eq!(SwapInstruction::unpack(&packed).unwrap(), check);
}

/// Golden vector shared with the JS genesis codec
/// (`encodeInitializeConfigData`) — packs a FIXED `InitializeConfig`
/// instruction and writes it to
/// `contracts/test/vectors/dex_initialize_config_data.hex`. Layout:
/// `[8][admin:32][treasury:32][mode:1]`, same fixture values as
/// `pack_initialize_config` above.
#[test]
fn golden_vector_initialize_config_data() {
    let admin = Pubkey::new_from_array([11u8; 32]);
    let treasury = Pubkey::new_from_array([22u8; 32]);
    let check = SwapInstruction::InitializeConfig(InitializeConfig {
        admin,
        treasury,
        mode: 1,
    });
    let packed = check.pack();
    assert_eq!(packed.len(), 66);

    let hex = format!("0x{}", packed.iter().map(|b| format!("{b:02x}")).collect::<String>());
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../contracts/test/vectors/dex_initialize_config_data.hex"
    );
    std::fs::write(path, &hex).expect("write dex_initialize_config_data.hex");
    let read_back = std::fs::read_to_string(path).unwrap();
    assert_eq!(read_back, hex);

    assert_eq!(SwapInstruction::unpack(&packed).unwrap(), check);
}

/// Tag 8, exact packed byte vector: `[8][admin:32][treasury:32][mode:1]`
/// — 66 bytes total (65-byte payload + tag).
#[test]
fn pack_initialize_config() {
    let admin = Pubkey::new_from_array([11u8; 32]);
    let treasury = Pubkey::new_from_array([22u8; 32]);
    let mode: u8 = 1;
    let check = SwapInstruction::InitializeConfig(InitializeConfig {
        admin,
        treasury,
        mode,
    });
    let packed = check.pack();
    let mut expect = vec![8u8];
    expect.extend_from_slice(admin.as_ref());
    expect.extend_from_slice(treasury.as_ref());
    expect.push(mode);
    assert_eq!(expect.len(), 66);
    assert_eq!(packed, expect);
    let unpacked = SwapInstruction::unpack(&expect).unwrap();
    assert_eq!(unpacked, check);
}

#[test]
fn pack_set_treasury() {
    let treasury = Pubkey::new_from_array([33u8; 32]);
    let check = SwapInstruction::SetTreasury(SetTreasury { treasury });
    let packed = check.pack();
    let mut expect = vec![9u8];
    expect.extend_from_slice(treasury.as_ref());
    assert_eq!(packed, expect);
    let unpacked = SwapInstruction::unpack(&expect).unwrap();
    assert_eq!(unpacked, check);
}

/// Golden vector shared with the dress-rehearsal SDK builder tests
/// (`sdk/rome-dex.ts::buildSetTreasury`) — SAME fixture value as
/// `pack_set_treasury` above, additionally WRITTEN to
/// `contracts/test/vectors/dex_set_treasury_data.hex` so the SDK can
/// byte-compare against a Rust-generated fixture rather than a
/// hand-copied constant.
#[test]
fn golden_vector_set_treasury_data() {
    let treasury = Pubkey::new_from_array([33u8; 32]);
    let check = SwapInstruction::SetTreasury(SetTreasury { treasury });
    let packed = check.pack();
    assert_eq!(packed.len(), 33);

    let hex = format!("0x{}", packed.iter().map(|b| format!("{b:02x}")).collect::<String>());
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../contracts/test/vectors/dex_set_treasury_data.hex"
    );
    std::fs::write(path, &hex).expect("write dex_set_treasury_data.hex");
    let read_back = std::fs::read_to_string(path).unwrap();
    assert_eq!(read_back, hex);

    assert_eq!(SwapInstruction::unpack(&packed).unwrap(), check);
}

#[test]
fn pack_transfer_admin() {
    let pending_admin = Pubkey::new_from_array([44u8; 32]);
    let check = SwapInstruction::TransferAdmin(TransferAdmin { pending_admin });
    let packed = check.pack();
    let mut expect = vec![10u8];
    expect.extend_from_slice(pending_admin.as_ref());
    assert_eq!(packed, expect);
    let unpacked = SwapInstruction::unpack(&expect).unwrap();
    assert_eq!(unpacked, check);
}

/// Golden vector shared with `sdk/rome-dex.ts::buildTransferAdmin` — same
/// fixture as `pack_transfer_admin`, written to
/// `contracts/test/vectors/dex_transfer_admin_data.hex`.
#[test]
fn golden_vector_transfer_admin_data() {
    let pending_admin = Pubkey::new_from_array([44u8; 32]);
    let check = SwapInstruction::TransferAdmin(TransferAdmin { pending_admin });
    let packed = check.pack();
    assert_eq!(packed.len(), 33);

    let hex = format!("0x{}", packed.iter().map(|b| format!("{b:02x}")).collect::<String>());
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../contracts/test/vectors/dex_transfer_admin_data.hex"
    );
    std::fs::write(path, &hex).expect("write dex_transfer_admin_data.hex");
    let read_back = std::fs::read_to_string(path).unwrap();
    assert_eq!(read_back, hex);

    assert_eq!(SwapInstruction::unpack(&packed).unwrap(), check);
}

/// Zero-payload tags (11, 12): pack emits just the tag byte; unpack
/// ignores trailing bytes — same discipline as tag 0 (`tag0_reserved`).
#[test]
fn pack_accept_admin() {
    let check = SwapInstruction::AcceptAdmin;
    assert_eq!(check.pack(), vec![11u8]);
    assert_eq!(SwapInstruction::unpack(&[11u8]).unwrap(), check);
}

/// Golden vector shared with `sdk/rome-dex.ts::buildAcceptAdmin` — the
/// tag-11 zero-payload byte, written to
/// `contracts/test/vectors/dex_accept_admin_data.hex`.
#[test]
fn golden_vector_accept_admin_data() {
    let check = SwapInstruction::AcceptAdmin;
    let packed = check.pack();
    assert_eq!(packed, vec![11u8]);

    let hex = format!("0x{}", packed.iter().map(|b| format!("{b:02x}")).collect::<String>());
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../contracts/test/vectors/dex_accept_admin_data.hex"
    );
    std::fs::write(path, &hex).expect("write dex_accept_admin_data.hex");
    let read_back = std::fs::read_to_string(path).unwrap();
    assert_eq!(read_back, hex);

    assert_eq!(SwapInstruction::unpack(&packed).unwrap(), check);
}

#[test]
fn pack_collect_protocol_fees() {
    let check = SwapInstruction::CollectProtocolFees;
    assert_eq!(check.pack(), vec![12u8]);
    assert_eq!(SwapInstruction::unpack(&[12u8]).unwrap(), check);
}

#[test]
fn pack_set_pool_creation() {
    let mode: u8 = 1;
    let check = SwapInstruction::SetPoolCreation(SetPoolCreation { mode });
    let packed = check.pack();
    let expect = vec![13u8, mode];
    assert_eq!(packed, expect);
    let unpacked = SwapInstruction::unpack(&expect).unwrap();
    assert_eq!(unpacked, check);
}

/// Golden vector shared with `sdk/rome-dex.ts::buildSetPoolCreation` —
/// same fixture (mode=1) as `pack_set_pool_creation`, written to
/// `contracts/test/vectors/dex_set_pool_creation_data.hex`.
#[test]
fn golden_vector_set_pool_creation_data() {
    let mode: u8 = 1;
    let check = SwapInstruction::SetPoolCreation(SetPoolCreation { mode });
    let packed = check.pack();
    assert_eq!(packed, vec![13u8, mode]);

    let hex = format!("0x{}", packed.iter().map(|b| format!("{b:02x}")).collect::<String>());
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../contracts/test/vectors/dex_set_pool_creation_data.hex"
    );
    std::fs::write(path, &hex).expect("write dex_set_pool_creation_data.hex");
    let read_back = std::fs::read_to_string(path).unwrap();
    assert_eq!(read_back, hex);

    assert_eq!(SwapInstruction::unpack(&packed).unwrap(), check);
}

#[test]
fn pack_set_create_fee() {
    let fee: u64 = 1_000_000_000;
    let check = SwapInstruction::SetCreateFee(SetCreateFee { create_fee_lamports: fee });
    let packed = check.pack();
    let mut expect = vec![14u8];
    expect.extend_from_slice(&fee.to_le_bytes());
    assert_eq!(packed, expect);
    assert_eq!(packed.len(), 9);
    assert_eq!(SwapInstruction::unpack(&expect).unwrap(), check);
    // Short data is refused.
    assert!(SwapInstruction::unpack(&[14u8, 1, 2, 3]).is_err());
}

#[test]
fn pack_collect_create_fees() {
    let check = SwapInstruction::CollectCreateFees;
    assert_eq!(check.pack(), vec![15u8]);
    assert_eq!(SwapInstruction::unpack(&[15u8]).unwrap(), check);
}

/// Golden vector shared with `sdk/rome-dex.ts::buildSetCreateFee` and
/// the JS genesis codec's `encodeSetCreateFeeData` — fixture fee = 1 SOL, written to
/// `contracts/test/vectors/dex_set_create_fee_data.hex`.
#[test]
fn golden_vector_set_create_fee_data() {
    let check = SwapInstruction::SetCreateFee(SetCreateFee { create_fee_lamports: 1_000_000_000 });
    let packed = check.pack();
    let hex = format!("0x{}", packed.iter().map(|b| format!("{b:02x}")).collect::<String>());
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../contracts/test/vectors/dex_set_create_fee_data.hex"
    );
    std::fs::write(path, &hex).expect("write dex_set_create_fee_data.hex");
    let read_back = std::fs::read_to_string(path).unwrap();
    assert_eq!(read_back, hex);
    assert_eq!(SwapInstruction::unpack(&packed).unwrap(), check);
}

#[test]
fn pack_withdraw_one_exact_out() {
    let destination_token_amount: u64 = 102198761982612;
    let maximum_pool_token_amount: u64 = 1212438012089;
    let check = SwapInstruction::WithdrawSingleTokenTypeExactAmountOut(
        WithdrawSingleTokenTypeExactAmountOut {
            destination_token_amount,
            maximum_pool_token_amount,
        },
    );
    let packed = check.pack();
    let mut expect = vec![5];
    expect.extend_from_slice(&destination_token_amount.to_le_bytes());
    expect.extend_from_slice(&maximum_pool_token_amount.to_le_bytes());
    assert_eq!(packed, expect);
    let unpacked = SwapInstruction::unpack(&expect).unwrap();
    assert_eq!(unpacked, check);
}

/// Tags 4 and 5 write the owner-fee counter, so the pool account is writable.
#[test]
fn single_sided_builders_mark_pool_writable() {
    let k = Pubkey::new_unique;
    let deposit = deposit_single_token_type_exact_amount_in(
        &k(), &k(), &k(), &k(), &k(), &k(), &k(), &k(), &k(), &k(), &k(), &k(),
        DepositSingleTokenTypeExactAmountIn { source_token_amount: 1, minimum_pool_token_amount: 0 },
    )
    .unwrap();
    assert!(deposit.accounts[0].is_writable);
    let withdraw = withdraw_single_token_type_exact_amount_out(
        &k(), &k(), &k(), &k(), &k(), &k(), &k(), &k(), &k(), &k(), &k(), &k(),
        WithdrawSingleTokenTypeExactAmountOut {
            destination_token_amount: 1,
            maximum_pool_token_amount: u64::MAX,
        },
    )
    .unwrap();
    assert!(withdraw.accounts[0].is_writable);
}

/// 116 bytes = no bound; 124 bytes carries the creator's max; other lengths are refused.
#[test]
fn create_pool_optional_max_fee_field() {
    let fees = Fees {
        trade_fee_numerator: 25,
        trade_fee_denominator: 10_000,
        owner_trade_fee_numerator: 5,
        owner_trade_fee_denominator: 10_000,
        ..Fees::default()
    };
    let make = |max| {
        SwapInstruction::CreatePool(CreatePool {
            fees: fees.clone(),
            swap_curve: SwapCurve {
                curve_type: CurveType::ConstantProduct,
                calculator: Arc::new(crate::curve::constant_product::ConstantProductCurve {}),
            },
            fee_bps: 30,
            seed_a: 1,
            seed_b: 1,
            max_create_fee_lamports: max,
        })
    };
    let unbounded = make(u64::MAX).pack();
    assert_eq!(unbounded.len(), 116);
    match SwapInstruction::unpack(&unbounded).unwrap() {
        SwapInstruction::CreatePool(c) => assert_eq!(c.max_create_fee_lamports, u64::MAX),
        _ => panic!("not CreatePool"),
    }
    let bounded = make(1_000_000_000).pack();
    assert_eq!(bounded.len(), 124);
    assert_eq!(&bounded[..116], &unbounded[..]);
    match SwapInstruction::unpack(&bounded).unwrap() {
        SwapInstruction::CreatePool(c) => assert_eq!(c.max_create_fee_lamports, 1_000_000_000),
        _ => panic!("not CreatePool"),
    }
    assert_eq!(SwapInstruction::unpack(&bounded).unwrap().pack(), bounded);
    for len in (117..124).chain([125]) {
        let mut data = bounded.clone();
        data.resize(len, 0);
        assert_eq!(
            SwapInstruction::unpack(&data).unwrap_err(),
            ProgramError::InvalidAccountData,
            "length {len}"
        );
    }
}
