//! Instruction processing: account validation around [`crate::engine`].
//!
//! The token program is pinned to SPL Token, every vault, position and tick array is matched
//! against program-owned state, and state is packed before any token CPI.

use {
    crate::{
        curve::tick_math::{
            get_tick_at_sqrt_price, MAX_SQRT_PRICE, MAX_TICK, MIN_SQRT_PRICE, MIN_TICK,
        },
        engine::{self, ArrayRefMut},
        error::ClmmError,
        instruction::ClmmInstruction,
        state::{
            check_tick, pack_tick_array_header, tick_array_start_index, unpack_tick_array_header,
            Pool, Position, BITMAP_LEN, POOL_LEN, POOL_SEED, POSITION_LEN, POSITION_SEED,
            TICK_ARRAY_LEN, TICK_ARRAY_SEED, TICK_ARRAY_SIZE,
        },
    },
    solana_program::{
        account_info::{next_account_info, AccountInfo},
        entrypoint::ProgramResult,
        program::{invoke, invoke_signed},
        program_error::ProgramError,
        program_pack::Pack,
        pubkey::Pubkey,
        rent::Rent,
        system_instruction, system_program,
        sysvar::Sysvar,
    },
};

/// The SPL Associated Token Account program.
pub const ATA_PROGRAM_ID: Pubkey =
    solana_program::pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

/// Permitted `(fee_pips, tick_spacing)` pairs; spacing is not in the pool seed, so this table fixes it per fee.
const POOL_TIERS: &[(u32, u16)] = &[(500, 8), (3000, 64), (10000, 128)];

/// Tick arrays one swap may carry; a path that needs more stops with `InvalidTickArraySequence`.
const MAX_SWAP_ARRAYS: usize = 3;

/// CLMM instruction processor.
pub struct Processor;

