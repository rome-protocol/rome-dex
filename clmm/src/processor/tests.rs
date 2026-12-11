use super::*;

const MAX_FEE_PIPS: u32 = 100_000;

#[test]
fn token_program_pinned_to_spl() {
    assert!(check_token_program(&solana_program::pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")).is_ok());
    let err = check_token_program(&Pubkey::new_unique()).unwrap_err();
    assert_eq!(err, ClmmError::IncorrectTokenProgram.into());
}

#[test]
fn pool_params_domain() {
    assert!(check_pool_params(3000, 64, 1 << 64).is_ok());
    assert!(check_pool_params(0, 1, MIN_SQRT_PRICE).is_err(), "zero-fee pool no longer allowed: not in the table");
    assert_eq!(
        check_pool_params(MAX_FEE_PIPS + 1, 64, 1 << 64).unwrap_err(),
        ClmmError::InvalidParams.into()
    );
    assert_eq!(
        check_pool_params(3000, 0, 1 << 64).unwrap_err(),
        ClmmError::InvalidParams.into()
    );
    assert_eq!(
        check_pool_params(3000, 64, MAX_SQRT_PRICE + 1).unwrap_err(),
        ClmmError::SqrtPriceOutOfBounds.into()
    );
    assert!(check_pool_params(3000, 1, 1 << 64).is_err(), "spacing 1 at the 0.30% tier");
    assert!(check_pool_params(499, 8, 1 << 64).is_err(), "fee not in the table");
}

#[test]
fn limit_defaults_to_band_edge() {
    assert_eq!(default_limit(true, 0), MIN_SQRT_PRICE);
    assert_eq!(default_limit(false, 0), MAX_SQRT_PRICE);
    assert_eq!(default_limit(true, 42), 42);
}

// ── an account must have exactly its type's length ───────────────

use {
    crate::state::{
        pack_tick_array_header, set_tick, tick_array_count, Position, Tick, BITMAP_LEN,
        MIN_TIER_SPACING, POOL_LEN, POSITION_LEN, TICK_ARRAY_LEN, TICK_ARRAY_SEED,
    },
    solana_program::{account_info::AccountInfo, program_error::ProgramError, system_program},
};

#[derive(Clone)]
struct Acct {
    key: Pubkey,
    owner: Pubkey,
    signer: bool,
    lamports: u64,
    data: Vec<u8>,
}

impl Acct {
    fn new(owner: Pubkey, signer: bool, data: Vec<u8>) -> Self {
        Acct { key: Pubkey::new_unique(), owner, signer, lamports: 1_000_000, data }
    }

    fn info(&mut self) -> AccountInfo<'_> {
        AccountInfo::new(
            &self.key,
            self.signer,
            true,
            &mut self.lamports,
            &mut self.data,
            &self.owner,
            false,
            0,
        )
    }
}

impl Acct {
    /// `info` over data led by the 8 bytes `AccountInfo::resize` writes the length into.
    fn info_resizable(&mut self) -> AccountInfo<'_> {
        AccountInfo::new(&self.key, self.signer, true, &mut self.lamports, &mut self.data[8..], &self.owner, false, 0)
    }
}

fn pool_bytes() -> Vec<u8> {
    let mut data = vec![0u8; POOL_LEN];
    Pool {
        is_initialized: true,
        tick_spacing: 64,
        fee_pips: 3000,
        sqrt_price: 1 << 64,
        ..Pool::default()
    }
    .pack(&mut data);
    data
}

fn position_bytes() -> Vec<u8> {
    let mut data = vec![0u8; POSITION_LEN];
    Position { is_initialized: true, ..Position::default() }.pack(&mut data);
    data
}

/// A tick array whose bytes also decode as a pool with a nonzero tick spacing.
fn tick_array_bytes() -> Vec<u8> {
    let mut data = vec![0u8; TICK_ARRAY_LEN];
    pack_tick_array_header(&mut data, 255, &Pubkey::new_unique(), 0);
    let t = Tick { fee_growth_outside_0: 1, ..Tick::default() };
    set_tick(&mut data, 0, 64, 64, &t).unwrap();
    data
}

#[test]
fn closing_a_position_hands_the_account_back_to_the_system_program() {
    let id = Pubkey::new_unique();
    let mut owner = Acct::new(system_program::id(), true, vec![]);
    let mut data = vec![0u8; 8 + POSITION_LEN];
    Position { is_initialized: true, owner: owner.key, ..Position::default() }.pack(&mut data[8..]);
    let mut position = Acct::new(id, false, data);
    Processor::process(&id, &[position.info_resizable(), owner.info()], &[6]).unwrap();
    assert_eq!(position.lamports, 0);
    assert_eq!(owner.lamports, 2_000_000);
    assert_eq!(position.owner, system_program::id());
}

