//! Order instruction processing.

use {
    crate::{
        error::OrderError,
        instruction::OrderInstruction,
        state::{split_output, Order, ORDER_LEN, STATUS_FILLED},
        DEX_PROGRAM_ID,
    },
    solana_program::{
        account_info::{next_account_info, AccountInfo},
        clock::Clock,
        entrypoint::ProgramResult,
        instruction::{AccountMeta, Instruction},
        program::{invoke, invoke_signed},
        program_error::ProgramError,
        program_option::COption,
        program_pack::Pack,
        pubkey::Pubkey,
        rent::Rent,
        system_instruction, system_program,
        sysvar::Sysvar,
    },
};

use spl_token as spl;

/// The associated token account program (derives the owner's wSOL account address).
const ATA_PROGRAM_ID: Pubkey = solana_program::pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

/// Order instruction processor.
pub struct Processor;

impl Processor {
    /// Route an instruction to its handler.
    pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
        match OrderInstruction::unpack(data)? {
            OrderInstruction::Place {
                nonce,
                bump,
                a_to_b,
                amount_in_total,
                tranche_in,
                min_out_per_tranche,
                interval_secs,
                expiry_ts,
                keeper_fee_bps,
            } => Self::place(
                program_id,
                accounts,
                nonce,
                bump,
                a_to_b,
                amount_in_total,
                tranche_in,
                min_out_per_tranche,
                interval_secs,
                expiry_ts,
                keeper_fee_bps,
            ),
            OrderInstruction::Execute => Self::execute(program_id, accounts),
            OrderInstruction::Cancel => Self::cancel(program_id, accounts),
            OrderInstruction::CrankExpired => Self::crank_expired(program_id, accounts),
            OrderInstruction::CloseFilled => Self::close_filled(program_id, accounts),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn place(
        program_id: &Pubkey,
        accounts: &[AccountInfo],
        nonce: u64,
        bump: u8,
        a_to_b: bool,
        amount_in_total: u64,
        tranche_in: u64,
        min_out_per_tranche: u64,
        interval_secs: u64,
        expiry_ts: i64,
        keeper_fee_bps: u16,
    ) -> ProgramResult {
        let it = &mut accounts.iter();
        let order_ai = next_account_info(it)?;
        let owner_ai = next_account_info(it)?;
        let input_escrow_ai = next_account_info(it)?;
        let owner_src_ai = next_account_info(it)?;
        let dst_ata_ai = next_account_info(it)?;
        let src_mint_ai = next_account_info(it)?;
        next_account_info(it)?; // dst_mint, unused
        let pool_ai = next_account_info(it)?;
        let payer_ai = next_account_info(it)?;
        let token_program_ai = next_account_info(it)?;
        let system_program_ai = next_account_info(it)?;

        Self::check_token_program(token_program_ai.key)?;
        if !owner_ai.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }
        if !payer_ai.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }

        if amount_in_total == 0 || tranche_in == 0 || tranche_in > amount_in_total {
            return Err(OrderError::InvalidParams.into());
        }
        if keeper_fee_bps > crate::state::MAX_KEEPER_FEE_BPS {
            return Err(OrderError::FeeTooHigh.into());
        }
        if min_out_per_tranche == 0 {
            return Err(OrderError::ZeroMinimum.into());
        }
        if interval_secs > crate::state::MAX_INTERVAL_SECS {
            return Err(OrderError::InvalidParams.into());
        }
        let now = Clock::get()?.unix_timestamp;
        if expiry_ts <= now {
            return Err(OrderError::InvalidParams.into());
        }

        let seeds: &[&[u8]] = &[b"order", owner_ai.key.as_ref(), &nonce.to_le_bytes()];
        let (expected, expected_bump) = Pubkey::find_program_address(seeds, program_id);
        if expected != *order_ai.key || expected_bump != bump {
            return Err(OrderError::AddressMismatch.into());
        }
        if order_ai.owner == program_id && Order::unpack(&order_ai.data.borrow())?.is_initialized {
            return Err(OrderError::AlreadyInitialized.into());
        }