impl Processor {
    /// Route an instruction to its handler.
    pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
        match ClmmInstruction::unpack(data)? {
            ClmmInstruction::InitPool { bump, fee_pips, tick_spacing, sqrt_price } => {
                Self::init_pool(program_id, accounts, bump, fee_pips, tick_spacing, sqrt_price)
            }
            ClmmInstruction::InitTickArray { start_tick_index, bump } => {
                Self::init_tick_array(program_id, accounts, start_tick_index, bump)
            }
            ClmmInstruction::OpenPosition { tick_lower, tick_upper, bump } => {
                Self::open_position(program_id, accounts, tick_lower, tick_upper, bump)
            }
            ClmmInstruction::IncreaseLiquidity { liquidity_delta, amount_0_max, amount_1_max } => {
                Self::modify_liquidity(
                    program_id,
                    accounts,
                    i128::try_from(liquidity_delta).map_err(|_| ClmmError::InvalidParams)?,
                    amount_0_max,
                    amount_1_max,
                )
            }
            ClmmInstruction::DecreaseLiquidity { liquidity_delta, amount_0_min, amount_1_min } => {
                let delta = i128::try_from(liquidity_delta)
                    .map_err(|_| ClmmError::InvalidParams)?
                    .checked_neg()
                    .ok_or(ClmmError::InvalidParams)?;
                Self::modify_liquidity(program_id, accounts, delta, amount_0_min, amount_1_min)
            }
            ClmmInstruction::Collect => Self::collect(program_id, accounts),
            ClmmInstruction::ClosePosition => Self::close_position(program_id, accounts),
            ClmmInstruction::Swap { zero_for_one, amount_in, min_amount_out, sqrt_price_limit } => {
                Self::swap(
                    program_id,
                    accounts,
                    zero_for_one,
                    amount_in,
                    min_amount_out,
                    sqrt_price_limit,
                )
            }
            ClmmInstruction::SetPrice { sqrt_price } => Self::set_price(program_id, accounts, sqrt_price),
        }
    }

    fn init_pool(
        program_id: &Pubkey,
        accounts: &[AccountInfo],
        bump: u8,
        fee_pips: u32,
        tick_spacing: u16,
        sqrt_price: u128,
    ) -> ProgramResult {
        let it = &mut accounts.iter();
        let pool_ai = next_account_info(it)?;
        let mint_0_ai = next_account_info(it)?;
        let mint_1_ai = next_account_info(it)?;
        let vault_0_ai = next_account_info(it)?;
        let vault_1_ai = next_account_info(it)?;
        let payer_ai = next_account_info(it)?;
        let system_program_ai = next_account_info(it)?;

        if !payer_ai.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }
        check_pool_params(fee_pips, tick_spacing, sqrt_price)?;
        // Canonical mint order: one pool per pair and fee.
        if mint_0_ai.key.as_ref() >= mint_1_ai.key.as_ref() {
            return Err(ClmmError::InvalidParams.into());
        }

        let fee_le = fee_pips.to_le_bytes();
        let seeds: &[&[u8]] =
            &[POOL_SEED, mint_0_ai.key.as_ref(), mint_1_ai.key.as_ref(), &fee_le];
        let (expected, expected_bump) = Pubkey::find_program_address(seeds, program_id);
        if expected != *pool_ai.key || expected_bump != bump {
            return Err(ClmmError::AddressMismatch.into());
        }
        if pool_ai.owner == program_id {
            return Err(ClmmError::AlreadyInitialized.into());
        }

        // Vaults must be the pool PDA's ATAs.
        for (vault_ai, mint_ai) in [(vault_0_ai, mint_0_ai), (vault_1_ai, mint_1_ai)] {
            let (want, _) = Pubkey::find_program_address(
                &[pool_ai.key.as_ref(), spl_token::id().as_ref(), mint_ai.key.as_ref()],
                &ATA_PROGRAM_ID,
            );
            if want != *vault_ai.key {
                return Err(ClmmError::AddressMismatch.into());
            }
            let acct = spl_token::state::Account::unpack(&vault_ai.data.borrow())?;
            if acct.owner != *pool_ai.key || acct.mint != *mint_ai.key {
                return Err(ClmmError::InvalidTokenAccount.into());
            }
        }

        let signer_seeds: &[&[u8]] =
            &[POOL_SEED, mint_0_ai.key.as_ref(), mint_1_ai.key.as_ref(), &fee_le, &[bump]];
        Self::create_pda_account(payer_ai, pool_ai, system_program_ai, program_id, POOL_LEN, signer_seeds)?;

        let pool = Pool {
            is_initialized: true,
            bump,
            mint_0: *mint_0_ai.key,
            mint_1: *mint_1_ai.key,
            vault_0: *vault_0_ai.key,
            vault_1: *vault_1_ai.key,
            fee_pips,
            tick_spacing,
            current_tick: get_tick_at_sqrt_price(sqrt_price)?,
            sqrt_price,
            liquidity: 0,
            fee_growth_global_0: 0,
            fee_growth_global_1: 0,
            position_liquidity: 0,
            tick_array_bitmap: [0; BITMAP_LEN],
        };
        pool.pack(&mut pool_ai.data.borrow_mut());
        Ok(())
    }

    fn set_price(program_id: &Pubkey, accounts: &[AccountInfo], sqrt_price: u128) -> ProgramResult {
        let pool_ai = next_account_info(&mut accounts.iter())?;
        let mut pool = Self::load_pool(program_id, pool_ai)?;
        engine::set_price(&mut pool, sqrt_price)?;
        pool.pack(&mut pool_ai.data.borrow_mut());
        Ok(())
    }

    fn init_tick_array(
        program_id: &Pubkey,
        accounts: &[AccountInfo],
        start_tick_index: i32,
        bump: u8,
    ) -> ProgramResult {
        let it = &mut accounts.iter();
        let pool_ai = next_account_info(it)?;
        let tick_array_ai = next_account_info(it)?;
        let payer_ai = next_account_info(it)?;
        let system_program_ai = next_account_info(it)?;

        if !payer_ai.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }
        let pool = Self::load_pool(program_id, pool_ai)?;
        // Aligned to the array span and overlapping the usable band.
        let span = TICK_ARRAY_SIZE as i32 * pool.tick_spacing as i32;
        if tick_array_start_index(start_tick_index, pool.tick_spacing) != start_tick_index
            || start_tick_index > MAX_TICK
            || start_tick_index + span <= MIN_TICK
        {
            return Err(ClmmError::InvalidParams.into());
        }

        let start_le = start_tick_index.to_le_bytes();
        let seeds: &[&[u8]] = &[TICK_ARRAY_SEED, pool_ai.key.as_ref(), &start_le];
        let (expected, expected_bump) = Pubkey::find_program_address(seeds, program_id);
        if expected != *tick_array_ai.key || expected_bump != bump {
            return Err(ClmmError::AddressMismatch.into());
        }
        if tick_array_ai.owner == program_id {
            return Err(ClmmError::AlreadyInitialized.into());
        }

        let signer_seeds: &[&[u8]] =
            &[TICK_ARRAY_SEED, pool_ai.key.as_ref(), &start_le, &[bump]];
        Self::create_pda_account(
            payer_ai,
            tick_array_ai,
            system_program_ai,
            program_id,
            TICK_ARRAY_LEN,
            signer_seeds,
        )?;
        pack_tick_array_header(
            &mut tick_array_ai.data.borrow_mut(),
            bump,
            pool_ai.key,
            start_tick_index,
        );
        Ok(())
    }

    fn open_position(
        program_id: &Pubkey,
        accounts: &[AccountInfo],
        tick_lower: i32,
        tick_upper: i32,
        bump: u8,
    ) -> ProgramResult {
        let it = &mut accounts.iter();
        let pool_ai = next_account_info(it)?;
        let position_ai = next_account_info(it)?;
        let owner_ai = next_account_info(it)?;
        let payer_ai = next_account_info(it)?;
        let system_program_ai = next_account_info(it)?;

        if !payer_ai.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }
        let pool = Self::load_pool(program_id, pool_ai)?;
        check_tick(tick_lower, pool.tick_spacing)?;
        check_tick(tick_upper, pool.tick_spacing)?;
        if tick_lower >= tick_upper {
            return Err(ClmmError::InvalidTickRange.into());
        }

        let (lower_le, upper_le) = (tick_lower.to_le_bytes(), tick_upper.to_le_bytes());
        let seeds: &[&[u8]] = &[
            POSITION_SEED,
            pool_ai.key.as_ref(),
            owner_ai.key.as_ref(),
            &lower_le,
            &upper_le,
        ];
        let (expected, expected_bump) = Pubkey::find_program_address(seeds, program_id);
        if expected != *position_ai.key || expected_bump != bump {
            return Err(ClmmError::AddressMismatch.into());
        }
        if position_ai.owner == program_id {
            return Err(ClmmError::AlreadyInitialized.into());
        }

        let signer_seeds: &[&[u8]] = &[
            POSITION_SEED,
            pool_ai.key.as_ref(),
            owner_ai.key.as_ref(),
            &lower_le,
            &upper_le,
            &[bump],
        ];
        Self::create_pda_account(
            payer_ai,
            position_ai,
            system_program_ai,
            program_id,
            POSITION_LEN,
            signer_seeds,
        )?;
        let position = Position {
            is_initialized: true,
            bump,
            pool: *pool_ai.key,
            owner: *owner_ai.key,
            tick_lower,
            tick_upper,
            ..Position::default()
        };
        position.pack(&mut position_ai.data.borrow_mut());
        Ok(())
    }

    /// Shared increase and decrease path; the bounds are maximums for an increase, minimums for a decrease.
    fn modify_liquidity(
        program_id: &Pubkey,
        accounts: &[AccountInfo],
        liquidity_delta: i128,
        bound_0: u64,
        bound_1: u64,
    ) -> ProgramResult {
        let it = &mut accounts.iter();
        let pool_ai = next_account_info(it)?;
        let position_ai = next_account_info(it)?;
        let owner_ai = next_account_info(it)?;
        let owner_ata_0_ai = next_account_info(it)?;
        let owner_ata_1_ai = next_account_info(it)?;
        let vault_0_ai = next_account_info(it)?;
        let vault_1_ai = next_account_info(it)?;
        let token_program_ai = next_account_info(it)?;
        let ta_lower_ai = next_account_info(it)?;
        let ta_upper_ai = next_account_info(it)?;

        check_token_program(token_program_ai.key)?;
        let mut pool = Self::load_pool(program_id, pool_ai)?;
        let mut position = Self::load_position(program_id, position_ai)?;
        if !owner_ai.is_signer || *owner_ai.key != position.owner {
            return Err(ClmmError::Unauthorized.into());
        }
        if position.pool != *pool_ai.key
            || *vault_0_ai.key != pool.vault_0
            || *vault_1_ai.key != pool.vault_1
        {
            return Err(ClmmError::InvalidTokenAccount.into());
        }

        // One array may back both bounds.
        let (amount_0, amount_1) = {
            let same = ta_lower_ai.key == ta_upper_ai.key;
            let mut d_lower = Self::checked_array_data(program_id, pool_ai, ta_lower_ai)?;
            let mut d_upper = if same {
                None
            } else {
                Some(Self::checked_array_data(program_id, pool_ai, ta_upper_ai)?)
            };
            let mut window = Vec::with_capacity(2);
            let start = unpack_tick_array_header(&d_lower)?.2;
            window.push(ArrayRefMut { start, data: &mut d_lower[..] });
            if let Some(d) = d_upper.as_mut() {
                let start = unpack_tick_array_header(d)?.2;
                window.push(ArrayRefMut { start, data: &mut d[..] });
            }
            engine::modify_position(&mut pool, &mut position, &mut window, liquidity_delta)?
        };
        let amount_0 = u64::try_from(amount_0).map_err(|_| ClmmError::MathOverflow)?;
        let amount_1 = u64::try_from(amount_1).map_err(|_| ClmmError::MathOverflow)?;

        let within = if liquidity_delta >= 0 {
            amount_0 <= bound_0 && amount_1 <= bound_1
        } else {
            amount_0 >= bound_0 && amount_1 >= bound_1
        };
        if !within {
            return Err(ClmmError::SlippageExceeded.into());
        }

        // State is persisted before any token transfer.
        pool.pack(&mut pool_ai.data.borrow_mut());
        position.pack(&mut position_ai.data.borrow_mut());

        let transfers = [
            (owner_ata_0_ai, vault_0_ai, amount_0),
            (owner_ata_1_ai, vault_1_ai, amount_1),
        ];
        for (owner_ata_ai, vault_ai, amount) in transfers {
            if amount == 0 {
                continue;
            }
            if liquidity_delta >= 0 {
                invoke(
                    &spl_token::instruction::transfer(
                        token_program_ai.key,
                        owner_ata_ai.key,
                        vault_ai.key,
                        owner_ai.key,
                        &[],
                        amount,
                    )?,
                    &[
                        owner_ata_ai.clone(),
                        vault_ai.clone(),
                        owner_ai.clone(),
                        token_program_ai.clone(),
                    ],
                )?;
            } else {
                Self::vault_transfer(
                    &pool,
                    token_program_ai,
                    vault_ai,
                    owner_ata_ai,
                    pool_ai,
                    amount,
                )?;
            }
        }
        Ok(())
    }

    fn collect(program_id: &Pubkey, accounts: &[AccountInfo]) -> ProgramResult {
        let it = &mut accounts.iter();
        let pool_ai = next_account_info(it)?;
        let position_ai = next_account_info(it)?;
        let owner_ai = next_account_info(it)?;
        let owner_ata_0_ai = next_account_info(it)?;
        let owner_ata_1_ai = next_account_info(it)?;
        let vault_0_ai = next_account_info(it)?;
        let vault_1_ai = next_account_info(it)?;
        let token_program_ai = next_account_info(it)?;

        check_token_program(token_program_ai.key)?;
        let pool = Self::load_pool(program_id, pool_ai)?;
        let mut position = Self::load_position(program_id, position_ai)?;
        if !owner_ai.is_signer || *owner_ai.key != position.owner {
            return Err(ClmmError::Unauthorized.into());
        }
        if position.pool != *pool_ai.key
            || *vault_0_ai.key != pool.vault_0
            || *vault_1_ai.key != pool.vault_1
        {
            return Err(ClmmError::InvalidTokenAccount.into());
        }

        let (owed_0, owed_1) = (position.tokens_owed_0, position.tokens_owed_1);
        position.tokens_owed_0 = 0;
        position.tokens_owed_1 = 0;
        position.pack(&mut position_ai.data.borrow_mut());

        if owed_0 > 0 {
            Self::vault_transfer(&pool, token_program_ai, vault_0_ai, owner_ata_0_ai, pool_ai, owed_0)?;
        }
        if owed_1 > 0 {
            Self::vault_transfer(&pool, token_program_ai, vault_1_ai, owner_ata_1_ai, pool_ai, owed_1)?;
        }
        Ok(())
    }

    fn close_position(program_id: &Pubkey, accounts: &[AccountInfo]) -> ProgramResult {
        let it = &mut accounts.iter();
        let position_ai = next_account_info(it)?;
        let owner_ai = next_account_info(it)?;

        let position = Self::load_position(program_id, position_ai)?;
        if !owner_ai.is_signer || *owner_ai.key != position.owner {
            return Err(ClmmError::Unauthorized.into());
        }
        if position.liquidity != 0 || position.tokens_owed_0 != 0 || position.tokens_owed_1 != 0 {
            return Err(ClmmError::InvalidParams.into());
        }
        // Return the rent to the owner and release the account.
        let rent = position_ai.lamports();
        **owner_ai.try_borrow_mut_lamports()? = owner_ai
            .lamports()
            .checked_add(rent)
            .ok_or(ClmmError::MathOverflow)?;
        **position_ai.try_borrow_mut_lamports()? = 0;
        position_ai.resize(0)?;
        position_ai.assign(&system_program::id());
        Ok(())
    }

    fn swap(
        program_id: &Pubkey,
        accounts: &[AccountInfo],
        zero_for_one: bool,
        amount_in: u64,
        min_amount_out: u64,
        sqrt_price_limit: u128,
    ) -> ProgramResult {
        let it = &mut accounts.iter();
        let pool_ai = next_account_info(it)?;
        let authority_ai = next_account_info(it)?;
        let user_src_ai = next_account_info(it)?;
        let user_dst_ai = next_account_info(it)?;
        let vault_0_ai = next_account_info(it)?;
        let vault_1_ai = next_account_info(it)?;
        let token_program_ai = next_account_info(it)?;
        let tick_array_ais: Vec<&AccountInfo> = it.collect();

        check_token_program(token_program_ai.key)?;
        if !authority_ai.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }
        let mut pool = Self::load_pool(program_id, pool_ai)?;
        if *vault_0_ai.key != pool.vault_0 || *vault_1_ai.key != pool.vault_1 {
            return Err(ClmmError::InvalidTokenAccount.into());
        }
        if tick_array_ais.len() > MAX_SWAP_ARRAYS {
            return Err(ClmmError::InvalidTickArraySequence.into());
        }
        // A repeated account would be written back twice from separate copies.
        for (i, a) in tick_array_ais.iter().enumerate() {
            if tick_array_ais[..i].iter().any(|b| b.key == a.key) {
                return Err(ClmmError::InvalidTickArraySequence.into());
            }
        }
        let limit = default_limit(zero_for_one, sqrt_price_limit);

        let outcome = {
            let mut datas = Vec::with_capacity(tick_array_ais.len());
            for ai in &tick_array_ais {
                datas.push(Self::checked_array_data(program_id, pool_ai, ai)?);
            }
            let mut window = Vec::with_capacity(datas.len());
            for d in datas.iter_mut() {
                let start = unpack_tick_array_header(d)?.2;
                window.push(ArrayRefMut { start, data: &mut d[..] });
            }
            engine::swap(&pool, &mut window, zero_for_one, amount_in, limit)?
        };
        if outcome.amount_out < min_amount_out {
            return Err(ClmmError::SlippageExceeded.into());
        }

        // State is persisted before any token transfer.
        pool.sqrt_price = outcome.sqrt_price;
        pool.current_tick = outcome.current_tick;
        pool.liquidity = outcome.liquidity;
        if zero_for_one {
            pool.fee_growth_global_0 = outcome.fee_growth_global_in;
        } else {
            pool.fee_growth_global_1 = outcome.fee_growth_global_in;
        }
        pool.pack(&mut pool_ai.data.borrow_mut());

        let (vault_in_ai, vault_out_ai) = if zero_for_one {
            (vault_0_ai, vault_1_ai)
        } else {
            (vault_1_ai, vault_0_ai)
        };
        let pay_in = outcome
            .amount_in
            .checked_add(outcome.fee)
            .ok_or(ClmmError::MathOverflow)?;
        if pay_in > 0 {
            invoke(
                &spl_token::instruction::transfer(
                    token_program_ai.key,
                    user_src_ai.key,
                    vault_in_ai.key,
                    authority_ai.key,
                    &[],
                    pay_in,
                )?,
                &[
                    user_src_ai.clone(),
                    vault_in_ai.clone(),
                    authority_ai.clone(),
                    token_program_ai.clone(),
                ],
            )?;
        }
        if outcome.amount_out > 0 {
            Self::vault_transfer(
                &pool,
                token_program_ai,
                vault_out_ai,
                user_dst_ai,
                pool_ai,
                outcome.amount_out,
            )?;
        }
        Ok(())
    }

    /// Create a program-owned PDA account. If the address already holds lamports (a donation),
    /// top up to rent exemption, then allocate and assign, since `create_account` would fail.
    fn create_pda_account<'a>(
        payer_ai: &AccountInfo<'a>,
        target_ai: &AccountInfo<'a>,
        system_program_ai: &AccountInfo<'a>,
        program_id: &Pubkey,
        space: usize,
        signer_seeds: &[&[u8]],
    ) -> ProgramResult {
        let required = Rent::get()?.minimum_balance(space);
        let current = target_ai.lamports();
        if current == 0 {
            return invoke_signed(
                &system_instruction::create_account(
                    payer_ai.key,
                    target_ai.key,
                    required,
                    space as u64,
                    program_id,
                ),
                &[payer_ai.clone(), target_ai.clone(), system_program_ai.clone()],
                &[signer_seeds],
            );
        }
        if current < required {
            invoke(
                &system_instruction::transfer(payer_ai.key, target_ai.key, required - current),
                &[payer_ai.clone(), target_ai.clone(), system_program_ai.clone()],
            )?;
        }
        invoke_signed(
            &system_instruction::allocate(target_ai.key, space as u64),
            &[target_ai.clone(), system_program_ai.clone()],
            &[signer_seeds],
        )?;
        invoke_signed(
            &system_instruction::assign(target_ai.key, program_id),
            &[target_ai.clone(), system_program_ai.clone()],
            &[signer_seeds],
        )
    }

    /// Load a program-owned, initialized pool.
    fn load_pool(program_id: &Pubkey, pool_ai: &AccountInfo) -> Result<Pool, ProgramError> {
        if pool_ai.owner != program_id {
            return Err(ProgramError::IllegalOwner);
        }
        let pool = Pool::unpack(&pool_ai.data.borrow())?;
        if !pool.is_initialized {
            return Err(ClmmError::Uninitialized.into());
        }
        Ok(pool)
    }

    /// Load a program-owned, initialized position.
    fn load_position(
        program_id: &Pubkey,
        position_ai: &AccountInfo,
    ) -> Result<Position, ProgramError> {
        if position_ai.owner != program_id {
            return Err(ProgramError::IllegalOwner);
        }
        let position = Position::unpack(&position_ai.data.borrow())?;
        if !position.is_initialized {
            return Err(ClmmError::Uninitialized.into());
        }
        Ok(position)
    }

    /// Check a tick-array account is program-owned, is the PDA of its own header for `pool_ai`, and copy its data out.
    fn checked_array_data<'a, 'info>(
        program_id: &Pubkey,
        pool_ai: &AccountInfo<'info>,
        ta_ai: &'a AccountInfo<'info>,
    ) -> Result<TickArrayGuard<'a, 'info>, ProgramError> {
        if ta_ai.owner != program_id {
            return Err(ProgramError::IllegalOwner);
        }
        let data = ta_ai.data.borrow().to_vec();
        let (bump, pool, start) = unpack_tick_array_header(&data)?;
        if pool != *pool_ai.key {
            return Err(ClmmError::InvalidTokenAccount.into());
        }
        let address = Pubkey::create_program_address(
            &[TICK_ARRAY_SEED, pool_ai.key.as_ref(), &start.to_le_bytes(), &[bump]],
            program_id,
        )
        .map_err(|_| ClmmError::AddressMismatch)?;
        if address != *ta_ai.key {
            return Err(ClmmError::AddressMismatch.into());
        }
        Ok(TickArrayGuard { ai: ta_ai, data })
    }

    /// Move `amount` out of a pool vault, signed by the pool PDA.
    fn vault_transfer<'a>(
        pool: &Pool,
        token_program_ai: &AccountInfo<'a>,
        from_ai: &AccountInfo<'a>,
        to_ai: &AccountInfo<'a>,
        pool_ai: &AccountInfo<'a>,
        amount: u64,
    ) -> ProgramResult {
        let fee_le = pool.fee_pips.to_le_bytes();
        let signer_seeds: &[&[u8]] = &[
            POOL_SEED,
            pool.mint_0.as_ref(),
            pool.mint_1.as_ref(),
            &fee_le,
            &[pool.bump],
        ];
        invoke_signed(
            &spl_token::instruction::transfer(
                token_program_ai.key,
                from_ai.key,
                to_ai.key,
                pool_ai.key,
                &[],
                amount,
            )?,
            &[from_ai.clone(), to_ai.clone(), pool_ai.clone(), token_program_ai.clone()],
            &[signer_seeds],
        )
    }
}