#[test]
fn load_pool_requires_the_exact_pool_length() {
    let id = Pubkey::new_unique();
    let mut pool = Acct::new(id, false, pool_bytes());
    assert!(Processor::load_pool(&id, &pool.info()).is_ok());
    let mut padded = pool_bytes();
    padded.push(0);
    for data in [tick_array_bytes(), padded, position_bytes()] {
        let mut wrong = Acct::new(id, false, data);
        assert_eq!(
            Processor::load_pool(&id, &wrong.info()).unwrap_err(),
            ProgramError::InvalidAccountData
        );
    }
}

#[test]
fn load_position_requires_the_exact_position_length() {
    let id = Pubkey::new_unique();
    let mut position = Acct::new(id, false, position_bytes());
    assert!(Processor::load_position(&id, &position.info()).is_ok());
    for data in [pool_bytes(), tick_array_bytes()] {
        let mut wrong = Acct::new(id, false, data);
        assert_eq!(
            Processor::load_position(&id, &wrong.info()).unwrap_err(),
            ProgramError::InvalidAccountData
        );
    }
}

/// A tick array at `start` of `pool`, at its real PDA.
fn array_at(id: &Pubkey, pool: &Pubkey, start: i32) -> Acct {
    let (key, bump) = Pubkey::find_program_address(
        &[TICK_ARRAY_SEED, pool.as_ref(), &start.to_le_bytes()],
        id,
    );
    let mut data = vec![0u8; TICK_ARRAY_LEN];
    pack_tick_array_header(&mut data, bump, pool, start);
    let mut acct = Acct::new(*id, false, data);
    acct.key = key;
    acct
}

#[test]
fn checked_array_data_requires_the_exact_array_length() {
    let id = Pubkey::new_unique();
    let mut pool = Acct::new(id, false, pool_bytes());
    let mut array = array_at(&id, &pool.key, 0);
    let mut data = array.data.clone();
    assert!(Processor::checked_array_data(&id, &pool.info(), &array.info()).is_ok());
    data.push(0);
    for data in [data, pool_bytes(), position_bytes()] {
        let mut wrong = Acct::new(id, false, data);
        assert_eq!(
            Processor::checked_array_data(&id, &pool.info(), &wrong.info()).err(),
            Some(ProgramError::InvalidAccountData)
        );
    }
}

#[test]
fn checked_array_data_requires_the_pda_of_its_own_header() {
    let id = Pubkey::new_unique();
    let mut pool = Acct::new(id, false, pool_bytes());
    let other_pool = Pubkey::new_unique();
    // The right PDA for another pool, another start, and an address that is no PDA of the header.
    let mut wrong_pool = array_at(&id, &other_pool, 0);
    let mut moved = array_at(&id, &pool.key, 0);
    pack_tick_array_header(&mut moved.data, 255, &pool.key, 5632);
    let mut stray = array_at(&id, &pool.key, 0);
    stray.key = Pubkey::new_unique();
    assert_eq!(
        Processor::checked_array_data(&id, &pool.info(), &wrong_pool.info()).err(),
        Some(ClmmError::InvalidTokenAccount.into())
    );
    for bad in [&mut moved, &mut stray] {
        assert_eq!(
            Processor::checked_array_data(&id, &pool.info(), &bad.info()).err(),
            Some(ClmmError::AddressMismatch.into())
        );
    }
}

#[test]
fn every_pool_tier_fits_the_bitmap() {
    for (_, spacing) in POOL_TIERS {
        assert!(tick_array_count(*spacing) <= BITMAP_LEN * 8, "spacing {spacing}");
    }
    assert_eq!(POOL_TIERS.iter().map(|t| t.1).min(), Some(MIN_TIER_SPACING));
}

fn run(id: &Pubkey, data: &[u8], accts: &mut [&mut Acct]) -> ProgramResult {
    let infos: Vec<AccountInfo> = accts.iter_mut().map(|a| a.info()).collect();
    Processor::process(id, &infos, data)
}

fn token_program_acct() -> Acct {
    let mut token = Acct::new(system_program::id(), false, vec![]);
    token.key = spl_token::id();
    token
}

#[test]
fn tick_array_as_pool_is_refused_by_init_tick_array() {
    let id = Pubkey::new_unique();
    let mut pool = Acct::new(id, false, tick_array_bytes());
    let mut array = Acct::new(system_program::id(), false, vec![]);
    let mut payer = Acct::new(system_program::id(), true, vec![]);
    let mut sys = Acct::new(system_program::id(), false, vec![]);
    let mut data = vec![1u8];
    data.extend_from_slice(&0i32.to_le_bytes());
    data.push(255);
    let err = run(&id, &data, &mut [&mut pool, &mut array, &mut payer, &mut sys]).unwrap_err();
    assert_eq!(err, ProgramError::InvalidAccountData);
}

