mod overflow_canary {
    /// Asserts the RELEASE profile has overflow-checks on. Host tests run in
    /// debug, where checks are on by default, so this is vacuous under
    /// `cargo test` and only meaningful under `cargo test --release` — which is
    /// the profile `cargo build-sbf` uses for the deployed artefact.
    #[test]
    fn release_profile_has_overflow_checks() {
        let r = std::panic::catch_unwind(|| {
            let x: u64 = std::hint::black_box(u64::MAX);
            std::hint::black_box(x + 1)
        });
        assert!(r.is_err(), "u64::MAX + 1 wrapped silently: overflow-checks are OFF in this profile");
    }
}

mod dex_id_tests {
    use crate::*;

    #[cfg(not(feature = "mainnet"))]
    #[test]
    fn default_build_pins_the_devnet_dex() {
        assert_eq!(DEX_PROGRAM_ID.to_string(), "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey");
    }

    #[cfg(feature = "mainnet")]
    #[test]
    fn mainnet_build_pins_the_mainnet_dex() {
        assert_eq!(DEX_PROGRAM_ID, MAINNET_DEX_PROGRAM_ID);
        assert_ne!(DEX_PROGRAM_ID.to_string(), "6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey");
    }

    #[test]
    fn mainnet_dex_id_is_the_operators_key() {
        assert_eq!(MAINNET_DEX_PROGRAM_ID.to_string(), "396y8Z3JwZ24mJ14uzbsFNsLRvPd4SkG7kicRu3MkZFN");
    }

    // Fails while MAINNET_DEX_PROGRAM_ID is still the placeholder.
    #[cfg(feature = "mainnet")]
    #[test]
    fn mainnet_dex_id_is_filled_in() {
        assert!(!is_unset(&MAINNET_DEX_PROGRAM_ID_BYTES), "fill in MAINNET_DEX_PROGRAM_ID before a mainnet build");
    }

    #[test]
    fn the_placeholder_is_all_zero_and_a_real_id_is_not() {
        assert!(is_unset(&[0u8; 32]));
        let mut id = [0u8; 32];
        id[31] = 1;
        assert!(!is_unset(&id));
    }
}
