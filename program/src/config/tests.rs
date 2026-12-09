use super::*;

const TEST_ADMIN: Pubkey = Pubkey::new_from_array([9u8; 32]);
const TEST_PENDING: Pubkey = Pubkey::new_from_array([8u8; 32]);
const TEST_TREASURY: Pubkey = Pubkey::new_from_array([7u8; 32]);
const TEST_FEE: u64 = 1_000_000_000;

/// Pins the offset table exactly — clients read these offsets
/// directly.
#[test]
fn protocol_config_offsets_pinned() {
    assert_eq!(ProtocolConfig::LEN, 106);
    assert_eq!(ProtocolConfig::LEN_V1, 98);

    let config = ProtocolConfig {
        version: CONFIG_VERSION,
        admin: TEST_ADMIN,
        pending_admin: TEST_PENDING,
        treasury: TEST_TREASURY,
        pool_creation_mode: MODE_ADMIN_ONLY,
        create_fee_lamports: TEST_FEE,
    };
    let mut packed = [0u8; ProtocolConfig::LEN];
    config.pack_into_slice(&mut packed);

    assert_eq!(packed[0], CONFIG_VERSION);
    assert_eq!(&packed[1..33], TEST_ADMIN.as_ref());
    assert_eq!(&packed[33..65], TEST_PENDING.as_ref());
    assert_eq!(&packed[65..97], TEST_TREASURY.as_ref());
    assert_eq!(packed[97], MODE_ADMIN_ONLY);
    assert_eq!(&packed[98..106], &TEST_FEE.to_le_bytes());

    let unpacked = ProtocolConfig::unpack_from_slice(&packed).unwrap();
    assert_eq!(unpacked, config);
}

/// Golden vector shared with the JS config decoder
/// — packs a FIXED ProtocolConfig
/// fixture and writes the 106-byte buffer to
/// `contracts/test/vectors/dex_protocol_config.hex`. Generated from this
/// struct, not hand-authored.
#[test]
fn golden_vector_protocol_config() {
    let config = ProtocolConfig {
        version: CONFIG_VERSION,
        admin: TEST_ADMIN,
        pending_admin: TEST_PENDING,
        treasury: TEST_TREASURY,
        pool_creation_mode: MODE_ADMIN_ONLY,
        create_fee_lamports: TEST_FEE,
    };
    let mut packed = [0u8; ProtocolConfig::LEN];
    config.pack_into_slice(&mut packed);

    let hex = format!("0x{}", packed.iter().map(|b| format!("{b:02x}")).collect::<String>());
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../contracts/test/vectors/dex_protocol_config.hex"
    );
    std::fs::write(path, &hex).expect("write dex_protocol_config.hex");

    let read_back = std::fs::read_to_string(path).unwrap();
    assert_eq!(read_back, hex);
}

#[test]
fn protocol_config_is_initialized_gate() {
    let mut config = ProtocolConfig {
        version: 0,
        admin: TEST_ADMIN,
        pending_admin: Pubkey::default(),
        treasury: TEST_TREASURY,
        pool_creation_mode: MODE_ADMIN_ONLY,
        create_fee_lamports: TEST_FEE,
    };
    assert!(!config.is_initialized());
    config.version = CONFIG_VERSION;
    assert!(config.is_initialized());
    config.version = 2; // any other byte — greenfield, never produced
    assert!(!config.is_initialized());
}

#[test]
fn protocol_config_is_permissionless_fail_closed() {
    let mut config = ProtocolConfig {
        version: CONFIG_VERSION,
        admin: TEST_ADMIN,
        pending_admin: Pubkey::default(),
        treasury: TEST_TREASURY,
        pool_creation_mode: MODE_ADMIN_ONLY,
        create_fee_lamports: TEST_FEE,
    };
    assert!(!config.is_permissionless());
    config.pool_creation_mode = MODE_PERMISSIONLESS;
    assert!(config.is_permissionless());
    // Unknown mode falls to the restrictive branch — no third arm.
    config.pool_creation_mode = 7;
    assert!(!config.is_permissionless());
}

/// A 98-byte (v1) account has no fee field and reads fee 0; the head is
/// read unchanged.
#[test]
fn v1_98_byte_account_reads_fee_zero() {
    let config = ProtocolConfig {
        version: CONFIG_VERSION,
        admin: TEST_ADMIN,
        pending_admin: TEST_PENDING,
        treasury: TEST_TREASURY,
        pool_creation_mode: MODE_PERMISSIONLESS,
        create_fee_lamports: TEST_FEE,
    };
    let mut full = [0u8; ProtocolConfig::LEN];
    config.pack_into_slice(&mut full);
    let v1 = ProtocolConfig::unpack_from_slice(&full[..ProtocolConfig::LEN_V1]).unwrap();
    assert_eq!(v1.create_fee_lamports, 0);
    assert_eq!(v1.admin, TEST_ADMIN);
    assert_eq!(v1.treasury, TEST_TREASURY);
    assert_eq!(v1.pool_creation_mode, MODE_PERMISSIONLESS);
    // Anything shorter than the v1 head is not a config.
    assert!(ProtocolConfig::unpack_from_slice(&full[..97]).is_err());
}

/// `store` writes the head only into a 98-byte account (never past the end) and the fee too
/// into a 106-byte one.
#[test]
fn store_adapts_to_account_length() {
    let config = ProtocolConfig {
        version: CONFIG_VERSION,
        admin: TEST_ADMIN,
        pending_admin: TEST_PENDING,
        treasury: TEST_TREASURY,
        pool_creation_mode: MODE_ADMIN_ONLY,
        create_fee_lamports: TEST_FEE,
    };
    let mut v1 = [0u8; ProtocolConfig::LEN_V1];
    config.store(&mut v1).unwrap();
    let read = ProtocolConfig::unpack_from_slice(&v1).unwrap();
    assert_eq!(read.create_fee_lamports, 0);
    assert_eq!(read.admin, TEST_ADMIN);

    let mut v2 = [0u8; ProtocolConfig::LEN];
    config.store(&mut v2).unwrap();
    assert_eq!(ProtocolConfig::unpack_from_slice(&v2).unwrap(), config);

    let mut short = [0u8; 97];
    assert!(config.store(&mut short).is_err());
}