#[test]
fn tick_array_as_pool_is_refused_by_swap() {
    let id = Pubkey::new_unique();
    let mut pool = Acct::new(id, false, tick_array_bytes());
    let mut authority = Acct::new(system_program::id(), true, vec![]);
    let mut src = Acct::new(spl_token::id(), false, vec![]);
    let mut dst = Acct::new(spl_token::id(), false, vec![]);
    let mut v0 = Acct::new(spl_token::id(), false, vec![]);
    let mut v1 = Acct::new(spl_token::id(), false, vec![]);
    let mut token = token_program_acct();
    let mut array = Acct::new(id, false, tick_array_bytes());
    let mut data = vec![7u8, 1];
    data.extend_from_slice(&1u64.to_le_bytes());
    data.extend_from_slice(&0u64.to_le_bytes());
    data.extend_from_slice(&0u128.to_le_bytes());
    let err = run(
        &id,
        &data,
        &mut [&mut pool, &mut authority, &mut src, &mut dst, &mut v0, &mut v1, &mut token, &mut array],
    )
    .unwrap_err();
    assert_eq!(err, ProgramError::InvalidAccountData);
}

#[test]
fn wrong_account_types_are_refused_by_increase_liquidity() {
    let id = Pubkey::new_unique();
    let mut data = vec![3u8];
    data.extend_from_slice(&1u128.to_le_bytes());
    data.extend_from_slice(&u64::MAX.to_le_bytes());
    data.extend_from_slice(&u64::MAX.to_le_bytes());
    // (pool account, position account): a tick array as the pool, a pool and a tick array as the position.
    for (pool_data, position_data) in [
        (tick_array_bytes(), position_bytes()),
        (pool_bytes(), pool_bytes()),
        (pool_bytes(), tick_array_bytes()),
    ] {
        let mut pool = Acct::new(id, false, pool_data);
        let mut position = Acct::new(id, false, position_data);
        let mut owner = Acct::new(system_program::id(), true, vec![]);
        let mut a0 = Acct::new(spl_token::id(), false, vec![]);
        let mut a1 = Acct::new(spl_token::id(), false, vec![]);
        let mut v0 = Acct::new(spl_token::id(), false, vec![]);
        let mut v1 = Acct::new(spl_token::id(), false, vec![]);
        let mut token = token_program_acct();
        let mut lo = Acct::new(id, false, tick_array_bytes());
        let mut hi = Acct::new(id, false, tick_array_bytes());
        let err = run(
            &id,
            &data,
            &mut [
                &mut pool, &mut position, &mut owner, &mut a0, &mut a1, &mut v0, &mut v1,
                &mut token, &mut lo, &mut hi,
            ],
        )
        .unwrap_err();
        assert_eq!(err, ProgramError::InvalidAccountData);
    }
}

fn set_price_data(sqrt_price: u128) -> Vec<u8> {
    let mut data = vec![8u8];
    data.extend_from_slice(&sqrt_price.to_le_bytes());
    data
}

#[test]
fn set_price_moves_an_empty_pool_with_no_signer() {
    let id = Pubkey::new_unique();
    let mut pool = Acct::new(id, false, pool_bytes());
    run(&id, &set_price_data(MIN_SQRT_PRICE), &mut [&mut pool]).unwrap();
    let state = Pool::unpack(&pool.data).unwrap();
    assert_eq!((state.sqrt_price, state.current_tick), (MIN_SQRT_PRICE, MIN_TICK));
    run(&id, &set_price_data(1 << 64), &mut [&mut pool]).unwrap();
    let state = Pool::unpack(&pool.data).unwrap();
    assert_eq!((state.sqrt_price, state.current_tick), (1 << 64, 0));
    assert_eq!((state.fee_pips, state.tick_spacing), (3000, 64), "nothing else changes");
}

#[test]
fn set_price_is_refused_for_a_funded_pool_a_foreign_pool_and_the_old_layout() {
    let id = Pubkey::new_unique();
    let mut funded = pool_bytes();
    Pool { position_liquidity: 1, ..Pool::unpack(&funded).unwrap() }.pack(&mut funded);
    let mut pool = Acct::new(id, false, funded.clone());
    assert_eq!(
        run(&id, &set_price_data(1 << 65), &mut [&mut pool]).unwrap_err(),
        ClmmError::InvalidParams.into()
    );
    assert_eq!(pool.data, funded, "a refused call changes nothing");

    let mut foreign = Acct::new(Pubkey::new_unique(), false, pool_bytes());
    assert_eq!(
        run(&id, &set_price_data(1 << 65), &mut [&mut foreign]).unwrap_err(),
        ProgramError::IllegalOwner
    );
    let mut old = Acct::new(id, false, pool_bytes()[..204].to_vec());
    assert_eq!(
        run(&id, &set_price_data(1 << 65), &mut [&mut old]).unwrap_err(),
        ProgramError::InvalidAccountData
    );
}

