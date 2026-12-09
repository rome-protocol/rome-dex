//! Instruction processor.

use {
    crate::{
        config::{ProtocolConfig, CONFIG_SEED, CONFIG_VERSION, MODE_PERMISSIONLESS},
        constraints::{SwapConstraints, SWAP_CONSTRAINTS},
        curve::{
            base::SwapCurve,
            calculator::{RoundDirection, TradeDirection, MINIMUM_LP_SUPPLY},
            fees::Fees,
        },
        error::SwapError,
        instruction::{
            CreatePool, DepositAllTokenTypes, DepositSingleTokenTypeExactAmountIn,
            InitializeConfig, SetCreateFee, SetPoolCreation, SetTreasury, Swap, SwapExactOut,
            SwapInstruction, TransferAdmin, WithdrawAllTokenTypes, WithdrawSingleTokenTypeExactAmountOut,
        },
        state::{SwapState, SwapV2, SwapVersion},
    },
    num_traits::FromPrimitive,
    solana_program::{
        account_info::{next_account_info, AccountInfo},
        bpf_loader_upgradeable,
        clock::Clock,
        decode_error::DecodeError,
        entrypoint::ProgramResult,
        instruction::Instruction,
        msg,
        program::{invoke, invoke_signed},
        program_error::{PrintProgramError, ProgramError},
        program_option::COption,
        program_pack::Pack as _,
        pubkey::Pubkey,
        rent::Rent,
        system_instruction,
        sysvar::Sysvar,
    },
    spl_token_2022::{
        check_spl_token_program_account,
        error::TokenError,
        extension::{
            default_account_state::DefaultAccountState, mint_close_authority::MintCloseAuthority,
            transfer_fee::TransferFeeConfig, transfer_hook::TransferHook, BaseStateWithExtensions,
            ExtensionType,
            StateWithExtensions,
        },
        state::{Account, AccountState, Mint},
    },
    std::{convert::TryInto, error::Error},
};

/// Program state handler.
pub struct Processor {}

/// Swap amount mode: exact input or exact output.
#[derive(Clone, Copy, Debug)]
enum SwapSpec {
    /// Pay exactly `amount_in`, receive at least `minimum_amount_out`.
    ExactIn {
        amount_in: u64,
        minimum_amount_out: u64,
    },
    /// Receive exactly `amount_out`, pay at most `maximum_amount_in`.
    ExactOut {
        amount_out: u64,
        maximum_amount_in: u64,
    },
}

/// SPL Associated Token Account program; pool vaults MUST be the authority's canonical ATAs.
pub const ATA_PROGRAM_ID: Pubkey =
    solana_program::pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");

/// A mint's transfer fee config and the epoch it is read at.
type EpochFee = Option<(TransferFeeConfig, u64)>;

impl Processor {
    /// Unpacks a spl_token `Account`.
    pub fn unpack_token_account(
        account_info: &AccountInfo,
        token_program_id: &Pubkey,
    ) -> Result<Account, SwapError> {
        if account_info.owner != token_program_id
            && check_spl_token_program_account(account_info.owner).is_err()
        {
            Err(SwapError::IncorrectTokenProgramId)
        } else {
            StateWithExtensions::<Account>::unpack(&account_info.data.borrow())
                .map(|a| a.base)
                .map_err(|_| SwapError::ExpectedAccount)
        }
    }

    /// Unpacks a spl_token `Mint`.
    pub fn unpack_mint(
        account_info: &AccountInfo,
        token_program_id: &Pubkey,
    ) -> Result<Mint, SwapError> {
        if account_info.owner != token_program_id
            && check_spl_token_program_account(account_info.owner).is_err()
        {
            Err(SwapError::IncorrectTokenProgramId)
        } else {
            StateWithExtensions::<Mint>::unpack(&account_info.data.borrow())
                .map(|m| m.base)
                .map_err(|_| SwapError::ExpectedMint)
        }
    }

