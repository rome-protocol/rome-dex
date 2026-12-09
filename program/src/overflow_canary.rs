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