/// A pool and the accounts a swap needs around it, with the pool's vaults matching the vault accounts.
struct SwapRig {
    id: Pubkey,
    pool: Acct,
    authority: Acct,
    src: Acct,
    dst: Acct,
    v0: Acct,
    v1: Acct,
    token: Acct,
}

impl SwapRig {
    fn new() -> Self {
        let id = Pubkey::new_unique();
        let v0 = Acct::new(spl_token::id(), false, vec![]);
        let v1 = Acct::new(spl_token::id(), false, vec![]);
        let mut data = vec![0u8; POOL_LEN];
        Pool {
            is_initialized: true,
            tick_spacing: 64,
            fee_pips: 3000,
            sqrt_price: 1 << 64,
            vault_0: v0.key,
            vault_1: v1.key,
            ..Pool::default()
        }
        .pack(&mut data);
        SwapRig {
            id,
            pool: Acct::new(id, false, data),
            authority: Acct::new(system_program::id(), true, vec![]),
            src: Acct::new(spl_token::id(), false, vec![]),
            dst: Acct::new(spl_token::id(), false, vec![]),
            v0,
            v1,
            token: token_program_acct(),
        }
    }

    /// Run a zero-for-one swap of 1 unit to the band edge with these tick-array accounts.
    fn swap(&mut self, arrays: &mut [&mut Acct]) -> ProgramResult {
        let mut data = vec![7u8, 1];
        data.extend_from_slice(&1u64.to_le_bytes());
        data.extend_from_slice(&0u64.to_le_bytes());
        data.extend_from_slice(&0u128.to_le_bytes());
        let mut all: Vec<&mut Acct> = vec![
            &mut self.pool, &mut self.authority, &mut self.src, &mut self.dst, &mut self.v0,
            &mut self.v1, &mut self.token,
        ];
        for a in arrays.iter_mut() {
            all.push(a);
        }
        run(&self.id, &data, &mut all)
    }
}

#[test]
fn swap_with_no_tick_array_moves_a_pool_that_holds_no_initialized_tick() {
    let mut rig = SwapRig::new();
    rig.swap(&mut []).unwrap();
    let state = Pool::unpack(&rig.pool.data).unwrap();
    assert_eq!((state.sqrt_price, state.current_tick), (MIN_SQRT_PRICE, MIN_TICK));
    assert_eq!(state.liquidity, 0);
}

#[test]
fn swap_refuses_a_missing_array_that_its_bit_demands() {
    let mut rig = SwapRig::new();
    let mut state = Pool::unpack(&rig.pool.data).unwrap();
    state.set_array_initialized(-5632, true).unwrap();
    state.pack(&mut rig.pool.data);
    assert_eq!(rig.swap(&mut []).unwrap_err(), ClmmError::InvalidTickArraySequence.into());
}

#[test]
fn swap_takes_at_most_three_distinct_tick_arrays() {
    let mut rig = SwapRig::new();
    let pool_key = rig.pool.key;
    let id = rig.id;
    let mut four: Vec<Acct> = (0..4).map(|k| array_at(&id, &pool_key, -k * 5632)).collect();
    let mut refs: Vec<&mut Acct> = four.iter_mut().collect();
    assert_eq!(rig.swap(&mut refs).unwrap_err(), ClmmError::InvalidTickArraySequence.into());
    let mut three: Vec<Acct> = (0..3).map(|k| array_at(&id, &pool_key, -k * 5632)).collect();
    let mut refs: Vec<&mut Acct> = three.iter_mut().collect();
    rig.swap(&mut refs).expect("three arrays are allowed even when the path needs none");
}

#[test]
fn swap_refuses_the_same_array_twice_not_only_side_by_side() {
    let mut rig = SwapRig::new();
    let (pool_key, id) = (rig.pool.key, rig.id);
    let mut a = array_at(&id, &pool_key, 0);
    let mut b = array_at(&id, &pool_key, -5632);
    let mut again = array_at(&id, &pool_key, 0);
    assert_eq!(a.key, again.key);
    assert_eq!(
        rig.swap(&mut [&mut a, &mut b, &mut again]).unwrap_err(),
        ClmmError::InvalidTickArraySequence.into()
    );
}

mod guards;
mod lean_state;
