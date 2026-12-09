use super::*;

#[test]
fn init_pool_roundtrip() {
    let mut d = vec![0u8, 253];
    d.extend_from_slice(&3000u32.to_le_bytes());
    d.extend_from_slice(&64u16.to_le_bytes());
    d.extend_from_slice(&(1u128 << 64).to_le_bytes());
    assert_eq!(
        ClmmInstruction::unpack(&d).unwrap(),
        ClmmInstruction::InitPool {
            bump: 253,
            fee_pips: 3000,
            tick_spacing: 64,
            sqrt_price: 1 << 64,
        }
    );
}

#[test]
fn init_tick_array_negative_start() {
    let mut d = vec![1u8];
    d.extend_from_slice(&(-5632i32).to_le_bytes());
    d.push(255);
    assert_eq!(
        ClmmInstruction::unpack(&d).unwrap(),
        ClmmInstruction::InitTickArray { start_tick_index: -5632, bump: 255 }
    );
}

#[test]
fn open_position_roundtrip() {
    let mut d = vec![2u8];
    d.extend_from_slice(&(-128i32).to_le_bytes());
    d.extend_from_slice(&128i32.to_le_bytes());
    d.push(254);
    assert_eq!(
        ClmmInstruction::unpack(&d).unwrap(),
        ClmmInstruction::OpenPosition { tick_lower: -128, tick_upper: 128, bump: 254 }
    );
}

#[test]
fn liquidity_tags_share_layout() {
    let mut d = vec![3u8];
    d.extend_from_slice(&(1u128 << 80).to_le_bytes());
    d.extend_from_slice(&111u64.to_le_bytes());
    d.extend_from_slice(&222u64.to_le_bytes());
    assert_eq!(
        ClmmInstruction::unpack(&d).unwrap(),
        ClmmInstruction::IncreaseLiquidity {
            liquidity_delta: 1 << 80,
            amount_0_max: 111,
            amount_1_max: 222,
        }
    );
    d[0] = 4;
    assert_eq!(
        ClmmInstruction::unpack(&d).unwrap(),
        ClmmInstruction::DecreaseLiquidity {
            liquidity_delta: 1 << 80,
            amount_0_min: 111,
            amount_1_min: 222,
        }
    );
}

#[test]
fn swap_roundtrip_and_bad_bool() {
    let mut d = vec![7u8, 1];
    d.extend_from_slice(&1_000_000u64.to_le_bytes());
    d.extend_from_slice(&990_000u64.to_le_bytes());
    d.extend_from_slice(&0u128.to_le_bytes());
    assert_eq!(
        ClmmInstruction::unpack(&d).unwrap(),
        ClmmInstruction::Swap {
            zero_for_one: true,
            amount_in: 1_000_000,
            min_amount_out: 990_000,
            sqrt_price_limit: 0,
        }
    );
    d[1] = 2;
    assert!(ClmmInstruction::unpack(&d).is_err());
}

#[test]
fn simple_tags() {
    assert_eq!(ClmmInstruction::unpack(&[5]).unwrap(), ClmmInstruction::Collect);
    assert_eq!(ClmmInstruction::unpack(&[6]).unwrap(), ClmmInstruction::ClosePosition);
}

#[test]
fn empty_unknown_truncated_rejected() {
    assert!(ClmmInstruction::unpack(&[]).is_err());
    assert!(ClmmInstruction::unpack(&[9]).is_err());
    assert!(ClmmInstruction::unpack(&[0, 1, 2]).is_err());
    assert!(ClmmInstruction::unpack(&[7, 1, 2]).is_err());
}

/// Golden-vector fixtures shared with the Solidity `RomeClmmRouter`
/// recorder tests (contracts/test/vectors/*.hex) — a mismatch here means
/// the router encodes a different Swap instruction than this program
/// parses, independent of which side is "wrong". CLMM has unpack only
/// (no on-chain pack needed), so this only pins the unpack direction.
#[test]
fn golden_vectors() {
    fn decode_hex_vector(s: &str) -> Vec<u8> {
        let s = s.trim().trim_start_matches("0x");
        (0..s.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
            .collect()
    }

    let zero_for_one = decode_hex_vector(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../contracts/test/vectors/clmm_swap_zero_for_one.hex"
    )));
    assert_eq!(
        ClmmInstruction::unpack(&zero_for_one).unwrap(),
        ClmmInstruction::Swap {
            zero_for_one: true,
            amount_in: 0x0102030405060708,
            min_amount_out: 0x1112131415161718,
            sqrt_price_limit: 0x2122232425262728292a2b2c2d2e2f30,
        }
    );

    let one_for_zero = decode_hex_vector(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../contracts/test/vectors/clmm_swap_one_for_zero.hex"
    )));
    assert_eq!(
        ClmmInstruction::unpack(&one_for_zero).unwrap(),
        ClmmInstruction::Swap {
            zero_for_one: false,
            amount_in: 0x3132333435363738,
            min_amount_out: 0x4142434445464748,
            sqrt_price_limit: 0x5152535455565758595a5b5c5d5e5f60,
        }
    );
}

#[test]
fn set_price_roundtrip() {
    let mut d = vec![8u8];
    d.extend_from_slice(&(1u128 << 64).to_le_bytes());
    assert_eq!(
        ClmmInstruction::unpack(&d).unwrap(),
        ClmmInstruction::SetPrice { sqrt_price: 1 << 64 }
    );
    assert!(ClmmInstruction::unpack(&d[..16]).is_err(), "short data is refused");
}