        let in_esc = spl_token::state::Account::unpack(&input_escrow_ai.data.borrow())?;
        if in_esc.owner != *order_ai.key || in_esc.mint != *src_mint_ai.key {
            return Err(OrderError::InvalidTokenAccount.into());
        }
        // Only the order PDA may close the escrow, or a refund could never complete.
        if let COption::Some(close_authority) = in_esc.close_authority {
            if close_authority != *order_ai.key {
                return Err(OrderError::InvalidTokenAccount.into());
            }
        }
        let signer_seeds: &[&[u8]] = &[b"order", owner_ai.key.as_ref(), &nonce.to_le_bytes(), &[bump]];
        Self::create_order_account(payer_ai, order_ai, system_program_ai, program_id, signer_seeds)?;

        invoke(
            &spl_token::instruction::transfer(
                token_program_ai.key,
                owner_src_ai.key,
                input_escrow_ai.key,
                owner_ai.key,
                &[],
                amount_in_total,
            )?,
            &[
                owner_src_ai.clone(),
                input_escrow_ai.clone(),
                owner_ai.clone(),
                token_program_ai.clone(),
            ],
        )?;

        let order = Order {
            is_initialized: true,
            bump,
            status: crate::state::STATUS_OPEN,
            owner: *owner_ai.key,
            pool: *pool_ai.key,
            input_escrow: *input_escrow_ai.key,
            output_escrow: Pubkey::default(),
            dst_ata: *dst_ata_ai.key,
            nonce,
            a_to_b,
            amount_in_total,
            remaining_in: amount_in_total,
            tranche_in,
            min_out_per_tranche,
            interval_secs,
            last_exec_ts: 0,
            expiry_ts,
            keeper_fee_bps,
        };
        order.pack(&mut order_ai.data.borrow_mut());
        Ok(())
    }

    fn execute(program_id: &Pubkey, accounts: &[AccountInfo]) -> ProgramResult {
        let it = &mut accounts.iter();
        let order_ai = next_account_info(it)?;
        let input_escrow_ai = next_account_info(it)?;
        let dst_ata_ai = next_account_info(it)?;
        let keeper_fee_ai = next_account_info(it)?;
        let dex_program_ai = next_account_info(it)?;
        let pool_ai = next_account_info(it)?;
        let pool_authority_ai = next_account_info(it)?;
        let src_vault_ai = next_account_info(it)?;
        let dst_vault_ai = next_account_info(it)?;
        let pool_mint_ai = next_account_info(it)?;
        let src_mint_ai = next_account_info(it)?;
        let dst_mint_ai = next_account_info(it)?;
        let token_program_ai = next_account_info(it)?;

        let mut order = Self::load_order(program_id, order_ai)?;
        if !order.is_open() {
            return Err(OrderError::NotOpen.into());
        }
        let now = Clock::get()?.unix_timestamp;
        if order.is_expired(now) {
            return Err(OrderError::NotOpen.into());
        }
        if !order.dca_ready(now) {
            return Err(OrderError::IntervalNotElapsed.into());
        }

        Self::check_dex_program(dex_program_ai.key)?;
        Self::check_token_program(token_program_ai.key)?;
        if *pool_ai.key != order.pool
            || *input_escrow_ai.key != order.input_escrow
            || *dst_ata_ai.key != order.dst_ata
        {
            return Err(OrderError::InvalidTokenAccount.into());
        }
        // Native SOL out to an address with no account: pay via a temporary wSOL account.
        // The state of `dst_ata`, not the keeper, picks the path.
        let plain_sol = *dst_mint_ai.key == spl::native_mint::id()
            && *dst_ata_ai.owner == system_program::id()
            && dst_ata_ai.data_is_empty();
        let native_payout = if plain_sol {
            let temp_ai = next_account_info(it)?;
            let rent_dest_ai = next_account_info(it)?;
            let owner_ai = next_account_info(it)?;
            if *owner_ai.key != order.owner || *temp_ai.owner != spl::id() {
                return Err(OrderError::InvalidTokenAccount.into());
            }
            let temp = spl::state::Account::unpack(&temp_ai.data.borrow())?;
            let reserve = match temp.is_native {
                solana_program::program_option::COption::Some(r) => r,
                solana_program::program_option::COption::None => {
                    return Err(OrderError::InvalidTokenAccount.into())
                }
            };
            if temp.owner != *order_ai.key || temp.mint != *dst_mint_ai.key {
                return Err(OrderError::InvalidTokenAccount.into());
            }
            Some((temp_ai, rent_dest_ai, owner_ai, reserve))
        } else {
            let dst = spl::state::Account::unpack(&dst_ata_ai.data.borrow())?;
            if dst.owner != order.owner || dst.mint != *dst_mint_ai.key {
                return Err(OrderError::InvalidTokenAccount.into());
            }
            // Plain-SOL accounts here would leave their wSOL rent stranded.
            if it.len() != 0 {
                return Err(OrderError::InvalidTokenAccount.into());
            }
            None
        };
        let swap_dst_ai = native_payout.map_or(dst_ata_ai, |(temp_ai, ..)| temp_ai);
        let keeper_fee_acct = spl_token::state::Account::unpack(&keeper_fee_ai.data.borrow())?;
        if keeper_fee_acct.mint != *src_mint_ai.key {
            return Err(OrderError::InvalidTokenAccount.into());
        }

        let tranche = order.next_tranche_in();
        let eff_min_out = order.effective_min_out(tranche)?;
        let (keeper_fee, swap_in) = split_output(tranche, order.keeper_fee_bps)?;

        // Effects first: debit before any CPI.
        order.debit(tranche)?;
        order.last_exec_ts = now;
        order.pack(&mut order_ai.data.borrow_mut());

        let signer_seeds: &[&[u8]] = &[
            b"order",
            order.owner.as_ref(),
            &order.nonce.to_le_bytes(),
            &[order.bump],
        ];

        if keeper_fee > 0 {
            Self::escrow_transfer(
                token_program_ai,
                input_escrow_ai,
                keeper_fee_ai,
                order_ai,
                signer_seeds,
                keeper_fee,
            )?;
        }

        // The order's floor is the swap's minimum out, so an underpriced fill reverts.
        let mut swap_data = Vec::with_capacity(17);
        swap_data.push(0x01u8); // exact-in
        swap_data.extend_from_slice(&swap_in.to_le_bytes());
        swap_data.extend_from_slice(&eff_min_out.to_le_bytes());
        let swap_ix = Instruction {
            program_id: DEX_PROGRAM_ID,
            accounts: vec![
                AccountMeta::new(*pool_ai.key, false),
                AccountMeta::new_readonly(*pool_authority_ai.key, false),
                AccountMeta::new_readonly(*order_ai.key, true),
                AccountMeta::new(*input_escrow_ai.key, false),
                AccountMeta::new(*src_vault_ai.key, false),
                AccountMeta::new(*dst_vault_ai.key, false),
                AccountMeta::new(*swap_dst_ai.key, false),
                AccountMeta::new(*pool_mint_ai.key, false),
                AccountMeta::new_readonly(*src_mint_ai.key, false),
                AccountMeta::new_readonly(*dst_mint_ai.key, false),
                AccountMeta::new_readonly(*token_program_ai.key, false),
                AccountMeta::new_readonly(*token_program_ai.key, false),
                AccountMeta::new_readonly(*token_program_ai.key, false),
            ],
            data: swap_data,
        };
        invoke_signed(
            &swap_ix,
            &[
                dex_program_ai.clone(),
                pool_ai.clone(),
                pool_authority_ai.clone(),
                order_ai.clone(),
                input_escrow_ai.clone(),
                src_vault_ai.clone(),
                dst_vault_ai.clone(),
                swap_dst_ai.clone(),
                pool_mint_ai.clone(),
                src_mint_ai.clone(),
                dst_mint_ai.clone(),
                token_program_ai.clone(),
            ],
            &[signer_seeds],
        )?;
        if let Some((temp_ai, rent_dest_ai, owner_ai, reserve)) = native_payout {
            Self::pay_native_out(token_program_ai, temp_ai, order_ai, rent_dest_ai, owner_ai, reserve, signer_seeds)?;
        }
        Ok(())
    }

    fn cancel(program_id: &Pubkey, accounts: &[AccountInfo]) -> ProgramResult {
        let it = &mut accounts.iter();
        let order_ai = next_account_info(it)?;
        let owner_ai = next_account_info(it)?;
        let input_escrow_ai = next_account_info(it)?;
        let owner_src_ai = next_account_info(it)?;
        let token_program_ai = next_account_info(it)?;

        let order = Self::load_order(program_id, order_ai)?;
        Self::check_token_program(token_program_ai.key)?;
        if !owner_ai.is_signer || *owner_ai.key != order.owner {
            return Err(OrderError::Unauthorized.into());
        }
        if !order.is_open() {
            return Err(OrderError::NotOpen.into());
        }
        if *input_escrow_ai.key != order.input_escrow {
            return Err(OrderError::InvalidTokenAccount.into());
        }

        let to_lamports = Self::native_refund_as_lamports(input_escrow_ai, owner_src_ai, &order)?;
        Self::refund_escrow(token_program_ai, input_escrow_ai, owner_src_ai, order_ai, &order, to_lamports)?;
        Self::close_escrow(token_program_ai, input_escrow_ai, owner_ai, order_ai, &order)?;
        Self::close_state_account(order_ai, owner_ai)?;
        Ok(())
    }

    fn crank_expired(program_id: &Pubkey, accounts: &[AccountInfo]) -> ProgramResult {
        let it = &mut accounts.iter();
        let order_ai = next_account_info(it)?;
        let owner_ai = next_account_info(it)?;
        let input_escrow_ai = next_account_info(it)?;
        let owner_src_ai = next_account_info(it)?;
        let token_program_ai = next_account_info(it)?;

        let order = Self::load_order(program_id, order_ai)?;
        Self::check_token_program(token_program_ai.key)?;
        if !order.is_open() {
            return Err(OrderError::NotOpen.into());
        }
        let now = Clock::get()?.unix_timestamp;
        if !order.is_expired(now) {
            return Err(OrderError::NotExpired.into());
        }
        if *input_escrow_ai.key != order.input_escrow {
            return Err(OrderError::InvalidTokenAccount.into());
        }
        // Permissionless: funds and rent only go to the owner.
        if *owner_ai.key != order.owner {
            return Err(OrderError::InvalidTokenAccount.into());
        }
        let to_lamports = Self::native_refund_as_lamports(input_escrow_ai, owner_src_ai, &order)?;
        if !to_lamports && !Self::escrow_is_native(input_escrow_ai)? {
            Self::check_refund_destination(owner_src_ai, &order)?;
        }

        Self::refund_escrow(token_program_ai, input_escrow_ai, owner_src_ai, order_ai, &order, to_lamports)?;
        Self::close_escrow(token_program_ai, input_escrow_ai, owner_ai, order_ai, &order)?;
        Self::close_state_account(order_ai, owner_ai)?;
        Ok(())
    }

    fn close_filled(program_id: &Pubkey, accounts: &[AccountInfo]) -> ProgramResult {
        let it = &mut accounts.iter();
        let order_ai = next_account_info(it)?;
        let owner_ai = next_account_info(it)?;
        let input_escrow_ai = next_account_info(it)?;
        let owner_src_ai = next_account_info(it)?;
        let token_program_ai = next_account_info(it)?;

        let order = Self::load_order(program_id, order_ai)?;
        Self::check_token_program(token_program_ai.key)?;
        if order.status != STATUS_FILLED || order.remaining_in != 0 {
            return Err(OrderError::NotOpen.into());
        }
        if *owner_ai.key != order.owner || *input_escrow_ai.key != order.input_escrow {
            return Err(OrderError::InvalidTokenAccount.into());
        }
        // Permissionless: the refund destination must be the owner's own account.
        let to_lamports = Self::native_refund_as_lamports(input_escrow_ai, owner_src_ai, &order)?;
        if !to_lamports && !Self::escrow_is_native(input_escrow_ai)? {
            Self::check_refund_destination(owner_src_ai, &order)?;
        }
        Self::refund_escrow(token_program_ai, input_escrow_ai, owner_src_ai, order_ai, &order, to_lamports)?;
        Self::close_escrow(token_program_ai, input_escrow_ai, owner_ai, order_ai, &order)?;
        Self::close_state_account(order_ai, owner_ai)?;
        Ok(())
    }

    /// Create the order account. An address that already holds lamports (a donation) is topped up to
    /// rent exemption, then allocated and assigned, since `create_account` would fail.
    fn create_order_account<'a>(
        payer_ai: &AccountInfo<'a>,
        order_ai: &AccountInfo<'a>,
        system_program_ai: &AccountInfo<'a>,
        program_id: &Pubkey,
        signer_seeds: &[&[u8]],
    ) -> ProgramResult {
        let required = Rent::get()?.minimum_balance(ORDER_LEN);
        let current = order_ai.lamports();
        if current == 0 {
            return invoke_signed(
                &system_instruction::create_account(
                    payer_ai.key,
                    order_ai.key,
                    required,
                    ORDER_LEN as u64,
                    program_id,
                ),
                &[payer_ai.clone(), order_ai.clone(), system_program_ai.clone()],
                &[signer_seeds],
            );
        }
        if current < required {
            invoke(
                &system_instruction::transfer(payer_ai.key, order_ai.key, required - current),
                &[payer_ai.clone(), order_ai.clone(), system_program_ai.clone()],
            )?;
        }
        invoke_signed(
            &system_instruction::allocate(order_ai.key, ORDER_LEN as u64),
            &[order_ai.clone(), system_program_ai.clone()],
            &[signer_seeds],
        )?;
        invoke_signed(
            &system_instruction::assign(order_ai.key, program_id),
            &[order_ai.clone(), system_program_ai.clone()],
            &[signer_seeds],
        )
    }

    /// Load an initialized order owned by this program.
    fn load_order(program_id: &Pubkey, order_ai: &AccountInfo) -> Result<Order, ProgramError> {
        if order_ai.owner != program_id {
            return Err(ProgramError::IllegalOwner);
        }
        let order = Order::unpack(&order_ai.data.borrow())?;
        if !order.is_initialized {
            return Err(OrderError::Uninitialized.into());
        }
        Ok(order)
    }

    /// Require the pinned DEX program.
    fn check_dex_program(key: &Pubkey) -> ProgramResult {
        if *key != DEX_PROGRAM_ID {
            return Err(OrderError::IncorrectDexProgram.into());
        }
        Ok(())
    }

    /// Require the SPL Token program.
    fn check_token_program(key: &Pubkey) -> ProgramResult {
        if *key != spl_token::id() {
            return Err(OrderError::IncorrectTokenProgram.into());
        }
        Ok(())
    }

    /// Transfer out of an order-PDA-owned account, signed by the order PDA.
    fn escrow_transfer<'a>(
        token_program_ai: &AccountInfo<'a>,
        from_ai: &AccountInfo<'a>,
        to_ai: &AccountInfo<'a>,
        order_ai: &AccountInfo<'a>,
        signer_seeds: &[&[u8]],
        amount: u64,
    ) -> ProgramResult {
        invoke_signed(
            &spl_token::instruction::transfer(
                token_program_ai.key,
                from_ai.key,
                to_ai.key,
                order_ai.key,
                &[],
                amount,
            )?,
            &[from_ai.clone(), to_ai.clone(), order_ai.clone(), token_program_ai.clone()],
            &[signer_seeds],
        )
    }

    /// Whether the escrow holds wSOL.
    fn escrow_is_native(input_escrow_ai: &AccountInfo) -> Result<bool, ProgramError> {
        let esc = spl::state::Account::unpack(&input_escrow_ai.data.borrow())?;
        Ok(esc.mint == spl::native_mint::id())
    }

    /// Require `owner_src_ai` to be an SPL token account of the order owner.
    fn check_refund_destination(owner_src_ai: &AccountInfo, order: &Order) -> ProgramResult {
        // Unpacking only proves the bytes decode; pin the owning program too.
        if *owner_src_ai.owner != spl::id() {
            return Err(OrderError::InvalidTokenAccount.into());
        }
        let refund = spl::state::Account::unpack(&owner_src_ai.data.borrow())?;
        if refund.owner != order.owner {
            return Err(OrderError::InvalidTokenAccount.into());
        }
        Ok(())
    }

    /// For a wSOL escrow, whether the refund is paid as lamports: only when `owner_src_ai` is the
    /// owner's empty canonical wSOL address. An existing wSOL account always gets wSOL. False for any
    /// other escrow.
    fn native_refund_as_lamports(
        input_escrow_ai: &AccountInfo,
        owner_src_ai: &AccountInfo,
        order: &Order,
    ) -> Result<bool, ProgramError> {
        if !Self::escrow_is_native(input_escrow_ai)? {
            return Ok(false);
        }
        if *owner_src_ai.owner == spl::id() {
            Self::check_refund_destination(owner_src_ai, order)?;
            return Ok(false);
        }
        let (owner_wsol, _) = Pubkey::find_program_address(
            &[order.owner.as_ref(), spl::id().as_ref(), spl::native_mint::id().as_ref()],
            &ATA_PROGRAM_ID,
        );
        if *owner_src_ai.key != owner_wsol
            || *owner_src_ai.owner != system_program::id()
            || !owner_src_ai.data_is_empty()
        {
            return Err(OrderError::InvalidTokenAccount.into());
        }
        Ok(true)
    }

    /// Close the temporary wSOL output account, pay the owner the output as lamports and return the
    /// rent to the keeper.
    fn pay_native_out<'a>(
        tp_ai: &AccountInfo<'a>,
        dst_ai: &AccountInfo<'a>,
        order_ai: &AccountInfo<'a>,
        rent_dest_ai: &AccountInfo<'a>,
        owner_ai: &AccountInfo<'a>,
        reserve: u64,
        signer_seeds: &[&[u8]],
    ) -> ProgramResult {
        let total = dst_ai.lamports();
        let to_owner = total.checked_sub(reserve).ok_or(OrderError::Overflow)?;
        // An empty system account cannot end the transaction below the rent-exempt minimum.
        if owner_ai.lamports() == 0 && to_owner < Rent::get()?.minimum_balance(0) {
            return Err(OrderError::PayoutBelowRent.into());
        }
        invoke_signed(
            &spl::instruction::close_account(
                tp_ai.key,
                dst_ai.key,
                order_ai.key,
                order_ai.key,
                &[],
            )?,
            &[dst_ai.clone(), order_ai.clone(), tp_ai.clone()],
            &[signer_seeds],
        )?;
        let order_left = order_ai.lamports().checked_sub(total).ok_or(OrderError::Overflow)?;
        **order_ai.try_borrow_mut_lamports()? = order_left;
        let owner_new = owner_ai.lamports().checked_add(to_owner).ok_or(OrderError::Overflow)?;
        **owner_ai.try_borrow_mut_lamports()? = owner_new;
        let keeper_new = rent_dest_ai.lamports().checked_add(reserve).ok_or(OrderError::Overflow)?;
        **rent_dest_ai.try_borrow_mut_lamports()? = keeper_new;
        Ok(())
    }

    /// Refund the escrow balance to `owner_src_ai`. With `to_lamports` nothing moves: closing the
    /// escrow pays the owner.
    fn refund_escrow<'a>(
        token_program_ai: &AccountInfo<'a>,
        input_escrow_ai: &AccountInfo<'a>,
        owner_src_ai: &AccountInfo<'a>,
        order_ai: &AccountInfo<'a>,
        order: &Order,
        to_lamports: bool,
    ) -> ProgramResult {
        let bal = spl::state::Account::unpack(&input_escrow_ai.data.borrow())?.amount;
        if bal == 0 || to_lamports {
            return Ok(());
        }
        let signer_seeds: &[&[u8]] = &[
            b"order",
            order.owner.as_ref(),
            &order.nonce.to_le_bytes(),
            &[order.bump],
        ];
        Self::escrow_transfer(
            token_program_ai,
            input_escrow_ai,
            owner_src_ai,
            order_ai,
            signer_seeds,
            bal,
        )
    }

    /// Close the escrow into `dest_ai`; a non-wSOL balance must already be refunded.
    fn close_escrow<'a>(
        token_program_ai: &AccountInfo<'a>,
        input_escrow_ai: &AccountInfo<'a>,
        dest_ai: &AccountInfo<'a>,
        order_ai: &AccountInfo<'a>,
        order: &Order,
    ) -> ProgramResult {
        let signer_seeds: &[&[u8]] = &[
            b"order",
            order.owner.as_ref(),
            &order.nonce.to_le_bytes(),
            &[order.bump],
        ];
        invoke_signed(
            &spl_token::instruction::close_account(
                token_program_ai.key,
                input_escrow_ai.key,
                dest_ai.key,
                order_ai.key,
                &[],
            )?,
            &[
                input_escrow_ai.clone(),
                dest_ai.clone(),
                order_ai.clone(),
                token_program_ai.clone(),
            ],
            &[signer_seeds],
        )
    }

    /// Move the order account's lamports to `dest_ai`, empty its data and hand it back to the system
    /// program, so a later top-up leaves an address `Place` can still use.
    fn close_state_account(order_ai: &AccountInfo, dest_ai: &AccountInfo) -> ProgramResult {
        let rent = order_ai.lamports();
        **dest_ai.try_borrow_mut_lamports()? = dest_ai
            .lamports()
            .checked_add(rent)
            .ok_or(OrderError::Overflow)?;
        **order_ai.try_borrow_mut_lamports()? = 0;
        order_ai.resize(0)?;
        order_ai.assign(&system_program::id());
        Ok(())
    }
}

#[cfg(test)]
mod tests;