/// Copy of a tick-array account's data, written back on drop. A failed instruction reverts
/// wholesale, so the write-back is unconditional.
struct TickArrayGuard<'a, 'info> {
    ai: &'a AccountInfo<'info>,
    data: Vec<u8>,
}

impl core::ops::Deref for TickArrayGuard<'_, '_> {
    type Target = [u8];
    fn deref(&self) -> &[u8] {
        &self.data
    }
}

impl core::ops::DerefMut for TickArrayGuard<'_, '_> {
    fn deref_mut(&mut self) -> &mut [u8] {
        &mut self.data
    }
}

impl Drop for TickArrayGuard<'_, '_> {
    fn drop(&mut self) {
        self.ai.data.borrow_mut().copy_from_slice(&self.data);
    }
}

/// Errors unless `key` is the SPL Token program.
pub fn check_token_program(key: &Pubkey) -> ProgramResult {
    if *key != spl_token::id() {
        return Err(ClmmError::IncorrectTokenProgram.into());
    }
    Ok(())
}

/// Errors unless the tier is in `POOL_TIERS` and `sqrt_price` is within the band.
pub fn check_pool_params(fee_pips: u32, tick_spacing: u16, sqrt_price: u128) -> ProgramResult {
    if !POOL_TIERS.contains(&(fee_pips, tick_spacing)) {
        return Err(ClmmError::InvalidParams.into());
    }
    if !(MIN_SQRT_PRICE..=MAX_SQRT_PRICE).contains(&sqrt_price) {
        return Err(ClmmError::SqrtPriceOutOfBounds.into());
    }
    Ok(())
}

/// `sqrt_price_limit`, or the band edge for the direction if it is zero.
pub fn default_limit(zero_for_one: bool, sqrt_price_limit: u128) -> u128 {
    if sqrt_price_limit != 0 {
        sqrt_price_limit
    } else if zero_for_one {
        MIN_SQRT_PRICE
    } else {
        MAX_SQRT_PRICE
    }
}

#[cfg(test)] mod tests;