    /// Unpacks a spl_token `Mint` with extension data
    pub fn unpack_mint_with_extensions<'a>(
        account_data: &'a [u8],
        owner: &Pubkey,
        token_program_id: &Pubkey,
    ) -> Result<StateWithExtensions<'a, Mint>, SwapError> {
        if owner != token_program_id && check_spl_token_program_account(owner).is_err() {
            Err(SwapError::IncorrectTokenProgramId)
        } else {
            StateWithExtensions::<Mint>::unpack(account_data).map_err(|_| SwapError::ExpectedMint)
        }
    }

    /// Token-2022 mint allow-list checked once at `CreatePool`; anything else, unparseable or
    /// malformed is `UnsupportedMintExtension`. Classic SPL mints have no TLV and pass.
    fn reject_hostile_mint_extensions(mint_info: &AccountInfo, token_program_id: &Pubkey) -> ProgramResult {
        let data = mint_info.data.borrow();
        let mint = Self::unpack_mint_with_extensions(&data, mint_info.owner, token_program_id)?;
        let refuse = || -> ProgramError { SwapError::UnsupportedMintExtension.into() };
        Self::check_mint_tlv(mint.get_tlv_data(), &|ext| match ext {
            // Initialized only: a Frozen default freezes every account the pool or a user opens.
            ExtensionType::DefaultAccountState => {
                let state = mint.get_extension::<DefaultAccountState>().map_err(|_| refuse())?;
                if state.state == AccountState::Initialized as u8 {
                    Ok(())
                } else {
                    Err(refuse())
                }
            }
            // Only an inert hook: no program AND no authority, so it can never be armed. An armed
            // hook needs extra accounts on every transfer that this program never passes, which
            // would trap the vaults.
            ExtensionType::TransferHook => {
                let hook = mint.get_extension::<TransferHook>().map_err(|_| refuse())?;
                if Option::<Pubkey>::from(hook.program_id).is_none()
                    && Option::<Pubkey>::from(hook.authority).is_none()
                {
                    Ok(())
                } else {
                    Err(refuse())
                }
            }
            _ => Err(refuse()),
        })
    }

    /// Walks the mint's raw TLV area (type u16 LE, length u16 LE, value). Safe types pass, the two
    /// conditional ones go to `conditional`, everything else fails closed (unknown id, overrun).
    fn check_mint_tlv(tlv: &[u8], conditional: &dyn Fn(ExtensionType) -> ProgramResult) -> ProgramResult {
        let refuse = || -> ProgramError { SwapError::UnsupportedMintExtension.into() };
        let mut at = 0usize;
        // Fewer than 2 bytes left is padding at the end of the account, as in the crate.
        while at.saturating_add(2) <= tlv.len() {
            let id = u16::from_le_bytes([tlv[at], tlv[at + 1]]);
            if id == 0 {
                // `Uninitialized`: nothing is written after it.
                return Ok(());
            }
            let value_start = at.saturating_add(4);
            if tlv.len() < value_start {
                return Err(refuse());
            }
            let len = usize::from(u16::from_le_bytes([tlv[at + 2], tlv[at + 3]]));
            let value_end = value_start.saturating_add(len);
            if value_end > tlv.len() {
                return Err(refuse());
            }
            match ExtensionType::try_from(id).map_err(|_| refuse())? {
                ExtensionType::TransferFeeConfig
                | ExtensionType::MintCloseAuthority
                | ExtensionType::InterestBearingConfig
                | ExtensionType::MetadataPointer
                | ExtensionType::TokenMetadata
                | ExtensionType::GroupPointer
                | ExtensionType::TokenGroup
                | ExtensionType::GroupMemberPointer
                | ExtensionType::TokenGroupMember
                | ExtensionType::ConfidentialTransferMint
                | ExtensionType::ConfidentialTransferFeeConfig => {}
                ext @ (ExtensionType::DefaultAccountState | ExtensionType::TransferHook) => {
                    conditional(ext)?
                }
                _ => return Err(refuse()),
            }
            at = value_end;
        }
        Ok(())
    }

    /// Amount to send so `post_fee_amount` lands, plus mint decimals.
    fn gross_up_for_transfer_fee(
        mint_info: &AccountInfo,
        token_program_id: &Pubkey,
        post_fee_amount: u64,
    ) -> Result<(u64, u8), ProgramError> {
        let mint_data = mint_info.data.borrow();
        let mint = Self::unpack_mint_with_extensions(&mint_data, mint_info.owner, token_program_id)?;
        let amount = if let Ok(transfer_fee_config) = mint.get_extension::<TransferFeeConfig>() {
            let fee = transfer_fee_config
                .calculate_inverse_epoch_fee(Clock::get()?.epoch, post_fee_amount)
                .ok_or(SwapError::FeeCalculationFailure)?;
            post_fee_amount
                .checked_add(fee)
                .ok_or(SwapError::FeeCalculationFailure)?
        } else {
            post_fee_amount
        };
        Ok((amount, mint.base.decimals))
    }

    /// Amount that lands when `pre_fee_amount` is sent, plus mint decimals.
    fn net_of_transfer_fee(
        mint_info: &AccountInfo,
        token_program_id: &Pubkey,
        pre_fee_amount: u64,
    ) -> Result<(u64, u8), ProgramError> {
        let mint_data = mint_info.data.borrow();
        let mint = Self::unpack_mint_with_extensions(&mint_data, mint_info.owner, token_program_id)?;
        let amount = if let Ok(transfer_fee_config) = mint.get_extension::<TransferFeeConfig>() {
            let fee = transfer_fee_config
                .calculate_epoch_fee(Clock::get()?.epoch, pre_fee_amount)
                .ok_or(SwapError::FeeCalculationFailure)?;
            pre_fee_amount
                .checked_sub(fee)
                .ok_or(SwapError::FeeCalculationFailure)?
        } else {
            pre_fee_amount
        };
        Ok((amount, mint.base.decimals))
    }

    /// A mint's current-epoch transfer fee (`None` for a classic mint or a mint with no
    /// `TransferFeeConfig`), plus its decimals. Read once per handler for outgoing payouts.
    fn read_transfer_fee(
        mint_info: &AccountInfo,
        token_program_id: &Pubkey,
    ) -> Result<(EpochFee, u8), ProgramError> {
        let mint_data = mint_info.data.borrow();
        let mint = Self::unpack_mint_with_extensions(&mint_data, mint_info.owner, token_program_id)?;
        let fee = match mint.get_extension::<TransferFeeConfig>() {
            Ok(config) => Some((*config, Clock::get()?.epoch)),
            Err(_) => None,
        };
        Ok((fee, mint.base.decimals))
    }

    /// Amount to send so `post_fee_amount` lands (respects the mint's `maximum_fee`).
    fn gross_up(fee: &EpochFee, post_fee_amount: u64) -> Result<u64, ProgramError> {
        match fee {
            Some((config, epoch)) => post_fee_amount
                .checked_add(
                    config
                        .calculate_inverse_epoch_fee(*epoch, post_fee_amount)
                        .ok_or(SwapError::FeeCalculationFailure)?,
                )
                .ok_or_else(|| SwapError::FeeCalculationFailure.into()),
            None => Ok(post_fee_amount),
        }
    }

    /// Amount that lands when `pre_fee_amount` is sent.
    fn net_after_fee(fee: &EpochFee, pre_fee_amount: u64) -> Result<u64, ProgramError> {
        match fee {
            Some((config, epoch)) => pre_fee_amount
                .checked_sub(
                    config
                        .calculate_epoch_fee(*epoch, pre_fee_amount)
                        .ok_or(SwapError::FeeCalculationFailure)?,
                )
                .ok_or_else(|| SwapError::FeeCalculationFailure.into()),
            None => Ok(pre_fee_amount),
        }
    }

    /// Calculates the authority id by generating a program address.
    pub fn authority_id(
        program_id: &Pubkey,
        my_info: &Pubkey,
        bump_seed: u8,
    ) -> Result<Pubkey, SwapError> {
        Pubkey::create_program_address(&[&my_info.to_bytes()[..32], &[bump_seed]], program_id)
            .or(Err(SwapError::InvalidProgramAddress))
    }

    /// Issue a spl_token `Burn` instruction.
    pub fn token_burn<'a>(
        swap: &Pubkey,
        token_program: AccountInfo<'a>,
        burn_account: AccountInfo<'a>,
        mint: AccountInfo<'a>,
        authority: AccountInfo<'a>,
        bump_seed: u8,
        amount: u64,
    ) -> Result<(), ProgramError> {
        let swap_bytes = swap.to_bytes();
        let authority_signature_seeds = [&swap_bytes[..32], &[bump_seed]];
        let signers = &[&authority_signature_seeds[..]];

        let ix = spl_token_2022::instruction::burn(
            token_program.key,
            burn_account.key,
            mint.key,
            authority.key,
            &[],
            amount,
        )?;

        invoke_signed_wrapper::<TokenError>(
            &ix,
            &[burn_account, mint, authority, token_program],
            signers,
        )
    }

    /// Issue a spl_token `MintTo` instruction.
    pub fn token_mint_to<'a>(
        swap: &Pubkey,
        token_program: AccountInfo<'a>,
        mint: AccountInfo<'a>,
        destination: AccountInfo<'a>,
        authority: AccountInfo<'a>,
        bump_seed: u8,
        amount: u64,
    ) -> Result<(), ProgramError> {
        let swap_bytes = swap.to_bytes();
        let authority_signature_seeds = [&swap_bytes[..32], &[bump_seed]];
        let signers = &[&authority_signature_seeds[..]];
        let ix = spl_token_2022::instruction::mint_to(
            token_program.key,
            mint.key,
            destination.key,
            authority.key,
            &[],
            amount,
        )?;

        invoke_signed_wrapper::<TokenError>(
            &ix,
            &[mint, destination, authority, token_program],
            signers,
        )
    }

    /// Issue a spl_token `Transfer` instruction.
    #[allow(clippy::too_many_arguments)]
    pub fn token_transfer<'a>(
        swap: &Pubkey,
        token_program: AccountInfo<'a>,
        source: AccountInfo<'a>,
        mint: AccountInfo<'a>,
        destination: AccountInfo<'a>,
        authority: AccountInfo<'a>,
        bump_seed: u8,
        amount: u64,
        decimals: u8,
    ) -> Result<(), ProgramError> {
        let swap_bytes = swap.to_bytes();
        let authority_signature_seeds = [&swap_bytes[..32], &[bump_seed]];
        let signers = &[&authority_signature_seeds[..]];
        let ix = spl_token_2022::instruction::transfer_checked(
            token_program.key,
            source.key,
            mint.key,
            destination.key,
            authority.key,
            &[],
            amount,
            decimals,
        )?;
        invoke_signed_wrapper::<TokenError>(
            &ix,
            &[source, mint, destination, authority, token_program],
            signers,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn check_accounts(
        token_swap: &dyn SwapState,
        program_id: &Pubkey,
        swap_account_info: &AccountInfo,
        authority_info: &AccountInfo,
        token_a_info: &AccountInfo,
        token_b_info: &AccountInfo,
        pool_mint_info: &AccountInfo,
        pool_token_program_info: &AccountInfo,
        user_token_a_info: Option<&AccountInfo>,
        user_token_b_info: Option<&AccountInfo>,
    ) -> ProgramResult {
        if swap_account_info.owner != program_id {
            return Err(ProgramError::IncorrectProgramId);
        }
        if *authority_info.key
            != Self::authority_id(program_id, swap_account_info.key, token_swap.bump_seed())?
        {
            return Err(SwapError::InvalidProgramAddress.into());
        }
        if *token_a_info.key != *token_swap.token_a_account() {
            return Err(SwapError::IncorrectSwapAccount.into());
        }
        if *token_b_info.key != *token_swap.token_b_account() {
            return Err(SwapError::IncorrectSwapAccount.into());
        }
        if *pool_mint_info.key != *token_swap.pool_mint() {
            return Err(SwapError::IncorrectPoolMint.into());
        }
        if *pool_token_program_info.key != *token_swap.token_program_id() {
            return Err(SwapError::IncorrectTokenProgramId.into());
        }
        if let Some(user_token_a_info) = user_token_a_info {
            if token_a_info.key == user_token_a_info.key {
                return Err(SwapError::InvalidInput.into());
            }
        }
        if let Some(user_token_b_info) = user_token_b_info {
            if token_b_info.key == user_token_b_info.key {
                return Err(SwapError::InvalidInput.into());
            }
        }
        Ok(())
    }

    /// LP-owned reserve (vault minus protocol fees). Pool math MUST use this, never the raw vault
    /// amount; fails closed instead of wrapping.
    fn lp_owned(vault_amount: u64, protocol_fees: u64) -> Result<u64, ProgramError> {
        vault_amount
            .checked_sub(protocol_fees)
            .ok_or_else(|| SwapError::CalculationFailure.into())
    }

    /// Creates a PDA by topping up lamports then `Allocate` + `Assign`; bare `create_account` fails
    /// forever if the address is dust-pre-funded.
    fn create_pda_account<'a>(
        payer_info: &AccountInfo<'a>,
        target_info: &AccountInfo<'a>,
        system_program_info: &AccountInfo<'a>,
        signer_seeds: &[&[u8]],
        space: usize,
        owner: &Pubkey,
    ) -> ProgramResult {
        let rent = Rent::get()?;
        let rent_needed = rent.minimum_balance(space);
        let current_lamports = target_info.lamports();
        if current_lamports < rent_needed {
            let transfer_amount = rent_needed - current_lamports;
            invoke(
                &system_instruction::transfer(payer_info.key, target_info.key, transfer_amount),
                &[
                    payer_info.clone(),
                    target_info.clone(),
                    system_program_info.clone(),
                ],
            )?;
        }
        invoke_signed(
            &system_instruction::allocate(target_info.key, space as u64),
            &[target_info.clone(), system_program_info.clone()],
            &[signer_seeds],
        )?;
        invoke_signed(
            &system_instruction::assign(target_info.key, owner),
            &[target_info.clone(), system_program_info.clone()],
            &[signer_seeds],
        )?;
        Ok(())
    }

    /// Verifies the loader's ProgramData account (derived address, owner, shape, mutability) and
    /// returns the upgrade authority. Layout: u32 tag 3, u64 slot, Option flag, 32-byte key.
    fn verify_program_data(
        program_id: &Pubkey,
        programdata_info: &AccountInfo,
    ) -> Result<Pubkey, ProgramError> {
        let (expected, _bump) = Pubkey::find_program_address(
            &[program_id.as_ref()],
            &bpf_loader_upgradeable::id(),
        );
        if *programdata_info.key != expected {
            return Err(SwapError::InvalidProgramData.into());
        }
        if *programdata_info.owner != bpf_loader_upgradeable::id() {
            return Err(SwapError::InvalidProgramData.into());
        }
        let data = programdata_info.data.borrow();
        let head = data.get(..45).ok_or(SwapError::InvalidProgramData)?;
        let discriminant = u32::from_le_bytes(head[0..4].try_into().unwrap());
        if discriminant != 3 {
            return Err(SwapError::InvalidProgramData.into());
        }
        if head[12] != 1 {
            return Err(SwapError::ImmutableProgram.into());
        }
        let authority_bytes: [u8; 32] = head[13..45].try_into().unwrap();
        Ok(Pubkey::new_from_array(authority_bytes))
    }

    /// Loads the config: the key must equal the derived `[b"config"]` (so a forged config cannot be
    /// substituted), owner == program_id and version == 1, else `absent_error`.
    fn load_config(
        program_id: &Pubkey,
        config_info: &AccountInfo,
        absent_error: SwapError,
    ) -> Result<ProtocolConfig, ProgramError> {
        let (expected, _bump) = ProtocolConfig::find_address(program_id);
        if *config_info.key != expected {
            return Err(SwapError::InvalidProgramAddress.into());
        }
        if config_info.owner != program_id {
            return Err(absent_error.into());
        }
        let config = ProtocolConfig::unpack_from_slice(&config_info.data.borrow())?;
        if config.version != CONFIG_VERSION {
            return Err(absent_error.into());
        }
        Ok(config)
    }

    /// Processes `InitializeConfig`.
    pub fn process_initialize_config(
        program_id: &Pubkey,
        admin: Pubkey,
        treasury: Pubkey,
        mode: u8,
        accounts: &[AccountInfo],
    ) -> ProgramResult {
        let account_info_iter = &mut accounts.iter();
        let payer_info = next_account_info(account_info_iter)?;
        let upgrade_authority_info = next_account_info(account_info_iter)?;
        let config_info = next_account_info(account_info_iter)?;
        let programdata_info = next_account_info(account_info_iter)?;
        let system_program_info = next_account_info(account_info_iter)?;

        if !payer_info.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }

        let (expected_config, config_bump) = ProtocolConfig::find_address(program_id);
        if *config_info.key != expected_config {
            return Err(SwapError::InvalidProgramAddress.into());
        }
        if config_info.owner == program_id {
            return Err(SwapError::ConfigAlreadyInitialized.into());
        }

        if !upgrade_authority_info.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }
        let parsed_authority = Self::verify_program_data(program_id, programdata_info)?;
        if *upgrade_authority_info.key != parsed_authority {
            return Err(SwapError::InvalidConfigAuthority.into());
        }

        if admin == Pubkey::default() || treasury == Pubkey::default() {
            return Err(SwapError::InvalidConfigValue.into());
        }
        if mode > MODE_PERMISSIONLESS {
            return Err(SwapError::InvalidPoolCreationMode.into());
        }

        let config_signer_seeds: &[&[u8]] = &[CONFIG_SEED, &[config_bump]];
        Self::create_pda_account(
            payer_info,
            config_info,
            system_program_info,
            config_signer_seeds,
            ProtocolConfig::LEN,
            program_id,
        )?;

        let config = ProtocolConfig {
            version: CONFIG_VERSION,
            admin,
            pending_admin: Pubkey::default(),
            treasury,
            pool_creation_mode: mode,
            create_fee_lamports: 0,
        };
        config.store(&mut config_info.data.borrow_mut())?;
        Ok(())
    }

    /// Processes `SetTreasury`.
    pub fn process_set_treasury(
        program_id: &Pubkey,
        treasury: Pubkey,
        accounts: &[AccountInfo],
    ) -> ProgramResult {
        let account_info_iter = &mut accounts.iter();
        let config_info = next_account_info(account_info_iter)?;
        let admin_info = next_account_info(account_info_iter)?;

        let mut config =
            Self::load_config(program_id, config_info, SwapError::ConfigNotInitialized)?;
        if !admin_info.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }
        if *admin_info.key != config.admin {
            return Err(SwapError::NotAdmin.into());
        }
        if treasury == Pubkey::default() {
            return Err(SwapError::InvalidConfigValue.into());
        }
        config.treasury = treasury;
        config.store(&mut config_info.data.borrow_mut())?;
        Ok(())
    }

    /// Processes `TransferAdmin`.
    pub fn process_transfer_admin(
        program_id: &Pubkey,
        pending_admin: Pubkey,
        accounts: &[AccountInfo],
    ) -> ProgramResult {
        let account_info_iter = &mut accounts.iter();
        let config_info = next_account_info(account_info_iter)?;
        let admin_info = next_account_info(account_info_iter)?;

        let mut config =
            Self::load_config(program_id, config_info, SwapError::ConfigNotInitialized)?;
        if !admin_info.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }
        if *admin_info.key != config.admin {
            return Err(SwapError::NotAdmin.into());
        }
        config.pending_admin = pending_admin;
        config.store(&mut config_info.data.borrow_mut())?;
        Ok(())
    }

    /// Processes `AcceptAdmin`.
    pub fn process_accept_admin(program_id: &Pubkey, accounts: &[AccountInfo]) -> ProgramResult {
        let account_info_iter = &mut accounts.iter();
        let config_info = next_account_info(account_info_iter)?;
        let pending_admin_info = next_account_info(account_info_iter)?;

        let mut config =
            Self::load_config(program_id, config_info, SwapError::ConfigNotInitialized)?;
        if !pending_admin_info.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }
        if config.pending_admin == Pubkey::default()
            || *pending_admin_info.key != config.pending_admin
        {
            return Err(SwapError::NotPendingAdmin.into());
        }
        config.admin = config.pending_admin;
        config.pending_admin = Pubkey::default();
        config.store(&mut config_info.data.borrow_mut())?;
        Ok(())
    }

    /// Processes `CollectProtocolFees`.
    pub fn process_collect_protocol_fees(
        program_id: &Pubkey,
        accounts: &[AccountInfo],
    ) -> ProgramResult {
        let account_info_iter = &mut accounts.iter();
        let pool_info = next_account_info(account_info_iter)?;
        let authority_info = next_account_info(account_info_iter)?;
        let vault_a_info = next_account_info(account_info_iter)?;
        let vault_b_info = next_account_info(account_info_iter)?;
        let dest_a_info = next_account_info(account_info_iter)?;
        let dest_b_info = next_account_info(account_info_iter)?;
        let mint_a_info = next_account_info(account_info_iter)?;
        let mint_b_info = next_account_info(account_info_iter)?;
        let config_info = next_account_info(account_info_iter)?;
        let token_program_a_info = next_account_info(account_info_iter)?;
        let token_program_b_info = next_account_info(account_info_iter)?;

        if pool_info.owner != program_id {
            return Err(ProgramError::IncorrectProgramId);
        }
        let token_swap = SwapVersion::unpack(&pool_info.data.borrow())?;

        if *authority_info.key
            != Self::authority_id(program_id, pool_info.key, token_swap.bump_seed())?
        {
            return Err(SwapError::InvalidProgramAddress.into());
        }
        if *vault_a_info.key != *token_swap.token_a_account()
            || *vault_b_info.key != *token_swap.token_b_account()
        {
            return Err(SwapError::IncorrectSwapAccount.into());
        }

        // Each token program must own its side's vault: a named error here, not a CPI failure
        // later.
        if *vault_a_info.owner != *token_program_a_info.key {
            return Err(SwapError::IncorrectTokenProgramId.into());
        }
        if *vault_b_info.owner != *token_program_b_info.key {
            return Err(SwapError::IncorrectTokenProgramId.into());
        }

        let config = Self::load_config(program_id, config_info, SwapError::ConfigNotInitialized)?;

        let dest_a = Self::unpack_token_account(dest_a_info, token_program_a_info.key)?;
        let dest_b = Self::unpack_token_account(dest_b_info, token_program_b_info.key)?;

        if dest_a.owner != config.treasury
            || dest_a.mint != *token_swap.token_a_mint()
            || *dest_a_info.key == *vault_a_info.key
        {
            return Err(SwapError::InvalidTreasuryDestination.into());
        }
        if dest_b.owner != config.treasury
            || dest_b.mint != *token_swap.token_b_mint()
            || *dest_b_info.key == *vault_b_info.key
        {
            return Err(SwapError::InvalidTreasuryDestination.into());
        }

        let counter_a = token_swap.protocol_fees_a();
        let counter_b = token_swap.protocol_fees_b();

        if counter_a > 0 {
            let decimals = Self::unpack_mint(mint_a_info, token_program_a_info.key)?.decimals;
            Self::token_transfer(
                pool_info.key,
                token_program_a_info.clone(),
                vault_a_info.clone(),
                mint_a_info.clone(),
                dest_a_info.clone(),
                authority_info.clone(),
                token_swap.bump_seed(),
                counter_a,
                decimals,
            )?;
        }
        if counter_b > 0 {
            let decimals = Self::unpack_mint(mint_b_info, token_program_b_info.key)?.decimals;
            Self::token_transfer(
                pool_info.key,
                token_program_b_info.clone(),
                vault_b_info.clone(),
                mint_b_info.clone(),
                dest_b_info.clone(),
                authority_info.clone(),
                token_swap.bump_seed(),
                counter_b,
                decimals,
            )?;
        }

        {
            let mut data = pool_info.data.borrow_mut();
            let mut v2 = SwapV2::unpack(&data[1..])?;
            v2.protocol_fees_a = 0;
            v2.protocol_fees_b = 0;
            SwapV2::pack(v2, &mut data[1..])?;
        }

        Ok(())
    }

    /// Processes `SetPoolCreation`.
    pub fn process_set_pool_creation(
        program_id: &Pubkey,
        mode: u8,
        accounts: &[AccountInfo],
    ) -> ProgramResult {
        let account_info_iter = &mut accounts.iter();
        let config_info = next_account_info(account_info_iter)?;
        let admin_info = next_account_info(account_info_iter)?;

        let mut config =
            Self::load_config(program_id, config_info, SwapError::ConfigNotInitialized)?;
        if !admin_info.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }
        if *admin_info.key != config.admin {
            return Err(SwapError::NotAdmin.into());
        }
        if mode > MODE_PERMISSIONLESS {
            return Err(SwapError::InvalidPoolCreationMode.into());
        }
        config.pool_creation_mode = mode;
        config.store(&mut config_info.data.borrow_mut())?;
        Ok(())
    }

    /// Processes `SetCreateFee`: admin-only; first grows a 98-byte config to 106 bytes (the admin
    /// pays the rent difference), then writes the fee.
    pub fn process_set_create_fee(
        program_id: &Pubkey,
        create_fee_lamports: u64,
        accounts: &[AccountInfo],
    ) -> ProgramResult {
        let account_info_iter = &mut accounts.iter();
        let config_info = next_account_info(account_info_iter)?;
        let admin_info = next_account_info(account_info_iter)?;
        let system_program_info = next_account_info(account_info_iter)?;

        let mut config =
            Self::load_config(program_id, config_info, SwapError::ConfigNotInitialized)?;
        if !admin_info.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }
        if *admin_info.key != config.admin {
            return Err(SwapError::NotAdmin.into());
        }

        if config_info.data_len() < ProtocolConfig::LEN {
            let missing = Rent::get()?
                .minimum_balance(ProtocolConfig::LEN)
                .saturating_sub(config_info.lamports());
            if missing > 0 {
                invoke(
                    &system_instruction::transfer(admin_info.key, config_info.key, missing),
                    &[
                        admin_info.clone(),
                        config_info.clone(),
                        system_program_info.clone(),
                    ],
                )?;
            }
            config_info.resize(ProtocolConfig::LEN)?;
        }
        config.create_fee_lamports = create_fee_lamports;
        config.store(&mut config_info.data.borrow_mut())?;
        Ok(())
    }

    /// Processes `CollectCreateFees`: permissionless; moves the config's lamports above its
    /// rent-exempt floor to `config.treasury`. The program owns the config, so no CPI.
    pub fn process_collect_create_fees(
        program_id: &Pubkey,
        accounts: &[AccountInfo],
    ) -> ProgramResult {
        let account_info_iter = &mut accounts.iter();
        let config_info = next_account_info(account_info_iter)?;
        let treasury_info = next_account_info(account_info_iter)?;

        let config = Self::load_config(program_id, config_info, SwapError::ConfigNotInitialized)?;
        if *treasury_info.key != config.treasury || treasury_info.key == config_info.key {
            return Err(SwapError::InvalidTreasuryDestination.into());
        }

        let floor = Rent::get()?.minimum_balance(config_info.data_len());
        let excess = config_info.lamports().saturating_sub(floor);
        if excess == 0 {
            return Ok(());
        }
        let config_after = config_info
            .lamports()
            .checked_sub(excess)
            .ok_or(SwapError::CalculationFailure)?;
        let treasury_after = treasury_info
            .lamports()
            .checked_add(excess)
            .ok_or(SwapError::CalculationFailure)?;
        **config_info.try_borrow_mut_lamports()? = config_after;
        **treasury_info.try_borrow_mut_lamports()? = treasury_after;
        Ok(())
    }

    /// Validation, initial LP mint and pack tail of `process_create_pool`.
    fn init_pool_state(
        program_id: &Pubkey,
        fees: Fees,
        swap_curve: SwapCurve,
        accounts: &[AccountInfo],
        swap_constraints: &Option<SwapConstraints>,
    ) -> ProgramResult {
        let account_info_iter = &mut accounts.iter();
        let swap_info = next_account_info(account_info_iter)?;
        let authority_info = next_account_info(account_info_iter)?;
        let token_a_info = next_account_info(account_info_iter)?;
        let token_b_info = next_account_info(account_info_iter)?;
        let pool_mint_info = next_account_info(account_info_iter)?;
        let destination_info = next_account_info(account_info_iter)?;
        let pool_token_program_info = next_account_info(account_info_iter)?;

        let token_program_id = *pool_token_program_info.key;
        if SwapVersion::is_initialized(&swap_info.data.borrow()) {
            return Err(SwapError::AlreadyInUse.into());
        }

        let (swap_authority, bump_seed) =
            Pubkey::find_program_address(&[&swap_info.key.to_bytes()], program_id);
        if *authority_info.key != swap_authority {
            return Err(SwapError::InvalidProgramAddress.into());
        }
        let token_a = Self::unpack_token_account(token_a_info, &token_program_id)?;
        let token_b = Self::unpack_token_account(token_b_info, &token_program_id)?;
        let destination = Self::unpack_token_account(destination_info, &token_program_id)?;
        let pool_mint = {
            let pool_mint_data = pool_mint_info.data.borrow();
            let pool_mint = Self::unpack_mint_with_extensions(
                &pool_mint_data,
                pool_mint_info.owner,
                &token_program_id,
            )?;
            if let Ok(extension) = pool_mint.get_extension::<MintCloseAuthority>() {
                let close_authority: Option<Pubkey> = extension.close_authority.into();
                if close_authority.is_some() {
                    return Err(SwapError::InvalidCloseAuthority.into());
                }
            }
            pool_mint.base
        };
        if *authority_info.key != token_a.owner {
            return Err(SwapError::InvalidOwner.into());
        }
        if *authority_info.key != token_b.owner {
            return Err(SwapError::InvalidOwner.into());
        }
        if *authority_info.key == destination.owner {
            return Err(SwapError::InvalidOutputOwner.into());
        }
        if COption::Some(*authority_info.key) != pool_mint.mint_authority {
            return Err(SwapError::InvalidOwner.into());
        }

        if token_a.mint == token_b.mint {
            return Err(SwapError::RepeatedMint.into());
        }
        // Exempt from reserve exclusion: both counters are packed as zero below.
        swap_curve
            .calculator
            .validate_supply(token_a.amount, token_b.amount)?;
        if token_a.delegate.is_some() {
            return Err(SwapError::InvalidDelegate.into());
        }
        if token_b.delegate.is_some() {
            return Err(SwapError::InvalidDelegate.into());
        }
        if token_a.close_authority.is_some() {
            return Err(SwapError::InvalidCloseAuthority.into());
        }
        if token_b.close_authority.is_some() {
            return Err(SwapError::InvalidCloseAuthority.into());
        }

        if pool_mint.supply != 0 {
            return Err(SwapError::InvalidSupply.into());
        }
        if pool_mint.freeze_authority.is_some() {
            return Err(SwapError::InvalidFreezeAuthority.into());
        }

        if let Some(swap_constraints) = swap_constraints {
            #[cfg(not(feature = "production"))]
            swap_constraints.validate_curve(&swap_curve)?;
            swap_constraints.validate_fees(&fees)?;
        }
        fees.validate()?;
        swap_curve.calculator.validate()?;

        // Virtual lock: `MINIMUM_LP_SUPPLY` of the initial supply is counted in every LP
        // computation (`effective_lp_supply`) but never minted, so no holder can burn it.
        let initial_amount = swap_curve
            .calculator
            .new_pool_supply()
            .checked_sub(u128::from(MINIMUM_LP_SUPPLY))
            .ok_or(SwapError::CalculationFailure)?;

        Self::token_mint_to(
            swap_info.key,
            pool_token_program_info.clone(),
            pool_mint_info.clone(),
            destination_info.clone(),
            authority_info.clone(),
            bump_seed,
            to_u64(initial_amount)?,
        )?;

        let obj = SwapVersion::SwapV2(SwapV2 {
            is_initialized: true,
            bump_seed,
            token_program_id,
            token_a: *token_a_info.key,
            token_b: *token_b_info.key,
            pool_mint: *pool_mint_info.key,
            token_a_mint: token_a.mint,
            token_b_mint: token_b.mint,
            fees,
            swap_curve,
            protocol_fees_a: 0,
            protocol_fees_b: 0,
        });
        SwapVersion::pack(obj, &mut swap_info.data.borrow_mut())?;
        Ok(())
    }

    /// Processes `CreatePool`.
    #[allow(clippy::too_many_arguments)]
    pub fn process_create_pool(
        program_id: &Pubkey,
        fees: Fees,
        swap_curve: SwapCurve,
        fee_bps: u16,
        seed_a: u64,
        seed_b: u64,
        max_create_fee_lamports: u64,
        accounts: &[AccountInfo],
        swap_constraints: &Option<SwapConstraints>,
    ) -> ProgramResult {
        let account_info_iter = &mut accounts.iter();
        let payer_info = next_account_info(account_info_iter)?;
        let pool_info = next_account_info(account_info_iter)?;
        let authority_info = next_account_info(account_info_iter)?;
        let mint_a_info = next_account_info(account_info_iter)?;
        let mint_b_info = next_account_info(account_info_iter)?;
        let vault_a_info = next_account_info(account_info_iter)?;
        let vault_b_info = next_account_info(account_info_iter)?;
        let lp_mint_info = next_account_info(account_info_iter)?;
        let destination_info = next_account_info(account_info_iter)?;
        let pool_token_program_info = next_account_info(account_info_iter)?;
        let system_program_info = next_account_info(account_info_iter)?;
        let config_info = next_account_info(account_info_iter)?;
        let source_a_info = next_account_info(account_info_iter)?;
        let source_b_info = next_account_info(account_info_iter)?;
        let token_a_program_info = next_account_info(account_info_iter)?;
        let token_b_program_info = next_account_info(account_info_iter)?;

        if !payer_info.is_signer {
            return Err(ProgramError::MissingRequiredSignature);
        }

        // Config gate: missing or uninitialized fails closed; mode 0 requires payer == admin.
        let config =
            Self::load_config(program_id, config_info, SwapError::PoolCreationNotConfigured)?;
        if !config.is_permissionless() && *payer_info.key != config.admin {
            return Err(SwapError::PoolCreationRestricted.into());
        }
        let fee_due = if *payer_info.key == config.admin { 0 } else { config.create_fee_lamports };
        if fee_due > max_create_fee_lamports {
            return Err(SwapError::CreateFeeAboveMax.into());
        }

        if SwapVersion::is_initialized(&pool_info.data.borrow()) {
            return Err(SwapError::AlreadyInUse.into());
        }
        let token_program_id = *pool_token_program_info.key;

        // The `fee_bps` seed must agree with the fees that run (floor rule in u128; `trade_num +
        // owner_num == fee_bps` at 10000 denominators).
        fn term(n: u64, d: u64) -> Result<u128, SwapError> {
            if d == 0 {
                Ok(0)
            } else {
                (n as u128)
                    .checked_mul(10000)
                    .ok_or(SwapError::FeeCalculationFailure)?
                    .checked_div(d as u128)
                    .ok_or(SwapError::FeeCalculationFailure)
            }
        }
        let bound = term(fees.trade_fee_numerator, fees.trade_fee_denominator)?
            .checked_add(term(
                fees.owner_trade_fee_numerator,
                fees.owner_trade_fee_denominator,
            )?)
            .ok_or(SwapError::FeeCalculationFailure)?;
        if u128::from(fee_bps) != bound {
            return Err(SwapError::FeeBpsMismatch.into());
        }
        // The bind fixes only the sum; the curated build also pins the exact split (an off-split
        // 30/0 pool would take the 30 bps address).
        if let Some(constraints) = swap_constraints {
            constraints.validate_fee_tier(fee_bps, &fees)?;
        }

        // Nonzero seeds, so no pool is created over tokens someone else left in a vault.
        swap_curve.calculator.validate_supply(seed_a, seed_b)?;

        if mint_a_info.key == mint_b_info.key {
            return Err(SwapError::RepeatedMint.into());
        }
        // Sorted mints: one canonical pool address per (pair, fee tier). Only creation is gated.
        if mint_a_info.key.to_bytes() >= mint_b_info.key.to_bytes() {
            return Err(SwapError::UnsortedMints.into());
        }
        if *token_a_program_info.key != *mint_a_info.owner
            || *token_b_program_info.key != *mint_b_info.owner
        {
            return Err(SwapError::IncorrectTokenProgramId.into());
        }
        Self::reject_hostile_mint_extensions(mint_a_info, token_a_program_info.key)?;
        Self::reject_hostile_mint_extensions(mint_b_info, token_b_program_info.key)?;

        // Canonical bump, never caller-supplied.
        let fee_le = fee_bps.to_le_bytes();
        let (expected_pool, pool_bump) = Pubkey::find_program_address(
            &[
                b"cp_pool",
                mint_a_info.key.as_ref(),
                mint_b_info.key.as_ref(),
                &fee_le,
            ],
            program_id,
        );
        if expected_pool != *pool_info.key {
            return Err(SwapError::InvalidProgramAddress.into());
        }
        let pool_signer_seeds: &[&[u8]] = &[
            b"cp_pool",
            mint_a_info.key.as_ref(),
            mint_b_info.key.as_ref(),
            &fee_le,
            &[pool_bump],
        ];

        let (authority_key, authority_bump) =
            Pubkey::find_program_address(&[&pool_info.key.to_bytes()], program_id);
        if authority_key != *authority_info.key {
            return Err(SwapError::InvalidProgramAddress.into());
        }

        let vault_a = Self::unpack_token_account(vault_a_info, &token_program_id)?;
        let vault_b = Self::unpack_token_account(vault_b_info, &token_program_id)?;
        if vault_a.mint != *mint_a_info.key || vault_b.mint != *mint_b_info.key {
            return Err(SwapError::VaultMintMismatch.into());
        }
        if vault_a.owner != authority_key || vault_b.owner != authority_key {
            return Err(SwapError::InvalidOwner.into());
        }
        // Vaults must be the authority's ATAs (what discoverers derive), or a creator could occupy
        // the (A, B, fee) address with a pool nothing can find.
        for (vault_info, mint_info, token_program_info) in [
            (vault_a_info, mint_a_info, token_a_program_info),
            (vault_b_info, mint_b_info, token_b_program_info),
        ] {
            let (canonical, _) = Pubkey::find_program_address(
                &[
                    authority_key.as_ref(),
                    token_program_info.key.as_ref(),
                    mint_info.key.as_ref(),
                ],
                &ATA_PROGRAM_ID,
            );
            if canonical != *vault_info.key {
                return Err(SwapError::VaultNotCanonical.into());
            }
        }
        let source_a = Self::unpack_token_account(source_a_info, token_a_program_info.key)?;
        let source_b = Self::unpack_token_account(source_b_info, token_b_program_info.key)?;
        if source_a.mint != *mint_a_info.key || source_b.mint != *mint_b_info.key {
            return Err(SwapError::SourceMintMismatch.into());
        }
        let decimals_a = Self::unpack_mint(mint_a_info, token_a_program_info.key)?.decimals;
        let decimals_b = Self::unpack_mint(mint_b_info, token_b_program_info.key)?.decimals;

        let pool_space = SwapVersion::LATEST_LEN;
        Self::create_pda_account(
            payer_info,
            pool_info,
            system_program_info,
            pool_signer_seeds,
            pool_space,
            program_id,
        )?;

        let (expected_lp, lp_bump) =
            Pubkey::find_program_address(&[b"cp_lp", pool_info.key.as_ref()], program_id);
        if expected_lp != *lp_mint_info.key {
            return Err(SwapError::InvalidProgramAddress.into());
        }
        let lp_signer_seeds: &[&[u8]] = &[b"cp_lp", pool_info.key.as_ref(), &[lp_bump]];
        let mint_space = Mint::LEN;
        Self::create_pda_account(
            payer_info,
            lp_mint_info,
            system_program_info,
            lp_signer_seeds,
            mint_space,
            pool_token_program_info.key,
        )?;
        invoke(
            &spl_token_2022::instruction::initialize_mint2(
                pool_token_program_info.key,
                lp_mint_info.key,
                authority_info.key,
                None,
                6, // LP mint decimals
            )?,
            &[lp_mint_info.clone(), pool_token_program_info.clone()],
        )?;

        // Destination LP account, created in-instruction so it cannot be pre-made.
        let account_space = Account::LEN;
        let (expected_dest, dest_bump) =
            Pubkey::find_program_address(&[b"cp_dest", pool_info.key.as_ref()], program_id);
        if expected_dest != *destination_info.key {
            return Err(SwapError::InvalidProgramAddress.into());
        }
        let dest_signer_seeds: &[&[u8]] = &[b"cp_dest", pool_info.key.as_ref(), &[dest_bump]];
        Self::create_pda_account(
            payer_info,
            destination_info,
            system_program_info,
            dest_signer_seeds,
            account_space,
            &token_program_id,
        )?;
        invoke(
            &spl_token_2022::instruction::initialize_account3(
                &token_program_id,
                destination_info.key,
                lp_mint_info.key,
                payer_info.key,
            )?,
            &[destination_info.clone(), lp_mint_info.clone()],
        )?;

        // Seeds move before init: `init_pool_state` validates the vault balances, which hold the seeds.
        Self::token_transfer(
            pool_info.key,
            token_a_program_info.clone(),
            source_a_info.clone(),
            mint_a_info.clone(),
            vault_a_info.clone(),
            payer_info.clone(),
            authority_bump,
            seed_a,
            decimals_a,
        )?;
        Self::token_transfer(
            pool_info.key,
            token_b_program_info.clone(),
            source_b_info.clone(),
            mint_b_info.clone(),
            vault_b_info.clone(),
            payer_info.clone(),
            authority_bump,
            seed_b,
            decimals_b,
        )?;

        let init_accounts = [
            pool_info.clone(),
            authority_info.clone(),
            vault_a_info.clone(),
            vault_b_info.clone(),
            lp_mint_info.clone(),
            destination_info.clone(),
            pool_token_program_info.clone(),
        ];
        Self::init_pool_state(program_id, fees, swap_curve, &init_accounts, swap_constraints)?;

        // Last step, after every refusal, so a refused create never pays. Admin exempt; 0 = off.
        if fee_due > 0 {
            invoke(
                &system_instruction::transfer(payer_info.key, config_info.key, fee_due),
                &[
                    payer_info.clone(),
                    config_info.clone(),
                    system_program_info.clone(),
                ],
            )?;
        }
        Ok(())
    }

    /// Processes `Swap`.
    pub fn process_swap(
        program_id: &Pubkey,
        amount_in: u64,
        minimum_amount_out: u64,
        accounts: &[AccountInfo],
    ) -> ProgramResult {
        Self::process_swap_generic(
            program_id,
            SwapSpec::ExactIn {
                amount_in,
                minimum_amount_out,
            },
            accounts,
        )
    }

    /// Processes `SwapExactOut`.
    pub fn process_swap_exact_out(
        program_id: &Pubkey,
        amount_out: u64,
        maximum_amount_in: u64,
        accounts: &[AccountInfo],
    ) -> ProgramResult {
        Self::process_swap_generic(
            program_id,
            SwapSpec::ExactOut {
                amount_out,
                maximum_amount_in,
            },
            accounts,
        )
    }

    /// The pool authority signs all vault and user-side moves, so as user authority it would spend
    /// any delegate approval a user gave it. Refused.
    fn refuse_pool_authority_as_user(
        authority_info: &AccountInfo,
        user_transfer_authority_info: &AccountInfo,
    ) -> ProgramResult {
        if authority_info.key == user_transfer_authority_info.key {
            return Err(SwapError::InvalidInput.into());
        }
        Ok(())
    }

    /// The supply every LP computation prices on: minted supply plus the virtual lock
    /// (`MINIMUM_LP_SUPPLY`, counted at creation, never minted). Never below the lock, so a
    /// pool whose minted LP was all burned directly still prices deposits.
    fn effective_lp_supply(minted_supply: u64) -> u128 {
        u128::from(minted_supply) + u128::from(MINIMUM_LP_SUPPLY)
    }

    /// Shared engine for exact-in and exact-out.
    fn process_swap_generic(
        program_id: &Pubkey,
        spec: SwapSpec,
        accounts: &[AccountInfo],
    ) -> ProgramResult {
        let account_info_iter = &mut accounts.iter();
        let swap_info = next_account_info(account_info_iter)?;
        let authority_info = next_account_info(account_info_iter)?;
        let user_transfer_authority_info = next_account_info(account_info_iter)?;
        let source_info = next_account_info(account_info_iter)?;
        let swap_source_info = next_account_info(account_info_iter)?;
        let swap_destination_info = next_account_info(account_info_iter)?;
        let destination_info = next_account_info(account_info_iter)?;
        let pool_mint_info = next_account_info(account_info_iter)?;
        let source_token_mint_info = next_account_info(account_info_iter)?;
        let destination_token_mint_info = next_account_info(account_info_iter)?;
        let source_token_program_info = next_account_info(account_info_iter)?;
        let destination_token_program_info = next_account_info(account_info_iter)?;
        let pool_token_program_info = next_account_info(account_info_iter)?;
        Self::refuse_pool_authority_as_user(authority_info, user_transfer_authority_info)?;

        if swap_info.owner != program_id {
            return Err(ProgramError::IncorrectProgramId);
        }
        let token_swap = SwapVersion::unpack(&swap_info.data.borrow())?;

        if *authority_info.key
            != Self::authority_id(program_id, swap_info.key, token_swap.bump_seed())?
        {
            return Err(SwapError::InvalidProgramAddress.into());
        }
        if !(*swap_source_info.key == *token_swap.token_a_account()
            || *swap_source_info.key == *token_swap.token_b_account())
        {
            return Err(SwapError::IncorrectSwapAccount.into());
        }
        if !(*swap_destination_info.key == *token_swap.token_a_account()
            || *swap_destination_info.key == *token_swap.token_b_account())
        {
            return Err(SwapError::IncorrectSwapAccount.into());
        }
        if *swap_source_info.key == *swap_destination_info.key {
            return Err(SwapError::InvalidInput.into());
        }
        if swap_source_info.key == source_info.key {
            return Err(SwapError::InvalidInput.into());
        }
        if swap_destination_info.key == destination_info.key {
            return Err(SwapError::InvalidInput.into());
        }
        if *pool_mint_info.key != *token_swap.pool_mint() {
            return Err(SwapError::IncorrectPoolMint.into());
        }
        if *pool_token_program_info.key != *token_swap.token_program_id() {
            return Err(SwapError::IncorrectTokenProgramId.into());
        }

        let source_account =
            Self::unpack_token_account(swap_source_info, token_swap.token_program_id())?;
        let dest_account =
            Self::unpack_token_account(swap_destination_info, token_swap.token_program_id())?;

        let trade_direction = if *swap_source_info.key == *token_swap.token_a_account() {
            TradeDirection::AtoB
        } else {
            TradeDirection::BtoA
        };

        let (lp_source, lp_dest) = match trade_direction {
            TradeDirection::AtoB => (
                Self::lp_owned(source_account.amount, token_swap.protocol_fees_a())?,
                Self::lp_owned(dest_account.amount, token_swap.protocol_fees_b())?,
            ),
            TradeDirection::BtoA => (
                Self::lp_owned(source_account.amount, token_swap.protocol_fees_b())?,
                Self::lp_owned(dest_account.amount, token_swap.protocol_fees_a())?,
            ),
        };

        // The destination mint's current-epoch transfer fee, read once: exact-out grosses the
        // vault payout up by it, and both modes check what the recipient nets.
        let (destination_fee, destination_mint_decimals) =
            Self::read_transfer_fee(destination_token_mint_info, token_swap.token_program_id())?;

        let result = match spec {
            SwapSpec::ExactIn { amount_in, .. } => {
                let actual_amount_in = {
                    let source_mint_data = source_token_mint_info.data.borrow();
                    let source_mint = Self::unpack_mint_with_extensions(
                        &source_mint_data,
                        source_token_mint_info.owner,
                        token_swap.token_program_id(),
                    )?;

                    if let Ok(transfer_fee_config) =
                        source_mint.get_extension::<TransferFeeConfig>()
                    {
                        amount_in.saturating_sub(
                            transfer_fee_config
                                .calculate_epoch_fee(Clock::get()?.epoch, amount_in)
                                .ok_or(SwapError::FeeCalculationFailure)?,
                        )
                    } else {
                        amount_in
                    }
                };
                token_swap
                    .swap_curve()
                    .swap(
                        u128::from(actual_amount_in),
                        u128::from(lp_source),
                        u128::from(lp_dest),
                        trade_direction,
                        token_swap.fees(),
                    )
                    .ok_or(SwapError::ZeroTradingTokens)?
            }
            SwapSpec::ExactOut { amount_out, .. } => {
                // `amount_out` is what the user receives: the vault pays it grossed up by the
                // destination mint's transfer fee, and the pool's reserves lose the gross.
                let gross_amount_out = Self::gross_up(&destination_fee, amount_out)?;
                token_swap
                    .swap_curve()
                    .swap_for_exact_out(
                        u128::from(gross_amount_out),
                        u128::from(lp_source),
                        u128::from(lp_dest),
                        trade_direction,
                        token_swap.fees(),
                    )
                    .ok_or(SwapError::ZeroTradingTokens)?
            }
        };

        let (source_transfer_amount, source_mint_decimals) = {
            let source_amount_swapped = to_u64(result.source_amount_swapped)?;

            let source_mint_data = source_token_mint_info.data.borrow();
            let source_mint = Self::unpack_mint_with_extensions(
                &source_mint_data,
                source_token_mint_info.owner,
                token_swap.token_program_id(),
            )?;
            let amount =
                if let Ok(transfer_fee_config) = source_mint.get_extension::<TransferFeeConfig>() {
                    source_amount_swapped.saturating_add(
                        transfer_fee_config
                            .calculate_inverse_epoch_fee(Clock::get()?.epoch, source_amount_swapped)
                            .ok_or(SwapError::FeeCalculationFailure)?,
                    )
                } else {
                    source_amount_swapped
                };
            (amount, source_mint.base.decimals)
        };

        if let SwapSpec::ExactOut {
            maximum_amount_in, ..
        } = spec
        {
            if source_transfer_amount > maximum_amount_in {
                return Err(SwapError::ExceededSlippage.into());
            }
        }

        let destination_transfer_amount = {
            let amount_out = to_u64(result.destination_amount_swapped)?;
            let amount_received = Self::net_after_fee(&destination_fee, amount_out)?;
            // Fail closed on the recipient's NET receipt, for both modes.
            let minimum_received = match spec {
                SwapSpec::ExactIn {
                    minimum_amount_out, ..
                } => minimum_amount_out,
                SwapSpec::ExactOut { amount_out, .. } => amount_out,
            };
            if amount_received < minimum_received {
                return Err(SwapError::ExceededSlippage.into());
            }
            amount_out
        };

        Self::token_transfer(
            swap_info.key,
            source_token_program_info.clone(),
            source_info.clone(),
            source_token_mint_info.clone(),
            swap_source_info.clone(),
            user_transfer_authority_info.clone(),
            token_swap.bump_seed(),
            source_transfer_amount,
            source_mint_decimals,
        )?;

        // Accrue the protocol's fee slice to the source counter (the tokens are already in the
        // vault); checked, so a fee is never silently lost.
        let owner_fee = to_u64(result.owner_fee)?;
        {
            let mut data = swap_info.data.borrow_mut();
            let mut v2 = SwapV2::unpack(&data[1..])?;
            let counter = match trade_direction {
                TradeDirection::AtoB => &mut v2.protocol_fees_a,
                TradeDirection::BtoA => &mut v2.protocol_fees_b,
            };
            *counter = counter
                .checked_add(owner_fee)
                .ok_or(SwapError::FeeCalculationFailure)?;
            SwapV2::pack(v2, &mut data[1..])?;
        }

        Self::token_transfer(
            swap_info.key,
            destination_token_program_info.clone(),
            swap_destination_info.clone(),
            destination_token_mint_info.clone(),
            destination_info.clone(),
            authority_info.clone(),
            token_swap.bump_seed(),
            destination_transfer_amount,
            destination_mint_decimals,
        )?;

        Ok(())
    }

    /// Processes `DepositAllTokenTypes`.
    pub fn process_deposit_all_token_types(
        program_id: &Pubkey,
        pool_token_amount: u64,
        maximum_token_a_amount: u64,
        maximum_token_b_amount: u64,
        accounts: &[AccountInfo],
    ) -> ProgramResult {
        let account_info_iter = &mut accounts.iter();
        let swap_info = next_account_info(account_info_iter)?;
        let authority_info = next_account_info(account_info_iter)?;
        let user_transfer_authority_info = next_account_info(account_info_iter)?;
        let source_a_info = next_account_info(account_info_iter)?;
        let source_b_info = next_account_info(account_info_iter)?;
        let token_a_info = next_account_info(account_info_iter)?;
        let token_b_info = next_account_info(account_info_iter)?;
        let pool_mint_info = next_account_info(account_info_iter)?;
        let dest_info = next_account_info(account_info_iter)?;
        let token_a_mint_info = next_account_info(account_info_iter)?;
        let token_b_mint_info = next_account_info(account_info_iter)?;
        let token_a_program_info = next_account_info(account_info_iter)?;
        let token_b_program_info = next_account_info(account_info_iter)?;
        let pool_token_program_info = next_account_info(account_info_iter)?;
        Self::refuse_pool_authority_as_user(authority_info, user_transfer_authority_info)?;

        let token_swap = SwapVersion::unpack(&swap_info.data.borrow())?;
        let calculator = &token_swap.swap_curve().calculator;
        #[cfg(not(feature = "production"))]
        if !calculator.allows_deposits() {
            return Err(SwapError::UnsupportedCurveOperation.into());
        }
        Self::check_accounts(
            token_swap.as_ref(),
            program_id,
            swap_info,
            authority_info,
            token_a_info,
            token_b_info,
            pool_mint_info,
            pool_token_program_info,
            Some(source_a_info),
            Some(source_b_info),
        )?;

        let token_a = Self::unpack_token_account(token_a_info, token_swap.token_program_id())?;
        let token_b = Self::unpack_token_account(token_b_info, token_swap.token_program_id())?;
        let pool_mint = Self::unpack_mint(pool_mint_info, token_swap.token_program_id())?;
        let lp_a = Self::lp_owned(token_a.amount, token_swap.protocol_fees_a())?;
        let lp_b = Self::lp_owned(token_b.amount, token_swap.protocol_fees_b())?;
        let pool_mint_supply = Self::effective_lp_supply(pool_mint.supply);
        let pool_token_amount = u128::from(pool_token_amount);

        let results = calculator
            .pool_tokens_to_trading_tokens(
                pool_token_amount,
                pool_mint_supply,
                u128::from(lp_a),
                u128::from(lp_b),
                RoundDirection::Ceiling,
            )
            .ok_or(SwapError::ZeroTradingTokens)?;
        // The depositor pays any Token-2022 transfer fee on top: gross up the transfer, check
        // slippage on what they pay.
        let token_a_amount = to_u64(results.token_a_amount)?;
        let (token_a_transfer_amount, token_a_decimals) = Self::gross_up_for_transfer_fee(
            token_a_mint_info,
            token_swap.token_program_id(),
            token_a_amount,
        )?;
        if token_a_transfer_amount > maximum_token_a_amount {
            return Err(SwapError::ExceededSlippage.into());
        }
        if token_a_amount == 0 {
            return Err(SwapError::ZeroTradingTokens.into());
        }
        let token_b_amount = to_u64(results.token_b_amount)?;
        let (token_b_transfer_amount, token_b_decimals) = Self::gross_up_for_transfer_fee(
            token_b_mint_info,
            token_swap.token_program_id(),
            token_b_amount,
        )?;
        if token_b_transfer_amount > maximum_token_b_amount {
            return Err(SwapError::ExceededSlippage.into());
        }
        if token_b_amount == 0 {
            return Err(SwapError::ZeroTradingTokens.into());
        }

        let pool_token_amount = to_u64(pool_token_amount)?;

        Self::token_transfer(
            swap_info.key,
            token_a_program_info.clone(),
            source_a_info.clone(),
            token_a_mint_info.clone(),
            token_a_info.clone(),
            user_transfer_authority_info.clone(),
            token_swap.bump_seed(),
            token_a_transfer_amount,
            token_a_decimals,
        )?;
        Self::token_transfer(
            swap_info.key,
            token_b_program_info.clone(),
            source_b_info.clone(),
            token_b_mint_info.clone(),
            token_b_info.clone(),
            user_transfer_authority_info.clone(),
            token_swap.bump_seed(),
            token_b_transfer_amount,
            token_b_decimals,
        )?;
        Self::token_mint_to(
            swap_info.key,
            pool_token_program_info.clone(),
            pool_mint_info.clone(),
            dest_info.clone(),
            authority_info.clone(),
            token_swap.bump_seed(),
            pool_token_amount,
        )?;

        Ok(())
    }

    /// Processes `WithdrawAllTokenTypes`.
    pub fn process_withdraw_all_token_types(
        program_id: &Pubkey,
        pool_token_amount: u64,
        minimum_token_a_amount: u64,
        minimum_token_b_amount: u64,
        accounts: &[AccountInfo],
    ) -> ProgramResult {
        let account_info_iter = &mut accounts.iter();
        let swap_info = next_account_info(account_info_iter)?;
        let authority_info = next_account_info(account_info_iter)?;
        let user_transfer_authority_info = next_account_info(account_info_iter)?;
        let pool_mint_info = next_account_info(account_info_iter)?;
        let source_info = next_account_info(account_info_iter)?;
        let token_a_info = next_account_info(account_info_iter)?;
        let token_b_info = next_account_info(account_info_iter)?;
        let dest_token_a_info = next_account_info(account_info_iter)?;
        let dest_token_b_info = next_account_info(account_info_iter)?;
        let token_a_mint_info = next_account_info(account_info_iter)?;
        let token_b_mint_info = next_account_info(account_info_iter)?;
        let pool_token_program_info = next_account_info(account_info_iter)?;
        let token_a_program_info = next_account_info(account_info_iter)?;
        let token_b_program_info = next_account_info(account_info_iter)?;
        Self::refuse_pool_authority_as_user(authority_info, user_transfer_authority_info)?;

        let token_swap = SwapVersion::unpack(&swap_info.data.borrow())?;
        Self::check_accounts(
            token_swap.as_ref(),
            program_id,
            swap_info,
            authority_info,
            token_a_info,
            token_b_info,
            pool_mint_info,
            pool_token_program_info,
            Some(dest_token_a_info),
            Some(dest_token_b_info),
        )?;

        let token_a = Self::unpack_token_account(token_a_info, token_swap.token_program_id())?;
        let token_b = Self::unpack_token_account(token_b_info, token_swap.token_program_id())?;
        let pool_mint = Self::unpack_mint(pool_mint_info, token_swap.token_program_id())?;

        let calculator = &token_swap.swap_curve().calculator;

        // Burns the full amount (withdraw fee pinned to 0/0).
        let pool_token_amount = u128::from(pool_token_amount);
        let lp_a = Self::lp_owned(token_a.amount, token_swap.protocol_fees_a())?;
        let lp_b = Self::lp_owned(token_b.amount, token_swap.protocol_fees_b())?;

        let results = calculator
            .pool_tokens_to_trading_tokens(
                pool_token_amount,
                Self::effective_lp_supply(pool_mint.supply),
                u128::from(lp_a),
                u128::from(lp_b),
                RoundDirection::Floor,
            )
            .ok_or(SwapError::ZeroTradingTokens)?;
        // The minimums are minimum NET receipts: the transfer fee comes off each payout.
        let (token_a_fee, token_a_decimals) =
            Self::read_transfer_fee(token_a_mint_info, token_swap.token_program_id())?;
        let (token_b_fee, token_b_decimals) =
            Self::read_transfer_fee(token_b_mint_info, token_swap.token_program_id())?;
        let token_a_amount = to_u64(results.token_a_amount)?;
        // Only the non-production Offset and ConstantPrice curves can return more than the reserve.
        #[cfg(not(feature = "production"))]
        let token_a_amount = std::cmp::min(lp_a, token_a_amount);
        if Self::net_after_fee(&token_a_fee, token_a_amount)? < minimum_token_a_amount {
            return Err(SwapError::ExceededSlippage.into());
        }
        // A counter-only side reads as empty, so the other side still withdraws.
        if token_a_amount == 0 && lp_a != 0 {
            return Err(SwapError::ZeroTradingTokens.into());
        }
        let token_b_amount = to_u64(results.token_b_amount)?;
        #[cfg(not(feature = "production"))]
        let token_b_amount = std::cmp::min(lp_b, token_b_amount);
        if Self::net_after_fee(&token_b_fee, token_b_amount)? < minimum_token_b_amount {
            return Err(SwapError::ExceededSlippage.into());
        }
        if token_b_amount == 0 && lp_b != 0 {
            return Err(SwapError::ZeroTradingTokens.into());
        }

        Self::token_burn(
            swap_info.key,
            pool_token_program_info.clone(),
            source_info.clone(),
            pool_mint_info.clone(),
            user_transfer_authority_info.clone(),
            token_swap.bump_seed(),
            to_u64(pool_token_amount)?,
        )?;

        if token_a_amount > 0 {
            Self::token_transfer(
                swap_info.key,
                token_a_program_info.clone(),
                token_a_info.clone(),
                token_a_mint_info.clone(),
                dest_token_a_info.clone(),
                authority_info.clone(),
                token_swap.bump_seed(),
                token_a_amount,
                token_a_decimals,
            )?;
        }
        if token_b_amount > 0 {
            Self::token_transfer(
                swap_info.key,
                token_b_program_info.clone(),
                token_b_info.clone(),
                token_b_mint_info.clone(),
                dest_token_b_info.clone(),
                authority_info.clone(),
                token_swap.bump_seed(),
                token_b_amount,
                token_b_decimals,
            )?;
        }
        Ok(())
    }

    /// Processes `DepositSingleTokenTypeExactAmountIn`.
    pub fn process_deposit_single_token_type_exact_amount_in(
        program_id: &Pubkey,
        source_token_amount: u64,
        minimum_pool_token_amount: u64,
        accounts: &[AccountInfo],
    ) -> ProgramResult {
        let account_info_iter = &mut accounts.iter();
        let swap_info = next_account_info(account_info_iter)?;
        let authority_info = next_account_info(account_info_iter)?;
        let user_transfer_authority_info = next_account_info(account_info_iter)?;
        let source_info = next_account_info(account_info_iter)?;
        let swap_token_a_info = next_account_info(account_info_iter)?;
        let swap_token_b_info = next_account_info(account_info_iter)?;
        let pool_mint_info = next_account_info(account_info_iter)?;
        let destination_info = next_account_info(account_info_iter)?;
        let source_token_mint_info = next_account_info(account_info_iter)?;
        let source_token_program_info = next_account_info(account_info_iter)?;
        let pool_token_program_info = next_account_info(account_info_iter)?;
        Self::refuse_pool_authority_as_user(authority_info, user_transfer_authority_info)?;

        let token_swap = SwapVersion::unpack(&swap_info.data.borrow())?;
        #[cfg(not(feature = "production"))]
        if !token_swap.swap_curve().calculator.allows_deposits() {
            return Err(SwapError::UnsupportedCurveOperation.into());
        }
        let source_account =
            Self::unpack_token_account(source_info, token_swap.token_program_id())?;
        let swap_token_a =
            Self::unpack_token_account(swap_token_a_info, token_swap.token_program_id())?;
        let swap_token_b =
            Self::unpack_token_account(swap_token_b_info, token_swap.token_program_id())?;

        let trade_direction = if source_account.mint == swap_token_a.mint {
            TradeDirection::AtoB
        } else if source_account.mint == swap_token_b.mint {
            TradeDirection::BtoA
        } else {
            return Err(SwapError::IncorrectSwapAccount.into());
        };

        let (source_a_info, source_b_info) = match trade_direction {
            TradeDirection::AtoB => (Some(source_info), None),
            TradeDirection::BtoA => (None, Some(source_info)),
        };

        Self::check_accounts(
            token_swap.as_ref(),
            program_id,
            swap_info,
            authority_info,
            swap_token_a_info,
            swap_token_b_info,
            pool_mint_info,
            pool_token_program_info,
            source_a_info,
            source_b_info,
        )?;

        let pool_mint = Self::unpack_mint(pool_mint_info, token_swap.token_program_id())?;
        let pool_mint_supply = Self::effective_lp_supply(pool_mint.supply);
        let lp_a = Self::lp_owned(swap_token_a.amount, token_swap.protocol_fees_a())?;
        let lp_b = Self::lp_owned(swap_token_b.amount, token_swap.protocol_fees_b())?;
        // LP is issued against what lands, after any transfer fee.
        let (net_source_amount, source_decimals) = Self::net_of_transfer_fee(
            source_token_mint_info,
            token_swap.token_program_id(),
            source_token_amount,
        )?;
        let (pool_token_amount, owner_fee) = token_swap
            .swap_curve()
            .deposit_single_token_type(
                u128::from(net_source_amount),
                u128::from(lp_a),
                u128::from(lp_b),
                pool_mint_supply,
                trade_direction,
                token_swap.fees(),
            )
            .ok_or(SwapError::ZeroTradingTokens)?;

        let pool_token_amount = to_u64(pool_token_amount)?;
        if pool_token_amount < minimum_pool_token_amount {
            return Err(SwapError::ExceededSlippage.into());
        }
        if pool_token_amount == 0 {
            return Err(SwapError::ZeroTradingTokens.into());
        }

        match trade_direction {
            TradeDirection::AtoB => {
                Self::token_transfer(
                    swap_info.key,
                    source_token_program_info.clone(),
                    source_info.clone(),
                    source_token_mint_info.clone(),
                    swap_token_a_info.clone(),
                    user_transfer_authority_info.clone(),
                    token_swap.bump_seed(),
                    source_token_amount,
                    source_decimals,
                )?;
            }
            TradeDirection::BtoA => {
                Self::token_transfer(
                    swap_info.key,
                    source_token_program_info.clone(),
                    source_info.clone(),
                    source_token_mint_info.clone(),
                    swap_token_b_info.clone(),
                    user_transfer_authority_info.clone(),
                    token_swap.bump_seed(),
                    source_token_amount,
                    source_decimals,
                )?;
            }
        }
        // Accrue the protocol's fee slice to the counter (the tokens stay in the vault).
        let owner_fee = to_u64(owner_fee)?;
        if owner_fee > 0 {
            let mut data = swap_info.data.borrow_mut();
            let mut v2 = SwapV2::unpack(&data[1..])?;
            let counter = match trade_direction {
                TradeDirection::AtoB => &mut v2.protocol_fees_a,
                TradeDirection::BtoA => &mut v2.protocol_fees_b,
            };
            *counter = counter
                .checked_add(owner_fee)
                .ok_or(SwapError::FeeCalculationFailure)?;
            SwapV2::pack(v2, &mut data[1..])?;
        }

        Self::token_mint_to(
            swap_info.key,
            pool_token_program_info.clone(),
            pool_mint_info.clone(),
            destination_info.clone(),
            authority_info.clone(),
            token_swap.bump_seed(),
            pool_token_amount,
        )?;

        Ok(())
    }

    /// Processes `WithdrawSingleTokenTypeExactAmountOut`.
    pub fn process_withdraw_single_token_type_exact_amount_out(
        program_id: &Pubkey,
        destination_token_amount: u64,
        maximum_pool_token_amount: u64,
        accounts: &[AccountInfo],
    ) -> ProgramResult {
        let account_info_iter = &mut accounts.iter();
        let swap_info = next_account_info(account_info_iter)?;
        let authority_info = next_account_info(account_info_iter)?;
        let user_transfer_authority_info = next_account_info(account_info_iter)?;
        let pool_mint_info = next_account_info(account_info_iter)?;
        let source_info = next_account_info(account_info_iter)?;
        let swap_token_a_info = next_account_info(account_info_iter)?;
        let swap_token_b_info = next_account_info(account_info_iter)?;
        let destination_info = next_account_info(account_info_iter)?;
        let destination_token_mint_info = next_account_info(account_info_iter)?;
        let pool_token_program_info = next_account_info(account_info_iter)?;
        let destination_token_program_info = next_account_info(account_info_iter)?;
        Self::refuse_pool_authority_as_user(authority_info, user_transfer_authority_info)?;

        let token_swap = SwapVersion::unpack(&swap_info.data.borrow())?;
        let destination_account =
            Self::unpack_token_account(destination_info, token_swap.token_program_id())?;
        let swap_token_a =
            Self::unpack_token_account(swap_token_a_info, token_swap.token_program_id())?;
        let swap_token_b =
            Self::unpack_token_account(swap_token_b_info, token_swap.token_program_id())?;

        let trade_direction = if destination_account.mint == swap_token_a.mint {
            TradeDirection::AtoB
        } else if destination_account.mint == swap_token_b.mint {
            TradeDirection::BtoA
        } else {
            return Err(SwapError::IncorrectSwapAccount.into());
        };

        let (destination_a_info, destination_b_info) = match trade_direction {
            TradeDirection::AtoB => (Some(destination_info), None),
            TradeDirection::BtoA => (None, Some(destination_info)),
        };
        Self::check_accounts(
            token_swap.as_ref(),
            program_id,
            swap_info,
            authority_info,
            swap_token_a_info,
            swap_token_b_info,
            pool_mint_info,
            pool_token_program_info,
            destination_a_info,
            destination_b_info,
        )?;

        let pool_mint = Self::unpack_mint(pool_mint_info, token_swap.token_program_id())?;
        let pool_mint_supply = Self::effective_lp_supply(pool_mint.supply);
        let lp_a = u128::from(Self::lp_owned(swap_token_a.amount, token_swap.protocol_fees_a())?);
        let lp_b = u128::from(Self::lp_owned(swap_token_b.amount, token_swap.protocol_fees_b())?);

        // `destination_token_amount` is what the user receives: the vault pays it grossed up by
        // the mint's transfer fee, the reserve check and the LP price use the gross, and the net
        // is verified below.
        let (destination_fee, destination_decimals) =
            Self::read_transfer_fee(destination_token_mint_info, token_swap.token_program_id())?;
        let destination_gross_amount = Self::gross_up(&destination_fee, destination_token_amount)?;

        // Clamp to the LP-owned reserve of the side tokens leave, so no LP can withdraw protocol
        // fees. The curve's fee gross-up can still reach the reserve; it then returns `None`
        // (fails).
        let lp_out = match trade_direction {
            TradeDirection::AtoB => lp_a,
            TradeDirection::BtoA => lp_b,
        };
        if u128::from(destination_gross_amount) > lp_out {
            return Err(SwapError::ExceededLpReserve.into());
        }
        // Fail closed: the recipient must net what was asked.
        if Self::net_after_fee(&destination_fee, destination_gross_amount)? < destination_token_amount {
            return Err(SwapError::ExceededSlippage.into());
        }

        let (pool_token_amount, owner_fee) = token_swap
            .swap_curve()
            .withdraw_single_token_type_exact_out(
                u128::from(destination_gross_amount),
                lp_a,
                lp_b,
                pool_mint_supply,
                trade_direction,
                token_swap.fees(),
            )
            .ok_or(SwapError::ZeroTradingTokens)?;

        if to_u64(pool_token_amount)? > maximum_pool_token_amount {
            return Err(SwapError::ExceededSlippage.into());
        }
        if pool_token_amount == 0 {
            return Err(SwapError::ZeroTradingTokens.into());
        }

        Self::token_burn(
            swap_info.key,
            pool_token_program_info.clone(),
            source_info.clone(),
            pool_mint_info.clone(),
            user_transfer_authority_info.clone(),
            token_swap.bump_seed(),
            to_u64(pool_token_amount)?,
        )?;

        // Accrue the protocol's fee slice to the counter (the tokens stay in the vault).
        let owner_fee = to_u64(owner_fee)?;
        if owner_fee > 0 {
            let mut data = swap_info.data.borrow_mut();
            let mut v2 = SwapV2::unpack(&data[1..])?;
            let counter = match trade_direction {
                TradeDirection::AtoB => &mut v2.protocol_fees_a,
                TradeDirection::BtoA => &mut v2.protocol_fees_b,
            };
            *counter = counter
                .checked_add(owner_fee)
                .ok_or(SwapError::FeeCalculationFailure)?;
            SwapV2::pack(v2, &mut data[1..])?;
        }

        match trade_direction {
            TradeDirection::AtoB => {
                Self::token_transfer(
                    swap_info.key,
                    destination_token_program_info.clone(),
                    swap_token_a_info.clone(),
                    destination_token_mint_info.clone(),
                    destination_info.clone(),
                    authority_info.clone(),
                    token_swap.bump_seed(),
                    destination_gross_amount,
                    destination_decimals,
                )?;
            }
            TradeDirection::BtoA => {
                Self::token_transfer(
                    swap_info.key,
                    destination_token_program_info.clone(),
                    swap_token_b_info.clone(),
                    destination_token_mint_info.clone(),
                    destination_info.clone(),
                    authority_info.clone(),
                    token_swap.bump_seed(),
                    destination_gross_amount,
                    destination_decimals,
                )?;
            }
        }

        Ok(())
    }

    /// Processes an instruction.
    pub fn process(program_id: &Pubkey, accounts: &[AccountInfo], input: &[u8]) -> ProgramResult {
        Self::process_with_constraints(program_id, accounts, input, &SWAP_CONSTRAINTS)
    }

    /// Processes an instruction with explicit constraints.
    pub fn process_with_constraints(
        program_id: &Pubkey,
        accounts: &[AccountInfo],
        input: &[u8],
        swap_constraints: &Option<SwapConstraints>,
    ) -> ProgramResult {
        let instruction = SwapInstruction::unpack(input)?;
        match instruction {
            SwapInstruction::Initialize => {
                msg!("Instruction: Init (retired)");
                Err(SwapError::InstructionRetired.into())
            }
            SwapInstruction::Swap(Swap {
                amount_in,
                minimum_amount_out,
            }) => {
                msg!("Instruction: Swap");
                Self::process_swap(program_id, amount_in, minimum_amount_out, accounts)
            }
            SwapInstruction::DepositAllTokenTypes(DepositAllTokenTypes {
                pool_token_amount,
                maximum_token_a_amount,
                maximum_token_b_amount,
            }) => {
                msg!("Instruction: DepositAllTokenTypes");
                Self::process_deposit_all_token_types(
                    program_id,
                    pool_token_amount,
                    maximum_token_a_amount,
                    maximum_token_b_amount,
                    accounts,
                )
            }
            SwapInstruction::WithdrawAllTokenTypes(WithdrawAllTokenTypes {
                pool_token_amount,
                minimum_token_a_amount,
                minimum_token_b_amount,
            }) => {
                msg!("Instruction: WithdrawAllTokenTypes");
                Self::process_withdraw_all_token_types(
                    program_id,
                    pool_token_amount,
                    minimum_token_a_amount,
                    minimum_token_b_amount,
                    accounts,
                )
            }
            SwapInstruction::DepositSingleTokenTypeExactAmountIn(
                DepositSingleTokenTypeExactAmountIn {
                    source_token_amount,
                    minimum_pool_token_amount,
                },
            ) => {
                msg!("Instruction: DepositSingleTokenTypeExactAmountIn");
                Self::process_deposit_single_token_type_exact_amount_in(
                    program_id,
                    source_token_amount,
                    minimum_pool_token_amount,
                    accounts,
                )
            }
            SwapInstruction::WithdrawSingleTokenTypeExactAmountOut(
                WithdrawSingleTokenTypeExactAmountOut {
                    destination_token_amount,
                    maximum_pool_token_amount,
                },
            ) => {
                msg!("Instruction: WithdrawSingleTokenTypeExactAmountOut");
                Self::process_withdraw_single_token_type_exact_amount_out(
                    program_id,
                    destination_token_amount,
                    maximum_pool_token_amount,
                    accounts,
                )
            }
            SwapInstruction::SwapExactOut(SwapExactOut {
                amount_out,
                maximum_amount_in,
            }) => {
                msg!("Instruction: SwapExactOut");
                Self::process_swap_exact_out(program_id, amount_out, maximum_amount_in, accounts)
            }
            SwapInstruction::CreatePool(CreatePool {
                fees,
                swap_curve,
                fee_bps,
                seed_a,
                seed_b,
                max_create_fee_lamports,
            }) => {
                msg!("Instruction: CreatePool");
                Self::process_create_pool(
                    program_id,
                    fees,
                    swap_curve,
                    fee_bps,
                    seed_a,
                    seed_b,
                    max_create_fee_lamports,
                    accounts,
                    swap_constraints,
                )
            }
            SwapInstruction::InitializeConfig(InitializeConfig {
                admin,
                treasury,
                mode,
            }) => {
                msg!("Instruction: InitializeConfig");
                Self::process_initialize_config(program_id, admin, treasury, mode, accounts)
            }
            SwapInstruction::SetTreasury(SetTreasury { treasury }) => {
                msg!("Instruction: SetTreasury");
                Self::process_set_treasury(program_id, treasury, accounts)
            }
            SwapInstruction::TransferAdmin(TransferAdmin { pending_admin }) => {
                msg!("Instruction: TransferAdmin");
                Self::process_transfer_admin(program_id, pending_admin, accounts)
            }
            SwapInstruction::AcceptAdmin => {
                msg!("Instruction: AcceptAdmin");
                Self::process_accept_admin(program_id, accounts)
            }
            SwapInstruction::CollectProtocolFees => {
                msg!("Instruction: CollectProtocolFees");
                Self::process_collect_protocol_fees(program_id, accounts)
            }
            SwapInstruction::SetPoolCreation(SetPoolCreation { mode }) => {
                msg!("Instruction: SetPoolCreation");
                Self::process_set_pool_creation(program_id, mode, accounts)
            }
            SwapInstruction::SetCreateFee(SetCreateFee { create_fee_lamports }) => {
                msg!("Instruction: SetCreateFee");
                Self::process_set_create_fee(program_id, create_fee_lamports, accounts)
            }
            SwapInstruction::CollectCreateFees => {
                msg!("Instruction: CollectCreateFees");
                Self::process_collect_create_fees(program_id, accounts)
            }
        }
    }
}

fn to_u64(val: u128) -> Result<u64, SwapError> {
    val.try_into().map_err(|_| SwapError::ConversionFailure)
}

fn invoke_signed_wrapper<T>(
    instruction: &Instruction,
    account_infos: &[AccountInfo],
    signers_seeds: &[&[&[u8]]],
) -> Result<(), ProgramError>
where
    T: 'static + PrintProgramError + DecodeError<T> + FromPrimitive + Error,
{
    invoke_signed(instruction, account_infos, signers_seeds).inspect_err(|err| {
        err.print::<T>();
    })
}

#[cfg(test)]
mod tests;

// ---
// Derived from spl-token-swap (Solana Program Library), Copyright Solana Labs,
// licensed under the Apache License, Version 2.0 (see LICENSES/Apache-2.0.txt).
// Modified by Rome Protocol. Rome's modifications are under the Rome Protocol
// licence (see LICENSE); the upstream portions remain under Apache-2.0. See NOTICE.
