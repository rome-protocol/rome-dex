#[cfg(not(feature = "production"))]
use crate::curve::{constant_price::ConstantPriceCurve, offset::OffsetCurve};
use {
    super::*,
    crate::{
        curve::{
            base::CurveType,
            calculator::{CurveCalculator, INITIAL_SWAP_POOL_AMOUNT},
            constant_product::ConstantProductCurve,
        },
        config::MODE_ADMIN_ONLY,
        instruction::{
            accept_admin, collect_create_fees, collect_protocol_fees, deposit_all_token_types,
            deposit_single_token_type_exact_amount_in, initialize_config, set_create_fee,
            set_pool_creation, set_treasury, swap, swap_exact_out, transfer_admin,
            withdraw_all_token_types, withdraw_single_token_type_exact_amount_out,
        },
    },
    solana_program::{
        clock::Clock, entrypoint::SUCCESS,
        instruction::{AccountMeta, Instruction},
        program_pack::Pack, program_stubs, rent::Rent, system_program,
    },
    solana_sdk::account::{
        create_account_for_test, create_is_signer_account_infos, Account as SolanaAccount,
    },
    spl_token_2022::{
        error::TokenError,
        extension::{
            transfer_fee::{instruction::initialize_transfer_fee_config, TransferFee},
            ExtensionType,
        },
        instruction::{
            approve, freeze_account, initialize_account,
            initialize_immutable_owner, initialize_mint, initialize_mint_close_authority,
            mint_to, set_authority, AuthorityType,
        },
    },
    std::{cell::RefCell, sync::Arc},
    test_case::test_case,
};

// Test program id for the swap program.
const SWAP_PROGRAM_ID: Pubkey = Pubkey::new_from_array([2u8; 32]);

// The pubkeys of the CURRENT outer (top-level) instruction's accounts —
// the rule the runtime actually enforces for `invoke`/`invoke_signed`
// ("the invoked program must be present in the outer transaction"),
// replacing the old "some account_info looks like a token program"
// mimic check. Populated by
// `do_process_instruction_with_fee_constraints` before dispatch. Tests
// run one-per-thread (no #[tokio::test] / thread pool here), so there is
// no cross-test leakage; a direct `invoke_signed` call with no outer
// context (e.g. `test_token_program_id_error`) sees an empty set and is
// refused, exactly like today.
std::thread_local! {
    static OUTER_ACCOUNT_KEYS: RefCell<Vec<Pubkey>> = RefCell::new(Vec::new());
    // The accounts the OUTER instruction marked read-only: a CPI that asks for one of them as
    // writable is a privilege escalation, which the runtime refuses (the stub does too).
    static OUTER_READONLY_KEYS: RefCell<Vec<Pubkey>> = RefCell::new(Vec::new());
    // Every CPI the program made during the last top-level dispatch: (program id, account metas).
    static CPI_LOG: RefCell<Vec<(Pubkey, Vec<AccountMeta>)>> = RefCell::new(Vec::new());
}

/// What the host stub returns for a CPI that makes a read-only outer account writable (the runtime's
/// own error is an InstructionError, which has no ProgramError value).
const TEST_PRIVILEGE_ESCALATION: u32 = 0x5CA1;

/// The system transfers (from, to) the last top-level dispatch made by CPI.
fn logged_system_transfers() -> Vec<(Pubkey, Pubkey)> {
    CPI_LOG.with(|l| {
        l.borrow()
            .iter()
            .filter(|(program, metas)| *program == system_program::id() && metas.len() == 2)
            .map(|(_, metas)| (metas[0].pubkey, metas[1].pubkey))
            .collect()
    })
}

/// Host-side mimic of `SystemInstruction::CreateAccount` — the only system
/// instruction anything in this repo invokes (fail loud if that changes).
/// Manual parse, no bincode dep: `[u32 LE tag==0][u64 LE lamports][u64 LE
/// space][32B owner]`. The one line of real divergence from the on-chain
/// system program: "allocate(space)" becomes "assert pre-sized(space)" —
/// a host `AccountInfo` can't realloc, so the harness must hand a shell of
/// exactly the requested size (the pre-sizing contract).
fn test_system_create_account(data: &[u8], accounts: &[AccountInfo]) -> ProgramResult {
    if accounts.len() != 2 {
        return Err(ProgramError::InvalidInstructionData);
    }
    if data.len() != 52 || u32::from_le_bytes(data[0..4].try_into().unwrap()) != 0 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let lamports = u64::from_le_bytes(data[4..12].try_into().unwrap());
    let space = u64::from_le_bytes(data[12..20].try_into().unwrap());
    let owner = Pubkey::new_from_array(data[20..52].try_into().unwrap());

    let funder = &accounts[0];
    let new = &accounts[1];

    // Fidelity-only: unreachable through CreatePool today (the program
    // checks the payer's signature at :435-437 before any CPI, and `new`
    // is always seed-marked signer by the loop below) — kept for
    // system-program fidelity. No mutant claims this line.
    if !funder.is_signer || !new.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }

    // The stub cannot silently "re-create" a live account: refuse if it
    // isn't a fresh, unowned, zero-lamport shell.
    if *new.owner != system_program::id() || new.lamports() != 0 {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    // The pre-sizing contract itself: any mismatch is refused, never
    // papered over.
    if new.data_len() != space as usize {
        return Err(ProgramError::AccountDataTooSmall);
    }
    // No conjured lamports.
    if funder.lamports() < lamports {
        return Err(ProgramError::InsufficientFunds);
    }

    **funder.try_borrow_mut_lamports()? -= lamports;
    **new.try_borrow_mut_lamports()? += lamports;
    new.assign(&owner);
    Ok(())
}

/// Host-side mimic of `SystemInstruction::Transfer` (the grief-proof
/// creation helper's lamport top-up step). 12-byte data:
/// `[u32 LE tag==2][u64 LE lamports]`.
fn test_system_transfer(data: &[u8], accounts: &[AccountInfo]) -> ProgramResult {
    if accounts.len() != 2 || data.len() != 12 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let amount = u64::from_le_bytes(data[4..12].try_into().unwrap());
    let from = &accounts[0];
    let to = &accounts[1];
    // Mutation target: skip this and `test_stub_transfer_requires_signer`
    // reddens.
    if !from.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if *from.owner != system_program::id() || from.data_len() != 0 {
        return Err(ProgramError::InvalidAccountData);
    }
    if from.lamports() < amount {
        return Err(ProgramError::InsufficientFunds);
    }
    **from.try_borrow_mut_lamports()? -= amount;
    **to.try_borrow_mut_lamports()? += amount;
    Ok(())
}

/// Host-side mimic of `SystemInstruction::Allocate`. 12-byte
/// data: `[u32 LE tag==8][u64 LE space]`. Host contract: `data_len() ==
/// space` (a host `AccountInfo` can't realloc — same pre-sizing
/// divergence as `test_system_create_account`'s).
fn test_system_allocate(data: &[u8], accounts: &[AccountInfo]) -> ProgramResult {
    if accounts.len() != 1 || data.len() != 12 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let space = u64::from_le_bytes(data[4..12].try_into().unwrap());
    let account = &accounts[0];
    if !account.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    // Same "already spoken for" vocabulary `test_system_create_account`
    // uses for the analogous condition — a target not system-owned can
    // never be freshly allocated into, on the host mimic or on-chain.
    if *account.owner != system_program::id() {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    // Mutation target: skip this and the pre-funded-grief test's sizing
    // arm reddens.
    if account.data_len() != space as usize {
        return Err(ProgramError::AccountDataTooSmall);
    }
    Ok(())
}

/// Host-side mimic of `SystemInstruction::Assign`. 36-byte
/// data: `[u32 LE tag==1][32B owner]`.
fn test_system_assign(data: &[u8], accounts: &[AccountInfo]) -> ProgramResult {
    if accounts.len() != 1 || data.len() != 36 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let owner = Pubkey::new_from_array(data[4..36].try_into().unwrap());
    let account = &accounts[0];
    if !account.is_signer {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if *account.owner != system_program::id() {
        return Err(ProgramError::InvalidAccountData);
    }
    account.assign(&owner);
    Ok(())
}

/// Dispatches on the u32 LE discriminant to the system instructions this
/// crate actually invokes (CreateAccount; Transfer/Allocate/
/// Assign for the grief-proof creation). Anything else fails
/// loud — fidelity over completeness; extending the set this crate
/// invokes must extend this dispatcher deliberately, never fall through.
fn test_system_instruction(data: &[u8], accounts: &[AccountInfo]) -> ProgramResult {
    if data.len() < 4 {
        return Err(ProgramError::InvalidInstructionData);
    }
    let tag = u32::from_le_bytes(data[0..4].try_into().unwrap());
    match tag {
        0 => test_system_create_account(data, accounts),
        1 => test_system_assign(data, accounts),
        2 => test_system_transfer(data, accounts),
        8 => test_system_allocate(data, accounts),
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

struct TestSyscallStubs {}
impl program_stubs::SyscallStubs for TestSyscallStubs {
    fn sol_invoke_signed(
        &self,
        instruction: &Instruction,
        account_infos: &[AccountInfo],
        signers_seeds: &[&[&[u8]]],
    ) -> ProgramResult {
        msg!("TestSyscallStubs::sol_invoke_signed()");

        // The rule the runtime actually enforces: the invoked program
        // must be among the accounts of the OUTER instruction. This
        // deliberately REPLACES the old token-presence mimic check,
        // which was stricter than the runtime — it refused a call shape
        // (a minimal-slice token CPI with no token-program account in
        // ITS OWN slice, resolved instead from the transaction) that the
        // deployed program executes daily. A direct `invoke_signed` with
        // no outer context still fails here, same error code as before.
        if !OUTER_ACCOUNT_KEYS.with(|k| k.borrow().contains(&instruction.program_id)) {
            return Err(ProgramError::InvalidAccountData);
        }

        // The runtime also refuses a CPI that makes an account writable that the outer
        // instruction passed read-only.
        let escalates = OUTER_READONLY_KEYS.with(|k| {
            let k = k.borrow();
            instruction.accounts.iter().any(|m| m.is_writable && k.contains(&m.pubkey))
        });
        if escalates {
            return Err(ProgramError::Custom(TEST_PRIVILEGE_ESCALATION));
        }
        CPI_LOG.with(|l| l.borrow_mut().push((instruction.program_id, instruction.accounts.clone())));

        let mut new_account_infos = vec![];
        for meta in instruction.accounts.iter() {
            for account_info in account_infos.iter() {
                if meta.pubkey == *account_info.key {
                    let mut new_account_info = account_info.clone();
                    for seeds in signers_seeds.iter() {
                        let signer =
                            Pubkey::create_program_address(seeds, &SWAP_PROGRAM_ID).unwrap();
                        if *account_info.key == signer {
                            new_account_info.is_signer = true;
                        }
                    }
                    new_account_infos.push(new_account_info);
                    break; // a duplicated account (same key twice) is one entry per meta
                }
            }
        }

        if instruction.program_id == system_program::id() {
            test_system_instruction(&instruction.data, &new_account_infos)
        } else if instruction.program_id == spl_token::id() {
            spl_token::processor::Processor::process(
                &instruction.program_id,
                &new_account_infos,
                &instruction.data,
            )
        } else if instruction.program_id == spl_token_2022::id() {
            spl_token_2022::processor::Processor::process(
                &instruction.program_id,
                &new_account_infos,
                &instruction.data,
            )
        } else {
            Err(ProgramError::IncorrectProgramId)
        }
    }

    fn sol_get_clock_sysvar(&self, var_addr: *mut u8) -> u64 {
        unsafe {
            *(var_addr as *mut _ as *mut Clock) = Clock::default();
        }
        SUCCESS
    }

    // `Rent::default()` (NOT `Rent::free()`) is mandatory: the existing
    // balance helpers (`mint_minimum_balance`/`account_minimum_balance`)
    // already assume it, and a zero rent would make the skip-lamport-
    // transfer mutant undetectable (spl-token's rent-exemption check
    // would pass on 0 lamports either way). Tests that read the rent
    // SYSVAR ACCOUNT directly (`create_account_for_test(&Rent::free())`)
    // are unaffected — this stub only answers the SYSCALL.
    fn sol_get_rent_sysvar(&self, var_addr: *mut u8) -> u64 {
        unsafe {
            *(var_addr as *mut _ as *mut Rent) = Rent::default();
        }
        SUCCESS
    }
}

fn test_syscall_stubs() {
    use std::sync::Once;
    static ONCE: Once = Once::new();

    ONCE.call_once(|| {
        program_stubs::set_syscall_stubs(Box::new(TestSyscallStubs {}));
    });
}

/// Fixture for `InitializeConfig`'s adversarial surface — a
/// fabricated 45-byte ProgramData shell at the loader-derived address
/// (flag=1, authority=`upgrade_authority_key`) plus a system-owned,
/// zero-lamport config shell pre-sized to `ProtocolConfig::LEN`.
/// `init_config` runs the REAL tag-8 instruction through
/// `do_process_instruction` (tests use the deployed path, not hand-
/// packed state) — every consumer that needs a live config calls this.
struct ConfigFixture {
    upgrade_authority_key: Pubkey,
    upgrade_authority_account: SolanaAccount,
    config_key: Pubkey,
    config_account: SolanaAccount,
    programdata_key: Pubkey,
    programdata_account: SolanaAccount,
}

impl ConfigFixture {
    fn new() -> Self {
        let upgrade_authority_key = Pubkey::new_unique();
        let upgrade_authority_account = SolanaAccount::new(0, 0, &system_program::id());

        let (config_key, _bump) =
            Pubkey::find_program_address(&[b"config"], &SWAP_PROGRAM_ID);
        let config_account =
            SolanaAccount::new(0, ProtocolConfig::LEN, &system_program::id());

        let (programdata_key, _bump) = Pubkey::find_program_address(
            &[SWAP_PROGRAM_ID.as_ref()],
            &bpf_loader_upgradeable::id(),
        );
        let mut programdata_account =
            SolanaAccount::new(1, 45, &bpf_loader_upgradeable::id());
        programdata_account.data[0..4].copy_from_slice(&3u32.to_le_bytes()); // ProgramData
        programdata_account.data[12] = 1; // Some(authority)
        programdata_account.data[13..45].copy_from_slice(upgrade_authority_key.as_ref());

        ConfigFixture {
            upgrade_authority_key,
            upgrade_authority_account,
            config_key,
            config_account,
            programdata_key,
            programdata_account,
        }
    }

    /// Runs the real tag-8 `InitializeConfig` through
    /// `do_process_instruction`.
    fn init_config(
        &mut self,
        payer_key: &Pubkey,
        payer_account: &mut SolanaAccount,
        admin: Pubkey,
        treasury: Pubkey,
        mode: u8,
    ) -> ProgramResult {
        let ix = initialize_config(
            &SWAP_PROGRAM_ID,
            payer_key,
            &self.upgrade_authority_key,
            &self.config_key,
            &self.programdata_key,
            InitializeConfig {
                admin,
                treasury,
                mode,
            },
        )
        .unwrap();
        let mut system_program_dummy = SolanaAccount::default();
        do_process_instruction(
            ix,
            vec![
                payer_account,
                &mut self.upgrade_authority_account,
                &mut self.config_account,
                &mut self.programdata_account,
                &mut system_program_dummy,
            ],
        )
    }
}

#[derive(Default)]
struct SwapTransferFees {
    token_a: TransferFee,
    token_b: TransferFee,
}

struct SwapAccountInfo {
    authority_key: Pubkey,
    fees: Fees,
    transfer_fees: SwapTransferFees,
    swap_curve: SwapCurve,
    swap_key: Pubkey,
    swap_account: SolanaAccount,
    pool_mint_key: Pubkey,
    pool_mint_account: SolanaAccount,
    pool_token_key: Pubkey,
    pool_token_account: SolanaAccount,
    token_a_key: Pubkey,
    token_a_account: SolanaAccount,
    token_a_mint_key: Pubkey,
    token_a_mint_account: SolanaAccount,
    token_b_key: Pubkey,
    token_b_account: SolanaAccount,
    token_b_mint_key: Pubkey,
    token_b_mint_account: SolanaAccount,
    pool_token_program_id: Pubkey,
    token_a_program_id: Pubkey,
    token_b_program_id: Pubkey,
    // v2 (tag-7 CreatePool) fields — see `new`/`initialize_swap` below.
    fee_bps: u16,
    // The creator's seed sources (payer-owned), funded so that the
    // vaults end at exactly `token_a_amount`/`token_b_amount` after
    // CreatePool (transfer fees grossed up in `new`).
    source_a_key: Pubkey,
    source_a_account: SolanaAccount,
    source_b_key: Pubkey,
    source_b_account: SolanaAccount,
    seed_a: u64,
    seed_b: u64,
    payer_key: Pubkey,
    payer_account: SolanaAccount,
    // Every SwapAccountInfo carries a REAL, already-
    // initialized config (mode 1 = permissionless) so the tests that
    // predate the config keep their behavior with no other change.
    config_key: Pubkey,
    config_account: SolanaAccount,
    admin_key: Pubkey,
    treasury_key: Pubkey,
}

impl SwapAccountInfo {
    /// v2-native: derives the real CreatePool (tag 7) PDAs + shells.
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        user_key: &Pubkey,
        fees: Fees,
        transfer_fees: SwapTransferFees,
        swap_curve: SwapCurve,
        token_a_amount: u64,
        token_b_amount: u64,
        pool_token_program_id: &Pubkey,
        token_a_program_id: &Pubkey,
        token_b_program_id: &Pubkey,
    ) -> Self {
        let (token_a_mint_key, mut token_a_mint_account) =
            create_mint(token_a_program_id, user_key, None, None, &transfer_fees.token_a);
        let (token_b_mint_key, mut token_b_mint_account) =
            create_mint(token_b_program_id, user_key, None, None, &transfer_fees.token_b);
        // CreatePool requires mint_a < mint_b (bytewise); `new_unique` keys are not
        // ordered across counter bytes, so order the pair here. A mint account's data
        // does not embed its key, so exchanging the keys is safe.
        let (token_a_mint_key, token_b_mint_key) = if token_a_mint_key < token_b_mint_key {
            (token_a_mint_key, token_b_mint_key)
        } else {
            (token_b_mint_key, token_a_mint_key)
        };

        // fee_bps is bound to the fees (create_pool refuses a mismatch); this
        // formula yields the bound value for 10000-denominated fixtures.
        // 0-denominator terms contribute 0.
        let trade_term = if fees.trade_fee_denominator == 0 {
            0
        } else {
            fees.trade_fee_numerator * 10000 / fees.trade_fee_denominator
        };
        let owner_term = if fees.owner_trade_fee_denominator == 0 {
            0
        } else {
            fees.owner_trade_fee_numerator * 10000 / fees.owner_trade_fee_denominator
        };
        let fee_bps = (trade_term + owner_term) as u16;

        let (swap_key, _pool_bump) = Pubkey::find_program_address(
            &[
                b"cp_pool",
                token_a_mint_key.as_ref(),
                token_b_mint_key.as_ref(),
                &fee_bps.to_le_bytes(),
            ],
            &SWAP_PROGRAM_ID,
        );
        // Same derivation Swap/Deposit/Withdraw use ([pool]) — field
        // semantics unchanged from v1.
        let (authority_key, _) =
            Pubkey::find_program_address(&[&swap_key.to_bytes()[..]], &SWAP_PROGRAM_ID);
        let (pool_mint_key, _lp_bump) =
            Pubkey::find_program_address(&[b"cp_lp", swap_key.as_ref()], &SWAP_PROGRAM_ID);
        let (pool_token_key, _dest_bump) =
            Pubkey::find_program_address(&[b"cp_dest", swap_key.as_ref()], &SWAP_PROGRAM_ID);

        // Shells per the pre-sizing contract: system-owned, 0
        // lamports, zero-filled at the EXACT size the program will
        // request — sizes read from the program's own space constants,
        // never hardcoded numbers. NOTE the owner change on the pool
        // shell: v1 pre-owned it (`&SWAP_PROGRAM_ID`); v2 must be
        // system-owned so the CreatePool branch's already-initialized
        // refusal doesn't trip on the fixture's own setup.
        let swap_account = SolanaAccount::new(0, SwapVersion::LATEST_LEN, &system_program::id());
        let pool_mint_account = SolanaAccount::new(0, Mint::LEN, &system_program::id());
        let pool_token_account = SolanaAccount::new(0, Account::LEN, &system_program::id());

        // Vaults: EMPTY, owned by the pool authority — the seed arrives
        // inside CreatePool. The creator's SOURCE accounts hold the
        // seed, grossed up by the mint's transfer fee so the vault ends at
        // exactly `token_*_amount` (every downstream expectation in this
        // module is written against that reserve).
        let (token_a_key, token_a_account) = mint_token_at(
            canonical_vault(&authority_key, token_a_program_id, &token_a_mint_key),
            token_a_program_id,
            &token_a_mint_key,
            &mut token_a_mint_account,
            user_key,
            &authority_key,
            0,
        );
        let (token_b_key, token_b_account) = mint_token_at(
            canonical_vault(&authority_key, token_b_program_id, &token_b_mint_key),
            token_b_program_id,
            &token_b_mint_key,
            &mut token_b_mint_account,
            user_key,
            &authority_key,
            0,
        );
        let seed_a = token_a_amount
            + transfer_fees.token_a.calculate_inverse_fee(token_a_amount).unwrap_or(0);
        let seed_b = token_b_amount
            + transfer_fees.token_b.calculate_inverse_fee(token_b_amount).unwrap_or(0);
        let (source_a_key, source_a_account) = mint_token(
            token_a_program_id,
            &token_a_mint_key,
            &mut token_a_mint_account,
            user_key,
            user_key,
            seed_a,
        );
        let (source_b_key, source_b_account) = mint_token(
            token_b_program_id,
            &token_b_mint_key,
            &mut token_b_mint_account,
            user_key,
            user_key,
            seed_b,
        );

        // cp_dest's owner is the PAYER (processor.rs `:527`) — payer ==
        // user_key, so the initial-LP-owner semantics every existing
        // test relies on (user_key holds the destination) are preserved.
        let payer_key = *user_key;
        let mut payer_account = SolanaAccount::new(10_000_000_000, 0, &system_program::id());

        let admin_key = Pubkey::new_unique();
        let treasury_key = Pubkey::new_unique();
        let mut config_fixture = ConfigFixture::new();
        config_fixture
            .init_config(
                &payer_key,
                &mut payer_account,
                admin_key,
                treasury_key,
                MODE_PERMISSIONLESS,
            )
            .unwrap();
        let config_key = config_fixture.config_key;
        let config_account = config_fixture.config_account;

        SwapAccountInfo {
            authority_key,
            fees,
            transfer_fees,
            swap_curve,
            swap_key,
            swap_account,
            pool_mint_key,
            pool_mint_account,
            pool_token_key,
            pool_token_account,
            token_a_key,
            token_a_account,
            token_a_mint_key,
            token_a_mint_account,
            token_b_key,
            token_b_account,
            token_b_mint_key,
            token_b_mint_account,
            pool_token_program_id: *pool_token_program_id,
            token_a_program_id: *token_a_program_id,
            token_b_program_id: *token_b_program_id,
            fee_bps,
            source_a_key,
            source_a_account,
            source_b_key,
            source_b_account,
            seed_a,
            seed_b,
            payer_key,
            payer_account,
            config_key,
            config_account,
            admin_key,
            treasury_key,
        }
    }

    /// Routes through `&None` (not the compiled-in `SWAP_CONSTRAINTS`) —
    /// constraints are consumed only at creation, so passing
    /// the set explicitly makes the whole behavior suite lane-independent.
    /// In the default build `&None == &SWAP_CONSTRAINTS`, so the default
    /// lane is bit-for-bit the same as today. Signature preserved.
    pub fn initialize_swap(&mut self) -> ProgramResult {
        self.create_pool_with_constraints(&None)
    }

    /// Turns an initialized pool into a LEGACY reverse-order pool (mint A above mint B), the
    /// shape devnet pools created before the sorted-mints rule have. CreatePool now refuses
    /// that order, so the pool is made sorted and then relabelled: every A/B field of this
    /// fixture and of the pool state is exchanged. Swap, Deposit and Withdraw never compare
    /// the two mints, so they must treat it exactly like a sorted pool.
    fn into_legacy_reverse_order(mut self) -> Self {
        let mut state = SwapV2::unpack(&self.swap_account.data[1..]).unwrap();
        assert!(state.token_a_mint.to_bytes() < state.token_b_mint.to_bytes());
        std::mem::swap(&mut state.token_a, &mut state.token_b);
        std::mem::swap(&mut state.token_a_mint, &mut state.token_b_mint);
        std::mem::swap(&mut state.protocol_fees_a, &mut state.protocol_fees_b);
        SwapVersion::pack(SwapVersion::SwapV2(state), &mut self.swap_account.data).unwrap();
        std::mem::swap(&mut self.token_a_key, &mut self.token_b_key);
        std::mem::swap(&mut self.token_a_account, &mut self.token_b_account);
        std::mem::swap(&mut self.token_a_mint_key, &mut self.token_b_mint_key);
        std::mem::swap(&mut self.token_a_mint_account, &mut self.token_b_mint_account);
        std::mem::swap(&mut self.token_a_program_id, &mut self.token_b_program_id);
        std::mem::swap(&mut self.transfer_fees.token_a, &mut self.transfer_fees.token_b);
        std::mem::swap(&mut self.source_a_key, &mut self.source_b_key);
        std::mem::swap(&mut self.source_a_account, &mut self.source_b_account);
        std::mem::swap(&mut self.seed_a, &mut self.seed_b);
        self
    }

    // NOTE on the constraint-lane mutant target: this pass-through has
    // exactly one caller (`initialize_swap` → `&None`), so mutating THIS
    // method to ignore `swap_constraints` survives the suite — it is a
    // no-op today. The constraint lane's real teeth are in the free
    // `run_create_pool` helper, where the constraint tests inject a `Some(..)` set and
    // the pool-PDA fee-owner check reddens when the constraint is applied
    // or ignored. Mutate there, not here.
    fn create_pool_with_constraints(
        &mut self,
        swap_constraints: &Option<SwapConstraints>,
    ) -> ProgramResult {
        let ix = create_pool_ix(
            &self.payer_key,
            &self.swap_key,
            &self.authority_key,
            &self.token_a_mint_key,
            &self.token_b_mint_key,
            &self.token_a_key,
            &self.token_b_key,
            &self.pool_mint_key,
            &self.pool_token_key,
            &self.pool_token_program_id,
            self.fee_bps,
            self.seed_a,
            self.seed_b,
            self.fees.clone(),
            self.swap_curve.clone(),
            &self.config_key,
            &self.source_a_key,
            &self.source_b_key,
            &self.token_a_program_id,
            &self.token_b_program_id,
        );
        let mut authority_dummy = SolanaAccount::default();
        let mut token_program_dummy = SolanaAccount::default();
        let mut system_program_dummy = SolanaAccount::default();
        let mut token_a_program_dummy = SolanaAccount::default();
        let mut token_b_program_dummy = SolanaAccount::default();
        do_process_instruction_with_fee_constraints(
            ix,
            vec![
                &mut self.payer_account,
                &mut self.swap_account,
                &mut authority_dummy,
                &mut self.token_a_mint_account,
                &mut self.token_b_mint_account,
                &mut self.token_a_account,
                &mut self.token_b_account,
                &mut self.pool_mint_account,
                &mut self.pool_token_account,
                &mut token_program_dummy,
                &mut system_program_dummy,
                &mut self.config_account,
                &mut self.source_a_account,
                &mut self.source_b_account,
                &mut token_a_program_dummy,
                &mut token_b_program_dummy,
            ],
            swap_constraints,
        )
    }

    pub fn setup_token_accounts(
        &mut self,
        mint_owner: &Pubkey,
        account_owner: &Pubkey,
        a_amount: u64,
        b_amount: u64,
        pool_amount: u64,
    ) -> (
        Pubkey,
        SolanaAccount,
        Pubkey,
        SolanaAccount,
        Pubkey,
        SolanaAccount,
    ) {
        let (token_a_key, token_a_account) = mint_token(
            &self.token_a_program_id,
            &self.token_a_mint_key,
            &mut self.token_a_mint_account,
            mint_owner,
            account_owner,
            a_amount,
        );
        let (token_b_key, token_b_account) = mint_token(
            &self.token_b_program_id,
            &self.token_b_mint_key,
            &mut self.token_b_mint_account,
            mint_owner,
            account_owner,
            b_amount,
        );
        // Under v2, the pool mint is a system-owned shell until
        // `initialize_swap()` runs; the five pre-init "swap not
        // initialized" negatives call this leg BEFORE that, and
        // `mint_token`'s `initialize_account` would panic against
        // `self.pool_mint_key` (not yet created). The returned account
        // still needs to be a REAL initialized token account, not an
        // inert zeroed shell — this test helper's own `withdraw_*`
        // methods `approve()` it via a real SPL CPI before ever
        // dispatching to the swap program, so a zeroed shell would fail
        // there instead of at the swap-state unpack the pre-init callers
        // actually assert on. Use a disposable throwaway mint instead of
        // the not-yet-existing pool mint — behavior-neutral for every
        // post-init caller.
        let (pool_key, pool_account) = if self.pool_mint_account.owner == system_program::id() {
            let (dummy_mint_key, mut dummy_mint_account) = create_mint(
                &self.pool_token_program_id,
                &self.authority_key,
                None,
                None,
                &TransferFee::default(),
            );
            mint_token(
                &self.pool_token_program_id,
                &dummy_mint_key,
                &mut dummy_mint_account,
                &self.authority_key,
                account_owner,
                pool_amount,
            )
        } else {
            mint_token(
                &self.pool_token_program_id,
                &self.pool_mint_key,
                &mut self.pool_mint_account,
                &self.authority_key,
                account_owner,
                pool_amount,
            )
        };
        (
            token_a_key,
            token_a_account,
            token_b_key,
            token_b_account,
            pool_key,
            pool_account,
        )
    }

    fn get_swap_key(&self, mint_key: &Pubkey) -> &Pubkey {
        if *mint_key == self.token_a_mint_key {
            &self.token_a_key
        } else if *mint_key == self.token_b_mint_key {
            &self.token_b_key
        } else {
            panic!("Could not find matching swap token account");
        }
    }

    fn get_token_program_id(&self, account_key: &Pubkey) -> &Pubkey {
        if *account_key == self.token_a_key {
            &self.token_a_program_id
        } else if *account_key == self.token_b_key {
            &self.token_b_program_id
        } else {
            panic!("Could not find matching swap token account");
        }
    }

    fn get_token_mint(&self, account_key: &Pubkey) -> (Pubkey, SolanaAccount) {
        if *account_key == self.token_a_key {
            (self.token_a_mint_key, self.token_a_mint_account.clone())
        } else if *account_key == self.token_b_key {
            (self.token_b_mint_key, self.token_b_mint_account.clone())
        } else {
            panic!("Could not find matching swap token account");
        }
    }

    fn get_token_account(&self, account_key: &Pubkey) -> &SolanaAccount {
        if *account_key == self.token_a_key {
            &self.token_a_account
        } else if *account_key == self.token_b_key {
            &self.token_b_account
        } else {
            panic!("Could not find matching swap token account");
        }
    }

    fn set_token_account(&mut self, account_key: &Pubkey, account: SolanaAccount) {
        if *account_key == self.token_a_key {
            self.token_a_account = account;
            return;
        } else if *account_key == self.token_b_key {
            self.token_b_account = account;
            return;
        }
        panic!("Could not find matching swap token account");
    }

    #[allow(clippy::too_many_arguments)]
    pub fn swap(
        &mut self,
        user_key: &Pubkey,
        user_source_key: &Pubkey,
        user_source_account: &mut SolanaAccount,
        swap_source_key: &Pubkey,
        swap_destination_key: &Pubkey,
        user_destination_key: &Pubkey,
        user_destination_account: &mut SolanaAccount,
        amount_in: u64,
        minimum_amount_out: u64,
    ) -> ProgramResult {
        let user_transfer_key = Pubkey::new_unique();
        let source_token_program_id = self.get_token_program_id(swap_source_key);
        let destination_token_program_id = self.get_token_program_id(swap_destination_key);
        // approve moving from user source account
        do_process_instruction(
            approve(
                source_token_program_id,
                user_source_key,
                &user_transfer_key,
                user_key,
                &[],
                amount_in,
            )
            .unwrap(),
            vec![
                user_source_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
        )
        .unwrap();

        let (source_mint_key, mut source_mint_account) = self.get_token_mint(swap_source_key);
        let (destination_mint_key, mut destination_mint_account) =
            self.get_token_mint(swap_destination_key);
        let mut swap_source_account = self.get_token_account(swap_source_key).clone();
        let mut swap_destination_account = self.get_token_account(swap_destination_key).clone();

        // perform the swap
        do_process_instruction(
            swap(
                &SWAP_PROGRAM_ID,
                source_token_program_id,
                destination_token_program_id,
                &self.pool_token_program_id,
                &self.swap_key,
                &self.authority_key,
                &user_transfer_key,
                user_source_key,
                swap_source_key,
                swap_destination_key,
                user_destination_key,
                &self.pool_mint_key,
                &source_mint_key,
                &destination_mint_key,
                Swap {
                    amount_in,
                    minimum_amount_out,
                },
            )
            .unwrap(),
            vec![
                &mut self.swap_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                user_source_account,
                &mut swap_source_account,
                &mut swap_destination_account,
                user_destination_account,
                &mut self.pool_mint_account,
                &mut source_mint_account,
                &mut destination_mint_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
        )?;

        self.set_token_account(swap_source_key, swap_source_account);
        self.set_token_account(swap_destination_key, swap_destination_account);

        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn swap_exact_out(
        &mut self,
        user_key: &Pubkey,
        user_source_key: &Pubkey,
        user_source_account: &mut SolanaAccount,
        swap_source_key: &Pubkey,
        swap_destination_key: &Pubkey,
        user_destination_key: &Pubkey,
        user_destination_account: &mut SolanaAccount,
        amount_out: u64,
        maximum_amount_in: u64,
    ) -> ProgramResult {
        let user_transfer_key = Pubkey::new_unique();
        let source_token_program_id = self.get_token_program_id(swap_source_key);
        let destination_token_program_id = self.get_token_program_id(swap_destination_key);
        // approve moving up to the maximum from user source account
        do_process_instruction(
            approve(
                source_token_program_id,
                user_source_key,
                &user_transfer_key,
                user_key,
                &[],
                maximum_amount_in,
            )
            .unwrap(),
            vec![
                user_source_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
        )
        .unwrap();

        let (source_mint_key, mut source_mint_account) = self.get_token_mint(swap_source_key);
        let (destination_mint_key, mut destination_mint_account) =
            self.get_token_mint(swap_destination_key);
        let mut swap_source_account = self.get_token_account(swap_source_key).clone();
        let mut swap_destination_account = self.get_token_account(swap_destination_key).clone();

        do_process_instruction(
            swap_exact_out(
                &SWAP_PROGRAM_ID,
                source_token_program_id,
                destination_token_program_id,
                &self.pool_token_program_id,
                &self.swap_key,
                &self.authority_key,
                &user_transfer_key,
                user_source_key,
                swap_source_key,
                swap_destination_key,
                user_destination_key,
                &self.pool_mint_key,
                &source_mint_key,
                &destination_mint_key,
                SwapExactOut {
                    amount_out,
                    maximum_amount_in,
                },
            )
            .unwrap(),
            vec![
                &mut self.swap_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                user_source_account,
                &mut swap_source_account,
                &mut swap_destination_account,
                user_destination_account,
                &mut self.pool_mint_account,
                &mut source_mint_account,
                &mut destination_mint_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
        )?;

        self.set_token_account(swap_source_key, swap_source_account);
        self.set_token_account(swap_destination_key, swap_destination_account);

        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn deposit_all_token_types(
        &mut self,
        depositor_key: &Pubkey,
        depositor_token_a_key: &Pubkey,
        depositor_token_a_account: &mut SolanaAccount,
        depositor_token_b_key: &Pubkey,
        depositor_token_b_account: &mut SolanaAccount,
        depositor_pool_key: &Pubkey,
        depositor_pool_account: &mut SolanaAccount,
        pool_token_amount: u64,
        maximum_token_a_amount: u64,
        maximum_token_b_amount: u64,
    ) -> ProgramResult {
        let user_transfer_authority = Pubkey::new_unique();
        let token_a_program_id = depositor_token_a_account.owner;
        do_process_instruction(
            approve(
                &token_a_program_id,
                depositor_token_a_key,
                &user_transfer_authority,
                depositor_key,
                &[],
                maximum_token_a_amount,
            )
            .unwrap(),
            vec![
                depositor_token_a_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
        )
        .unwrap();

        let token_b_program_id = depositor_token_b_account.owner;
        do_process_instruction(
            approve(
                &token_b_program_id,
                depositor_token_b_key,
                &user_transfer_authority,
                depositor_key,
                &[],
                maximum_token_b_amount,
            )
            .unwrap(),
            vec![
                depositor_token_b_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
        )
        .unwrap();

        let pool_token_program_id = depositor_pool_account.owner;
        do_process_instruction(
            deposit_all_token_types(
                &SWAP_PROGRAM_ID,
                &token_a_program_id,
                &token_b_program_id,
                &pool_token_program_id,
                &self.swap_key,
                &self.authority_key,
                &user_transfer_authority,
                depositor_token_a_key,
                depositor_token_b_key,
                &self.token_a_key,
                &self.token_b_key,
                &self.pool_mint_key,
                depositor_pool_key,
                &self.token_a_mint_key,
                &self.token_b_mint_key,
                DepositAllTokenTypes {
                    pool_token_amount,
                    maximum_token_a_amount,
                    maximum_token_b_amount,
                },
            )
            .unwrap(),
            vec![
                &mut self.swap_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                depositor_token_a_account,
                depositor_token_b_account,
                &mut self.token_a_account,
                &mut self.token_b_account,
                &mut self.pool_mint_account,
                depositor_pool_account,
                &mut self.token_a_mint_account,
                &mut self.token_b_mint_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn withdraw_all_token_types(
        &mut self,
        user_key: &Pubkey,
        pool_key: &Pubkey,
        pool_account: &mut SolanaAccount,
        token_a_key: &Pubkey,
        token_a_account: &mut SolanaAccount,
        token_b_key: &Pubkey,
        token_b_account: &mut SolanaAccount,
        pool_token_amount: u64,
        minimum_token_a_amount: u64,
        minimum_token_b_amount: u64,
    ) -> ProgramResult {
        let user_transfer_authority_key = Pubkey::new_unique();
        let pool_token_program_id = pool_account.owner;
        // approve user transfer authority to take out pool tokens
        do_process_instruction(
            approve(
                &pool_token_program_id,
                pool_key,
                &user_transfer_authority_key,
                user_key,
                &[],
                pool_token_amount,
            )
            .unwrap(),
            vec![
                pool_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
        )
        .unwrap();

        // withdraw token a and b correctly
        let token_a_program_id = token_a_account.owner;
        let token_b_program_id = token_b_account.owner;
        do_process_instruction(
            withdraw_all_token_types(
                &SWAP_PROGRAM_ID,
                &pool_token_program_id,
                &token_a_program_id,
                &token_b_program_id,
                &self.swap_key,
                &self.authority_key,
                &user_transfer_authority_key,
                &self.pool_mint_key,
                pool_key,
                &self.token_a_key,
                &self.token_b_key,
                token_a_key,
                token_b_key,
                &self.token_a_mint_key,
                &self.token_b_mint_key,
                WithdrawAllTokenTypes {
                    pool_token_amount,
                    minimum_token_a_amount,
                    minimum_token_b_amount,
                },
            )
            .unwrap(),
            vec![
                &mut self.swap_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                &mut self.pool_mint_account,
                pool_account,
                &mut self.token_a_account,
                &mut self.token_b_account,
                token_a_account,
                token_b_account,
                &mut self.token_a_mint_account,
                &mut self.token_b_mint_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn deposit_single_token_type_exact_amount_in(
        &mut self,
        depositor_key: &Pubkey,
        deposit_account_key: &Pubkey,
        deposit_token_account: &mut SolanaAccount,
        deposit_pool_key: &Pubkey,
        deposit_pool_account: &mut SolanaAccount,
        source_token_amount: u64,
        minimum_pool_token_amount: u64,
    ) -> ProgramResult {
        let user_transfer_authority_key = Pubkey::new_unique();
        let source_token_program_id = deposit_token_account.owner;
        do_process_instruction(
            approve(
                &source_token_program_id,
                deposit_account_key,
                &user_transfer_authority_key,
                depositor_key,
                &[],
                source_token_amount,
            )
            .unwrap(),
            vec![
                deposit_token_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
        )
        .unwrap();

        let source_mint_key =
            StateWithExtensions::<Account>::unpack(&deposit_token_account.data)
                .unwrap()
                .base
                .mint;
        let swap_source_key = self.get_swap_key(&source_mint_key);
        let (source_mint_key, mut source_mint_account) = self.get_token_mint(swap_source_key);

        let pool_token_program_id = deposit_pool_account.owner;
        do_process_instruction(
            deposit_single_token_type_exact_amount_in(
                &SWAP_PROGRAM_ID,
                &source_token_program_id,
                &pool_token_program_id,
                &self.swap_key,
                &self.authority_key,
                &user_transfer_authority_key,
                deposit_account_key,
                &self.token_a_key,
                &self.token_b_key,
                &self.pool_mint_key,
                deposit_pool_key,
                &source_mint_key,
                DepositSingleTokenTypeExactAmountIn {
                    source_token_amount,
                    minimum_pool_token_amount,
                },
            )
            .unwrap(),
            vec![
                &mut self.swap_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                deposit_token_account,
                &mut self.token_a_account,
                &mut self.token_b_account,
                &mut self.pool_mint_account,
                deposit_pool_account,
                &mut source_mint_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn withdraw_single_token_type_exact_amount_out(
        &mut self,
        user_key: &Pubkey,
        pool_key: &Pubkey,
        pool_account: &mut SolanaAccount,
        destination_key: &Pubkey,
        destination_account: &mut SolanaAccount,
        destination_token_amount: u64,
        maximum_pool_token_amount: u64,
    ) -> ProgramResult {
        let user_transfer_authority_key = Pubkey::new_unique();
        let pool_token_program_id = pool_account.owner;
        // approve user transfer authority to take out pool tokens
        do_process_instruction(
            approve(
                &pool_token_program_id,
                pool_key,
                &user_transfer_authority_key,
                user_key,
                &[],
                maximum_pool_token_amount,
            )
            .unwrap(),
            vec![
                pool_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
        )
        .unwrap();

        let destination_mint_key =
            StateWithExtensions::<Account>::unpack(&destination_account.data)
                .unwrap()
                .base
                .mint;
        let swap_destination_key = self.get_swap_key(&destination_mint_key);
        let (destination_mint_key, mut destination_mint_account) =
            self.get_token_mint(swap_destination_key);

        let destination_token_program_id = destination_account.owner;
        do_process_instruction(
            withdraw_single_token_type_exact_amount_out(
                &SWAP_PROGRAM_ID,
                &pool_token_program_id,
                &destination_token_program_id,
                &self.swap_key,
                &self.authority_key,
                &user_transfer_authority_key,
                &self.pool_mint_key,
                pool_key,
                &self.token_a_key,
                &self.token_b_key,
                destination_key,
                &destination_mint_key,
                WithdrawSingleTokenTypeExactAmountOut {
                    destination_token_amount,
                    maximum_pool_token_amount,
                },
            )
            .unwrap(),
            vec![
                &mut self.swap_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                &mut self.pool_mint_account,
                pool_account,
                &mut self.token_a_account,
                &mut self.token_b_account,
                destination_account,
                &mut destination_mint_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
        )
    }
}

/// Seeds `protocol_fees_a`/`protocol_fees_b` directly in packed swap
/// state, AND mints the matching extra tokens into the vaults via raw
/// state surgery (no CPI, no mint-authority needed — `Account::LEN` is
/// the shared base layout both spl-token and spl-token-2022 use, same
/// convention `StateWithExtensions::<Account>` already relies on
/// throughout this file). Exclusion correctness is tested ORTHOGONALLY
/// to accrual correctness: these counters are seeded, never
/// swap-produced.
fn seed_protocol_fees(accounts: &mut SwapAccountInfo, fee_a: u64, fee_b: u64) {
    if fee_a > 0 {
        let mut token_a =
            Account::unpack_from_slice(&accounts.token_a_account.data[..Account::LEN])
                .unwrap();
        token_a.amount = token_a.amount.checked_add(fee_a).unwrap();
        token_a.pack_into_slice(&mut accounts.token_a_account.data[..Account::LEN]);
    }
    if fee_b > 0 {
        let mut token_b =
            Account::unpack_from_slice(&accounts.token_b_account.data[..Account::LEN])
                .unwrap();
        token_b.amount = token_b.amount.checked_add(fee_b).unwrap();
        token_b.pack_into_slice(&mut accounts.token_b_account.data[..Account::LEN]);
    }
    let mut data = accounts.swap_account.data.clone();
    let mut v2 = SwapV2::unpack_from_slice(&data[1..]).unwrap();
    v2.protocol_fees_a = v2.protocol_fees_a.checked_add(fee_a).unwrap();
    v2.protocol_fees_b = v2.protocol_fees_b.checked_add(fee_b).unwrap();
    v2.pack_into_slice(&mut data[1..]);
    accounts.swap_account.data = data;
}

fn mint_minimum_balance() -> u64 {
    Rent::default().minimum_balance(spl_token::state::Mint::get_packed_len())
}

fn account_minimum_balance() -> u64 {
    Rent::default().minimum_balance(spl_token::state::Account::get_packed_len())
}

fn do_process_instruction_with_fee_constraints(
    instruction: Instruction,
    accounts: Vec<&mut SolanaAccount>,
    swap_constraints: &Option<SwapConstraints>,
) -> ProgramResult {
    test_syscall_stubs();

    // Populate the outer-instruction account set BEFORE dispatch —
    // this is what `sol_invoke_signed` checks a nested CPI's program_id
    // against. Tests run one-per-thread, so the last populate always
    // matches "accounts present in the current transaction"; no
    // cross-test leakage.
    OUTER_ACCOUNT_KEYS.with(|k| {
        *k.borrow_mut() = instruction.accounts.iter().map(|m| m.pubkey).collect();
    });
    OUTER_READONLY_KEYS.with(|k| {
        *k.borrow_mut() = instruction
            .accounts
            .iter()
            .filter(|m| !m.is_writable)
            .map(|m| m.pubkey)
            .collect();
    });
    CPI_LOG.with(|l| l.borrow_mut().clear());

    // approximate the logic in the actual runtime which runs the instruction
    // and only updates accounts if the instruction is successful
    let mut account_clones = accounts.iter().map(|x| (*x).clone()).collect::<Vec<_>>();
    let mut meta = instruction
        .accounts
        .iter()
        .zip(account_clones.iter_mut())
        .map(|(account_meta, account)| (&account_meta.pubkey, account_meta.is_signer, account))
        .collect::<Vec<_>>();
    let mut account_infos = create_is_signer_account_infos(&mut meta);
    let res = if instruction.program_id == SWAP_PROGRAM_ID {
        Processor::process_with_constraints(
            &instruction.program_id,
            &account_infos,
            &instruction.data,
            swap_constraints,
        )
    } else if instruction.program_id == spl_token::id() {
        spl_token::processor::Processor::process(
            &instruction.program_id,
            &account_infos,
            &instruction.data,
        )
    } else if instruction.program_id == spl_token_2022::id() {
        spl_token_2022::processor::Processor::process(
            &instruction.program_id,
            &account_infos,
            &instruction.data,
        )
    } else {
        Err(ProgramError::IncorrectProgramId)
    };

    if res.is_ok() {
        let mut account_metas = instruction
            .accounts
            .iter()
            .zip(accounts)
            .map(|(account_meta, account)| (&account_meta.pubkey, account))
            .collect::<Vec<_>>();
        for account_info in account_infos.iter_mut() {
            for account_meta in account_metas.iter_mut() {
                if account_info.key == account_meta.0 {
                    let account = &mut account_meta.1;
                    account.owner = *account_info.owner;
                    account.lamports = **account_info.lamports.borrow();
                    account.data = account_info.data.borrow().to_vec();
                }
            }
        }
    }
    res
}

fn do_process_instruction(
    instruction: Instruction,
    accounts: Vec<&mut SolanaAccount>,
) -> ProgramResult {
    do_process_instruction_with_fee_constraints(instruction, accounts, &SWAP_CONSTRAINTS)
}

fn mint_token(
    program_id: &Pubkey,
    mint_key: &Pubkey,
    mint_account: &mut SolanaAccount,
    mint_authority_key: &Pubkey,
    account_owner_key: &Pubkey,
    amount: u64,
) -> (Pubkey, SolanaAccount) {
    mint_token_at(
        Pubkey::new_unique(),
        program_id,
        mint_key,
        mint_account,
        mint_authority_key,
        account_owner_key,
        amount,
    )
}

/// The pool authority's canonical associated token account address for
/// `mint` under `token_program` — what `process_create_pool` requires
/// the vaults to be (mirrors the ATA program's derivation).
fn canonical_vault(authority: &Pubkey, token_program: &Pubkey, mint: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[authority.as_ref(), token_program.as_ref(), mint.as_ref()],
        &ATA_PROGRAM_ID,
    )
    .0
}

/// `mint_token` at a CHOSEN address (a host fixture can place a token
/// account anywhere — used to put the vaults at their canonical ATA
/// addresses without running the ATA program).
#[allow(clippy::too_many_arguments)]
fn mint_token_at(
    account_key: Pubkey,
    program_id: &Pubkey,
    mint_key: &Pubkey,
    mint_account: &mut SolanaAccount,
    mint_authority_key: &Pubkey,
    account_owner_key: &Pubkey,
    amount: u64,
) -> (Pubkey, SolanaAccount) {
    let space = if *program_id == spl_token_2022::id() {
        ExtensionType::try_calculate_account_len::<Account>(&[
            ExtensionType::ImmutableOwner,
            ExtensionType::TransferFeeAmount,
        ])
        .unwrap()
    } else {
        Account::get_packed_len()
    };
    let minimum_balance = Rent::default().minimum_balance(space);
    let mut account_account = SolanaAccount::new(minimum_balance, space, program_id);
    let mut mint_authority_account = SolanaAccount::default();
    let mut rent_sysvar_account = create_account_for_test(&Rent::free());

    // no-ops in normal token, so we're good to run it either way
    do_process_instruction(
        initialize_immutable_owner(program_id, &account_key).unwrap(),
        vec![&mut account_account],
    )
    .unwrap();

    do_process_instruction(
        initialize_account(program_id, &account_key, mint_key, account_owner_key).unwrap(),
        vec![
            &mut account_account,
            mint_account,
            &mut mint_authority_account,
            &mut rent_sysvar_account,
        ],
    )
    .unwrap();

    if amount > 0 {
        do_process_instruction(
            mint_to(
                program_id,
                mint_key,
                &account_key,
                mint_authority_key,
                &[],
                amount,
            )
            .unwrap(),
            vec![
                mint_account,
                &mut account_account,
                &mut mint_authority_account,
            ],
        )
        .unwrap();
    }

    (account_key, account_account)
}

fn create_mint(
    program_id: &Pubkey,
    authority_key: &Pubkey,
    freeze_authority: Option<&Pubkey>,
    close_authority: Option<&Pubkey>,
    fees: &TransferFee,
) -> (Pubkey, SolanaAccount) {
    let mint_key = Pubkey::new_unique();
    let space = if *program_id == spl_token_2022::id() {
        if close_authority.is_some() {
            ExtensionType::try_calculate_account_len::<Mint>(&[
                ExtensionType::MintCloseAuthority,
                ExtensionType::TransferFeeConfig,
            ])
            .unwrap()
        } else {
            ExtensionType::try_calculate_account_len::<Mint>(&[
                ExtensionType::TransferFeeConfig,
            ])
            .unwrap()
        }
    } else {
        Mint::get_packed_len()
    };
    let minimum_balance = Rent::default().minimum_balance(space);
    let mut mint_account = SolanaAccount::new(minimum_balance, space, program_id);
    let mut rent_sysvar_account = create_account_for_test(&Rent::free());

    if *program_id == spl_token_2022::id() {
        if close_authority.is_some() {
            do_process_instruction(
                initialize_mint_close_authority(program_id, &mint_key, close_authority)
                    .unwrap(),
                vec![&mut mint_account],
            )
            .unwrap();
        }
        do_process_instruction(
            initialize_transfer_fee_config(
                program_id,
                &mint_key,
                freeze_authority,
                freeze_authority,
                fees.transfer_fee_basis_points.into(),
                fees.maximum_fee.into(),
            )
            .unwrap(),
            vec![&mut mint_account],
        )
        .unwrap();
    }
    do_process_instruction(
        initialize_mint(program_id, &mint_key, authority_key, freeze_authority, 2).unwrap(),
        vec![&mut mint_account, &mut rent_sysvar_account],
    )
    .unwrap();

    (mint_key, mint_account)
}

#[test_case(spl_token::id(); "token")]
#[test_case(spl_token_2022::id(); "token-2022")]
fn test_token_program_id_error(token_program_id: Pubkey) {
    test_syscall_stubs();
    let swap_key = Pubkey::new_unique();
    let (authority_key, bump_seed) =
        Pubkey::find_program_address(&[&swap_key.to_bytes()[..]], &SWAP_PROGRAM_ID);
    // Real, correctly-authorized accounts (not empty shells): this is
    // what makes the outer-account-set check the ONLY thing standing
    // between this call and success — with real accounts, an
    // `InvalidAccountData` from downstream unpack (e.g. an empty mint
    // buffer) can't coincidentally masquerade as the check's refusal
    // and hide a dropped check.
    let (mint_key, mut mint_account) = create_mint(
        &token_program_id,
        &authority_key,
        None,
        None,
        &TransferFee::default(),
    );
    let (destination_key, destination_account) = mint_token(
        &token_program_id,
        &mint_key,
        &mut mint_account,
        &authority_key,
        &Pubkey::new_unique(),
        0,
    );
    let mut mint = (mint_key, mint_account);
    let mut destination = (destination_key, destination_account);
    let mut authority = (authority_key, SolanaAccount::default());
    let swap_bytes = swap_key.to_bytes();
    let authority_signature_seeds = [&swap_bytes[..32], &[bump_seed]];
    let signers = &[&authority_signature_seeds[..]];
    let ix = mint_to(
        &token_program_id,
        &mint.0,
        &destination.0,
        &authority.0,
        &[],
        10,
    )
    .unwrap();
    let mint = (&mut mint).into();
    let destination = (&mut destination).into();
    let authority = (&mut authority).into();

    // No outer `do_process_instruction*` dispatch precedes this call —
    // OUTER_ACCOUNT_KEYS carries whatever the last top-level dispatch
    // (inside `create_mint`/`mint_token` above) left behind, which never
    // includes `token_program_id` — so the refusal below is the
    // outer-account-set check, not a setup accident. This is the
    // pinning test for that rule: a direct `invoke_signed` with
    // no outer context still fails, same error code as before the
    // restructure.
    let err = invoke_signed(&ix, &[mint, destination, authority], signers).unwrap_err();
    assert_eq!(err, ProgramError::InvalidAccountData);
}

#[test_case(spl_token::id(); "token")]
#[test_case(spl_token_2022::id(); "token-2022")]
fn test_token_error(token_program_id: Pubkey) {
    test_syscall_stubs();
    let swap_key = Pubkey::new_unique();
    let mut mint = (
        Pubkey::new_unique(),
        SolanaAccount::new(
            mint_minimum_balance(),
            spl_token::state::Mint::get_packed_len(),
            &token_program_id,
        ),
    );
    let mut destination = (
        Pubkey::new_unique(),
        SolanaAccount::new(
            account_minimum_balance(),
            spl_token::state::Account::get_packed_len(),
            &token_program_id,
        ),
    );
    let mut token_program = (token_program_id, SolanaAccount::default());
    let (authority_key, bump_seed) =
        Pubkey::find_program_address(&[&swap_key.to_bytes()[..]], &SWAP_PROGRAM_ID);
    let mut authority = (authority_key, SolanaAccount::default());
    let swap_bytes = swap_key.to_bytes();
    let authority_signature_seeds = [&swap_bytes[..32], &[bump_seed]];
    let signers = &[&authority_signature_seeds[..]];
    let mut rent_sysvar = (
        Pubkey::new_unique(),
        create_account_for_test(&Rent::default()),
    );
    do_process_instruction(
        initialize_mint(
            &token_program.0,
            &mint.0,
            &authority.0,
            Some(&authority.0),
            2,
        )
        .unwrap(),
        vec![&mut mint.1, &mut rent_sysvar.1],
    )
    .unwrap();
    do_process_instruction(
        initialize_account(&token_program.0, &destination.0, &mint.0, &authority.0).unwrap(),
        vec![
            &mut destination.1,
            &mut mint.1,
            &mut authority.1,
            &mut rent_sysvar.1,
            &mut token_program.1,
        ],
    )
    .unwrap();
    do_process_instruction(
        freeze_account(&token_program.0, &destination.0, &mint.0, &authority.0, &[]).unwrap(),
        vec![
            &mut destination.1,
            &mut mint.1,
            &mut authority.1,
            &mut token_program.1,
        ],
    )
    .unwrap();
    let ix = mint_to(
        &token_program.0,
        &mint.0,
        &destination.0,
        &authority.0,
        &[],
        10,
    )
    .unwrap();
    // This call simulates a nested CPI in isolation, with no enclosing
    // `do_process_instruction*` dispatch to populate the outer-account
    // set — declare the token program present in the (simulated)
    // outer transaction, same as every real Rome-dex instruction that
    // CPIs into it (Swap/Deposit/Withdraw all carry the token program as
    // a top-level account meta).
    OUTER_ACCOUNT_KEYS.with(|k| *k.borrow_mut() = vec![token_program.0]);
    OUTER_READONLY_KEYS.with(|k| k.borrow_mut().clear()); // no enclosing dispatch: nothing read-only
    let mint_info = (&mut mint).into();
    let destination_info = (&mut destination).into();
    let authority_info = (&mut authority).into();
    let token_program_info = (&mut token_program).into();

    let err = invoke_signed_wrapper::<TokenError>(
        &ix,
        &[
            mint_info,
            destination_info,
            authority_info,
            token_program_info,
        ],
        signers,
    )
    .unwrap_err();
    assert_eq!(err, ProgramError::Custom(TokenError::AccountFrozen as u32));
}


#[test_case(spl_token::id(), spl_token::id(), spl_token::id(); "all-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token_2022::id(); "all-token-2022")]
#[test_case(spl_token::id(), spl_token_2022::id(), spl_token_2022::id(); "mixed-pool-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token::id(); "mixed-pool-token-2022")]
fn test_deposit(
    pool_token_program_id: Pubkey,
    token_a_program_id: Pubkey,
    token_b_program_id: Pubkey,
) {
    let user_key = Pubkey::new_unique();
    let depositor_key = Pubkey::new_unique();
    let trade_fee_numerator = 1;
    let trade_fee_denominator = 2;
    let owner_trade_fee_numerator = 1;
    let owner_trade_fee_denominator = 10;
    let owner_withdraw_fee_numerator = 1;
    let owner_withdraw_fee_denominator = 5;
    let host_fee_numerator = 20;
    let host_fee_denominator = 100;

    let fees = Fees {
        trade_fee_numerator,
        trade_fee_denominator,
        owner_trade_fee_numerator,
        owner_trade_fee_denominator,
        owner_withdraw_fee_numerator,
        owner_withdraw_fee_denominator,
        host_fee_numerator,
        host_fee_denominator,
    };

    let token_a_amount = 1000;
    let token_b_amount = 9000;
    let curve_type = CurveType::ConstantProduct;
    let swap_curve = SwapCurve {
        curve_type,
        calculator: Arc::new(ConstantProductCurve {}),
    };

    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees,
        SwapTransferFees::default(),
        swap_curve,
        token_a_amount,
        token_b_amount,
        &pool_token_program_id,
        &token_a_program_id,
        &token_b_program_id,
    );

    // depositing 10% of the current pool amount in token A and B means
    // that our pool tokens will be worth 1 / 10 of the current pool amount
    let pool_amount = INITIAL_SWAP_POOL_AMOUNT / 10;
    let deposit_a = token_a_amount / 10;
    let deposit_b = token_b_amount / 10;

    // swap not initialized
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        assert_eq!(
            Err(ProgramError::UninitializedAccount),
            accounts.deposit_all_token_types(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                pool_amount.try_into().unwrap(),
                deposit_a,
                deposit_b,
            )
        );
    }

    accounts.initialize_swap().unwrap();

    // wrong owner for swap account
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        let old_swap_account = accounts.swap_account;
        let mut wrong_swap_account = old_swap_account.clone();
        wrong_swap_account.owner = pool_token_program_id;
        accounts.swap_account = wrong_swap_account;
        assert_eq!(
            Err(ProgramError::IncorrectProgramId),
            accounts.deposit_all_token_types(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                pool_amount.try_into().unwrap(),
                deposit_a,
                deposit_b,
            )
        );
        accounts.swap_account = old_swap_account;
    }

    // wrong bump seed for authority_key
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        let old_authority = accounts.authority_key;
        let (bad_authority_key, _bump_seed) = Pubkey::find_program_address(
            &[&accounts.swap_key.to_bytes()[..]],
            &pool_token_program_id,
        );
        accounts.authority_key = bad_authority_key;
        assert_eq!(
            Err(SwapError::InvalidProgramAddress.into()),
            accounts.deposit_all_token_types(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                pool_amount.try_into().unwrap(),
                deposit_a,
                deposit_b,
            )
        );
        accounts.authority_key = old_authority;
    }

    // not enough token A
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &depositor_key,
            deposit_a / 2,
            deposit_b,
            0,
        );
        assert_eq!(
            Err(TokenError::InsufficientFunds.into()),
            accounts.deposit_all_token_types(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                pool_amount.try_into().unwrap(),
                deposit_a,
                deposit_b,
            )
        );
    }

    // not enough token B
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &depositor_key,
            deposit_a,
            deposit_b / 2,
            0,
        );
        assert_eq!(
            Err(TokenError::InsufficientFunds.into()),
            accounts.deposit_all_token_types(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                pool_amount.try_into().unwrap(),
                deposit_a,
                deposit_b,
            )
        );
    }

    // wrong swap token accounts
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        let expected_error: ProgramError = if token_a_account.owner == token_b_account.owner {
            TokenError::MintMismatch.into()
        } else {
            ProgramError::InvalidAccountData
        };
        assert_eq!(
            Err(expected_error),
            accounts.deposit_all_token_types(
                &depositor_key,
                &token_b_key,
                &mut token_b_account,
                &token_a_key,
                &mut token_a_account,
                &pool_key,
                &mut pool_account,
                pool_amount.try_into().unwrap(),
                deposit_a,
                deposit_b,
            )
        );
    }

    // wrong pool token account
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            mut _pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        let (
            wrong_token_key,
            mut wrong_token_account,
            _token_b_key,
            mut _token_b_account,
            _pool_key,
            pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        let expected_error: ProgramError = if token_a_account.owner == pool_account.owner {
            TokenError::MintMismatch.into()
        } else {
            SwapError::IncorrectTokenProgramId.into()
        };
        assert_eq!(
            Err(expected_error),
            accounts.deposit_all_token_types(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                &wrong_token_key,
                &mut wrong_token_account,
                pool_amount.try_into().unwrap(),
                deposit_a,
                deposit_b,
            )
        );
    }

    // no approval
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        let user_transfer_authority_key = Pubkey::new_unique();
        assert_eq!(
            Err(TokenError::OwnerMismatch.into()),
            do_process_instruction(
                deposit_all_token_types(
                    &SWAP_PROGRAM_ID,
                    &token_a_program_id,
                    &token_b_program_id,
                    &pool_token_program_id,
                    &accounts.swap_key,
                    &accounts.authority_key,
                    &user_transfer_authority_key,
                    &token_a_key,
                    &token_b_key,
                    &accounts.token_a_key,
                    &accounts.token_b_key,
                    &accounts.pool_mint_key,
                    &pool_key,
                    &accounts.token_a_mint_key,
                    &accounts.token_b_mint_key,
                    DepositAllTokenTypes {
                        pool_token_amount: pool_amount.try_into().unwrap(),
                        maximum_token_a_amount: deposit_a,
                        maximum_token_b_amount: deposit_b,
                    },
                )
                .unwrap(),
                vec![
                    &mut accounts.swap_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut token_a_account,
                    &mut token_b_account,
                    &mut accounts.token_a_account,
                    &mut accounts.token_b_account,
                    &mut accounts.pool_mint_account,
                    &mut pool_account,
                    &mut accounts.token_a_mint_account,
                    &mut accounts.token_b_mint_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                ],
            )
        );
    }

    // wrong token program id
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        let wrong_key = Pubkey::new_unique();
        assert_eq!(
            Err(SwapError::IncorrectTokenProgramId.into()),
            do_process_instruction(
                deposit_all_token_types(
                    &SWAP_PROGRAM_ID,
                    &wrong_key,
                    &wrong_key,
                    &wrong_key,
                    &accounts.swap_key,
                    &accounts.authority_key,
                    &Pubkey::new_unique(),
                    &token_a_key,
                    &token_b_key,
                    &accounts.token_a_key,
                    &accounts.token_b_key,
                    &accounts.pool_mint_key,
                    &pool_key,
                    &accounts.token_a_mint_key,
                    &accounts.token_b_mint_key,
                    DepositAllTokenTypes {
                        pool_token_amount: pool_amount.try_into().unwrap(),
                        maximum_token_a_amount: deposit_a,
                        maximum_token_b_amount: deposit_b,
                    },
                )
                .unwrap(),
                vec![
                    &mut accounts.swap_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut token_a_account,
                    &mut token_b_account,
                    &mut accounts.token_a_account,
                    &mut accounts.token_b_account,
                    &mut accounts.pool_mint_account,
                    &mut pool_account,
                    &mut accounts.token_a_mint_account,
                    &mut accounts.token_b_mint_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                ],
            )
        );
    }

    // wrong swap token accounts
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);

        let old_a_key = accounts.token_a_key;
        let old_a_account = accounts.token_a_account;

        accounts.token_a_key = token_a_key;
        accounts.token_a_account = token_a_account.clone();

        // wrong swap token a account
        assert_eq!(
            Err(SwapError::IncorrectSwapAccount.into()),
            accounts.deposit_all_token_types(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                pool_amount.try_into().unwrap(),
                deposit_a,
                deposit_b,
            )
        );

        accounts.token_a_key = old_a_key;
        accounts.token_a_account = old_a_account;

        let old_b_key = accounts.token_b_key;
        let old_b_account = accounts.token_b_account;

        accounts.token_b_key = token_b_key;
        accounts.token_b_account = token_b_account.clone();

        // wrong swap token b account
        assert_eq!(
            Err(SwapError::IncorrectSwapAccount.into()),
            accounts.deposit_all_token_types(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                pool_amount.try_into().unwrap(),
                deposit_a,
                deposit_b,
            )
        );

        accounts.token_b_key = old_b_key;
        accounts.token_b_account = old_b_account;
    }

    // wrong mint
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        let (pool_mint_key, pool_mint_account) = create_mint(
            &pool_token_program_id,
            &accounts.authority_key,
            None,
            None,
            &TransferFee::default(),
        );
        let old_pool_key = accounts.pool_mint_key;
        let old_pool_account = accounts.pool_mint_account;
        accounts.pool_mint_key = pool_mint_key;
        accounts.pool_mint_account = pool_mint_account;

        assert_eq!(
            Err(SwapError::IncorrectPoolMint.into()),
            accounts.deposit_all_token_types(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                pool_amount.try_into().unwrap(),
                deposit_a,
                deposit_b,
            )
        );

        accounts.pool_mint_key = old_pool_key;
        accounts.pool_mint_account = old_pool_account;
    }

    // deposit 1 pool token fails because it equates to 0 swap tokens
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        assert_eq!(
            Err(SwapError::ZeroTradingTokens.into()),
            accounts.deposit_all_token_types(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                1,
                deposit_a,
                deposit_b,
            )
        );
    }

    // slippage exceeded
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        // maximum A amount in too low
        assert_eq!(
            Err(SwapError::ExceededSlippage.into()),
            accounts.deposit_all_token_types(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                pool_amount.try_into().unwrap(),
                deposit_a / 10,
                deposit_b,
            )
        );
        // maximum B amount in too low
        assert_eq!(
            Err(SwapError::ExceededSlippage.into()),
            accounts.deposit_all_token_types(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                pool_amount.try_into().unwrap(),
                deposit_a,
                deposit_b / 10,
            )
        );
    }

    // invalid input: can't use swap pool tokens as source
    {
        let (
            _token_a_key,
            _token_a_account,
            _token_b_key,
            _token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        let swap_token_a_key = accounts.token_a_key;
        let mut swap_token_a_account = accounts.get_token_account(&swap_token_a_key).clone();
        let swap_token_b_key = accounts.token_b_key;
        let mut swap_token_b_account = accounts.get_token_account(&swap_token_b_key).clone();
        let authority_key = accounts.authority_key;
        assert_eq!(
            Err(SwapError::InvalidInput.into()),
            accounts.deposit_all_token_types(
                &authority_key,
                &swap_token_a_key,
                &mut swap_token_a_account,
                &swap_token_b_key,
                &mut swap_token_b_account,
                &pool_key,
                &mut pool_account,
                pool_amount.try_into().unwrap(),
                deposit_a,
                deposit_b,
            )
        );
    }

    // correctly deposit
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        accounts
            .deposit_all_token_types(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                pool_amount.try_into().unwrap(),
                deposit_a,
                deposit_b,
            )
            .unwrap();

        let swap_token_a =
            StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap();
        assert_eq!(swap_token_a.base.amount, deposit_a + token_a_amount);
        let swap_token_b =
            StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap();
        assert_eq!(swap_token_b.base.amount, deposit_b + token_b_amount);
        let token_a = StateWithExtensions::<Account>::unpack(&token_a_account.data).unwrap();
        assert_eq!(token_a.base.amount, 0);
        let token_b = StateWithExtensions::<Account>::unpack(&token_b_account.data).unwrap();
        assert_eq!(token_b.base.amount, 0);
        let pool_account = StateWithExtensions::<Account>::unpack(&pool_account.data).unwrap();
        let swap_pool_account =
            StateWithExtensions::<Account>::unpack(&accounts.pool_token_account.data).unwrap();
        let pool_mint =
            StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data).unwrap();
        assert_eq!(
            pool_mint.base.supply,
            pool_account.base.amount + swap_pool_account.base.amount
        );
    }
}

#[test_case(spl_token::id(), spl_token::id(), spl_token::id(); "all-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token_2022::id(); "all-token-2022")]
#[test_case(spl_token::id(), spl_token_2022::id(), spl_token_2022::id(); "mixed-pool-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token::id(); "mixed-pool-token-2022")]
fn test_withdraw(
    pool_token_program_id: Pubkey,
    token_a_program_id: Pubkey,
    token_b_program_id: Pubkey,
) {
    let user_key = Pubkey::new_unique();
    let trade_fee_numerator = 1;
    let trade_fee_denominator = 2;
    let owner_trade_fee_numerator = 1;
    let owner_trade_fee_denominator = 10;
    let owner_withdraw_fee_numerator = 1;
    let owner_withdraw_fee_denominator = 5;
    let host_fee_numerator = 7;
    let host_fee_denominator = 100;

    let fees = Fees {
        trade_fee_numerator,
        trade_fee_denominator,
        owner_trade_fee_numerator,
        owner_trade_fee_denominator,
        owner_withdraw_fee_numerator,
        owner_withdraw_fee_denominator,
        host_fee_numerator,
        host_fee_denominator,
    };

    let token_a_amount = 1000;
    let token_b_amount = 2000;
    let curve_type = CurveType::ConstantProduct;
    let swap_curve = SwapCurve {
        curve_type,
        calculator: Arc::new(ConstantProductCurve {}),
    };

    let withdrawer_key = Pubkey::new_unique();
    let initial_a = token_a_amount / 10;
    let initial_b = token_b_amount / 10;
    let initial_pool = swap_curve.calculator.new_pool_supply() / 10;
    let withdraw_amount = initial_pool / 4;
    let minimum_token_a_amount = initial_a / 40;
    let minimum_token_b_amount = initial_b / 40;

    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees,
        SwapTransferFees::default(),
        swap_curve,
        token_a_amount,
        token_b_amount,
        &pool_token_program_id,
        &token_a_program_id,
        &token_b_program_id,
    );

    // swap not initialized
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &withdrawer_key, initial_a, initial_b, 0);
        assert_eq!(
            Err(ProgramError::UninitializedAccount),
            accounts.withdraw_all_token_types(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                withdraw_amount.try_into().unwrap(),
                minimum_token_a_amount,
                minimum_token_b_amount,
            )
        );
    }

    accounts.initialize_swap().unwrap();

    // wrong owner for swap account
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &withdrawer_key, initial_a, initial_b, 0);
        let old_swap_account = accounts.swap_account;
        let mut wrong_swap_account = old_swap_account.clone();
        wrong_swap_account.owner = pool_token_program_id;
        accounts.swap_account = wrong_swap_account;
        assert_eq!(
            Err(ProgramError::IncorrectProgramId),
            accounts.withdraw_all_token_types(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                withdraw_amount.try_into().unwrap(),
                minimum_token_a_amount,
                minimum_token_b_amount,
            )
        );
        accounts.swap_account = old_swap_account;
    }

    // wrong bump seed for authority_key
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &withdrawer_key, initial_a, initial_b, 0);
        let old_authority = accounts.authority_key;
        let (bad_authority_key, _bump_seed) = Pubkey::find_program_address(
            &[&accounts.swap_key.to_bytes()[..]],
            &pool_token_program_id,
        );
        accounts.authority_key = bad_authority_key;
        assert_eq!(
            Err(SwapError::InvalidProgramAddress.into()),
            accounts.withdraw_all_token_types(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                withdraw_amount.try_into().unwrap(),
                minimum_token_a_amount,
                minimum_token_b_amount,
            )
        );
        accounts.authority_key = old_authority;
    }

    // not enough pool tokens
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            to_u64(withdraw_amount).unwrap() / 2u64,
        );
        assert_eq!(
            Err(TokenError::InsufficientFunds.into()),
            accounts.withdraw_all_token_types(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                withdraw_amount.try_into().unwrap(),
                minimum_token_a_amount / 2,
                minimum_token_b_amount / 2,
            )
        );
    }

    // wrong token a / b accounts
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            withdraw_amount.try_into().unwrap(),
        );
        let expected_error: ProgramError = if token_a_account.owner == token_b_account.owner {
            TokenError::MintMismatch.into()
        } else {
            ProgramError::InvalidAccountData
        };
        assert_eq!(
            Err(expected_error),
            accounts.withdraw_all_token_types(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_b_key,
                &mut token_b_account,
                &token_a_key,
                &mut token_a_account,
                withdraw_amount.try_into().unwrap(),
                minimum_token_a_amount,
                minimum_token_b_amount,
            )
        );
    }

    // wrong pool token account
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            _pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            withdraw_amount.try_into().unwrap(),
        );
        let (
            wrong_token_a_key,
            mut wrong_token_a_account,
            _token_b_key,
            _token_b_account,
            _pool_key,
            pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            withdraw_amount.try_into().unwrap(),
            initial_b,
            withdraw_amount.try_into().unwrap(),
        );
        let expected_error: ProgramError = if token_a_account.owner == pool_account.owner {
            TokenError::MintMismatch.into()
        } else {
            SwapError::IncorrectTokenProgramId.into()
        };
        assert_eq!(
            Err(expected_error),
            accounts.withdraw_all_token_types(
                &withdrawer_key,
                &wrong_token_a_key,
                &mut wrong_token_a_account,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                withdraw_amount.try_into().unwrap(),
                minimum_token_a_amount,
                minimum_token_b_amount,
            )
        );
    }

    // no approval
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            0,
            0,
            withdraw_amount.try_into().unwrap(),
        );
        let user_transfer_authority_key = Pubkey::new_unique();
        assert_eq!(
            Err(TokenError::OwnerMismatch.into()),
            do_process_instruction(
                withdraw_all_token_types(
                    &SWAP_PROGRAM_ID,
                    &pool_token_program_id,
                    &token_a_program_id,
                    &token_b_program_id,
                    &accounts.swap_key,
                    &accounts.authority_key,
                    &user_transfer_authority_key,
                    &accounts.pool_mint_key,
                    &pool_key,
                    &accounts.token_a_key,
                    &accounts.token_b_key,
                    &token_a_key,
                    &token_b_key,
                    &accounts.token_a_mint_key,
                    &accounts.token_b_mint_key,
                    WithdrawAllTokenTypes {
                        pool_token_amount: withdraw_amount.try_into().unwrap(),
                        minimum_token_a_amount,
                        minimum_token_b_amount,
                    }
                )
                .unwrap(),
                vec![
                    &mut accounts.swap_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut accounts.pool_mint_account,
                    &mut pool_account,
                    &mut accounts.token_a_account,
                    &mut accounts.token_b_account,
                    &mut token_a_account,
                    &mut token_b_account,
                    &mut accounts.token_a_mint_account,
                    &mut accounts.token_b_mint_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                ],
            )
        );
    }

    // wrong token program id
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            withdraw_amount.try_into().unwrap(),
        );
        let wrong_key = Pubkey::new_unique();
        assert_eq!(
            Err(SwapError::IncorrectTokenProgramId.into()),
            do_process_instruction(
                withdraw_all_token_types(
                    &SWAP_PROGRAM_ID,
                    &wrong_key,
                    &wrong_key,
                    &wrong_key,
                    &accounts.swap_key,
                    &accounts.authority_key,
                    &Pubkey::new_unique(),
                    &accounts.pool_mint_key,
                    &pool_key,
                    &accounts.token_a_key,
                    &accounts.token_b_key,
                    &token_a_key,
                    &token_b_key,
                    &accounts.token_a_mint_key,
                    &accounts.token_b_mint_key,
                    WithdrawAllTokenTypes {
                        pool_token_amount: withdraw_amount.try_into().unwrap(),
                        minimum_token_a_amount,
                        minimum_token_b_amount,
                    },
                )
                .unwrap(),
                vec![
                    &mut accounts.swap_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut accounts.pool_mint_account,
                    &mut pool_account,
                    &mut accounts.token_a_account,
                    &mut accounts.token_b_account,
                    &mut token_a_account,
                    &mut token_b_account,
                    &mut accounts.token_a_mint_account,
                    &mut accounts.token_b_mint_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                ],
            )
        );
    }

    // wrong swap token accounts
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            initial_pool.try_into().unwrap(),
        );

        let old_a_key = accounts.token_a_key;
        let old_a_account = accounts.token_a_account;

        accounts.token_a_key = token_a_key;
        accounts.token_a_account = token_a_account.clone();

        // wrong swap token a account
        assert_eq!(
            Err(SwapError::IncorrectSwapAccount.into()),
            accounts.withdraw_all_token_types(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                withdraw_amount.try_into().unwrap(),
                minimum_token_a_amount,
                minimum_token_b_amount,
            )
        );

        accounts.token_a_key = old_a_key;
        accounts.token_a_account = old_a_account;

        let old_b_key = accounts.token_b_key;
        let old_b_account = accounts.token_b_account;

        accounts.token_b_key = token_b_key;
        accounts.token_b_account = token_b_account.clone();

        // wrong swap token b account
        assert_eq!(
            Err(SwapError::IncorrectSwapAccount.into()),
            accounts.withdraw_all_token_types(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                withdraw_amount.try_into().unwrap(),
                minimum_token_a_amount,
                minimum_token_b_amount,
            )
        );

        accounts.token_b_key = old_b_key;
        accounts.token_b_account = old_b_account;
    }

    // wrong mint
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            initial_pool.try_into().unwrap(),
        );
        let (pool_mint_key, pool_mint_account) = create_mint(
            &pool_token_program_id,
            &accounts.authority_key,
            None,
            None,
            &TransferFee::default(),
        );
        let old_pool_key = accounts.pool_mint_key;
        let old_pool_account = accounts.pool_mint_account;
        accounts.pool_mint_key = pool_mint_key;
        accounts.pool_mint_account = pool_mint_account;

        assert_eq!(
            Err(SwapError::IncorrectPoolMint.into()),
            accounts.withdraw_all_token_types(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                withdraw_amount.try_into().unwrap(),
                minimum_token_a_amount,
                minimum_token_b_amount,
            )
        );

        accounts.pool_mint_key = old_pool_key;
        accounts.pool_mint_account = old_pool_account;
    }

    // withdrawing 1 pool token fails because it equates to 0 output tokens
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            initial_pool.try_into().unwrap(),
        );
        assert_eq!(
            Err(SwapError::ZeroTradingTokens.into()),
            accounts.withdraw_all_token_types(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                1,
                0,
                0,
            )
        );
    }

    // slippage exceeded
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            initial_pool.try_into().unwrap(),
        );
        // minimum A amount out too high
        assert_eq!(
            Err(SwapError::ExceededSlippage.into()),
            accounts.withdraw_all_token_types(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                withdraw_amount.try_into().unwrap(),
                minimum_token_a_amount * 10,
                minimum_token_b_amount,
            )
        );
        // minimum B amount out too high
        assert_eq!(
            Err(SwapError::ExceededSlippage.into()),
            accounts.withdraw_all_token_types(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                withdraw_amount.try_into().unwrap(),
                minimum_token_a_amount,
                minimum_token_b_amount * 10,
            )
        );
    }

    // invalid input: can't use swap pool tokens as destination
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            initial_pool.try_into().unwrap(),
        );
        let swap_token_a_key = accounts.token_a_key;
        let mut swap_token_a_account = accounts.get_token_account(&swap_token_a_key).clone();
        assert_eq!(
            Err(SwapError::InvalidInput.into()),
            accounts.withdraw_all_token_types(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &swap_token_a_key,
                &mut swap_token_a_account,
                &token_b_key,
                &mut token_b_account,
                withdraw_amount.try_into().unwrap(),
                minimum_token_a_amount,
                minimum_token_b_amount,
            )
        );
        let swap_token_b_key = accounts.token_b_key;
        let mut swap_token_b_account = accounts.get_token_account(&swap_token_b_key).clone();
        assert_eq!(
            Err(SwapError::InvalidInput.into()),
            accounts.withdraw_all_token_types(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                &swap_token_b_key,
                &mut swap_token_b_account,
                withdraw_amount.try_into().unwrap(),
                minimum_token_a_amount,
                minimum_token_b_amount,
            )
        );
    }

    // correct withdrawal
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            initial_pool.try_into().unwrap(),
        );

        accounts
            .withdraw_all_token_types(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                withdraw_amount.try_into().unwrap(),
                minimum_token_a_amount,
                minimum_token_b_amount,
            )
            .unwrap();

        let swap_token_a =
            StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap();
        let swap_token_b =
            StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap();
        let pool_mint =
            StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data).unwrap();
        // There is no withdraw fee: burn is the full `withdraw_amount`, no fee
        // deduction, no fee account.
        let results = accounts
            .swap_curve
            .calculator
            .pool_tokens_to_trading_tokens(
                withdraw_amount,
                (pool_mint.base.supply + MINIMUM_LP_SUPPLY).into(),
                swap_token_a.base.amount.into(),
                swap_token_b.base.amount.into(),
                RoundDirection::Floor,
            )
            .unwrap();
        assert_eq!(
            swap_token_a.base.amount,
            token_a_amount - to_u64(results.token_a_amount).unwrap()
        );
        assert_eq!(
            swap_token_b.base.amount,
            token_b_amount - to_u64(results.token_b_amount).unwrap()
        );
        let token_a = StateWithExtensions::<Account>::unpack(&token_a_account.data).unwrap();
        assert_eq!(
            token_a.base.amount,
            initial_a + to_u64(results.token_a_amount).unwrap()
        );
        let token_b = StateWithExtensions::<Account>::unpack(&token_b_account.data).unwrap();
        assert_eq!(
            token_b.base.amount,
            initial_b + to_u64(results.token_b_amount).unwrap()
        );
        let pool_account = StateWithExtensions::<Account>::unpack(&pool_account.data).unwrap();
        assert_eq!(
            pool_account.base.amount,
            to_u64(initial_pool - withdraw_amount).unwrap()
        );
    }
    // "correct withdrawal from fee account" relocated to
    // `test_withdraw_from_fee_account_tag0` — under tag 7 the fee
    // account's owner is the pool PDA, not `user_key`.
}

#[test_case(spl_token::id(), spl_token::id(), spl_token::id(); "all-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token_2022::id(); "all-token-2022")]
#[test_case(spl_token::id(), spl_token_2022::id(), spl_token_2022::id(); "mixed-pool-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token::id(); "mixed-pool-token-2022")]
fn test_deposit_one_exact_in(
    pool_token_program_id: Pubkey,
    token_a_program_id: Pubkey,
    token_b_program_id: Pubkey,
) {
    let user_key = Pubkey::new_unique();
    let depositor_key = Pubkey::new_unique();
    let trade_fee_numerator = 1;
    let trade_fee_denominator = 2;
    let owner_trade_fee_numerator = 1;
    let owner_trade_fee_denominator = 10;
    let owner_withdraw_fee_numerator = 1;
    let owner_withdraw_fee_denominator = 5;
    let host_fee_numerator = 20;
    let host_fee_denominator = 100;

    let fees = Fees {
        trade_fee_numerator,
        trade_fee_denominator,
        owner_trade_fee_numerator,
        owner_trade_fee_denominator,
        owner_withdraw_fee_numerator,
        owner_withdraw_fee_denominator,
        host_fee_numerator,
        host_fee_denominator,
    };

    let token_a_amount = 1000;
    let token_b_amount = 9000;
    let curve_type = CurveType::ConstantProduct;
    let swap_curve = SwapCurve {
        curve_type,
        calculator: Arc::new(ConstantProductCurve {}),
    };

    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees,
        SwapTransferFees::default(),
        swap_curve,
        token_a_amount,
        token_b_amount,
        &pool_token_program_id,
        &token_a_program_id,
        &token_b_program_id,
    );

    let deposit_a = token_a_amount / 10;
    let deposit_b = token_b_amount / 10;
    let pool_amount = to_u64(INITIAL_SWAP_POOL_AMOUNT / 100).unwrap();

    // swap not initialized
    {
        let (
            token_a_key,
            mut token_a_account,
            _token_b_key,
            _token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        assert_eq!(
            Err(ProgramError::UninitializedAccount),
            accounts.deposit_single_token_type_exact_amount_in(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &pool_key,
                &mut pool_account,
                deposit_a,
                pool_amount,
            )
        );
    }

    accounts.initialize_swap().unwrap();

    // wrong owner for swap account
    {
        let (
            token_a_key,
            mut token_a_account,
            _token_b_key,
            _token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        let old_swap_account = accounts.swap_account;
        let mut wrong_swap_account = old_swap_account.clone();
        wrong_swap_account.owner = pool_token_program_id;
        accounts.swap_account = wrong_swap_account;
        assert_eq!(
            Err(ProgramError::IncorrectProgramId),
            accounts.deposit_single_token_type_exact_amount_in(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &pool_key,
                &mut pool_account,
                deposit_a,
                pool_amount,
            )
        );
        accounts.swap_account = old_swap_account;
    }

    // wrong bump seed for authority_key
    {
        let (
            token_a_key,
            mut token_a_account,
            _token_b_key,
            _token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        let old_authority = accounts.authority_key;
        let (bad_authority_key, _bump_seed) = Pubkey::find_program_address(
            &[&accounts.swap_key.to_bytes()[..]],
            &pool_token_program_id,
        );
        accounts.authority_key = bad_authority_key;
        assert_eq!(
            Err(SwapError::InvalidProgramAddress.into()),
            accounts.deposit_single_token_type_exact_amount_in(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &pool_key,
                &mut pool_account,
                deposit_a,
                pool_amount,
            )
        );
        accounts.authority_key = old_authority;
    }

    // not enough token A / B
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &depositor_key,
            deposit_a / 2,
            deposit_b / 2,
            0,
        );
        assert_eq!(
            Err(TokenError::InsufficientFunds.into()),
            accounts.deposit_single_token_type_exact_amount_in(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &pool_key,
                &mut pool_account,
                deposit_a,
                0,
            )
        );
        assert_eq!(
            Err(TokenError::InsufficientFunds.into()),
            accounts.deposit_single_token_type_exact_amount_in(
                &depositor_key,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                deposit_b,
                0,
            )
        );
    }

    // wrong pool token account
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        let expected_error: ProgramError = if token_b_account.owner == pool_account.owner {
            TokenError::MintMismatch.into()
        } else {
            SwapError::IncorrectTokenProgramId.into()
        };
        assert_eq!(
            Err(expected_error),
            accounts.deposit_single_token_type_exact_amount_in(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                deposit_a,
                pool_amount,
            )
        );
    }

    // no approval
    {
        let (
            token_a_key,
            mut token_a_account,
            _token_b_key,
            _token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        let user_transfer_authority_key = Pubkey::new_unique();
        assert_eq!(
            Err(TokenError::OwnerMismatch.into()),
            do_process_instruction(
                deposit_single_token_type_exact_amount_in(
                    &SWAP_PROGRAM_ID,
                    &token_a_program_id,
                    &pool_token_program_id,
                    &accounts.swap_key,
                    &accounts.authority_key,
                    &user_transfer_authority_key,
                    &token_a_key,
                    &accounts.token_a_key,
                    &accounts.token_b_key,
                    &accounts.pool_mint_key,
                    &pool_key,
                    &accounts.token_a_mint_key,
                    DepositSingleTokenTypeExactAmountIn {
                        source_token_amount: deposit_a,
                        minimum_pool_token_amount: pool_amount,
                    },
                )
                .unwrap(),
                vec![
                    &mut accounts.swap_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut token_a_account,
                    &mut accounts.token_a_account,
                    &mut accounts.token_b_account,
                    &mut accounts.pool_mint_account,
                    &mut pool_account,
                    &mut accounts.token_a_mint_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                ],
            )
        );
    }

    // wrong token program id
    {
        let (
            token_a_key,
            mut token_a_account,
            _token_b_key,
            _token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        let wrong_key = Pubkey::new_unique();
        assert_eq!(
            Err(SwapError::IncorrectTokenProgramId.into()),
            do_process_instruction(
                deposit_single_token_type_exact_amount_in(
                    &SWAP_PROGRAM_ID,
                    &wrong_key,
                    &wrong_key,
                    &accounts.swap_key,
                    &accounts.authority_key,
                    &Pubkey::new_unique(),
                    &token_a_key,
                    &accounts.token_a_key,
                    &accounts.token_b_key,
                    &accounts.pool_mint_key,
                    &pool_key,
                    &accounts.token_a_mint_key,
                    DepositSingleTokenTypeExactAmountIn {
                        source_token_amount: deposit_a,
                        minimum_pool_token_amount: pool_amount,
                    },
                )
                .unwrap(),
                vec![
                    &mut accounts.swap_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut token_a_account,
                    &mut accounts.token_a_account,
                    &mut accounts.token_b_account,
                    &mut accounts.pool_mint_account,
                    &mut pool_account,
                    &mut accounts.token_a_mint_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                ],
            )
        );
    }

    // wrong swap token accounts
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);

        let old_a_key = accounts.token_a_key;
        let old_a_account = accounts.token_a_account;

        accounts.token_a_key = token_a_key;
        accounts.token_a_account = token_a_account.clone();

        // wrong swap token a account
        assert_eq!(
            Err(SwapError::IncorrectSwapAccount.into()),
            accounts.deposit_single_token_type_exact_amount_in(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &pool_key,
                &mut pool_account,
                deposit_a,
                pool_amount,
            )
        );

        accounts.token_a_key = old_a_key;
        accounts.token_a_account = old_a_account;

        let old_b_key = accounts.token_b_key;
        let old_b_account = accounts.token_b_account;

        accounts.token_b_key = token_b_key;
        accounts.token_b_account = token_b_account;

        // wrong swap token b account
        assert_eq!(
            Err(SwapError::IncorrectSwapAccount.into()),
            accounts.deposit_single_token_type_exact_amount_in(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &pool_key,
                &mut pool_account,
                deposit_a,
                pool_amount,
            )
        );

        accounts.token_b_key = old_b_key;
        accounts.token_b_account = old_b_account;
    }

    // wrong mint
    {
        let (
            token_a_key,
            mut token_a_account,
            _token_b_key,
            _token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        let (pool_mint_key, pool_mint_account) = create_mint(
            &pool_token_program_id,
            &accounts.authority_key,
            None,
            None,
            &TransferFee::default(),
        );
        let old_pool_key = accounts.pool_mint_key;
        let old_pool_account = accounts.pool_mint_account;
        accounts.pool_mint_key = pool_mint_key;
        accounts.pool_mint_account = pool_mint_account;

        assert_eq!(
            Err(SwapError::IncorrectPoolMint.into()),
            accounts.deposit_single_token_type_exact_amount_in(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &pool_key,
                &mut pool_account,
                deposit_a,
                pool_amount,
            )
        );

        accounts.pool_mint_key = old_pool_key;
        accounts.pool_mint_account = old_pool_account;
    }

    // slippage exceeded
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        // minimum pool amount too high
        assert_eq!(
            Err(SwapError::ExceededSlippage.into()),
            accounts.deposit_single_token_type_exact_amount_in(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &pool_key,
                &mut pool_account,
                deposit_a / 10,
                pool_amount,
            )
        );
        // minimum pool amount too high
        assert_eq!(
            Err(SwapError::ExceededSlippage.into()),
            accounts.deposit_single_token_type_exact_amount_in(
                &depositor_key,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                deposit_b / 10,
                pool_amount,
            )
        );
    }

    // invalid input: can't use swap pool tokens as source
    {
        let (
            _token_a_key,
            _token_a_account,
            _token_b_key,
            _token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        let swap_token_a_key = accounts.token_a_key;
        let mut swap_token_a_account = accounts.get_token_account(&swap_token_a_key).clone();
        let swap_token_b_key = accounts.token_b_key;
        let mut swap_token_b_account = accounts.get_token_account(&swap_token_b_key).clone();
        let authority_key = accounts.authority_key;
        assert_eq!(
            Err(SwapError::InvalidInput.into()),
            accounts.deposit_single_token_type_exact_amount_in(
                &authority_key,
                &swap_token_a_key,
                &mut swap_token_a_account,
                &pool_key,
                &mut pool_account,
                deposit_a,
                pool_amount,
            )
        );
        assert_eq!(
            Err(SwapError::InvalidInput.into()),
            accounts.deposit_single_token_type_exact_amount_in(
                &authority_key,
                &swap_token_b_key,
                &mut swap_token_b_account,
                &pool_key,
                &mut pool_account,
                deposit_b,
                pool_amount,
            )
        );
    }

    // correctly deposit
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &depositor_key, deposit_a, deposit_b, 0);
        accounts
            .deposit_single_token_type_exact_amount_in(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &pool_key,
                &mut pool_account,
                deposit_a,
                pool_amount,
            )
            .unwrap();

        let swap_token_a =
            StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap();
        assert_eq!(swap_token_a.base.amount, deposit_a + token_a_amount);

        let token_a = StateWithExtensions::<Account>::unpack(&token_a_account.data).unwrap();
        assert_eq!(token_a.base.amount, 0);

        accounts
            .deposit_single_token_type_exact_amount_in(
                &depositor_key,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                deposit_b,
                pool_amount,
            )
            .unwrap();
        let swap_token_b =
            StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap();
        assert_eq!(swap_token_b.base.amount, deposit_b + token_b_amount);

        let token_b = StateWithExtensions::<Account>::unpack(&token_b_account.data).unwrap();
        assert_eq!(token_b.base.amount, 0);

        let pool_account = StateWithExtensions::<Account>::unpack(&pool_account.data).unwrap();
        let swap_pool_account =
            StateWithExtensions::<Account>::unpack(&accounts.pool_token_account.data).unwrap();
        let pool_mint =
            StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data).unwrap();
        assert_eq!(
            pool_mint.base.supply,
            pool_account.base.amount + swap_pool_account.base.amount
        );
    }
}

#[test_case(spl_token::id(), spl_token::id(), spl_token::id(); "all-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token_2022::id(); "all-token-2022")]
#[test_case(spl_token::id(), spl_token_2022::id(), spl_token_2022::id(); "mixed-pool-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token::id(); "mixed-pool-token-2022")]
fn test_withdraw_one_exact_out(
    pool_token_program_id: Pubkey,
    token_a_program_id: Pubkey,
    token_b_program_id: Pubkey,
) {
    let user_key = Pubkey::new_unique();
    let trade_fee_numerator = 1;
    let trade_fee_denominator = 2;
    let owner_trade_fee_numerator = 1;
    let owner_trade_fee_denominator = 10;
    let owner_withdraw_fee_numerator = 1;
    let owner_withdraw_fee_denominator = 5;
    let host_fee_numerator = 7;
    let host_fee_denominator = 100;

    let fees = Fees {
        trade_fee_numerator,
        trade_fee_denominator,
        owner_trade_fee_numerator,
        owner_trade_fee_denominator,
        owner_withdraw_fee_numerator,
        owner_withdraw_fee_denominator,
        host_fee_numerator,
        host_fee_denominator,
    };

    let token_a_amount = 100_000;
    let token_b_amount = 200_000;
    let curve_type = CurveType::ConstantProduct;
    let swap_curve = SwapCurve {
        curve_type,
        calculator: Arc::new(ConstantProductCurve {}),
    };

    let withdrawer_key = Pubkey::new_unique();
    let initial_a = token_a_amount / 10;
    let initial_b = token_b_amount / 10;
    let initial_pool = swap_curve.calculator.new_pool_supply() / 10;
    let maximum_pool_token_amount = to_u64(initial_pool / 4).unwrap();
    let destination_a_amount = initial_a / 40;
    let destination_b_amount = initial_b / 40;

    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees,
        SwapTransferFees::default(),
        swap_curve,
        token_a_amount,
        token_b_amount,
        &pool_token_program_id,
        &token_a_program_id,
        &token_b_program_id,
    );

    // swap not initialized
    {
        let (
            token_a_key,
            mut token_a_account,
            _token_b_key,
            _token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &withdrawer_key, initial_a, initial_b, 0);
        assert_eq!(
            Err(ProgramError::UninitializedAccount),
            accounts.withdraw_single_token_type_exact_amount_out(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                destination_a_amount,
                maximum_pool_token_amount,
            )
        );
    }

    accounts.initialize_swap().unwrap();

    // wrong owner for swap account
    {
        let (
            token_a_key,
            mut token_a_account,
            _token_b_key,
            _token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &withdrawer_key, initial_a, initial_b, 0);
        let old_swap_account = accounts.swap_account;
        let mut wrong_swap_account = old_swap_account.clone();
        wrong_swap_account.owner = pool_token_program_id;
        accounts.swap_account = wrong_swap_account;
        assert_eq!(
            Err(ProgramError::IncorrectProgramId),
            accounts.withdraw_single_token_type_exact_amount_out(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                destination_a_amount,
                maximum_pool_token_amount,
            )
        );
        accounts.swap_account = old_swap_account;
    }

    // wrong bump seed for authority_key
    {
        let (
            _token_a_key,
            _token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &withdrawer_key, initial_a, initial_b, 0);
        let old_authority = accounts.authority_key;
        let (bad_authority_key, _bump_seed) = Pubkey::find_program_address(
            &[&accounts.swap_key.to_bytes()[..]],
            &pool_token_program_id,
        );
        accounts.authority_key = bad_authority_key;
        assert_eq!(
            Err(SwapError::InvalidProgramAddress.into()),
            accounts.withdraw_single_token_type_exact_amount_out(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_b_key,
                &mut token_b_account,
                destination_b_amount,
                maximum_pool_token_amount,
            )
        );
        accounts.authority_key = old_authority;
    }

    // not enough pool tokens
    {
        let (
            _token_a_key,
            _token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            maximum_pool_token_amount / 1000,
        );
        assert_eq!(
            Err(TokenError::InsufficientFunds.into()),
            accounts.withdraw_single_token_type_exact_amount_out(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_b_key,
                &mut token_b_account,
                destination_b_amount,
                maximum_pool_token_amount,
            )
        );
    }

    // wrong pool token account
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            maximum_pool_token_amount,
            initial_b,
            maximum_pool_token_amount,
        );
        let expected_error: ProgramError = if token_a_account.owner == pool_account.owner {
            TokenError::MintMismatch.into()
        } else {
            SwapError::IncorrectTokenProgramId.into()
        };
        assert_eq!(
            Err(expected_error),
            accounts.withdraw_single_token_type_exact_amount_out(
                &withdrawer_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                destination_b_amount,
                maximum_pool_token_amount,
            )
        );
    }

    // no approval
    {
        let (
            token_a_key,
            mut token_a_account,
            _token_b_key,
            _token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            0,
            0,
            maximum_pool_token_amount,
        );
        let user_transfer_authority_key = Pubkey::new_unique();
        assert_eq!(
            Err(TokenError::OwnerMismatch.into()),
            do_process_instruction(
                withdraw_single_token_type_exact_amount_out(
                    &SWAP_PROGRAM_ID,
                    &pool_token_program_id,
                    &token_a_program_id,
                    &accounts.swap_key,
                    &accounts.authority_key,
                    &user_transfer_authority_key,
                    &accounts.pool_mint_key,
                    &pool_key,
                    &accounts.token_a_key,
                    &accounts.token_b_key,
                    &token_a_key,
                    &accounts.token_a_mint_key,
                    WithdrawSingleTokenTypeExactAmountOut {
                        destination_token_amount: destination_a_amount,
                        maximum_pool_token_amount,
                    }
                )
                .unwrap(),
                vec![
                    &mut accounts.swap_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut accounts.pool_mint_account,
                    &mut pool_account,
                    &mut accounts.token_a_account,
                    &mut accounts.token_b_account,
                    &mut token_a_account,
                    &mut accounts.token_a_mint_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                ],
            )
        );
    }

    // wrong token program id
    {
        let (
            token_a_key,
            mut token_a_account,
            _token_b_key,
            _token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            maximum_pool_token_amount,
        );
        let wrong_key = Pubkey::new_unique();
        assert_eq!(
            Err(SwapError::IncorrectTokenProgramId.into()),
            do_process_instruction(
                withdraw_single_token_type_exact_amount_out(
                    &SWAP_PROGRAM_ID,
                    &wrong_key,
                    &wrong_key,
                    &accounts.swap_key,
                    &accounts.authority_key,
                    &Pubkey::new_unique(),
                    &accounts.pool_mint_key,
                    &pool_key,
                    &accounts.token_a_key,
                    &accounts.token_b_key,
                    &token_a_key,
                    &accounts.token_a_mint_key,
                    WithdrawSingleTokenTypeExactAmountOut {
                        destination_token_amount: destination_a_amount,
                        maximum_pool_token_amount,
                    }
                )
                .unwrap(),
                vec![
                    &mut accounts.swap_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut accounts.pool_mint_account,
                    &mut pool_account,
                    &mut accounts.token_a_account,
                    &mut accounts.token_b_account,
                    &mut token_a_account,
                    &mut accounts.token_a_mint_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                ],
            )
        );
    }

    // wrong swap token accounts
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            initial_pool.try_into().unwrap(),
        );

        let old_a_key = accounts.token_a_key;
        let old_a_account = accounts.token_a_account;

        accounts.token_a_key = token_a_key;
        accounts.token_a_account = token_a_account.clone();

        // wrong swap token a account
        assert_eq!(
            Err(SwapError::IncorrectSwapAccount.into()),
            accounts.withdraw_single_token_type_exact_amount_out(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                destination_a_amount,
                maximum_pool_token_amount,
            )
        );

        accounts.token_a_key = old_a_key;
        accounts.token_a_account = old_a_account;

        let old_b_key = accounts.token_b_key;
        let old_b_account = accounts.token_b_account;

        accounts.token_b_key = token_b_key;
        accounts.token_b_account = token_b_account.clone();

        // wrong swap token b account
        assert_eq!(
            Err(SwapError::IncorrectSwapAccount.into()),
            accounts.withdraw_single_token_type_exact_amount_out(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_b_key,
                &mut token_b_account,
                destination_b_amount,
                maximum_pool_token_amount,
            )
        );

        accounts.token_b_key = old_b_key;
        accounts.token_b_account = old_b_account;
    }

    // wrong mint
    {
        let (
            token_a_key,
            mut token_a_account,
            _token_b_key,
            _token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            initial_pool.try_into().unwrap(),
        );
        let (pool_mint_key, pool_mint_account) = create_mint(
            &pool_token_program_id,
            &accounts.authority_key,
            None,
            None,
            &TransferFee::default(),
        );
        let old_pool_key = accounts.pool_mint_key;
        let old_pool_account = accounts.pool_mint_account;
        accounts.pool_mint_key = pool_mint_key;
        accounts.pool_mint_account = pool_mint_account;

        assert_eq!(
            Err(SwapError::IncorrectPoolMint.into()),
            accounts.withdraw_single_token_type_exact_amount_out(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                destination_a_amount,
                maximum_pool_token_amount,
            )
        );

        accounts.pool_mint_key = old_pool_key;
        accounts.pool_mint_account = old_pool_account;
    }

    // slippage exceeded
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            maximum_pool_token_amount,
        );

        // maximum pool token amount too low
        assert_eq!(
            Err(SwapError::ExceededSlippage.into()),
            accounts.withdraw_single_token_type_exact_amount_out(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                destination_a_amount,
                maximum_pool_token_amount / 1000,
            )
        );
        assert_eq!(
            Err(SwapError::ExceededSlippage.into()),
            accounts.withdraw_single_token_type_exact_amount_out(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_b_key,
                &mut token_b_account,
                destination_b_amount,
                maximum_pool_token_amount / 1000,
            )
        );
    }

    // invalid input: can't use swap pool tokens as destination
    {
        let (
            _token_a_key,
            _token_a_account,
            _token_b_key,
            _token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            maximum_pool_token_amount,
        );
        let swap_token_a_key = accounts.token_a_key;
        let mut swap_token_a_account = accounts.get_token_account(&swap_token_a_key).clone();
        assert_eq!(
            Err(SwapError::InvalidInput.into()),
            accounts.withdraw_single_token_type_exact_amount_out(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &swap_token_a_key,
                &mut swap_token_a_account,
                destination_a_amount,
                maximum_pool_token_amount,
            )
        );
        let swap_token_b_key = accounts.token_b_key;
        let mut swap_token_b_account = accounts.get_token_account(&swap_token_b_key).clone();
        assert_eq!(
            Err(SwapError::InvalidInput.into()),
            accounts.withdraw_single_token_type_exact_amount_out(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &swap_token_b_key,
                &mut swap_token_b_account,
                destination_b_amount,
                maximum_pool_token_amount,
            )
        );
    }

    // correct withdrawal
    {
        let (
            token_a_key,
            mut token_a_account,
            _token_b_key,
            _token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(
            &user_key,
            &withdrawer_key,
            initial_a,
            initial_b,
            initial_pool.try_into().unwrap(),
        );

        let swap_token_a =
            StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap();
        let swap_token_b =
            StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap();
        let pool_mint =
            StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data).unwrap();

        let pool_token_amount = accounts
            .swap_curve
            .withdraw_single_token_type_exact_out(
                destination_a_amount.into(),
                swap_token_a.base.amount.into(),
                swap_token_b.base.amount.into(),
                (pool_mint.base.supply + MINIMUM_LP_SUPPLY).into(),
                TradeDirection::AtoB,
                &accounts.fees,
            )
            .unwrap()
            .0;
        // There is no withdraw fee: burn is exactly `pool_token_amount` (the
        // curve-computed amount), no fee add, no fee account.

        accounts
            .withdraw_single_token_type_exact_amount_out(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                destination_a_amount,
                maximum_pool_token_amount,
            )
            .unwrap();

        let swap_token_a =
            StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap();

        assert_eq!(
            swap_token_a.base.amount,
            token_a_amount - destination_a_amount
        );
        let token_a = StateWithExtensions::<Account>::unpack(&token_a_account.data).unwrap();
        assert_eq!(token_a.base.amount, initial_a + destination_a_amount);

        let pool_account = StateWithExtensions::<Account>::unpack(&pool_account.data).unwrap();
        assert_eq!(
            pool_account.base.amount,
            to_u64(initial_pool - pool_token_amount).unwrap()
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn check_valid_swap_curve(
    fees: Fees,
    transfer_fees: SwapTransferFees,
    curve_type: CurveType,
    calculator: Arc<dyn CurveCalculator + Send + Sync>,
    token_a_amount: u64,
    token_b_amount: u64,
    pool_token_program_id: &Pubkey,
    token_a_program_id: &Pubkey,
    token_b_program_id: &Pubkey,
) {
    let user_key = Pubkey::new_unique();
    let swapper_key = Pubkey::new_unique();

    let swap_curve = SwapCurve {
        curve_type,
        calculator,
    };

    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees.clone(),
        transfer_fees,
        swap_curve.clone(),
        token_a_amount,
        token_b_amount,
        pool_token_program_id,
        token_a_program_id,
        token_b_program_id,
    );
    let initial_a = token_a_amount / 5;
    let initial_b = token_b_amount / 5;
    accounts.initialize_swap().unwrap();

    let swap_token_a_key = accounts.token_a_key;
    let swap_token_b_key = accounts.token_b_key;

    let (
        token_a_key,
        mut token_a_account,
        token_b_key,
        mut token_b_account,
        _pool_key,
        _pool_account,
    ) = accounts.setup_token_accounts(&user_key, &swapper_key, initial_a, initial_b, 0);
    // swap one way
    let a_to_b_amount = initial_a / 10;
    let minimum_token_b_amount = 0;
    accounts
        .swap(
            &swapper_key,
            &token_a_key,
            &mut token_a_account,
            &swap_token_a_key,
            &swap_token_b_key,
            &token_b_key,
            &mut token_b_account,
            a_to_b_amount,
            minimum_token_b_amount,
        )
        .unwrap();

    // tweak values based on transfer fees assessed
    let token_a_fee = accounts
        .transfer_fees
        .token_a
        .calculate_fee(a_to_b_amount)
        .unwrap();
    let actual_a_to_b_amount = a_to_b_amount - token_a_fee;
    let results = swap_curve
        .swap(
            actual_a_to_b_amount.into(),
            token_a_amount.into(),
            token_b_amount.into(),
            TradeDirection::AtoB,
            &fees,
        )
        .unwrap();

    let swap_token_a =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap();
    let token_a_amount = swap_token_a.base.amount;
    assert_eq!(
        token_a_amount,
        TryInto::<u64>::try_into(results.new_swap_source_amount).unwrap()
    );
    let token_a = StateWithExtensions::<Account>::unpack(&token_a_account.data).unwrap();
    assert_eq!(token_a.base.amount, initial_a - a_to_b_amount);

    let swap_token_b =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap();
    let token_b_amount = swap_token_b.base.amount;
    assert_eq!(
        token_b_amount,
        TryInto::<u64>::try_into(results.new_swap_destination_amount).unwrap()
    );
    let token_b = StateWithExtensions::<Account>::unpack(&token_b_account.data).unwrap();
    assert_eq!(
        token_b.base.amount,
        initial_b + to_u64(results.destination_amount_swapped).unwrap()
    );

    // Accrual: the owner-fee slice is a SwapV2 counter,
    // not an LP-minted reconversion — the counter equals `owner_fee`
    // token units directly.
    let first_fee = to_u64(results.owner_fee).unwrap();
    let swap_state = SwapVersion::unpack(&accounts.swap_account.data).unwrap();
    assert_eq!(swap_state.protocol_fees_a(), first_fee);
    assert_eq!(swap_state.protocol_fees_b(), 0);

    let first_swap_amount = results.destination_amount_swapped;

    // swap the other way
    let b_to_a_amount = initial_b / 10;
    let minimum_a_amount = 0;
    accounts
        .swap(
            &swapper_key,
            &token_b_key,
            &mut token_b_account,
            &swap_token_b_key,
            &swap_token_a_key,
            &token_a_key,
            &mut token_a_account,
            b_to_a_amount,
            minimum_a_amount,
        )
        .unwrap();

    // The second swap's mirror must read LP-OWNED reserves —
    // side A already holds `first_fee` protocol-owned tokens the pool
    // math must not see.
    let lp_owned_a = token_a_amount - first_fee;
    let mut results = swap_curve
        .swap(
            b_to_a_amount.into(),
            token_b_amount.into(),
            lp_owned_a.into(),
            TradeDirection::BtoA,
            &fees,
        )
        .unwrap();
    // tweak values based on transfer fees assessed
    let token_a_fee = accounts
        .transfer_fees
        .token_a
        .calculate_fee(results.destination_amount_swapped.try_into().unwrap())
        .unwrap();
    results.destination_amount_swapped -= token_a_fee as u128;

    // vault == new_swap_destination_amount (LP-owned) + the counter
    // still sitting in the vault (the exclusion invariant).
    let swap_token_a =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap();
    let token_a_amount = swap_token_a.base.amount;
    assert_eq!(
        token_a_amount,
        TryInto::<u64>::try_into(results.new_swap_destination_amount).unwrap() + first_fee
    );
    let token_a = StateWithExtensions::<Account>::unpack(&token_a_account.data).unwrap();
    assert_eq!(
        token_a.base.amount,
        initial_a - a_to_b_amount + to_u64(results.destination_amount_swapped).unwrap()
    );

    let swap_token_b =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap();
    let token_b_amount = swap_token_b.base.amount;
    assert_eq!(
        token_b_amount,
        TryInto::<u64>::try_into(results.new_swap_source_amount).unwrap()
    );
    let token_b = StateWithExtensions::<Account>::unpack(&token_b_account.data).unwrap();
    assert_eq!(
        token_b.base.amount,
        initial_b + to_u64(first_swap_amount).unwrap()
            - to_u64(results.source_amount_swapped).unwrap()
    );

    // Second swap accrues to protocol_fees_b; protocol_fees_a is
    // untouched by a BtoA swap.
    let second_fee = to_u64(results.owner_fee).unwrap();
    let swap_state = SwapVersion::unpack(&accounts.swap_account.data).unwrap();
    assert_eq!(swap_state.protocol_fees_a(), first_fee);
    assert_eq!(swap_state.protocol_fees_b(), second_fee);
}

#[test_case(spl_token::id(), spl_token::id(), spl_token::id(); "all-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token_2022::id(); "all-token-2022")]
#[test_case(spl_token::id(), spl_token_2022::id(), spl_token_2022::id(); "mixed-pool-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token::id(); "mixed-pool-token-2022")]
fn test_valid_swap_curve_all_fees(
    pool_token_program_id: Pubkey,
    token_a_program_id: Pubkey,
    token_b_program_id: Pubkey,
) {
    // All fees
    let trade_fee_numerator = 1;
    let trade_fee_denominator = 10;
    let owner_trade_fee_numerator = 1;
    let owner_trade_fee_denominator = 30;
    let owner_withdraw_fee_numerator = 1;
    let owner_withdraw_fee_denominator = 30;
    let host_fee_numerator = 20;
    let host_fee_denominator = 100;
    let fees = Fees {
        trade_fee_numerator,
        trade_fee_denominator,
        owner_trade_fee_numerator,
        owner_trade_fee_denominator,
        owner_withdraw_fee_numerator,
        owner_withdraw_fee_denominator,
        host_fee_numerator,
        host_fee_denominator,
    };

    let token_a_amount = 10_000_000_000;
    let token_b_amount = 50_000_000_000;

    check_valid_swap_curve(
        fees.clone(),
        SwapTransferFees::default(),
        CurveType::ConstantProduct,
        Arc::new(ConstantProductCurve {}),
        token_a_amount,
        token_b_amount,
        &pool_token_program_id,
        &token_a_program_id,
        &token_b_program_id,
    );
    #[cfg(not(feature = "production"))]
    {
        let token_b_price = 1;
        check_valid_swap_curve(
            fees.clone(),
            SwapTransferFees::default(),
            CurveType::ConstantPrice,
            Arc::new(ConstantPriceCurve { token_b_price }),
            token_a_amount,
            token_b_amount,
            &pool_token_program_id,
            &token_a_program_id,
            &token_b_program_id,
        );
        let token_b_offset = 10_000_000_000;
        check_valid_swap_curve(
            fees,
            SwapTransferFees::default(),
            CurveType::Offset,
            Arc::new(OffsetCurve { token_b_offset }),
            token_a_amount,
            token_b_amount,
            &pool_token_program_id,
            &token_a_program_id,
            &token_b_program_id,
        );
    }
}

#[test_case(spl_token::id(), spl_token::id(), spl_token::id(); "all-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token_2022::id(); "all-token-2022")]
#[test_case(spl_token::id(), spl_token_2022::id(), spl_token_2022::id(); "mixed-pool-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token::id(); "mixed-pool-token-2022")]
fn test_valid_swap_curve_trade_fee_only(
    pool_token_program_id: Pubkey,
    token_a_program_id: Pubkey,
    token_b_program_id: Pubkey,
) {
    let trade_fee_numerator = 1;
    let trade_fee_denominator = 10;
    let owner_trade_fee_numerator = 0;
    let owner_trade_fee_denominator = 0;
    let owner_withdraw_fee_numerator = 0;
    let owner_withdraw_fee_denominator = 0;
    let host_fee_numerator = 0;
    let host_fee_denominator = 0;
    let fees = Fees {
        trade_fee_numerator,
        trade_fee_denominator,
        owner_trade_fee_numerator,
        owner_trade_fee_denominator,
        owner_withdraw_fee_numerator,
        owner_withdraw_fee_denominator,
        host_fee_numerator,
        host_fee_denominator,
    };

    let token_a_amount = 10_000_000_000;
    let token_b_amount = 50_000_000_000;

    check_valid_swap_curve(
        fees.clone(),
        SwapTransferFees::default(),
        CurveType::ConstantProduct,
        Arc::new(ConstantProductCurve {}),
        token_a_amount,
        token_b_amount,
        &pool_token_program_id,
        &token_a_program_id,
        &token_b_program_id,
    );
    #[cfg(not(feature = "production"))]
    {
        let token_b_price = 10_000;
        check_valid_swap_curve(
            fees.clone(),
            SwapTransferFees::default(),
            CurveType::ConstantPrice,
            Arc::new(ConstantPriceCurve { token_b_price }),
            token_a_amount,
            token_b_amount / token_b_price,
            &pool_token_program_id,
            &token_a_program_id,
            &token_b_program_id,
        );
        let token_b_offset = 1;
        check_valid_swap_curve(
            fees,
            SwapTransferFees::default(),
            CurveType::Offset,
            Arc::new(OffsetCurve { token_b_offset }),
            token_a_amount,
            token_b_amount,
            &pool_token_program_id,
            &token_a_program_id,
            &token_b_program_id,
        );
    }
}

#[test_case(spl_token::id(), spl_token::id(), spl_token::id(); "all-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token_2022::id(); "all-token-2022")]
#[test_case(spl_token::id(), spl_token_2022::id(), spl_token_2022::id(); "mixed-pool-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token::id(); "mixed-pool-token-2022")]
fn test_invalid_swap(
    pool_token_program_id: Pubkey,
    token_a_program_id: Pubkey,
    token_b_program_id: Pubkey,
) {
    let user_key = Pubkey::new_unique();
    let swapper_key = Pubkey::new_unique();
    let trade_fee_numerator = 1;
    let trade_fee_denominator = 4;
    let owner_trade_fee_numerator = 1;
    let owner_trade_fee_denominator = 10;
    let owner_withdraw_fee_numerator = 1;
    let owner_withdraw_fee_denominator = 5;
    let host_fee_numerator = 9;
    let host_fee_denominator = 100;
    let fees = Fees {
        trade_fee_numerator,
        trade_fee_denominator,
        owner_trade_fee_numerator,
        owner_trade_fee_denominator,
        owner_withdraw_fee_numerator,
        owner_withdraw_fee_denominator,
        host_fee_numerator,
        host_fee_denominator,
    };

    let token_a_amount = 1000;
    let token_b_amount = 5000;
    let curve_type = CurveType::ConstantProduct;
    let swap_curve = SwapCurve {
        curve_type,
        calculator: Arc::new(ConstantProductCurve {}),
    };
    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees,
        SwapTransferFees::default(),
        swap_curve,
        token_a_amount,
        token_b_amount,
        &pool_token_program_id,
        &token_a_program_id,
        &token_b_program_id,
    );

    let initial_a = token_a_amount / 5;
    let initial_b = token_b_amount / 5;
    let minimum_token_b_amount = initial_b / 2;

    let swap_token_a_key = accounts.token_a_key;
    let swap_token_b_key = accounts.token_b_key;

    // swap not initialized
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            _pool_account,
        ) = accounts.setup_token_accounts(&user_key, &swapper_key, initial_a, initial_b, 0);
        // Under v2, the pool shell is system-owned pre-`initialize_swap()`
        // (the pre-sizing contract requires it) — `process_swap`'s
        // own `swap_info.owner != program_id` check (processor.rs `:637-639`)
        // fires before ever reaching `SwapVersion::unpack`, so this is
        // IncorrectProgramId, not UninitializedAccount (which was a v1
        // artifact of the pool always being pre-owned by the program).
        assert_eq!(
            Err(ProgramError::IncorrectProgramId),
            accounts.swap(
                &swapper_key,
                &token_a_key,
                &mut token_a_account,
                &swap_token_a_key,
                &swap_token_b_key,
                &token_b_key,
                &mut token_b_account,
                initial_a,
                minimum_token_b_amount,
            )
        );
    }

    accounts.initialize_swap().unwrap();

    // wrong swap account program id
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            _pool_account,
        ) = accounts.setup_token_accounts(&user_key, &swapper_key, initial_a, initial_b, 0);
        let old_swap_account = accounts.swap_account;
        let mut wrong_swap_account = old_swap_account.clone();
        wrong_swap_account.owner = pool_token_program_id;
        accounts.swap_account = wrong_swap_account;
        assert_eq!(
            Err(ProgramError::IncorrectProgramId),
            accounts.swap(
                &swapper_key,
                &token_a_key,
                &mut token_a_account,
                &swap_token_a_key,
                &swap_token_b_key,
                &token_b_key,
                &mut token_b_account,
                initial_a,
                minimum_token_b_amount,
            )
        );
        accounts.swap_account = old_swap_account;
    }

    // wrong bump seed
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            _pool_account,
        ) = accounts.setup_token_accounts(&user_key, &swapper_key, initial_a, initial_b, 0);
        let old_authority = accounts.authority_key;
        let (bad_authority_key, _bump_seed) = Pubkey::find_program_address(
            &[&accounts.swap_key.to_bytes()[..]],
            &pool_token_program_id,
        );
        accounts.authority_key = bad_authority_key;
        assert_eq!(
            Err(SwapError::InvalidProgramAddress.into()),
            accounts.swap(
                &swapper_key,
                &token_a_key,
                &mut token_a_account,
                &swap_token_a_key,
                &swap_token_b_key,
                &token_b_key,
                &mut token_b_account,
                initial_a,
                minimum_token_b_amount,
            )
        );
        accounts.authority_key = old_authority;
    }

    // wrong token program id
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            _pool_account,
        ) = accounts.setup_token_accounts(&user_key, &swapper_key, initial_a, initial_b, 0);
        let wrong_program_id = Pubkey::new_unique();
        assert_eq!(
            Err(SwapError::IncorrectTokenProgramId.into()),
            do_process_instruction(
                swap(
                    &SWAP_PROGRAM_ID,
                    &wrong_program_id,
                    &wrong_program_id,
                    &wrong_program_id,
                    &accounts.swap_key,
                    &accounts.authority_key,
                    &Pubkey::new_unique(),
                    &token_a_key,
                    &accounts.token_a_key,
                    &accounts.token_b_key,
                    &token_b_key,
                    &accounts.pool_mint_key,
                    &accounts.token_a_mint_key,
                    &accounts.token_b_mint_key,
                    Swap {
                        amount_in: initial_a,
                        minimum_amount_out: minimum_token_b_amount,
                    },
                )
                .unwrap(),
                vec![
                    &mut accounts.swap_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut token_a_account,
                    &mut accounts.token_a_account,
                    &mut accounts.token_b_account,
                    &mut token_b_account,
                    &mut accounts.pool_mint_account,
                    &mut accounts.token_a_mint_account,
                    &mut accounts.token_b_mint_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                ],
            ),
        );
    }

    // not enough token a to swap
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            _pool_account,
        ) = accounts.setup_token_accounts(&user_key, &swapper_key, initial_a, initial_b, 0);
        assert_eq!(
            Err(TokenError::InsufficientFunds.into()),
            accounts.swap(
                &swapper_key,
                &token_a_key,
                &mut token_a_account,
                &swap_token_a_key,
                &swap_token_b_key,
                &token_b_key,
                &mut token_b_account,
                initial_a * 2,
                minimum_token_b_amount * 2,
            )
        );
    }

    // wrong swap token A / B accounts
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            _pool_account,
        ) = accounts.setup_token_accounts(&user_key, &swapper_key, initial_a, initial_b, 0);
        let user_transfer_key = Pubkey::new_unique();
        assert_eq!(
            Err(SwapError::IncorrectSwapAccount.into()),
            do_process_instruction(
                swap(
                    &SWAP_PROGRAM_ID,
                    &token_a_program_id,
                    &token_b_program_id,
                    &pool_token_program_id,
                    &accounts.swap_key,
                    &accounts.authority_key,
                    &user_transfer_key,
                    &token_a_key,
                    &token_a_key,
                    &token_b_key,
                    &token_b_key,
                    &accounts.pool_mint_key,
                    &accounts.token_a_mint_key,
                    &accounts.token_b_mint_key,
                    Swap {
                        amount_in: initial_a,
                        minimum_amount_out: minimum_token_b_amount,
                    },
                )
                .unwrap(),
                vec![
                    &mut accounts.swap_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut token_a_account.clone(),
                    &mut token_a_account,
                    &mut token_b_account.clone(),
                    &mut token_b_account,
                    &mut accounts.pool_mint_account,
                    &mut accounts.token_a_mint_account,
                    &mut accounts.token_b_mint_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                ],
            ),
        );
    }

    // wrong user token A / B accounts
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            _pool_account,
        ) = accounts.setup_token_accounts(&user_key, &swapper_key, initial_a, initial_b, 0);
        assert_eq!(
            Err(TokenError::MintMismatch.into()),
            accounts.swap(
                &swapper_key,
                &token_b_key,
                &mut token_b_account,
                &swap_token_a_key,
                &swap_token_b_key,
                &token_a_key,
                &mut token_a_account,
                initial_a,
                minimum_token_b_amount,
            )
        );
    }

    // swap from a to a
    {
        let (
            token_a_key,
            mut token_a_account,
            _token_b_key,
            _token_b_account,
            _pool_key,
            _pool_account,
        ) = accounts.setup_token_accounts(&user_key, &swapper_key, initial_a, initial_b, 0);
        assert_eq!(
            Err(SwapError::InvalidInput.into()),
            accounts.swap(
                &swapper_key,
                &token_a_key,
                &mut token_a_account.clone(),
                &swap_token_a_key,
                &swap_token_a_key,
                &token_a_key,
                &mut token_a_account,
                initial_a,
                minimum_token_b_amount,
            )
        );
    }

    // incorrect mint provided
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            _pool_account,
        ) = accounts.setup_token_accounts(&user_key, &swapper_key, initial_a, initial_b, 0);
        let (pool_mint_key, pool_mint_account) = create_mint(
            &pool_token_program_id,
            &accounts.authority_key,
            None,
            None,
            &TransferFee::default(),
        );
        let old_pool_key = accounts.pool_mint_key;
        let old_pool_account = accounts.pool_mint_account;
        accounts.pool_mint_key = pool_mint_key;
        accounts.pool_mint_account = pool_mint_account;

        assert_eq!(
            Err(SwapError::IncorrectPoolMint.into()),
            accounts.swap(
                &swapper_key,
                &token_a_key,
                &mut token_a_account,
                &swap_token_a_key,
                &swap_token_b_key,
                &token_b_key,
                &mut token_b_account,
                initial_a,
                minimum_token_b_amount,
            )
        );

        accounts.pool_mint_key = old_pool_key;
        accounts.pool_mint_account = old_pool_account;
    }

    // no approval
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            _pool_account,
        ) = accounts.setup_token_accounts(&user_key, &swapper_key, initial_a, initial_b, 0);
        let user_transfer_key = Pubkey::new_unique();
        assert_eq!(
            Err(TokenError::OwnerMismatch.into()),
            do_process_instruction(
                swap(
                    &SWAP_PROGRAM_ID,
                    &token_a_program_id,
                    &token_b_program_id,
                    &pool_token_program_id,
                    &accounts.swap_key,
                    &accounts.authority_key,
                    &user_transfer_key,
                    &token_a_key,
                    &accounts.token_a_key,
                    &accounts.token_b_key,
                    &token_b_key,
                    &accounts.pool_mint_key,
                    &accounts.token_a_mint_key,
                    &accounts.token_b_mint_key,
                    Swap {
                        amount_in: initial_a,
                        minimum_amount_out: minimum_token_b_amount,
                    },
                )
                .unwrap(),
                vec![
                    &mut accounts.swap_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut token_a_account,
                    &mut accounts.token_a_account,
                    &mut accounts.token_b_account,
                    &mut token_b_account,
                    &mut accounts.pool_mint_account,
                    &mut accounts.token_a_mint_account,
                    &mut accounts.token_b_mint_account,
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                    &mut SolanaAccount::default(),
                ],
            ),
        );
    }

    // output token value 0
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            _pool_account,
        ) = accounts.setup_token_accounts(&user_key, &swapper_key, initial_a, initial_b, 0);
        assert_eq!(
            Err(SwapError::ZeroTradingTokens.into()),
            accounts.swap(
                &swapper_key,
                &token_b_key,
                &mut token_b_account,
                &swap_token_b_key,
                &swap_token_a_key,
                &token_a_key,
                &mut token_a_account,
                1,
                1,
            )
        );
    }

    // slippage exceeded: minimum out amount too high
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            _pool_account,
        ) = accounts.setup_token_accounts(&user_key, &swapper_key, initial_a, initial_b, 0);
        assert_eq!(
            Err(SwapError::ExceededSlippage.into()),
            accounts.swap(
                &swapper_key,
                &token_a_key,
                &mut token_a_account,
                &swap_token_a_key,
                &swap_token_b_key,
                &token_b_key,
                &mut token_b_account,
                initial_a,
                minimum_token_b_amount * 2,
            )
        );
    }

    // invalid input: can't use swap pool as user source / dest
    {
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            _pool_account,
        ) = accounts.setup_token_accounts(&user_key, &swapper_key, initial_a, initial_b, 0);
        let mut swap_token_a_account = accounts.get_token_account(&swap_token_a_key).clone();
        let authority_key = accounts.authority_key;
        assert_eq!(
            Err(SwapError::InvalidInput.into()),
            accounts.swap(
                &authority_key,
                &swap_token_a_key,
                &mut swap_token_a_account,
                &swap_token_a_key,
                &swap_token_b_key,
                &token_b_key,
                &mut token_b_account,
                initial_a,
                minimum_token_b_amount,
            )
        );
        let mut swap_token_b_account = accounts.get_token_account(&swap_token_b_key).clone();
        assert_eq!(
            Err(SwapError::InvalidInput.into()),
            accounts.swap(
                &swapper_key,
                &token_a_key,
                &mut token_a_account,
                &swap_token_a_key,
                &swap_token_b_key,
                &swap_token_b_key,
                &mut swap_token_b_account,
                initial_a,
                minimum_token_b_amount,
            )
        );
    }

    // still correct: constraint specified, no host fee account. The
    // swapper is an ordinary key: the pool authority is refused as the
    // user transfer authority.
    {
        let authority_key = Pubkey::new_unique();
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            _pool_key,
            _pool_account,
        ) = accounts.setup_token_accounts(&user_key, &authority_key, initial_a, initial_b, 0);
        let fees = Fees {
            trade_fee_numerator,
            trade_fee_denominator,
            owner_trade_fee_numerator,
            owner_trade_fee_denominator,
            owner_withdraw_fee_numerator,
            owner_withdraw_fee_denominator,
            host_fee_numerator,
            host_fee_denominator,
        };
        let constraints = Some(SwapConstraints {
            #[cfg(not(feature = "production"))]
            valid_curve_types: &[],
            fees: &fees,
            fee_tiers: &[],
        });
        do_process_instruction_with_fee_constraints(
            swap(
                &SWAP_PROGRAM_ID,
                &token_a_program_id,
                &token_b_program_id,
                &pool_token_program_id,
                &accounts.swap_key,
                &accounts.authority_key,
                &authority_key,
                &token_a_key,
                &accounts.token_a_key,
                &accounts.token_b_key,
                &token_b_key,
                &accounts.pool_mint_key,
                &accounts.token_a_mint_key,
                &accounts.token_b_mint_key,
                Swap {
                    amount_in: initial_a,
                    minimum_amount_out: minimum_token_b_amount,
                },
            )
            .unwrap(),
            vec![
                &mut accounts.swap_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                &mut token_a_account,
                &mut accounts.token_a_account,
                &mut accounts.token_b_account,
                &mut token_b_account,
                &mut accounts.pool_mint_account,
                &mut accounts.token_a_mint_account,
                &mut accounts.token_b_mint_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
            &constraints,
        )
        .unwrap();
    }

    // "invalid mint for host fee account" deleted: the
    // host-fee machinery and its optional trailing account no longer
    // exist — production pins host_fee to 0/0, so it shipped dead.
}

#[cfg(not(feature = "production"))]
#[test_case(spl_token::id(), spl_token::id(), spl_token::id(); "all-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token_2022::id(); "all-token-2022")]
#[test_case(spl_token::id(), spl_token_2022::id(), spl_token_2022::id(); "mixed-pool-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token::id(); "mixed-pool-token-2022")]
fn test_overdraw_offset_curve(
    pool_token_program_id: Pubkey,
    token_a_program_id: Pubkey,
    token_b_program_id: Pubkey,
) {
    let trade_fee_numerator = 1;
    let trade_fee_denominator = 10;
    let owner_trade_fee_numerator = 1;
    let owner_trade_fee_denominator = 30;
    let owner_withdraw_fee_numerator = 1;
    let owner_withdraw_fee_denominator = 30;
    let host_fee_numerator = 10;
    let host_fee_denominator = 100;

    let token_a_amount = 1_000_000_000;
    let token_b_amount = 0;
    let fees = Fees {
        trade_fee_numerator,
        trade_fee_denominator,
        owner_trade_fee_numerator,
        owner_trade_fee_denominator,
        owner_withdraw_fee_numerator,
        owner_withdraw_fee_denominator,
        host_fee_numerator,
        host_fee_denominator,
    };

    let token_b_offset = 2_000_000;
    let swap_curve = SwapCurve {
        curve_type: CurveType::Offset,
        calculator: Arc::new(OffsetCurve { token_b_offset }),
    };
    let user_key = Pubkey::new_unique();
    let swapper_key = Pubkey::new_unique();

    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees,
        SwapTransferFees::default(),
        swap_curve,
        token_a_amount,
        token_b_amount,
        &pool_token_program_id,
        &token_a_program_id,
        &token_b_program_id,
    );

    accounts.initialize_swap().unwrap();

    let swap_token_a_key = accounts.token_a_key;
    let swap_token_b_key = accounts.token_b_key;
    let initial_a = 500_000;
    let initial_b = 1_000;

    let (
        token_a_key,
        mut token_a_account,
        token_b_key,
        mut token_b_account,
        _pool_key,
        _pool_account,
    ) = accounts.setup_token_accounts(&user_key, &swapper_key, initial_a, initial_b, 0);

    // swap a to b way, fails, there's no liquidity
    let a_to_b_amount = initial_a;
    let minimum_token_b_amount = 0;

    assert_eq!(
        Err(SwapError::ZeroTradingTokens.into()),
        accounts.swap(
            &swapper_key,
            &token_a_key,
            &mut token_a_account,
            &swap_token_a_key,
            &swap_token_b_key,
            &token_b_key,
            &mut token_b_account,
            a_to_b_amount,
            minimum_token_b_amount,
        )
    );

    // swap b to a, succeeds at offset price
    let b_to_a_amount = initial_b;
    let minimum_token_a_amount = 0;
    accounts
        .swap(
            &swapper_key,
            &token_b_key,
            &mut token_b_account,
            &swap_token_b_key,
            &swap_token_a_key,
            &token_a_key,
            &mut token_a_account,
            b_to_a_amount,
            minimum_token_a_amount,
        )
        .unwrap();

    // try a to b again, succeeds due to new liquidity
    accounts
        .swap(
            &swapper_key,
            &token_a_key,
            &mut token_a_account,
            &swap_token_a_key,
            &swap_token_b_key,
            &token_b_key,
            &mut token_b_account,
            a_to_b_amount,
            minimum_token_b_amount,
        )
        .unwrap();

    // try a to b again, fails due to no more liquidity
    assert_eq!(
        Err(SwapError::ZeroTradingTokens.into()),
        accounts.swap(
            &swapper_key,
            &token_a_key,
            &mut token_a_account,
            &swap_token_a_key,
            &swap_token_b_key,
            &token_b_key,
            &mut token_b_account,
            a_to_b_amount,
            minimum_token_b_amount,
        )
    );

    // Try to deposit, fails because deposits are not allowed for offset
    // curve swaps
    {
        let initial_a = 100;
        let initial_b = 100;
        let pool_amount = 100;
        let (
            token_a_key,
            mut token_a_account,
            token_b_key,
            mut token_b_account,
            pool_key,
            mut pool_account,
        ) = accounts.setup_token_accounts(&user_key, &swapper_key, initial_a, initial_b, 0);
        assert_eq!(
            Err(SwapError::UnsupportedCurveOperation.into()),
            accounts.deposit_all_token_types(
                &swapper_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                pool_amount,
                initial_a,
                initial_b,
            )
        );
    }
}

#[cfg(not(feature = "production"))]
#[test_case(spl_token::id(), spl_token::id(), spl_token::id(); "all-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token_2022::id(); "all-token-2022")]
#[test_case(spl_token::id(), spl_token_2022::id(), spl_token_2022::id(); "mixed-pool-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token::id(); "mixed-pool-token-2022")]
fn test_withdraw_all_offset_curve(
    pool_token_program_id: Pubkey,
    token_a_program_id: Pubkey,
    token_b_program_id: Pubkey,
) {
    let trade_fee_numerator = 1;
    let trade_fee_denominator = 10;
    let owner_trade_fee_numerator = 1;
    let owner_trade_fee_denominator = 30;
    let owner_withdraw_fee_numerator = 0;
    let owner_withdraw_fee_denominator = 30;
    let host_fee_numerator = 10;
    let host_fee_denominator = 100;

    let token_a_amount = 1_000_000_000;
    let token_b_amount = 10;
    let fees = Fees {
        trade_fee_numerator,
        trade_fee_denominator,
        owner_trade_fee_numerator,
        owner_trade_fee_denominator,
        owner_withdraw_fee_numerator,
        owner_withdraw_fee_denominator,
        host_fee_numerator,
        host_fee_denominator,
    };

    let token_b_offset = 2_000_000;
    let swap_curve = SwapCurve {
        curve_type: CurveType::Offset,
        calculator: Arc::new(OffsetCurve { token_b_offset }),
    };
    let total_pool = swap_curve.calculator.new_pool_supply();
    let user_key = Pubkey::new_unique();
    let withdrawer_key = Pubkey::new_unique();

    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees,
        SwapTransferFees::default(),
        swap_curve,
        token_a_amount,
        token_b_amount,
        &pool_token_program_id,
        &token_a_program_id,
        &token_b_program_id,
    );

    accounts.initialize_swap().unwrap();

    let (
        token_a_key,
        mut token_a_account,
        token_b_key,
        mut token_b_account,
        _pool_key,
        _pool_account,
    ) = accounts.setup_token_accounts(&user_key, &withdrawer_key, 0, 0, 0);

    let pool_key = accounts.pool_token_key;
    let mut pool_account = accounts.pool_token_account.clone();

    // WithdrawAllTokenTypes takes all but the permanent LP floor
    // (`MINIMUM_LP_SUPPLY`): the whole supply can no longer be burned.
    // The curve's calculation for token B will say to transfer about
    // `token_b_offset + token_b_amount`, but only `token_b_amount` will be
    // moved.
    accounts
        .withdraw_all_token_types(
            &user_key,
            &pool_key,
            &mut pool_account,
            &token_a_key,
            &mut token_a_account,
            &token_b_key,
            &mut token_b_account,
            (total_pool - u128::from(MINIMUM_LP_SUPPLY))
                .try_into()
                .unwrap(),
            0,
            0,
        )
        .unwrap();

    // Token A is paid pro rata: the floor's share (1,000 of 1e9 LP) stays.
    let token_a = StateWithExtensions::<Account>::unpack(&token_a_account.data).unwrap();
    assert_eq!(token_a.base.amount, token_a_amount - 1_000);
    let token_b = StateWithExtensions::<Account>::unpack(&token_b_account.data).unwrap();
    assert_eq!(token_b.base.amount, token_b_amount);
    let swap_token_a =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap();
    assert_eq!(swap_token_a.base.amount, 1_000);
    let swap_token_b =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap();
    assert_eq!(swap_token_b.base.amount, 0);
}

#[cfg(not(feature = "production"))]
#[test_case(spl_token::id(), spl_token::id(), spl_token::id(); "all-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token_2022::id(); "all-token-2022")]
#[test_case(spl_token::id(), spl_token_2022::id(), spl_token_2022::id(); "mixed-pool-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token::id(); "mixed-pool-token-2022")]
fn test_withdraw_all_constant_price_curve(
    pool_token_program_id: Pubkey,
    token_a_program_id: Pubkey,
    token_b_program_id: Pubkey,
) {
    let trade_fee_numerator = 1;
    let trade_fee_denominator = 10;
    let owner_trade_fee_numerator = 1;
    let owner_trade_fee_denominator = 30;
    let owner_withdraw_fee_numerator = 0;
    let owner_withdraw_fee_denominator = 30;
    let host_fee_numerator = 10;
    let host_fee_denominator = 100;

    // initialize "unbalanced", so that withdrawing all will have some issues
    // A: 1_000_000_000
    // B: 2_000_000_000 (1_000 * 2_000_000)
    let swap_token_a_amount = 1_000_000_000;
    let swap_token_b_amount = 1_000;
    let token_b_price = 2_000_000;
    let fees = Fees {
        trade_fee_numerator,
        trade_fee_denominator,
        owner_trade_fee_numerator,
        owner_trade_fee_denominator,
        owner_withdraw_fee_numerator,
        owner_withdraw_fee_denominator,
        host_fee_numerator,
        host_fee_denominator,
    };

    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantPrice,
        calculator: Arc::new(ConstantPriceCurve { token_b_price }),
    };
    let total_pool = swap_curve.calculator.new_pool_supply();
    let user_key = Pubkey::new_unique();
    let withdrawer_key = Pubkey::new_unique();

    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees,
        SwapTransferFees::default(),
        swap_curve,
        swap_token_a_amount,
        swap_token_b_amount,
        &pool_token_program_id,
        &token_a_program_id,
        &token_b_program_id,
    );

    accounts.initialize_swap().unwrap();

    let (
        token_a_key,
        mut token_a_account,
        token_b_key,
        mut token_b_account,
        _pool_key,
        _pool_account,
    ) = accounts.setup_token_accounts(&user_key, &withdrawer_key, 0, 0, 0);

    let pool_key = accounts.pool_token_key;
    let mut pool_account = accounts.pool_token_account.clone();

    // WithdrawAllTokenTypes will not take all token A and B, since their
    // ratio is unbalanced.  Burning all but the permanent LP floor
    // (1_000 of 1e9) it tries to take about 1_500_000_000 worth of each
    // token, which means 1_500_000_000 token A (clamped to the 1e9 the
    // pool holds), and 749 token B (floor of 749.99925).
    // With no slippage, this will leave 251 token B in the pool.
    let burn: u64 = (total_pool - u128::from(MINIMUM_LP_SUPPLY))
        .try_into()
        .unwrap();
    assert_eq!(
        Err(SwapError::ExceededSlippage.into()),
        accounts.withdraw_all_token_types(
            &user_key,
            &pool_key,
            &mut pool_account,
            &token_a_key,
            &mut token_a_account,
            &token_b_key,
            &mut token_b_account,
            burn,
            swap_token_a_amount,
            swap_token_b_amount,
        )
    );

    accounts
        .withdraw_all_token_types(
            &user_key,
            &pool_key,
            &mut pool_account,
            &token_a_key,
            &mut token_a_account,
            &token_b_key,
            &mut token_b_account,
            burn,
            0,
            0,
        )
        .unwrap();

    let token_a = StateWithExtensions::<Account>::unpack(&token_a_account.data).unwrap();
    assert_eq!(token_a.base.amount, swap_token_a_amount);
    let token_b = StateWithExtensions::<Account>::unpack(&token_b_account.data).unwrap();
    assert_eq!(token_b.base.amount, 749);
    let swap_token_a =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap();
    assert_eq!(swap_token_a.base.amount, 0);
    let swap_token_b =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap();
    assert_eq!(swap_token_b.base.amount, 251);
    // Every minted LP is burned; the 1_000 locked units are not minted, so they remain.
    let pool_mint =
        StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data).unwrap();
    assert_eq!(pool_mint.base.supply, 0);

    // deposit now (against the 1_000 LP that remain), not enough to
    // cover the tokens already in there. The pool is worth 251 token B,
    // so the whole 1_000 LP costs 251_000_000 token A and 126 token B.
    let token_b_amount = 10;
    let token_a_amount = token_b_amount * token_b_price;
    let (
        token_a_key,
        mut token_a_account,
        token_b_key,
        mut token_b_account,
        pool_key,
        mut pool_account,
    ) = accounts.setup_token_accounts(
        &user_key,
        &withdrawer_key,
        token_a_amount,
        token_b_amount,
        0,
    );

    assert_eq!(
        Err(SwapError::ExceededSlippage.into()),
        accounts.deposit_all_token_types(
            &withdrawer_key,
            &token_a_key,
            &mut token_a_account,
            &token_b_key,
            &mut token_b_account,
            &pool_key,
            &mut pool_account,
            MINIMUM_LP_SUPPLY,
            token_a_amount,
            token_b_amount,
        )
    );

    // deposit enough tokens, success!
    let token_b_amount = 126;
    let token_a_amount = 251_000_000;
    let (
        token_a_key,
        mut token_a_account,
        token_b_key,
        mut token_b_account,
        pool_key,
        mut pool_account,
    ) = accounts.setup_token_accounts(
        &user_key,
        &withdrawer_key,
        token_a_amount,
        token_b_amount,
        0,
    );

    accounts
        .deposit_all_token_types(
            &withdrawer_key,
            &token_a_key,
            &mut token_a_account,
            &token_b_key,
            &mut token_b_account,
            &pool_key,
            &mut pool_account,
            MINIMUM_LP_SUPPLY,
            token_a_amount,
            token_b_amount,
        )
        .unwrap();
}

#[cfg(not(feature = "production"))]
#[test_case(spl_token::id(), spl_token::id(), spl_token::id(); "all-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token_2022::id(); "all-token-2022")]
#[test_case(spl_token::id(), spl_token_2022::id(), spl_token_2022::id(); "mixed-pool-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token::id(); "mixed-pool-token-2022")]
fn test_deposits_allowed_single_token(
    pool_token_program_id: Pubkey,
    token_a_program_id: Pubkey,
    token_b_program_id: Pubkey,
) {
    let trade_fee_numerator = 1;
    let trade_fee_denominator = 10;
    let owner_trade_fee_numerator = 1;
    let owner_trade_fee_denominator = 30;
    let owner_withdraw_fee_numerator = 0;
    let owner_withdraw_fee_denominator = 30;
    let host_fee_numerator = 10;
    let host_fee_denominator = 100;

    let token_a_amount = 1_000_000;
    let token_b_amount = 0;
    let fees = Fees {
        trade_fee_numerator,
        trade_fee_denominator,
        owner_trade_fee_numerator,
        owner_trade_fee_denominator,
        owner_withdraw_fee_numerator,
        owner_withdraw_fee_denominator,
        host_fee_numerator,
        host_fee_denominator,
    };

    let token_b_offset = 2_000_000;
    let swap_curve = SwapCurve {
        curve_type: CurveType::Offset,
        calculator: Arc::new(OffsetCurve { token_b_offset }),
    };
    let creator_key = Pubkey::new_unique();
    let depositor_key = Pubkey::new_unique();

    let mut accounts = SwapAccountInfo::new(
        &creator_key,
        fees,
        SwapTransferFees::default(),
        swap_curve,
        token_a_amount,
        token_b_amount,
        &pool_token_program_id,
        &token_a_program_id,
        &token_b_program_id,
    );

    accounts.initialize_swap().unwrap();

    let initial_a = 1_000_000;
    let initial_b = 2_000_000;
    let (
        _depositor_token_a_key,
        _depositor_token_a_account,
        depositor_token_b_key,
        mut depositor_token_b_account,
        depositor_pool_key,
        mut depositor_pool_account,
    ) = accounts.setup_token_accounts(&creator_key, &depositor_key, initial_a, initial_b, 0);

    assert_eq!(
        Err(SwapError::UnsupportedCurveOperation.into()),
        accounts.deposit_single_token_type_exact_amount_in(
            &depositor_key,
            &depositor_token_b_key,
            &mut depositor_token_b_account,
            &depositor_pool_key,
            &mut depositor_pool_account,
            initial_b,
            0,
        )
    );
}

#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token_2022::id(); "all-token-2022")]
#[test_case(spl_token::id(), spl_token_2022::id(), spl_token_2022::id(); "mixed-pool-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token::id(); "mixed-pool-token-2022")]
fn test_swap_curve_with_transfer_fees(
    pool_token_program_id: Pubkey,
    token_a_program_id: Pubkey,
    token_b_program_id: Pubkey,
) {
    // All fees
    let trade_fee_numerator = 1;
    let trade_fee_denominator = 10;
    let owner_trade_fee_numerator = 1;
    let owner_trade_fee_denominator = 30;
    let owner_withdraw_fee_numerator = 1;
    let owner_withdraw_fee_denominator = 30;
    let host_fee_numerator = 20;
    let host_fee_denominator = 100;
    let fees = Fees {
        trade_fee_numerator,
        trade_fee_denominator,
        owner_trade_fee_numerator,
        owner_trade_fee_denominator,
        owner_withdraw_fee_numerator,
        owner_withdraw_fee_denominator,
        host_fee_numerator,
        host_fee_denominator,
    };

    let token_a_amount = 10_000_000_000;
    let token_b_amount = 50_000_000_000;

    check_valid_swap_curve(
        fees,
        SwapTransferFees {
            token_a: TransferFee {
                epoch: 0.into(),
                transfer_fee_basis_points: 100.into(),
                maximum_fee: 1_000_000_000.into(),
            },
            token_b: TransferFee::default(),
        },
        CurveType::ConstantProduct,
        Arc::new(ConstantProductCurve {}),
        token_a_amount,
        token_b_amount,
        &pool_token_program_id,
        &token_a_program_id,
        &token_b_program_id,
    );
}

#[test]
fn test_valid_swap_exact_out() {
    let user_key = Pubkey::new_unique();
    let swapper_key = Pubkey::new_unique();
    let token_a_amount = 100_000;
    let token_b_amount = 100_000;
    let fees = Fees::default();
    let pid = spl_token::id();
    let curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(ConstantProductCurve {}),
    };
    let amount_out = 1_000u64;
    let expected = curve
        .swap_for_exact_out(
            amount_out.into(),
            token_a_amount.into(),
            token_b_amount.into(),
            TradeDirection::AtoB,
            &fees,
        )
        .unwrap();
    let expected_in = to_u64(expected.source_amount_swapped).unwrap();

    // ---- happy path: swapper receives EXACTLY amount_out ----
    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees.clone(),
        SwapTransferFees {
            token_a: TransferFee::default(),
            token_b: TransferFee::default(),
        },
        curve.clone(),
        token_a_amount,
        token_b_amount,
        &pid,
        &pid,
        &pid,
    );
    accounts.initialize_swap().unwrap();
    let swap_a = accounts.token_a_key;
    let swap_b = accounts.token_b_key;
    let (a_key, mut a_acct, b_key, mut b_acct, _p, _pa) =
        accounts.setup_token_accounts(&user_key, &swapper_key, 10_000, 0, 0);

    accounts
        .swap_exact_out(
            &swapper_key,
            &a_key,
            &mut a_acct,
            &swap_a,
            &swap_b,
            &b_key,
            &mut b_acct,
            amount_out,
            expected_in, // generous cap == exact required input
        )
        .unwrap();

    // exact output delivered
    let ub = StateWithExtensions::<Account>::unpack(&b_acct.data).unwrap();
    assert_eq!(ub.base.amount, amount_out);
    // exactly the required input paid
    let ua = StateWithExtensions::<Account>::unpack(&a_acct.data).unwrap();
    assert_eq!(ua.base.amount, 10_000 - expected_in);
    // pool reserves match the curve result
    let pa = StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap();
    assert_eq!(u128::from(pa.base.amount), expected.new_swap_source_amount);
    let pb = StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap();
    assert_eq!(u128::from(pb.base.amount), expected.new_swap_destination_amount);

    // ---- slippage guard: a max_in below the required input reverts ----
    let mut accounts2 = SwapAccountInfo::new(
        &user_key,
        fees.clone(),
        SwapTransferFees {
            token_a: TransferFee::default(),
            token_b: TransferFee::default(),
        },
        curve,
        token_a_amount,
        token_b_amount,
        &pid,
        &pid,
        &pid,
    );
    accounts2.initialize_swap().unwrap();
    let swap_a2 = accounts2.token_a_key;
    let swap_b2 = accounts2.token_b_key;
    let (a2, mut a2_acct, b2, mut b2_acct, _p2, _pa2) =
        accounts2.setup_token_accounts(&user_key, &swapper_key, 10_000, 0, 0);
    let err = accounts2
        .swap_exact_out(
            &swapper_key,
            &a2,
            &mut a2_acct,
            &swap_a2,
            &swap_b2,
            &b2,
            &mut b2_acct,
            amount_out,
            expected_in - 1, // too low
        )
        .unwrap_err();
    assert_eq!(err, SwapError::ExceededSlippage.into());
}

// -----------------------------------------------------------------------
// CreatePool (tag 7) tests. Each pins one named error or outcome, and a mutation of
// the guard it covers must turn it red.
// -----------------------------------------------------------------------

/// Builds a tag-7 `CreatePool` instruction. Metas match
/// `process_create_pool`'s account order exactly: payer(w+s), pool(w),
/// authority(r), mint_a(r), mint_b(r), vault_a(w), vault_b(w),
/// lp_mint(w), dest(w), pool_token_program(r), system(r), config(w: the creation fee lands there),
/// source_a(w), source_b(w), token_a_program(r), token_b_program(r) —
/// 16 accounts. Indices 0-11 are the original shape; 12-15 are the
/// atomic-seeding accounts. No bumps in the data: the
/// program derives every PDA canonically.
#[allow(clippy::too_many_arguments)]
fn create_pool_ix(
    payer: &Pubkey,
    pool: &Pubkey,
    authority: &Pubkey,
    mint_a: &Pubkey,
    mint_b: &Pubkey,
    vault_a: &Pubkey,
    vault_b: &Pubkey,
    lp_mint: &Pubkey,
    dest: &Pubkey,
    token_program_id: &Pubkey,
    fee_bps: u16,
    seed_a: u64,
    seed_b: u64,
    fees: Fees,
    swap_curve: SwapCurve,
    config: &Pubkey,
    source_a: &Pubkey,
    source_b: &Pubkey,
    token_a_program_id: &Pubkey,
    token_b_program_id: &Pubkey,
) -> Instruction {
    let data = SwapInstruction::CreatePool(CreatePool {
        fees,
        swap_curve,
        fee_bps,
        seed_a,
        seed_b,
        max_create_fee_lamports: u64::MAX,
    })
    .pack();
    let accounts = vec![
        AccountMeta::new(*payer, true),
        AccountMeta::new(*pool, false),
        AccountMeta::new_readonly(*authority, false),
        AccountMeta::new_readonly(*mint_a, false),
        AccountMeta::new_readonly(*mint_b, false),
        AccountMeta::new(*vault_a, false),
        AccountMeta::new(*vault_b, false),
        AccountMeta::new(*lp_mint, false),
        AccountMeta::new(*dest, false),
        AccountMeta::new_readonly(*token_program_id, false),
        AccountMeta::new_readonly(system_program::id(), false),
        AccountMeta::new(*config, false),
        AccountMeta::new(*source_a, false),
        AccountMeta::new(*source_b, false),
        AccountMeta::new_readonly(*token_a_program_id, false),
        AccountMeta::new_readonly(*token_b_program_id, false),
    ];
    Instruction {
        program_id: SWAP_PROGRAM_ID,
        accounts,
        data,
    }
}

/// Real-tier fees, matching `constraints::production_tests::tier` (not
/// reachable from this module — duplicated here at test scope): trade_num
/// and owner_num over a fixed 10000 denominator, zero withdraw/host fee.
fn tier_fees(trade_num: u64, owner_num: u64) -> Fees {
    Fees {
        trade_fee_numerator: trade_num,
        trade_fee_denominator: 10000,
        owner_trade_fee_numerator: owner_num,
        owner_trade_fee_denominator: 10000,
        owner_withdraw_fee_numerator: 0,
        owner_withdraw_fee_denominator: 0,
        host_fee_numerator: 0,
        host_fee_denominator: 0,
    }
}

/// A minimal tag-7 fixture: two mints (their own token programs,
/// mirroring `SwapAccountInfo::new`'s 4 combos), EMPTY vaults owned by
/// the pool authority, payer-owned SOURCE accounts funded with the seed
/// amounts (the seed moves source → vault inside CreatePool),
/// a funded payer, and system-owned zero-lamport shells for
/// pool/lp_mint/dest sized exactly per the program's own space constants
/// (the pre-sizing contract) — never hardcoded numbers.
struct CreatePoolFixture {
    payer_key: Pubkey,
    payer_account: SolanaAccount,
    pool_key: Pubkey,
    pool_account: SolanaAccount,
    authority_key: Pubkey,
    mint_a_key: Pubkey,
    mint_a_account: SolanaAccount,
    mint_b_key: Pubkey,
    mint_b_account: SolanaAccount,
    vault_a_key: Pubkey,
    vault_a_account: SolanaAccount,
    vault_b_key: Pubkey,
    vault_b_account: SolanaAccount,
    lp_mint_key: Pubkey,
    lp_mint_account: SolanaAccount,
    dest_key: Pubkey,
    dest_account: SolanaAccount,
    pool_token_program_id: Pubkey,
    token_a_program_id: Pubkey,
    token_b_program_id: Pubkey,
    fee_bps: u16,
    // The creator's seed sources + the exact seed amounts the
    // instruction carries. `seed_a`/`seed_b` default to the funded
    // amounts; tests mutate them to probe the refusals.
    source_a_key: Pubkey,
    source_a_account: SolanaAccount,
    source_b_key: Pubkey,
    source_b_account: SolanaAccount,
    seed_a: u64,
    seed_b: u64,
    fees: Fees,
    swap_curve: SwapCurve,
    // Real, already-initialized config (mode 1).
    config_key: Pubkey,
    config_account: SolanaAccount,
    admin_key: Pubkey,
    treasury_key: Pubkey,
}

impl CreatePoolFixture {
    #[allow(clippy::too_many_arguments)]
    fn new(
        pool_token_program_id: &Pubkey,
        token_a_program_id: &Pubkey,
        token_b_program_id: &Pubkey,
        token_a_amount: u64,
        token_b_amount: u64,
        fee_bps: u16,
        fees: Fees,
        swap_curve: SwapCurve,
    ) -> Self {
        Self::new_with_transfer_fees(
            pool_token_program_id,
            token_a_program_id,
            token_b_program_id,
            token_a_amount,
            token_b_amount,
            fee_bps,
            fees,
            swap_curve,
            &TransferFee::default(),
            &TransferFee::default(),
            false,
        )
    }

    /// Same fixture with mint A above mint B: every PDA and account is consistent with the
    /// reversed order, so the sorted-mints rule is the only thing that can refuse it.
    #[allow(clippy::too_many_arguments)]
    fn new_unsorted(
        pool_token_program_id: &Pubkey,
        token_a_program_id: &Pubkey,
        token_b_program_id: &Pubkey,
        token_a_amount: u64,
        token_b_amount: u64,
        fee_bps: u16,
        fees: Fees,
        swap_curve: SwapCurve,
    ) -> Self {
        Self::new_with_transfer_fees(
            pool_token_program_id,
            token_a_program_id,
            token_b_program_id,
            token_a_amount,
            token_b_amount,
            fee_bps,
            fees,
            swap_curve,
            &TransferFee::default(),
            &TransferFee::default(),
            true,
        )
    }

    /// Same fixture, with Token-2022 transfer-fee configs on the traded
    /// mints. The SOURCE accounts are funded with exactly `seed`, so the
    /// vault receives `seed - fee(seed)` — the post-fee reserve a real
    /// creator sees.
    #[allow(clippy::too_many_arguments)]
    fn new_with_transfer_fees(
        pool_token_program_id: &Pubkey,
        token_a_program_id: &Pubkey,
        token_b_program_id: &Pubkey,
        token_a_amount: u64,
        token_b_amount: u64,
        fee_bps: u16,
        fees: Fees,
        swap_curve: SwapCurve,
        transfer_fee_a: &TransferFee,
        transfer_fee_b: &TransferFee,
        reverse_mints: bool,
    ) -> Self {
        let payer_key = Pubkey::new_unique();
        let mut payer_account = SolanaAccount::new(10_000_000_000, 0, &system_program::id());

        let admin_key = Pubkey::new_unique();
        let treasury_key = Pubkey::new_unique();
        let mut config_fixture = ConfigFixture::new();
        config_fixture
            .init_config(
                &payer_key,
                &mut payer_account,
                admin_key,
                treasury_key,
                MODE_PERMISSIONLESS,
            )
            .unwrap();
        let config_key = config_fixture.config_key;
        let config_account = config_fixture.config_account;

        let (mint_a_key, mut mint_a_account) =
            create_mint(token_a_program_id, &payer_key, None, None, transfer_fee_a);
        let (mint_b_key, mut mint_b_account) =
            create_mint(token_b_program_id, &payer_key, None, None, transfer_fee_b);
        // CreatePool requires mint_a < mint_b (bytewise). `new_unique` keys are not
        // ordered across counter bytes, so order the pair here (`reverse_mints` makes the
        // deliberately unsorted fixture). A mint account's data does not embed its key.
        let (mint_a_key, mint_b_key) = if (mint_a_key < mint_b_key) != reverse_mints {
            (mint_a_key, mint_b_key)
        } else {
            (mint_b_key, mint_a_key)
        };

        let (pool_key, _pool_bump) = Pubkey::find_program_address(
            &[
                b"cp_pool",
                mint_a_key.as_ref(),
                mint_b_key.as_ref(),
                &fee_bps.to_le_bytes(),
            ],
            &SWAP_PROGRAM_ID,
        );
        let (authority_key, _bump) =
            Pubkey::find_program_address(&[pool_key.as_ref()], &SWAP_PROGRAM_ID);
        let (lp_mint_key, _lp_bump) =
            Pubkey::find_program_address(&[b"cp_lp", pool_key.as_ref()], &SWAP_PROGRAM_ID);
        let (dest_key, _dest_bump) =
            Pubkey::find_program_address(&[b"cp_dest", pool_key.as_ref()], &SWAP_PROGRAM_ID);

        let pool_account = SolanaAccount::new(0, SwapVersion::LATEST_LEN, &system_program::id());
        let lp_mint_account = SolanaAccount::new(0, Mint::LEN, &system_program::id());
        let dest_account = SolanaAccount::new(0, Account::LEN, &system_program::id());

        // Vaults start EMPTY — the seed arrives inside CreatePool — and
        // sit at the authority's canonical ATA addresses (required).
        let (vault_a_key, vault_a_account) = mint_token_at(
            canonical_vault(&authority_key, token_a_program_id, &mint_a_key),
            token_a_program_id,
            &mint_a_key,
            &mut mint_a_account,
            &payer_key,
            &authority_key,
            0,
        );
        let (vault_b_key, vault_b_account) = mint_token_at(
            canonical_vault(&authority_key, token_b_program_id, &mint_b_key),
            token_b_program_id,
            &mint_b_key,
            &mut mint_b_account,
            &payer_key,
            &authority_key,
            0,
        );
        // The creator's sources hold the seed.
        let (source_a_key, source_a_account) = mint_token(
            token_a_program_id,
            &mint_a_key,
            &mut mint_a_account,
            &payer_key,
            &payer_key,
            token_a_amount,
        );
        let (source_b_key, source_b_account) = mint_token(
            token_b_program_id,
            &mint_b_key,
            &mut mint_b_account,
            &payer_key,
            &payer_key,
            token_b_amount,
        );

        CreatePoolFixture {
            payer_key,
            payer_account,
            pool_key,
            pool_account,
            authority_key,
            mint_a_key,
            mint_a_account,
            mint_b_key,
            mint_b_account,
            vault_a_key,
            vault_a_account,
            vault_b_key,
            vault_b_account,
            lp_mint_key,
            lp_mint_account,
            dest_key,
            dest_account,
            pool_token_program_id: *pool_token_program_id,
            token_a_program_id: *token_a_program_id,
            token_b_program_id: *token_b_program_id,
            fee_bps,
            source_a_key,
            source_a_account,
            source_b_key,
            source_b_account,
            seed_a: token_a_amount,
            seed_b: token_b_amount,
            fees,
            swap_curve,
            config_key,
            config_account,
            admin_key,
            treasury_key,
        }
    }

    /// The fixture's CreatePool instruction (16 metas), built from its
    /// current field values so tests can mutate a key/amount and re-run.
    fn ix(&self) -> Instruction {
        create_pool_ix(
            &self.payer_key,
            &self.pool_key,
            &self.authority_key,
            &self.mint_a_key,
            &self.mint_b_key,
            &self.vault_a_key,
            &self.vault_b_key,
            &self.lp_mint_key,
            &self.dest_key,
            &self.pool_token_program_id,
            self.fee_bps,
            self.seed_a,
            self.seed_b,
            self.fees.clone(),
            self.swap_curve.clone(),
            &self.config_key,
            &self.source_a_key,
            &self.source_b_key,
            &self.token_a_program_id,
            &self.token_b_program_id,
        )
    }

    /// Runs `ix` (default: `self.ix()`) through the host runtime mimic
    /// with this fixture's accounts in CreatePool's 16-slot order.
    /// Mutations are written back into the fixture's own account fields
    /// on success (same clone-and-copy-back semantics as every other
    /// test here), so callers can assert on `fixture.pool_account` etc.
    fn run_ix(
        &mut self,
        ix: Instruction,
        constraints: &Option<SwapConstraints>,
    ) -> ProgramResult {
        let mut authority_dummy = SolanaAccount::default();
        let mut token_program_dummy = SolanaAccount::default();
        let mut system_program_dummy = SolanaAccount::default();
        let mut token_a_program_dummy = SolanaAccount::default();
        let mut token_b_program_dummy = SolanaAccount::default();
        do_process_instruction_with_fee_constraints(
            ix,
            vec![
                &mut self.payer_account,
                &mut self.pool_account,
                &mut authority_dummy,
                &mut self.mint_a_account,
                &mut self.mint_b_account,
                &mut self.vault_a_account,
                &mut self.vault_b_account,
                &mut self.lp_mint_account,
                &mut self.dest_account,
                &mut token_program_dummy,
                &mut system_program_dummy,
                &mut self.config_account,
                &mut self.source_a_account,
                &mut self.source_b_account,
                &mut token_a_program_dummy,
                &mut token_b_program_dummy,
            ],
            constraints,
        )
    }

    /// Re-creates both source accounts owned by the CURRENT `payer_key`
    /// (same funded amounts) — for tests that swap the payer after
    /// construction (the seed must come from the creator's own accounts).
    fn rebind_sources_to_payer(&mut self) {
        let amount_a = Self::amount_of(&self.source_a_account);
        let amount_b = Self::amount_of(&self.source_b_account);
        let mint_authority = self.payer_key_at_construction();
        let (ka, aa) = mint_token(
            &self.token_a_program_id,
            &self.mint_a_key,
            &mut self.mint_a_account,
            &mint_authority,
            &self.payer_key,
            amount_a,
        );
        let (kb, ab) = mint_token(
            &self.token_b_program_id,
            &self.mint_b_key,
            &mut self.mint_b_account,
            &mint_authority,
            &self.payer_key,
            amount_b,
        );
        self.source_a_key = ka;
        self.source_a_account = aa;
        self.source_b_key = kb;
        self.source_b_account = ab;
    }

    /// A SECOND creator aiming at the SAME pool: a fresh, funded payer
    /// with its own funded source accounts for the same two mints,
    /// sharing this fixture's pool/LP/dest/vault/config accounts (cloned
    /// from their current state — call after the first create to model
    /// a duplicate, or before to model a race's loser).
    fn second_creator(&mut self) -> CreatePoolFixture {
        let payer_key = Pubkey::new_unique();
        let payer_account = SolanaAccount::new(10_000_000_000, 0, &system_program::id());
        let mint_authority = self.payer_key_at_construction();
        let (source_a_key, source_a_account) = mint_token(
            &self.token_a_program_id,
            &self.mint_a_key,
            &mut self.mint_a_account,
            &mint_authority,
            &payer_key,
            self.seed_a,
        );
        let (source_b_key, source_b_account) = mint_token(
            &self.token_b_program_id,
            &self.mint_b_key,
            &mut self.mint_b_account,
            &mint_authority,
            &payer_key,
            self.seed_b,
        );
        CreatePoolFixture {
            payer_key,
            payer_account,
            pool_key: self.pool_key,
            pool_account: self.pool_account.clone(),
            authority_key: self.authority_key,
            mint_a_key: self.mint_a_key,
            mint_a_account: self.mint_a_account.clone(),
            mint_b_key: self.mint_b_key,
            mint_b_account: self.mint_b_account.clone(),
            vault_a_key: self.vault_a_key,
            vault_a_account: self.vault_a_account.clone(),
            vault_b_key: self.vault_b_key,
            vault_b_account: self.vault_b_account.clone(),
            lp_mint_key: self.lp_mint_key,
            lp_mint_account: self.lp_mint_account.clone(),
            dest_key: self.dest_key,
            dest_account: self.dest_account.clone(),
            pool_token_program_id: self.pool_token_program_id,
            token_a_program_id: self.token_a_program_id,
            token_b_program_id: self.token_b_program_id,
            fee_bps: self.fee_bps,
            source_a_key,
            source_a_account,
            source_b_key,
            source_b_account,
            seed_a: self.seed_a,
            seed_b: self.seed_b,
            fees: self.fees.clone(),
            swap_curve: self.swap_curve.clone(),
            config_key: self.config_key,
            config_account: self.config_account.clone(),
            admin_key: self.admin_key,
            treasury_key: self.treasury_key,
        }
    }

    /// The mint authority both fixture mints were created with (read back
    /// from mint A, so a payer swap after construction can still mint).
    fn payer_key_at_construction(&self) -> Pubkey {
        StateWithExtensions::<Mint>::unpack(&self.mint_a_account.data)
            .unwrap()
            .base
            .mint_authority
            .unwrap()
    }

    fn amount_of(account: &SolanaAccount) -> u64 {
        StateWithExtensions::<Account>::unpack(&account.data)
            .map(|a| a.base.amount)
            .unwrap_or(0)
    }
}

/// Runs the fixture's CreatePool instruction through
/// `do_process_instruction_with_fee_constraints`, so callers choose the
/// constraint set explicitly (the behavior-lane split) instead of
/// picking up whatever `SWAP_CONSTRAINTS` the build happens to compile in.
fn run_create_pool(
    fixture: &mut CreatePoolFixture,
    constraints: &Option<SwapConstraints>,
) -> ProgramResult {
    let ix = fixture.ix();
    fixture.run_ix(ix, constraints)
}

/// The behavior-lane fixture used by the CreatePool behavior tests below:
/// arbitrary (non-tier) fees, ConstantProduct curve, fee_bps derived from
/// those fees per the tier formula.
fn behavior_fixture(
    pool_token_program_id: &Pubkey,
    token_a_program_id: &Pubkey,
    token_b_program_id: &Pubkey,
) -> CreatePoolFixture {
    let fees = Fees {
        trade_fee_numerator: 1,
        trade_fee_denominator: 2,
        owner_trade_fee_numerator: 1,
        owner_trade_fee_denominator: 10,
        owner_withdraw_fee_numerator: 1,
        owner_withdraw_fee_denominator: 5,
        host_fee_numerator: 20,
        host_fee_denominator: 100,
    };
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(ConstantProductCurve {}),
    };
    let fee_bps = (10000 / 2 + 10000 / 10) as u16; // 6000, per the tier formula
    CreatePoolFixture::new(
        pool_token_program_id,
        token_a_program_id,
        token_b_program_id,
        1_000_000,
        2_000_000,
        fee_bps,
        fees,
        swap_curve,
    )
}

#[test_case(spl_token::id(), spl_token::id(), spl_token::id(); "all-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token_2022::id(); "all-token-2022")]
#[test_case(spl_token::id(), spl_token_2022::id(), spl_token_2022::id(); "mixed-pool-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token::id(); "mixed-pool-token-2022")]
fn test_create_pool_success(
    pool_token_program_id: Pubkey,
    token_a_program_id: Pubkey,
    token_b_program_id: Pubkey,
) {
    let mut fx = behavior_fixture(
        &pool_token_program_id,
        &token_a_program_id,
        &token_b_program_id,
    );
    let payer_before = fx.payer_account.lamports;

    // The fixture installs the rent sysvar stub that Rent::get() reads before any CPI.
    run_create_pool(&mut fx, &None).unwrap();

    // ---- anti-decorative assertions (only reached once green) ----
    let swap_state = SwapVersion::unpack(&fx.pool_account.data).unwrap();
    assert!(swap_state.is_initialized());
    // `bump_seed()` is the AUTHORITY PDA's bump (`find_program_address([pool])`,
    // matched independently here), not the pool PDA's own bump.
    let (_, expected_authority_bump) =
        Pubkey::find_program_address(&[fx.pool_key.as_ref()], &SWAP_PROGRAM_ID);
    assert_eq!(swap_state.bump_seed(), expected_authority_bump);
    assert_eq!(*swap_state.token_a_account(), fx.vault_a_key);
    assert_eq!(*swap_state.token_b_account(), fx.vault_b_key);
    // State fields equal INDEPENDENTLY re-derived PDAs, not just whatever
    // key the fixture happened to hold (catches a mis-derivation).
    let (expected_lp, _) =
        Pubkey::find_program_address(&[b"cp_lp", fx.pool_key.as_ref()], &SWAP_PROGRAM_ID);
    assert_eq!(*swap_state.pool_mint(), expected_lp);
    assert_eq!(swap_state.pool_mint(), &fx.lp_mint_key);
    // No fee LP account exists — protocol fees are counters,
    // structurally zero at creation.
    assert_eq!(swap_state.protocol_fees_a(), 0);
    assert_eq!(swap_state.protocol_fees_b(), 0);

    // Destination holds the initial LP supply, owned by the PAYER.
    let dest = StateWithExtensions::<Account>::unpack(&fx.dest_account.data).unwrap();
    assert_eq!(dest.base.owner, fx.payer_key);
    assert!(dest.base.amount > 0);
    let lp_mint = StateWithExtensions::<Mint>::unpack(&fx.lp_mint_account.data).unwrap();
    assert_eq!(lp_mint.base.supply, dest.base.amount);

    // Account owners: program / token-program / token-program.
    assert_eq!(fx.pool_account.owner, SWAP_PROGRAM_ID);
    assert_eq!(fx.lp_mint_account.owner, pool_token_program_id);
    assert_eq!(fx.dest_account.owner, pool_token_program_id);

    // Lamport conservation: payer lost exactly the rent for the 3
    // accounts it funded (computed via Rent::default()).
    let rent = Rent::default();
    let expected_spend = rent.minimum_balance(SwapVersion::LATEST_LEN)
        + rent.minimum_balance(Mint::LEN)
        + rent.minimum_balance(Account::LEN);
    assert_eq!(payer_before - fx.payer_account.lamports, expected_spend);
    assert_eq!(fx.pool_account.lamports, rent.minimum_balance(SwapVersion::LATEST_LEN));
    assert_eq!(fx.lp_mint_account.lamports, rent.minimum_balance(Mint::LEN));
    assert_eq!(fx.dest_account.lamports, rent.minimum_balance(Account::LEN));
}

/// Ported to the tag-7 lane: the constructable subset of
/// the now-deleted `test_initialize`'s validation surface — the vault
/// (token_a/token_b)-shaped cases, which the CALLER still supplies to
/// CreatePool. The pool-mint/fee/dest substitution surface is NOT
/// ported: CreatePool creates those three accounts itself
/// (`process_create_pool` :486-561), so a caller can never hand it a
/// bad one — unconstructable through tag 7 by construction.
#[test_case(spl_token::id(), spl_token::id(), spl_token::id(); "all-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token_2022::id(); "all-token-2022")]
#[test_case(spl_token::id(), spl_token_2022::id(), spl_token_2022::id(); "mixed-pool-token")]
#[test_case(spl_token_2022::id(), spl_token_2022::id(), spl_token::id(); "mixed-pool-token-2022")]
fn test_create_pool_input_validation(
    pool_token_program_id: Pubkey,
    token_a_program_id: Pubkey,
    token_b_program_id: Pubkey,
) {
    // uninitialized vault A / B -> ExpectedAccount
    for side_a in [true, false] {
        let mut fx = behavior_fixture(&pool_token_program_id, &token_a_program_id, &token_b_program_id);
        let program_id = if side_a { token_a_program_id } else { token_b_program_id };
        let empty = SolanaAccount::new(0, 0, &program_id);
        if side_a {
            fx.vault_a_account = empty;
        } else {
            fx.vault_b_account = empty;
        }
        let err = run_create_pool(&mut fx, &None).unwrap_err();
        assert_eq!(err, SwapError::ExpectedAccount.into());
    }

    // vault A / B owner is not the pool authority -> InvalidOwner
    for side_a in [true, false] {
        let mut fx = behavior_fixture(&pool_token_program_id, &token_a_program_id, &token_b_program_id);
        if side_a {
            let (_key, account) = mint_token(
                &token_a_program_id,
                &fx.mint_a_key,
                &mut fx.mint_a_account,
                &fx.payer_key,
                &fx.payer_key,
                0,
            );
            fx.vault_a_account = account;
        } else {
            let (_key, account) = mint_token(
                &token_b_program_id,
                &fx.mint_b_key,
                &mut fx.mint_b_account,
                &fx.payer_key,
                &fx.payer_key,
                0,
            );
            fx.vault_b_account = account;
        }
        let err = run_create_pool(&mut fx, &None).unwrap_err();
        assert_eq!(err, SwapError::InvalidOwner.into());
    }

    // vault A / B owned by wrong token program -> IncorrectTokenProgramId
    for side_a in [true, false] {
        let mut fx = behavior_fixture(&pool_token_program_id, &token_a_program_id, &token_b_program_id);
        if side_a {
            let (_key, mut account) = mint_token(
                &token_a_program_id,
                &fx.mint_a_key,
                &mut fx.mint_a_account,
                &fx.payer_key,
                &fx.authority_key,
                1_000_000,
            );
            account.owner = SWAP_PROGRAM_ID;
            fx.vault_a_account = account;
        } else {
            let (_key, mut account) = mint_token(
                &token_b_program_id,
                &fx.mint_b_key,
                &mut fx.mint_b_account,
                &fx.payer_key,
                &fx.authority_key,
                2_000_000,
            );
            account.owner = SWAP_PROGRAM_ID;
            fx.vault_b_account = account;
        }
        let err = run_create_pool(&mut fx, &None).unwrap_err();
        assert_eq!(err, SwapError::IncorrectTokenProgramId.into());
    }

    // vault A / B is delegated -> InvalidDelegate
    for side_a in [true, false] {
        let mut fx = behavior_fixture(&pool_token_program_id, &token_a_program_id, &token_b_program_id);
        if side_a {
            do_process_instruction(
                approve(&token_a_program_id, &fx.vault_a_key, &fx.payer_key, &fx.authority_key, &[], 1)
                    .unwrap(),
                vec![&mut fx.vault_a_account, &mut SolanaAccount::default(), &mut SolanaAccount::default()],
            )
            .unwrap();
        } else {
            do_process_instruction(
                approve(&token_b_program_id, &fx.vault_b_key, &fx.payer_key, &fx.authority_key, &[], 1)
                    .unwrap(),
                vec![&mut fx.vault_b_account, &mut SolanaAccount::default(), &mut SolanaAccount::default()],
            )
            .unwrap();
        }
        let err = run_create_pool(&mut fx, &None).unwrap_err();
        assert_eq!(err, SwapError::InvalidDelegate.into());
    }

    // vault A / B has a close authority -> InvalidCloseAuthority
    for side_a in [true, false] {
        let mut fx = behavior_fixture(&pool_token_program_id, &token_a_program_id, &token_b_program_id);
        if side_a {
            do_process_instruction(
                set_authority(
                    &token_a_program_id,
                    &fx.vault_a_key,
                    Some(&fx.payer_key),
                    AuthorityType::CloseAccount,
                    &fx.authority_key,
                    &[],
                )
                .unwrap(),
                vec![&mut fx.vault_a_account, &mut SolanaAccount::default()],
            )
            .unwrap();
        } else {
            do_process_instruction(
                set_authority(
                    &token_b_program_id,
                    &fx.vault_b_key,
                    Some(&fx.payer_key),
                    AuthorityType::CloseAccount,
                    &fx.authority_key,
                    &[],
                )
                .unwrap(),
                vec![&mut fx.vault_b_account, &mut SolanaAccount::default()],
            )
            .unwrap();
        }
        let err = run_create_pool(&mut fx, &None).unwrap_err();
        assert_eq!(err, SwapError::InvalidCloseAuthority.into());
    }

    // vault B holds mint A (a vault of the WRONG mint under the canonical
    // (A, B) address) -> VaultMintMismatch (this used to reach
    // `init_pool_state` as RepeatedMint; the binding now refuses it
    // before any CPI, and a vault of any third mint the same way).
    {
        let mut fx = behavior_fixture(&pool_token_program_id, &token_a_program_id, &token_b_program_id);
        let (_key, repeat_account) = mint_token(
            &token_a_program_id,
            &fx.mint_a_key,
            &mut fx.mint_a_account,
            &fx.payer_key,
            &fx.authority_key,
            10,
        );
        fx.vault_b_account = repeat_account;
        let err = run_create_pool(&mut fx, &None).unwrap_err();
        assert_eq!(err, SwapError::VaultMintMismatch.into());
    }

    // mint A and mint B are the SAME mint -> RepeatedMint (checked on the
    // seed keys themselves, before any derivation).
    {
        let mut fx = behavior_fixture(&pool_token_program_id, &token_a_program_id, &token_b_program_id);
        fx.mint_b_key = fx.mint_a_key;
        fx.mint_b_account = fx.mint_a_account.clone();
        let err = run_create_pool(&mut fx, &None).unwrap_err();
        assert_eq!(err, SwapError::RepeatedMint.into());
    }

    // wrong pool-token-program id on the ix -> IncorrectProgramId (the
    // CPI dispatch refusal, ported from test_initialize's "wrong token
    // program id" block — there the substituted program sat on the
    // (deleted) Initialize ix; here it sits on CreatePool's own
    // `initialize_mint2`/`initialize_account3` CPIs).
    {
        let mut fx = behavior_fixture(&pool_token_program_id, &token_a_program_id, &token_b_program_id);
        fx.pool_token_program_id = Pubkey::new_unique();
        let err = run_create_pool(&mut fx, &None).unwrap_err();
        assert_eq!(err, ProgramError::IncorrectProgramId);
    }
}

#[cfg(not(feature = "production"))]
/// Ported to the tag-7 lane: invalid curve parameters,
/// default lane (no compiled-in constraints — `swap_curve.calculator
/// .validate()` is the curve's OWN self-check, independent of
/// `SwapConstraints::validate_curve`). fee_bps matches these fees'
/// floor-rule bind (term(1,2) + term(1,10) == 6000) so the NEW fee_bps
/// bind never masks the curve error this test targets.
#[test]
fn test_create_pool_invalid_flat_curve() {
    let fees = Fees {
        trade_fee_numerator: 1,
        trade_fee_denominator: 2,
        owner_trade_fee_numerator: 1,
        owner_trade_fee_denominator: 10,
        owner_withdraw_fee_numerator: 1,
        owner_withdraw_fee_denominator: 5,
        host_fee_numerator: 20,
        host_fee_denominator: 100,
    };
    let mut fx = CreatePoolFixture::new(
        &spl_token::id(),
        &spl_token::id(),
        &spl_token::id(),
        1_000_000,
        2_000_000,
        6000,
        fees,
        SwapCurve {
            curve_type: CurveType::ConstantPrice,
            calculator: Arc::new(ConstantPriceCurve { token_b_price: 0 }),
        },
    );
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::InvalidCurve.into());
}

#[cfg(not(feature = "production"))]
#[test]
fn test_create_pool_invalid_offset_curve() {
    let fees = Fees {
        trade_fee_numerator: 1,
        trade_fee_denominator: 2,
        owner_trade_fee_numerator: 1,
        owner_trade_fee_denominator: 10,
        owner_withdraw_fee_numerator: 1,
        owner_withdraw_fee_denominator: 5,
        host_fee_numerator: 20,
        host_fee_denominator: 100,
    };
    let mut fx = CreatePoolFixture::new(
        &spl_token::id(),
        &spl_token::id(),
        &spl_token::id(),
        1_000_000,
        2_000_000,
        6000,
        fees,
        SwapCurve {
            curve_type: CurveType::Offset,
            calculator: Arc::new(OffsetCurve { token_b_offset: 0 }),
        },
    );
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::InvalidCurve.into());
}

#[test]
fn test_create_pool_wrong_lp_pda() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    fx.lp_mint_key = Pubkey::new_unique(); // not the [b"cp_lp", pool] PDA
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    // The LP PDA check runs after Rent::get().
    assert_eq!(err, SwapError::InvalidProgramAddress.into());
}

#[test]
fn test_create_pool_already_in_use() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    // The first create must succeed for the second to reach AlreadyInUse.
    run_create_pool(&mut fx, &None).unwrap();
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::AlreadyInUse.into());
}

#[test]
fn test_create_pool_refuses_missized_shell() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    fx.pool_account =
        SolanaAccount::new(0, SwapVersion::LATEST_LEN - 1, &system_program::id());
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    // A pool shell one byte short is refused before any CPI.
    assert_eq!(err, ProgramError::AccountDataTooSmall);
}

#[test]
fn test_create_pool_refuses_preowned_shell() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    fx.pool_account = SolanaAccount::new(0, SwapVersion::LATEST_LEN, &SWAP_PROGRAM_ID);
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    // A pool account already owned by the program is refused.
    assert_eq!(err, ProgramError::AccountAlreadyInitialized);
}

#[test]
fn test_create_pool_insufficient_payer_funds() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    fx.payer_account.lamports = 0;
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    // A payer without lamports for rent is refused.
    assert_eq!(err, ProgramError::InsufficientFunds);
}

#[test]
fn test_create_pool_delegates_shared_validation() {
    let mut fx = CreatePoolFixture::new(
        &spl_token::id(),
        &spl_token::id(),
        &spl_token::id(),
        0, // empty vault A — proves init_pool_state's shared
        2_000_000, // validate_supply is actually exercised via delegation.
        6000,
        Fees {
            trade_fee_numerator: 1,
            trade_fee_denominator: 2,
            owner_trade_fee_numerator: 1,
            owner_trade_fee_denominator: 10,
            owner_withdraw_fee_numerator: 1,
            owner_withdraw_fee_denominator: 5,
            host_fee_numerator: 20,
            host_fee_denominator: 100,
        },
        SwapCurve {
            curve_type: CurveType::ConstantProduct,
            calculator: Arc::new(ConstantProductCurve {}),
        },
    );
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    // An empty supply is refused.
    assert_eq!(err, SwapError::EmptySupply.into());
}

#[test]
fn test_create_pool_tier_constraints_full_path() {
    // The pool-PDA-as-fee-owner trick is gone with the compiled-in field. Constraint
    // set = { valid_curve_types, fees } only. Tier fees now succeed
    // unconditionally (no fee-owner collision needed) — the fee-owner pin lives in
    // `production_create_pool_succeeds`.

    // (a) tier fees, matching the constraint's fee floor exactly -> success.
    {
        let mut fx = CreatePoolFixture::new(
            &spl_token::id(),
            &spl_token::id(),
            &spl_token::id(),
            1_000_000,
            2_000_000,
            30, // a real production tier (0.30%), see constraints.rs
            tier_fees(25, 5),
            SwapCurve {
                curve_type: CurveType::ConstantProduct,
                calculator: Arc::new(ConstantProductCurve {}),
            },
        );
        let constraints = Some(SwapConstraints {
            #[cfg(not(feature = "production"))]
            valid_curve_types: &[CurveType::ConstantProduct],
            fees: &tier_fees(25, 5),
            fee_tiers: &[],
        });
        run_create_pool(&mut fx, &constraints).unwrap();
    }

    // (b) off-tier fees (below the tier floor) -> InvalidFee.
    {
        let mut fx = CreatePoolFixture::new(
            &spl_token::id(),
            &spl_token::id(),
            &spl_token::id(),
            1_000_000,
            2_000_000,
            15, // fee_bps rebound for tier_fees(10, 5): term(10)+term(5)=15
            tier_fees(10, 5), // trade_num=10 < the tier floor of 25
            SwapCurve {
                curve_type: CurveType::ConstantProduct,
                calculator: Arc::new(ConstantProductCurve {}),
            },
        );
        let constraints = Some(SwapConstraints {
            #[cfg(not(feature = "production"))]
            valid_curve_types: &[CurveType::ConstantProduct],
            fees: &tier_fees(25, 5),
            fee_tiers: &[],
        });
        let err = run_create_pool(&mut fx, &constraints).unwrap_err();
        assert_eq!(err, SwapError::InvalidFee.into());
    }

    // (c) Offset curve, tier fees ok -> UnsupportedCurveType.
    #[cfg(not(feature = "production"))]
    {
        let mut fx = CreatePoolFixture::new(
            &spl_token::id(),
            &spl_token::id(),
            &spl_token::id(),
            1_000_000,
            2_000_000,
            30,
            tier_fees(25, 5),
            SwapCurve {
                curve_type: CurveType::Offset,
                calculator: Arc::new(OffsetCurve {
                    token_b_offset: 1_000_000,
                }),
            },
        );
        let constraints = Some(SwapConstraints {
            #[cfg(not(feature = "production"))]
            valid_curve_types: &[CurveType::ConstantProduct],
            fees: &tier_fees(25, 5),
            fee_tiers: &[],
        });
        let err = run_create_pool(&mut fx, &constraints).unwrap_err();
        assert_eq!(err, SwapError::UnsupportedCurveType.into());
    }
}

/// Tier fees through the COMPILED-IN production
/// constraint set succeed: there is no compiled-in fee-owner field, so no
/// fee-owner collision is needed (this fixture deliberately does NOT
/// construct one).
#[cfg(feature = "production")]
#[test]
fn production_create_pool_succeeds() {
    let mut fx = CreatePoolFixture::new(
        &spl_token::id(),
        &spl_token::id(),
        &spl_token::id(),
        1_000_000,
        2_000_000,
        30, // tier_fees(25, 5) binds to fee_bps == 30
        tier_fees(25, 5),
        SwapCurve {
            curve_type: CurveType::ConstantProduct,
            calculator: Arc::new(ConstantProductCurve {}),
        },
    );
    run_create_pool(&mut fx, &SWAP_CONSTRAINTS).unwrap();
    let swap_state = SwapVersion::unpack(&fx.pool_account.data).unwrap();
    assert!(swap_state.is_initialized());
    assert_eq!(*swap_state.fees(), tier_fees(25, 5));
}

// Green-from-the-start guards: both die at a program check that runs
// BEFORE Rent::get(), so no rent stub is needed for these to pass.
// These two differ in how their guards are proven:
//
// - test_create_pool_wrong_pool_pda: the program's pool-PDA compare IS
//   falsifiable in-harness: neutering that compare turns it red. Note its red routes THROUGH the stub's
//   funder-signer fidelity check: the mutant surfaces
//   MissingRequiredSignature, which differs from this test's asserted
//   InvalidProgramAddress, so the stub signer check is load-bearing for
//   that mutation's teeth.
//
// - test_create_pool_payer_not_signer: the program's payer-signer check
//   (processor.rs, process_create_pool) is NOT falsifiable in this harness.
//   Neutering it does NOT redden this test — the stub's own funder-signer
//   fidelity check returns the identical MissingRequiredSignature and masks
//   the program mutant. This is an observable-contract pin, not a decorative
//   claim: on real Solana the system create_account CPI enforces the same
//   refusal, so removing the program's redundant check is observationally
//   invisible even on-chain. No honest harness change can isolate it; do
//   not claim a mutant reddens this test.

#[test]
fn test_create_pool_wrong_pool_pda() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    fx.pool_key = Pubkey::new_unique(); // not the [b"cp_pool", ...] PDA
    // Keep the authority PDA consistent with the substituted pool key so
    // the ADJACENT authority-PDA check (processor.rs :463-465) can't
    // also fire and produce the same InvalidProgramAddress by
    // coincidence — this isolates the pool-PDA compare itself: removing just that check surfaces a
    // different error (MissingRequiredSignature, from the pool no
    // longer being seed-marked a signer for its own creation), which
    // this assertion would catch.
    fx.authority_key = Pubkey::find_program_address(&[fx.pool_key.as_ref()], &SWAP_PROGRAM_ID).0;
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::InvalidProgramAddress.into());
}

#[test]
fn test_create_pool_payer_not_signer() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    let mut ix = fx.ix();
    ix.accounts[0].is_signer = false;
    let err = fx.run_ix(ix, &None).unwrap_err();
    assert_eq!(err, ProgramError::MissingRequiredSignature);
}

// -------------------------------------------------------------------
// Instruction retirement and fee binding.
// -------------------------------------------------------------------

/// Tag 0 is a reserved unit variant returning the named
/// error `InstructionRetired`, tags 1-7 unchanged. Dispatch
/// is a leading-byte match that returns immediately for tag 0 (never
/// touching `accounts`), so an empty account slice suffices — this also
/// means no fully-wired fixture is needed.
#[test]
fn test_tag0_returns_instruction_retired() {
    let result = Processor::process_with_constraints(&SWAP_PROGRAM_ID, &[], &[0u8], &None);
    assert_eq!(result, Err(SwapError::InstructionRetired.into()));
}

/// `fee_bps` (the pool PDA seed) is bound to the `fees`
/// parameters: a CreatePool whose ix-carried `fee_bps` disagrees with
/// its own `fees` is refused (`FeeBpsMismatch`), even though the pool PDA is ALSO
/// derived from that same (wrong) `fee_bps`, so only the bind, never a
/// PDA-mismatch check, can catch this.
#[test]
fn test_create_pool_fee_bps_mismatch() {
    let mut fx = CreatePoolFixture::new(
        &spl_token::id(),
        &spl_token::id(),
        &spl_token::id(),
        1_000_000,
        2_000_000,
        31, // tier_fees(25, 5) binds to fee_bps == 30, not 31
        tier_fees(25, 5),
        SwapCurve {
            curve_type: CurveType::ConstantProduct,
            calculator: Arc::new(ConstantProductCurve {}),
        },
    );
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::FeeBpsMismatch.into());
}

// -------------------------------------------------------------------
// Fee-TIER pin (audit follow-up). The `fee_bps` bind
// above only fixes the SUM (trade + owner). Discovery and quoting in
// the app expect the tier's exact split (30 bps = 25 trade / 5 owner),
// so under permissionless creation a 30/0 pool could occupy the
// canonical pair/tier slot with no protocol cut and the app would refuse
// it forever. The curated build pins `(fee_bps -> exact Fees)` in
// `constraints::CURATED_FEE_TIERS`; anything else is `FeeTierMismatch`
// (48), refused before the seed moves. A build with NO constraints stays
// lenient (that leniency is a build property, pinned below).
// -------------------------------------------------------------------

const CURATED_FLOOR: Fees = Fees {
    trade_fee_numerator: 1,
    trade_fee_denominator: 10000,
    owner_trade_fee_numerator: 0,
    owner_trade_fee_denominator: 10000,
    owner_withdraw_fee_numerator: 0,
    owner_withdraw_fee_denominator: 0,
    host_fee_numerator: 0,
    host_fee_denominator: 0,
};

/// The production constraint set as the default build sees it: curve
/// list, fee floor, and the curated tier table.
fn curated_constraints() -> Option<SwapConstraints<'static>> {
    Some(SwapConstraints {
        #[cfg(not(feature = "production"))]
        valid_curve_types: &[CurveType::ConstantProduct],
        fees: &CURATED_FLOOR,
        fee_tiers: crate::constraints::CURATED_FEE_TIERS,
    })
}

fn tier_fixture(fee_bps: u16, fees: Fees) -> CreatePoolFixture {
    CreatePoolFixture::new(
        &spl_token::id(),
        &spl_token::id(),
        &spl_token::id(),
        1_000_000,
        2_000_000,
        fee_bps,
        fees,
        SwapCurve {
            curve_type: CurveType::ConstantProduct,
            calculator: Arc::new(ConstantProductCurve {}),
        },
    )
}

fn source_amount(account: &SolanaAccount) -> u64 {
    StateWithExtensions::<Account>::unpack(&account.data)
        .unwrap()
        .base
        .amount
}

/// 30 bps with a 30 trade / 0 owner split passes the SUM bind but is
/// not the curated 25/5 tier: refused, and the creator's seed never
/// left the source accounts.
#[test]
fn test_create_pool_fee_tier_split_is_pinned() {
    let mut fx = tier_fixture(30, tier_fees(30, 0));
    let before = (
        source_amount(&fx.source_a_account),
        source_amount(&fx.source_b_account),
    );
    let err = run_create_pool(&mut fx, &curated_constraints()).unwrap_err();
    assert_eq!(err, SwapError::FeeTierMismatch.into());
    assert_eq!(
        (
            source_amount(&fx.source_a_account),
            source_amount(&fx.source_b_account)
        ),
        before,
        "seed must not move on a refused tier"
    );
    assert!(!SwapVersion::is_initialized(&fx.pool_account.data));
}

/// A `fee_bps` that is not a curated tier at all (7 bps, consistent
/// 7/0 split) is refused the same way — no off-menu tiers under
/// permissionless creation.
#[test]
fn test_create_pool_fee_tier_unknown_bps_refused() {
    let mut fx = tier_fixture(7, tier_fees(7, 0));
    let err = run_create_pool(&mut fx, &curated_constraints()).unwrap_err();
    assert_eq!(err, SwapError::FeeTierMismatch.into());
}

/// Every curated tier, with its exact split, is accepted and stored.
#[test_case(5, 5, 0; "0.05pct")]
#[test_case(30, 25, 5; "0.30pct")]
#[test_case(100, 100, 0; "1.00pct")]
fn test_create_pool_fee_tier_curated_accepted(fee_bps: u16, trade: u64, owner: u64) {
    let mut fx = tier_fixture(fee_bps, tier_fees(trade, owner));
    run_create_pool(&mut fx, &curated_constraints()).unwrap();
    let swap_state = SwapVersion::unpack(&fx.pool_account.data).unwrap();
    assert_eq!(*swap_state.fees(), tier_fees(trade, owner));
}

/// Leniency is a BUILD property: with no constraints compiled in, a
/// 30/0 split at 30 bps still creates (the sum bind alone holds). This
/// pins that the pin lives in the constraint set, not the code path.
#[test]
fn test_create_pool_fee_tier_unconstrained_build_is_lenient() {
    let mut fx = tier_fixture(30, tier_fees(30, 0));
    run_create_pool(&mut fx, &None).unwrap();
}

// -------------------------------------------------------------------
// Accrual/exclusion integration tests using
// SEEDED counters (`seed_protocol_fees`), tested orthogonally to
// accrual correctness (which `check_valid_swap_curve` and the
// `test_withdraw`/`test_withdraw_one_exact_out` rewrites already pin
// via swap-produced counters).
// -------------------------------------------------------------------

/// Returns the fixture AND the mint-authority key `SwapAccountInfo::new`
/// used internally — callers need it to fund additional user accounts
/// via `mint_token`/`setup_token_accounts` (the mint authority isn't a
/// stored field on `SwapAccountInfo`).
fn rb_fixture(token_a_amount: u64, token_b_amount: u64) -> (SwapAccountInfo, Pubkey) {
    let user_key = Pubkey::new_unique();
    let fees = Fees {
        trade_fee_numerator: 1,
        trade_fee_denominator: 10,
        owner_trade_fee_numerator: 1,
        owner_trade_fee_denominator: 10,
        owner_withdraw_fee_numerator: 0,
        owner_withdraw_fee_denominator: 0,
        host_fee_numerator: 0,
        host_fee_denominator: 0,
    };
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(ConstantProductCurve {}),
    };
    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees,
        SwapTransferFees::default(),
        swap_curve,
        token_a_amount,
        token_b_amount,
        &spl_token::id(),
        &spl_token::id(),
        &spl_token::id(),
    );
    accounts.initialize_swap().unwrap();
    (accounts, user_key)
}

/// A pool whose side A vault holds ONLY protocol fees (counter ==
/// vault) must still allow withdrawal: side A pays 0, side B pays its
/// full pro-rata (the zero-guard reads vault minus counter, never the raw vault).
#[test]
fn test_withdraw_drained_side_succeeds() {
    let (mut accounts, _user_key) = rb_fixture(1_000_000, 2_000_000);
    // Seed side A's counter to exactly the vault's current balance —
    // LP-owned reserve on side A is now 0.
    seed_protocol_fees(&mut accounts, 0, 0); // no-op seed call kept for symmetry/documentation
    {
        let mut data = accounts.swap_account.data.clone();
        let mut v2 = SwapV2::unpack_from_slice(&data[1..]).unwrap();
        v2.protocol_fees_a = 1_000_000; // == vault A's entire balance
        v2.pack_into_slice(&mut data[1..]);
        accounts.swap_account.data = data;
    }

    let withdrawer_key = Pubkey::new_unique();
    let pool_mint =
        StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data).unwrap();
    let pool_supply = pool_mint.base.supply;
    let (token_a_key, mut token_a_account, token_b_key, mut token_b_account, pool_key, mut pool_account) =
        accounts.setup_token_accounts(
            &Pubkey::new_unique(),
            &withdrawer_key,
            0,
            0,
            pool_supply,
        );

    accounts
        .withdraw_all_token_types(
            &withdrawer_key,
            &pool_key,
            &mut pool_account,
            &token_a_key,
            &mut token_a_account,
            &token_b_key,
            &mut token_b_account,
            pool_supply,
            0,
            0,
        )
        .unwrap();

    let token_a = StateWithExtensions::<Account>::unpack(&token_a_account.data).unwrap();
    assert_eq!(token_a.base.amount, 0);
    let token_b = StateWithExtensions::<Account>::unpack(&token_b_account.data).unwrap();
    assert!(token_b.base.amount > 0);

    // Vault A still holds exactly the counter after the full-supply burn.
    let vault_a =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap();
    assert_eq!(vault_a.base.amount, 1_000_000);
}

/// Freezes a token account by state surgery: the token program refuses every transfer into or out of it, a transfer of 0 included.
fn freeze_token_account(account: &mut SolanaAccount) {
    let mut t = Account::unpack_from_slice(&account.data[..Account::LEN]).unwrap();
    t.state = AccountState::Frozen;
    t.pack_into_slice(&mut account.data[..Account::LEN]);
}

/// A withdrawal pays no transfer on a side whose LP-owned reserve is 0: the destination of that side may be one that refuses any
/// transfer (a frozen account), and the other side is still paid. A zero-amount transfer on the drained side would fail here
/// (`token_a_amount > 0` guard of `process_withdraw_all_token_types`).
fn drained_side_withdraw_to_frozen_destination(drained_is_a: bool) {
    let (mut accounts, _user_key) = rb_fixture(1_000_000, 2_000_000);
    {
        let mut data = accounts.swap_account.data.clone();
        let mut v2 = SwapV2::unpack_from_slice(&data[1..]).unwrap();
        if drained_is_a {
            v2.protocol_fees_a = 1_000_000; // == vault A's entire balance
        } else {
            v2.protocol_fees_b = 2_000_000; // == vault B's entire balance
        }
        v2.pack_into_slice(&mut data[1..]);
        accounts.swap_account.data = data;
    }
    let withdrawer_key = Pubkey::new_unique();
    let pool_supply = lp_supply(&accounts);
    let (token_a_key, mut token_a_account, token_b_key, mut token_b_account, pool_key, mut pool_account) =
        accounts.setup_token_accounts(&Pubkey::new_unique(), &withdrawer_key, 0, 0, pool_supply);
    if drained_is_a {
        freeze_token_account(&mut token_a_account);
    } else {
        freeze_token_account(&mut token_b_account);
    }
    accounts
        .withdraw_all_token_types(
            &withdrawer_key,
            &pool_key,
            &mut pool_account,
            &token_a_key,
            &mut token_a_account,
            &token_b_key,
            &mut token_b_account,
            pool_supply,
            0,
            0,
        )
        .unwrap();
    let (paid_drained, paid_other) = if drained_is_a {
        (token_amount(&token_a_account), token_amount(&token_b_account))
    } else {
        (token_amount(&token_b_account), token_amount(&token_a_account))
    };
    assert_eq!(paid_drained, 0);
    assert!(paid_other > 0);
}

#[test]
fn test_withdraw_drained_side_a_needs_no_transfer_to_a_frozen_destination() {
    drained_side_withdraw_to_frozen_destination(true);
}

#[test]
fn test_withdraw_drained_side_b_needs_no_transfer_to_a_frozen_destination() {
    drained_side_withdraw_to_frozen_destination(false);
}

/// B-side orientation: mirrors
/// `test_withdraw_drained_side_succeeds` with the drained side flipped
/// to B, pinning the B-side zero-guard independently of the A-side one (a mutant on one
/// guard alone must not hide behind the other).
#[test]
fn test_withdraw_drained_side_b_succeeds() {
    let (mut accounts, _user_key) = rb_fixture(1_000_000, 2_000_000);
    {
        let mut data = accounts.swap_account.data.clone();
        let mut v2 = SwapV2::unpack_from_slice(&data[1..]).unwrap();
        v2.protocol_fees_b = 2_000_000; // == vault B's entire balance
        v2.pack_into_slice(&mut data[1..]);
        accounts.swap_account.data = data;
    }

    let withdrawer_key = Pubkey::new_unique();
    let pool_mint =
        StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data).unwrap();
    let pool_supply = pool_mint.base.supply;
    let (token_a_key, mut token_a_account, token_b_key, mut token_b_account, pool_key, mut pool_account) =
        accounts.setup_token_accounts(
            &Pubkey::new_unique(),
            &withdrawer_key,
            0,
            0,
            pool_supply,
        );

    accounts
        .withdraw_all_token_types(
            &withdrawer_key,
            &pool_key,
            &mut pool_account,
            &token_a_key,
            &mut token_a_account,
            &token_b_key,
            &mut token_b_account,
            pool_supply,
            0,
            0,
        )
        .unwrap();

    let token_b = StateWithExtensions::<Account>::unpack(&token_b_account.data).unwrap();
    assert_eq!(token_b.base.amount, 0);
    let token_a = StateWithExtensions::<Account>::unpack(&token_a_account.data).unwrap();
    assert!(token_a.base.amount > 0);

    let vault_b =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap();
    assert_eq!(vault_b.base.amount, 2_000_000);
}

/// withdraw_all pro-rata and clamps, PARTIAL withdrawal with
/// SEEDED counters: a 100% burn (as in the conservation test) makes the pro-rata ratio
/// exactly 1, so a reverted pro-rata is masked by the clamps recovering
/// the right answer anyway — this test uses a partial (50%) burn,
/// where pro-rata and raw vault diverge and the clamp does NOT bind,
/// isolating the pro-rata on its own.
#[test]
fn test_withdraw_all_partial_excludes_counters() {
    let (mut plain, plain_user) = rb_fixture(1_000_000, 2_000_000);
    let (mut seeded, seeded_user) = rb_fixture(1_000_000, 2_000_000);
    seed_protocol_fees(&mut seeded, 100_000, 200_000);

    let withdraw = |accounts: &mut SwapAccountInfo, user_key: &Pubkey| -> (u64, u64) {
        let withdrawer_key = Pubkey::new_unique();
        let pool_mint =
            StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data).unwrap();
        let half_supply = pool_mint.base.supply / 2;
        let (token_a_key, mut token_a_account, token_b_key, mut token_b_account, pool_key, mut pool_account) =
            accounts.setup_token_accounts(user_key, &withdrawer_key, 0, 0, half_supply);
        accounts
            .withdraw_all_token_types(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                half_supply,
                0,
                0,
            )
            .unwrap();
        let a = StateWithExtensions::<Account>::unpack(&token_a_account.data).unwrap().base.amount;
        let b = StateWithExtensions::<Account>::unpack(&token_b_account.data).unwrap().base.amount;
        (a, b)
    };

    let (plain_a, plain_b) = withdraw(&mut plain, &plain_user);
    let (seeded_a, seeded_b) = withdraw(&mut seeded, &seeded_user);
    assert_eq!(
        (seeded_a, seeded_b),
        (plain_a, plain_b),
        "a partial withdrawal on the seeded (larger-raw-vault) pool must match its no-counter twin exactly"
    );
}

#[cfg(not(feature = "production"))]
/// withdraw_all clamp B, seeded: the clamp never binds under ConstantProduct (so
/// `test_withdraw_all_partial_excludes_counters` above cannot pin it —
/// confirmed empirically: a mutant of either clamp left that test, the
/// drained-side tests and the conservation test all green). The Offset curve's clamp DOES bind (same
/// mechanism as `test_withdraw_all_offset_curve`: the curve computes a
/// side-B withdrawal larger than the vault actually holds). Seeding a
/// counter on B on top of that makes the CORRECT clamp target
/// (`lp_b = vault_b - counter_b`, numerically the pre-seed vault_b)
/// diverge from the raw (post-seed, larger) vault — the only reachable
/// red for a mutant of this clamp in this suite.
#[test]
fn test_withdraw_all_offset_curve_clamp_excludes_counter() {
    let user_key = Pubkey::new_unique();
    let fees = Fees {
        trade_fee_numerator: 1,
        trade_fee_denominator: 10,
        owner_trade_fee_numerator: 1,
        owner_trade_fee_denominator: 30,
        owner_withdraw_fee_numerator: 0,
        owner_withdraw_fee_denominator: 30,
        host_fee_numerator: 10,
        host_fee_denominator: 100,
    };
    let token_a_amount = 1_000_000_000;
    let token_b_amount = 100u64;
    let swap_curve = SwapCurve {
        curve_type: CurveType::Offset,
        calculator: Arc::new(OffsetCurve {
            token_b_offset: 2_000_000,
        }),
    };
    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees,
        SwapTransferFees::default(),
        swap_curve,
        token_a_amount,
        token_b_amount,
        &spl_token::id(),
        &spl_token::id(),
        &spl_token::id(),
    );
    accounts.initialize_swap().unwrap();

    let fee_b = 30u64;
    seed_protocol_fees(&mut accounts, 0, fee_b); // vault_b -> 130, lp_b stays 100
    let vault_b_after_seed =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap().base.amount;
    assert_eq!(vault_b_after_seed, token_b_amount + fee_b);

    let pool_mint =
        StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data).unwrap();
    let total_pool = pool_mint.base.supply;
    let (token_a_key, mut token_a_account, token_b_key, mut token_b_account, _pool_key, _pool_account) =
        accounts.setup_token_accounts(&user_key, &Pubkey::new_unique(), 0, 0, 0);
    let pool_key = accounts.pool_token_key;
    let mut pool_account = accounts.pool_token_account.clone();

    accounts
        .withdraw_all_token_types(
            &user_key,
            &pool_key,
            &mut pool_account,
            &token_a_key,
            &mut token_a_account,
            &token_b_key,
            &mut token_b_account,
            // all but the permanent LP floor
            (total_pool - MINIMUM_LP_SUPPLY).try_into().unwrap(),
            0,
            0,
        )
        .unwrap();

    // The clamp must target lp_b (100), never the raw post-seed vault (130).
    let token_b = StateWithExtensions::<Account>::unpack(&token_b_account.data).unwrap();
    assert_eq!(token_b.base.amount, token_b_amount);
    let vault_b_after =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap();
    assert_eq!(vault_b_after.base.amount, fee_b);
}

#[cfg(not(feature = "production"))]
/// withdraw_all clamp A, seeded: mirrors the clamp B test above using
/// `test_withdraw_all_constant_price_curve`'s unbalanced-pool mechanism
/// (curve computes a side-A withdrawal larger than the vault holds,
/// binding the clamp) — with a counter seeded on A, on top of the
/// existing balance.
#[test]
fn test_withdraw_all_constant_price_curve_clamp_excludes_counter() {
    let fees = Fees {
        trade_fee_numerator: 1,
        trade_fee_denominator: 10,
        owner_trade_fee_numerator: 1,
        owner_trade_fee_denominator: 30,
        owner_withdraw_fee_numerator: 0,
        owner_withdraw_fee_denominator: 30,
        host_fee_numerator: 10,
        host_fee_denominator: 100,
    };
    // Unbalanced, as in test_withdraw_all_constant_price_curve: the
    // curve will try to withdraw 1_500_000_000 of A against a vault
    // that (pre-seed) holds only 1_000_000_000 — the clamp binds.
    let swap_token_a_amount = 1_000_000_000u64;
    let swap_token_b_amount = 1_000u64;
    let token_b_price = 2_000_000;
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantPrice,
        calculator: Arc::new(ConstantPriceCurve { token_b_price }),
    };
    let user_key = Pubkey::new_unique();
    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees,
        SwapTransferFees::default(),
        swap_curve,
        swap_token_a_amount,
        swap_token_b_amount,
        &spl_token::id(),
        &spl_token::id(),
        &spl_token::id(),
    );
    accounts.initialize_swap().unwrap();

    let fee_a = 12_345u64;
    seed_protocol_fees(&mut accounts, fee_a, 0); // vault_a -> +fee_a, lp_a unchanged
    let vault_a_after_seed =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap().base.amount;
    assert_eq!(vault_a_after_seed, swap_token_a_amount + fee_a);

    let pool_mint =
        StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data).unwrap();
    let total_pool = pool_mint.base.supply;
    let (token_a_key, mut token_a_account, token_b_key, mut token_b_account, _pool_key, _pool_account) =
        accounts.setup_token_accounts(&user_key, &Pubkey::new_unique(), 0, 0, 0);
    let pool_key = accounts.pool_token_key;
    let mut pool_account = accounts.pool_token_account.clone();

    accounts
        .withdraw_all_token_types(
            &user_key,
            &pool_key,
            &mut pool_account,
            &token_a_key,
            &mut token_a_account,
            &token_b_key,
            &mut token_b_account,
            // all but the permanent LP floor
            (total_pool - MINIMUM_LP_SUPPLY).try_into().unwrap(),
            0,
            0,
        )
        .unwrap();

    // The clamp must target lp_a (the pre-seed amount), never the raw
    // post-seed vault.
    let token_a = StateWithExtensions::<Account>::unpack(&token_a_account.data).unwrap();
    assert_eq!(token_a.base.amount, swap_token_a_amount);
    let vault_a_after =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap();
    assert_eq!(vault_a_after.base.amount, fee_a);
}

/// Conservation: pool + swaps both directions (accrual-produced
/// counters, NOT seeded) + burn all but MINIMUM_LP_SUPPLY. LPs receive
/// their pro-rata share of `vault - counter` per side; vaults keep the
/// counters plus the floor's share. This is the end-to-end pin of the
/// whole slice: extraction of accrued counters is unconstructable
/// through any instruction this slice ships.
#[test]
fn test_floor_burn_leaves_counters_plus_floor_share() {
    let (mut accounts, user_key) = rb_fixture(10_000_000, 20_000_000);
    let swapper_key = Pubkey::new_unique();
    let swap_token_a_key = accounts.token_a_key;
    let swap_token_b_key = accounts.token_b_key;

    // A->B swap: accrues protocol_fees_a.
    let (user_a_key, mut user_a_account) = mint_token(
        &spl_token::id(),
        &accounts.token_a_mint_key,
        &mut accounts.token_a_mint_account,
        &user_key,
        &swapper_key,
        100_000,
    );
    let (user_b_key, mut user_b_account) = mint_token(
        &spl_token::id(),
        &accounts.token_b_mint_key,
        &mut accounts.token_b_mint_account,
        &user_key,
        &swapper_key,
        0,
    );
    accounts
        .swap(
            &swapper_key,
            &user_a_key,
            &mut user_a_account,
            &swap_token_a_key,
            &swap_token_b_key,
            &user_b_key,
            &mut user_b_account,
            100_000,
            0,
        )
        .unwrap();

    // B->A swap: accrues protocol_fees_b.
    let (user_b2_key, mut user_b2_account) = mint_token(
        &spl_token::id(),
        &accounts.token_b_mint_key,
        &mut accounts.token_b_mint_account,
        &user_key,
        &swapper_key,
        200_000,
    );
    let (user_a2_key, mut user_a2_account) = mint_token(
        &spl_token::id(),
        &accounts.token_a_mint_key,
        &mut accounts.token_a_mint_account,
        &user_key,
        &swapper_key,
        0,
    );
    accounts
        .swap(
            &swapper_key,
            &user_b2_key,
            &mut user_b2_account,
            &swap_token_b_key,
            &swap_token_a_key,
            &user_a2_key,
            &mut user_a2_account,
            200_000,
            0,
        )
        .unwrap();

    let swap_state = SwapVersion::unpack(&accounts.swap_account.data).unwrap();
    let protocol_fees_a = swap_state.protocol_fees_a();
    let protocol_fees_b = swap_state.protocol_fees_b();
    assert!(protocol_fees_a > 0);
    assert!(protocol_fees_b > 0);

    let vault_a_before =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data)
            .unwrap()
            .base
            .amount;
    let vault_b_before =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data)
            .unwrap()
            .base
            .amount;

    let pool_mint =
        StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data).unwrap();
    let pool_supply = pool_mint.base.supply;
    // `setup_token_accounts` MINTS its `pool_amount` param (new supply),
    // it does not transfer existing LP — so burning 100% of supply means
    // withdrawing from the ORIGINAL creator-held destination
    // (`accounts.pool_token_key`, funded by CreatePool's initial mint),
    // not a freshly minted account. `withdrawer_key` = `user_key` = the
    // creator/payer (`SwapAccountInfo::new`'s `payer_key = *user_key`).
    let (token_a_key, mut token_a_account, token_b_key, mut token_b_account, _pool_key, _pool_account) =
        accounts.setup_token_accounts(&user_key, &Pubkey::new_unique(), 0, 0, 0);
    let pool_key = accounts.pool_token_key;
    let mut pool_account = accounts.pool_token_account.clone();

    // Burn every minted LP; the locked units are not minted, so their share stays.
    accounts
        .withdraw_all_token_types(
            &user_key,
            &pool_key,
            &mut pool_account,
            &token_a_key,
            &mut token_a_account,
            &token_b_key,
            &mut token_b_account,
            pool_supply,
            0,
            0,
        )
        .unwrap();

    // The LPs receive their pro-rata share of `vault - counter` (floor);
    // the floor's share stays with the vault on top of the counters.
    let lp_a = u128::from(vault_a_before - protocol_fees_a);
    let lp_b = u128::from(vault_b_before - protocol_fees_b);
    let supply = u128::from(pool_supply) + u128::from(MINIMUM_LP_SUPPLY);
    let expected_a = lp_a * u128::from(pool_supply) / supply;
    let expected_b = lp_b * u128::from(pool_supply) / supply;
    let lp_received_a =
        StateWithExtensions::<Account>::unpack(&token_a_account.data).unwrap().base.amount;
    let lp_received_b =
        StateWithExtensions::<Account>::unpack(&token_b_account.data).unwrap().base.amount;
    assert_eq!(u128::from(lp_received_a), expected_a);
    assert_eq!(u128::from(lp_received_b), expected_b);

    let vault_a_after =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap();
    let vault_b_after =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap();
    assert_eq!(
        u128::from(vault_a_after.base.amount),
        u128::from(protocol_fees_a) + lp_a - expected_a
    );
    assert_eq!(
        u128::from(vault_b_after.base.amount),
        u128::from(protocol_fees_b) + lp_b - expected_b
    );
}

/// Documented honestly, not silently claimed: this test is
/// "green on arrival," with its
/// real teeth coming from the `checked_add` ->
/// `saturating_add` mutant, run separately. Why it CANNOT be red
/// via any real swap: `lp_owned`'s invariant is `protocol_fees <=
/// vault_amount`, and `vault_amount` itself can never exceed `u64::MAX`
/// because spl-token's own `TransferChecked` refuses an incoming
/// transfer that would overflow the destination vault — BEFORE this
/// program's accrual step ever runs. Since `owner_fee` is always a
/// strict fraction of the amount actually transferred in, and that
/// transfer must itself fit within the vault's headroom to
/// `u64::MAX`, `owner_fee` can never exceed the counter's own headroom
/// to `u64::MAX` either — `checked_add` cannot observe an overflow on
/// any state a real swap can produce. This test pins the closest real
/// boundary (a very large, but not un-transferable, counter) and
/// asserts it accrues cleanly; reaching the actual overflow branch
/// needs that mutant, not a bigger number here.
#[test]
fn test_accrual_near_max_succeeds_without_wrapping() {
    let (mut accounts, user_key) = rb_fixture(1_000, 2_000_000_000);
    let protocol_fees_a = u64::MAX / 2;
    {
        let mut token_a =
            Account::unpack_from_slice(&accounts.token_a_account.data[..Account::LEN])
                .unwrap();
        token_a.amount = protocol_fees_a + 2_000_000_000; // healthy lp_owned reserve
        token_a.pack_into_slice(&mut accounts.token_a_account.data[..Account::LEN]);
        let mut data = accounts.swap_account.data.clone();
        let mut v2 = SwapV2::unpack_from_slice(&data[1..]).unwrap();
        v2.protocol_fees_a = protocol_fees_a;
        v2.pack_into_slice(&mut data[1..]);
        accounts.swap_account.data = data;
    }

    let swapper_key = Pubkey::new_unique();
    let (user_a_key, mut user_a_account) = mint_token(
        &spl_token::id(),
        &accounts.token_a_mint_key,
        &mut accounts.token_a_mint_account,
        &user_key,
        &swapper_key,
        1_000_000,
    );
    let (user_b_key, mut user_b_account) = mint_token(
        &spl_token::id(),
        &accounts.token_b_mint_key,
        &mut accounts.token_b_mint_account,
        &user_key,
        &swapper_key,
        0,
    );
    let swap_token_a_key = accounts.token_a_key;
    let swap_token_b_key = accounts.token_b_key;
    accounts
        .swap(
            &swapper_key,
            &user_a_key,
            &mut user_a_account,
            &swap_token_a_key,
            &swap_token_b_key,
            &user_b_key,
            &mut user_b_account,
            1_000_000,
            0,
        )
        .unwrap();
    let swap_state = SwapVersion::unpack(&accounts.swap_account.data).unwrap();
    assert!(swap_state.protocol_fees_a() > protocol_fees_a);
}

/// `lp_owned` must fail closed (named error), never wrap,
/// if a hand-packed state ever violates `protocol_fees <= vault_amount`.
#[test]
fn test_lp_owned_underflow_fails_closed() {
    let (mut accounts, user_key) = rb_fixture(1_000_000, 2_000_000);
    {
        let mut data = accounts.swap_account.data.clone();
        let mut v2 = SwapV2::unpack_from_slice(&data[1..]).unwrap();
        v2.protocol_fees_a = 1_000_000 + 1; // one more than the vault holds
        v2.pack_into_slice(&mut data[1..]);
        accounts.swap_account.data = data;
    }
    let swapper_key = Pubkey::new_unique();
    let (user_a_key, mut user_a_account) = mint_token(
        &spl_token::id(),
        &accounts.token_a_mint_key,
        &mut accounts.token_a_mint_account,
        &user_key,
        &swapper_key,
        1_000,
    );
    let (user_b_key, mut user_b_account) = mint_token(
        &spl_token::id(),
        &accounts.token_b_mint_key,
        &mut accounts.token_b_mint_account,
        &user_key,
        &swapper_key,
        0,
    );
    let swap_token_a_key = accounts.token_a_key;
    let swap_token_b_key = accounts.token_b_key;
    let err = accounts
        .swap(
            &swapper_key,
            &user_a_key,
            &mut user_a_account,
            &swap_token_a_key,
            &swap_token_b_key,
            &user_b_key,
            &mut user_b_account,
            1_000,
            0,
        )
        .unwrap_err();
    assert_eq!(err, SwapError::CalculationFailure.into());
}

/// deposit_all: `seed_protocol_fees` mints its `fee_a`/`fee_b`
/// ON TOP of the existing vault balance while rewriting the counter to
/// match — so the LP-OWNED reserve (`vault - counter`) is numerically
/// UNCHANGED, even though the RAW vault is now larger. A deposit
/// against the seeded pool must therefore pull EXACTLY what the same
/// deposit pulls against an identical twin pool with no counters at
/// all — proving the deposit reads `vault - counter`, never the raw
/// (now-larger) vault. Reverting the exclusion would make
/// the seeded pool's raw-vault-based pull DIVERGE from the twin's,
/// reddening this test.
#[test]
fn test_deposit_all_excludes_counters() {
    let (mut plain, plain_user) = rb_fixture(1_000_000, 2_000_000);
    let (mut seeded, seeded_user) = rb_fixture(1_000_000, 2_000_000);
    seed_protocol_fees(&mut seeded, 100_000, 200_000);
    // Confirm the seed did what it claims: raw vault grew, LP-owned
    // reserve (vault - counter) did not.
    let seeded_vault_a =
        StateWithExtensions::<Account>::unpack(&seeded.token_a_account.data).unwrap().base.amount;
    assert_eq!(seeded_vault_a, 1_100_000);

    let deposit_pool_amount = 90_000u64;
    let pull = |accounts: &mut SwapAccountInfo, user_key: &Pubkey| -> u64 {
        let depositor_key = Pubkey::new_unique();
        let (token_a_key, mut token_a_account, token_b_key, mut token_b_account, pool_key, mut pool_account) =
            accounts.setup_token_accounts(user_key, &depositor_key, 10_000_000, 10_000_000, 0);
        accounts
            .deposit_all_token_types(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &token_b_key,
                &mut token_b_account,
                &pool_key,
                &mut pool_account,
                deposit_pool_amount,
                u64::MAX,
                u64::MAX,
            )
            .unwrap();
        let token_a = StateWithExtensions::<Account>::unpack(&token_a_account.data).unwrap();
        10_000_000 - token_a.base.amount
    };

    let plain_pull = pull(&mut plain, &plain_user);
    let seeded_pull = pull(&mut seeded, &seeded_user);
    assert_eq!(
        seeded_pull, plain_pull,
        "seeded pull must equal the no-counter twin's pull (raw vault is larger but must not be read)"
    );
}

/// withdraw_single: same reasoning as the deposit_all test above — seed the
/// side actually being withdrawn (B), on top of its existing balance,
/// so LP-owned reserve on B is numerically unchanged while the RAW
/// vault is larger. Burning the same exact-B-out request must cost
/// EXACTLY the same in pool tokens as the no-counter twin; reverting
/// the exclusion would make the seeded pool read the larger raw vault
/// and diverge.
#[test]
fn test_withdraw_single_excludes_counters() {
    let (mut plain, plain_user) = rb_fixture(1_000_000, 2_000_000);
    let (mut seeded, seeded_user) = rb_fixture(1_000_000, 2_000_000);
    seed_protocol_fees(&mut seeded, 0, 200_000);

    let destination_b_amount = 10_000u64;
    let burn = |accounts: &mut SwapAccountInfo, user_key: &Pubkey| -> u64 {
        let withdrawer_key = Pubkey::new_unique();
        let pool_mint =
            StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data).unwrap();
        let pool_supply = pool_mint.base.supply;
        let (_token_a_key, _token_a_account, token_b_key, mut token_b_account, pool_key, mut pool_account) =
            accounts.setup_token_accounts(user_key, &withdrawer_key, 0, 0, pool_supply);
        let pool_before =
            StateWithExtensions::<Account>::unpack(&pool_account.data).unwrap().base.amount;
        accounts
            .withdraw_single_token_type_exact_amount_out(
                &withdrawer_key,
                &pool_key,
                &mut pool_account,
                &token_b_key,
                &mut token_b_account,
                destination_b_amount,
                u64::MAX,
            )
            .unwrap();
        let pool_after =
            StateWithExtensions::<Account>::unpack(&pool_account.data).unwrap().base.amount;
        pool_before - pool_after
    };

    let plain_burn = burn(&mut plain, &plain_user);
    let seeded_burn = burn(&mut seeded, &seeded_user);
    assert_eq!(
        seeded_burn, plain_burn,
        "seeded burn must equal the no-counter twin's burn (raw vault is larger but must not be read)"
    );
}

/// CRITICAL (fund-drain / pool-brick): unlike `withdraw_all`,
/// `withdraw_single_token_type_exact_out` has NO clamp of the
/// requested exact-out against the withdrawn side's LP-owned reserve.
/// The curve doesn't stop it either: `withdraw_single_token_type_exact_out`
/// in `curve/constant_product.rs` computes `ratio =
/// destination_amount / lp_source`; when the (fee-inflated) source
/// amount meets or exceeds `lp_source`, `one.checked_sub(&ratio)`
/// fails and falls back to `PreciseNumber::new(0)` via
/// `unwrap_or_else` — giving `root = 1` and `Some(pool_supply)`
/// instead of `None`. A full-supply LP holder can request an exact-out
/// strictly between `lp_b` and the raw vault (`lp_b +
/// protocol_fees_b`), burn their whole position, and walk away funded
/// by the counter-owned protocol fees — leaving `vault_b <
/// protocol_fees_b`, which bricks every subsequent `lp_owned` call on
/// side B (checked_sub underflow).
#[test]
fn test_withdraw_single_exact_out_drains_counter_and_bricks_pool() {
    let (mut accounts, user_key) = rb_fixture(1_000_000, 2_000_000);
    let protocol_fee_b = 200_000u64;
    seed_protocol_fees(&mut accounts, 0, protocol_fee_b);

    let lp_b = 2_000_000u64; // token_b vault before seeding, i.e. the LP-owned reserve
    let vault_b_before = lp_b + protocol_fee_b;
    // Strictly between the LP-owned reserve and the raw vault: the
    // fund-drain window this bug opens.
    let destination_b_amount = lp_b + 1;
    assert!(destination_b_amount < vault_b_before);

    // A fresh, empty destination account for the withdrawn token B —
    // the withdrawer is `user_key`, who already holds 100% of the
    // pool mint supply from `rb_fixture`'s initial deposit.
    let (_a_key, _a_account, dest_b_key, mut dest_b_account, _pool_key, _pool_account) =
        accounts.setup_token_accounts(&user_key, &user_key, 0, 0, 0);

    let pool_token_key = accounts.pool_token_key;
    let mut pool_token_account = accounts.pool_token_account.clone();

    let result = accounts.withdraw_single_token_type_exact_amount_out(
        &user_key,
        &pool_token_key,
        &mut pool_token_account,
        &dest_b_key,
        &mut dest_b_account,
        destination_b_amount,
        u64::MAX,
    );

    // The clamp must reject the drain outright — nothing
    // moves, the pool is never bricked.
    assert_eq!(
        result,
        Err(SwapError::ExceededLpReserve.into()),
        "expected the clamp to reject an exact-out beyond the LP-owned reserve: {result:?}"
    );

    let dest_balance =
        StateWithExtensions::<Account>::unpack(&dest_b_account.data).unwrap().base.amount;
    assert_eq!(dest_balance, 0, "rejected withdrawal must move nothing");

    let vault_b_after =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data)
            .unwrap()
            .base
            .amount;
    let data = accounts.swap_account.data.clone();
    let v2 = SwapV2::unpack_from_slice(&data[1..]).unwrap();
    assert_eq!(vault_b_after, vault_b_before, "vault untouched by the rejected withdrawal");
    assert!(
        vault_b_after >= v2.protocol_fees_b,
        "pool must stay healthy: vault_b ({vault_b_after}) >= protocol_fees_b ({})",
        v2.protocol_fees_b
    );
}

/// A-side twin of the drain/brick test above, on the SAME asymmetric
/// `rb_fixture(1_000_000, 2_000_000)` (lp_a=1_000_000 != lp_b=2_000_000).
/// The B-side test alone can't catch a swapped-arm mutant on the
/// clamp (`AtoB => lp_b, BtoA => lp_a`): on that symmetric-request
/// fixture, D=2,000,001 exceeds BOTH lp_a=1,000,000 and lp_b=2,000,000,
/// so the clamp rejects regardless of which arm reads which side. This
/// test picks D strictly between lp_a and lp_b (1,000,001) so a
/// swapped arm would compare against lp_b=2,000,000 instead and wrongly
/// ALLOW the drain — giving the direction-keying real mutation teeth.
#[test]
fn test_withdraw_single_exact_out_a_side_drains_counter_and_bricks_pool() {
    let (mut accounts, user_key) = rb_fixture(1_000_000, 2_000_000);
    let protocol_fee_a = 100_000u64;
    seed_protocol_fees(&mut accounts, protocol_fee_a, 0);

    let lp_a = 1_000_000u64; // token_a vault before seeding, i.e. the LP-owned reserve
    let lp_b = 2_000_000u64;
    let vault_a_before = lp_a + protocol_fee_a;
    // Strictly between lp_a and lp_b: rejected by the correct arm
    // (compares against lp_a), wrongly allowed by a swapped arm
    // (would compare against lp_b instead).
    let destination_a_amount = lp_a + 1;
    assert!(destination_a_amount > lp_a && destination_a_amount < lp_b);
    assert!(destination_a_amount <= vault_a_before);

    // A fresh, empty destination account for the withdrawn token A —
    // the withdrawer is `user_key`, who already holds 100% of the
    // pool mint supply from `rb_fixture`'s initial deposit.
    let (dest_a_key, mut dest_a_account, _b_key, _b_account, _pool_key, _pool_account) =
        accounts.setup_token_accounts(&user_key, &user_key, 0, 0, 0);

    let pool_token_key = accounts.pool_token_key;
    let mut pool_token_account = accounts.pool_token_account.clone();

    let result = accounts.withdraw_single_token_type_exact_amount_out(
        &user_key,
        &pool_token_key,
        &mut pool_token_account,
        &dest_a_key,
        &mut dest_a_account,
        destination_a_amount,
        u64::MAX,
    );

    // The clamp must reject the drain outright — nothing moves, the
    // pool is never bricked.
    assert_eq!(
        result,
        Err(SwapError::ExceededLpReserve.into()),
        "expected the clamp to reject an exact-out beyond the LP-owned reserve: {result:?}"
    );

    let dest_balance =
        StateWithExtensions::<Account>::unpack(&dest_a_account.data).unwrap().base.amount;
    assert_eq!(dest_balance, 0, "rejected withdrawal must move nothing");

    let vault_a_after =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data)
            .unwrap()
            .base
            .amount;
    let data = accounts.swap_account.data.clone();
    let v2 = SwapV2::unpack_from_slice(&data[1..]).unwrap();
    assert_eq!(vault_a_after, vault_a_before, "vault untouched by the rejected withdrawal");
    assert!(
        vault_a_after >= v2.protocol_fees_a,
        "pool must stay healthy: vault_a ({vault_a_after}) >= protocol_fees_a ({})",
        v2.protocol_fees_a
    );
}

/// Fixture: the curated 0.30% tier (0.25% LPs + 0.05% protocol), 1e9 on each side.
fn single_sided_fixture_30bps() -> (SwapAccountInfo, Pubkey) {
    let user_key = Pubkey::new_unique();
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(ConstantProductCurve {}),
    };
    let mut accounts = SwapAccountInfo::new(
        &user_key,
        crate::constraints::CURATED_FEE_TIERS[1].1.clone(),
        SwapTransferFees::default(),
        swap_curve,
        1_000_000_000,
        1_000_000_000,
        &spl_token::id(),
        &spl_token::id(),
        &spl_token::id(),
    );
    accounts.initialize_swap().unwrap();
    (accounts, user_key)
}

fn single_sided_counters(accounts: &SwapAccountInfo) -> (u64, u64) {
    let v2 = SwapV2::unpack_from_slice(&accounts.swap_account.data[1..]).unwrap();
    (v2.protocol_fees_a, v2.protocol_fees_b)
}

/// A single-sided deposit books the owner fee on half the amount to the source counter.
#[test]
fn test_deposit_single_books_owner_fee_30bps() {
    let (mut accounts, user_key) = single_sided_fixture_30bps();
    let depositor_key = Pubkey::new_unique();
    let amount = 100_000_000u64;
    let (a_key, mut a_account, b_key, mut b_account, lp_key, mut lp_account) =
        accounts.setup_token_accounts(&user_key, &depositor_key, amount, 0, 0);
    let supply = StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data)
        .unwrap()
        .base
        .supply
        + MINIMUM_LP_SUPPLY;
    let fees = accounts.fees.clone();
    let expected_lp = to_u64(
        accounts
            .swap_curve
            .deposit_single_token_type(
                u128::from(amount),
                1_000_000_000,
                1_000_000_000,
                u128::from(supply),
                TradeDirection::AtoB,
                &fees,
            )
            .unwrap()
            .0,
    )
    .unwrap();

    accounts
        .deposit_single_token_type_exact_amount_in(
            &depositor_key, &a_key, &mut a_account, &lp_key, &mut lp_account, amount, 0,
        )
        .unwrap();

    let owner_fee = fees.owner_trading_fee(50_000_000).unwrap();
    assert_eq!(owner_fee, 25_000);
    assert_eq!(single_sided_counters(&accounts), (owner_fee as u64, 0));
    let lp = StateWithExtensions::<Account>::unpack(&lp_account.data).unwrap().base.amount;
    assert_eq!(lp, expected_lp, "LP pricing is unchanged");

    // The scan's scenario: WithdrawAll of the minted LP does not pay the booked fee back out.
    accounts
        .withdraw_all_token_types(
            &depositor_key, &lp_key, &mut lp_account, &a_key, &mut a_account, &b_key, &mut b_account, lp, 0, 0,
        )
        .unwrap();
    assert_eq!(single_sided_counters(&accounts), (owner_fee as u64, 0));
}

/// A single-sided withdraw books the owner fee on the grossed-up half to the destination
/// counter and leaves the LP-owned reserve above zero.
#[test]
fn test_withdraw_single_books_owner_fee_30bps() {
    let (mut accounts, user_key) = single_sided_fixture_30bps();
    let withdrawer_key = Pubkey::new_unique();
    let supply = StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data)
        .unwrap()
        .base
        .supply;
    let (_a_key, _a_account, b_key, mut b_account, lp_key, mut lp_account) =
        accounts.setup_token_accounts(&user_key, &withdrawer_key, 0, 0, supply);
    let fees = accounts.fees.clone();
    let amount = 10_000_000u64;
    let expected_burn = to_u64(
        accounts
            .swap_curve
            .withdraw_single_token_type_exact_out(
                u128::from(amount),
                1_000_000_000,
                1_000_000_000,
                u128::from(2 * supply + MINIMUM_LP_SUPPLY), // the minted LP twin doubles the supply
                TradeDirection::BtoA,
                &fees,
            )
            .unwrap()
            .0,
    )
    .unwrap();

    accounts
        .withdraw_single_token_type_exact_amount_out(
            &withdrawer_key, &lp_key, &mut lp_account, &b_key, &mut b_account, amount, u64::MAX,
        )
        .unwrap();

    let owner_fee = fees
        .owner_trading_fee(fees.pre_trading_fee_amount(5_000_000).unwrap())
        .unwrap();
    assert_eq!(owner_fee, 2_507);
    assert_eq!(single_sided_counters(&accounts), (0, owner_fee as u64));
    let vault_b = StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data)
        .unwrap()
        .base
        .amount;
    assert!(vault_b - owner_fee as u64 >= 1);
    let burned = supply - StateWithExtensions::<Account>::unpack(&lp_account.data).unwrap().base.amount;
    assert_eq!(burned, expected_burn, "LP burn is unchanged");
}

/// deposit_single: LP minted for a fixed source-token
/// deposit on a seeded-counter pool must equal the no-counter twin's
/// mint exactly (same seed-is-additive reasoning as the deposit_all and withdraw_single tests above).
#[test]
fn test_deposit_single_excludes_counters() {
    let (mut plain, plain_user) = rb_fixture(1_000_000, 2_000_000);
    let (mut seeded, seeded_user) = rb_fixture(1_000_000, 2_000_000);
    seed_protocol_fees(&mut seeded, 100_000, 200_000);

    let deposit_amount = 50_000u64;
    let mint = |accounts: &mut SwapAccountInfo, user_key: &Pubkey| -> u64 {
        let depositor_key = Pubkey::new_unique();
        let (token_a_key, mut token_a_account, _token_b_key, _token_b_account, pool_key, mut pool_account) =
            accounts.setup_token_accounts(user_key, &depositor_key, 1_000_000, 0, 0);
        accounts
            .deposit_single_token_type_exact_amount_in(
                &depositor_key,
                &token_a_key,
                &mut token_a_account,
                &pool_key,
                &mut pool_account,
                deposit_amount,
                0,
            )
            .unwrap();
        StateWithExtensions::<Account>::unpack(&pool_account.data).unwrap().base.amount
    };

    let plain_mint = mint(&mut plain, &plain_user);
    let seeded_mint = mint(&mut seeded, &seeded_user);
    assert_eq!(
        seeded_mint, plain_mint,
        "seeded mint must equal the no-counter twin's mint (raw vault is larger but must not be read)"
    );
}

// =======================================================================
// The authority model.
// =======================================================================

// ---- Step 0: stub-dispatcher probe -----------------------------------

/// A system Transfer with `from.is_signer == false` must be refused
/// by the stub — the mutation target for `test_system_transfer`'s own signer
/// check.
#[test]
fn test_stub_transfer_requires_signer() {
    let from_key = Pubkey::new_unique();
    let to_key = Pubkey::new_unique();
    let mut from_account = SolanaAccount::new(1_000_000, 0, &system_program::id());
    let mut to_account = SolanaAccount::new(0, 0, &system_program::id());
    let mut meta = vec![
        (&from_key, false, &mut from_account),
        (&to_key, false, &mut to_account),
    ];
    let account_infos = create_is_signer_account_infos(&mut meta);
    let mut data = vec![0u8; 12];
    data[0..4].copy_from_slice(&2u32.to_le_bytes());
    data[4..12].copy_from_slice(&100u64.to_le_bytes());
    let err = test_system_transfer(&data, &account_infos).unwrap_err();
    assert_eq!(err, ProgramError::MissingRequiredSignature);
}

/// A system Allocate whose target shell is NOT pre-sized to exactly
/// `space` must be refused — the mutation target for `test_system_allocate`'s
/// own pre-sizing assert.
#[test]
fn test_stub_allocate_requires_exact_size() {
    let account_key = Pubkey::new_unique();
    // Shell sized 10, but the instruction requests 98 (ProtocolConfig::LEN).
    let mut account = SolanaAccount::new(0, 10, &system_program::id());
    let mut meta = vec![(&account_key, true, &mut account)];
    let account_infos = create_is_signer_account_infos(&mut meta);
    let mut data = vec![0u8; 12];
    data[0..4].copy_from_slice(&8u32.to_le_bytes());
    data[4..12].copy_from_slice(&(ProtocolConfig::LEN as u64).to_le_bytes());
    let err = test_system_allocate(&data, &account_infos).unwrap_err();
    assert_eq!(err, ProgramError::AccountDataTooSmall);
}

// ---- Part A: InitializeConfig / SetTreasury / TransferAdmin / AcceptAdmin --

/// Flattened low-level InitializeConfig runner for the adversarial
/// surface — lets each test independently forge exactly one input
/// (wrong signer key, unsigned, wrong programdata address/owner/shape).
#[allow(clippy::too_many_arguments)]
fn run_initialize_config_raw(
    payer_key: &Pubkey,
    payer_account: &mut SolanaAccount,
    authority_key: &Pubkey,
    authority_account: &mut SolanaAccount,
    authority_is_signer: bool,
    config_key: &Pubkey,
    config_account: &mut SolanaAccount,
    programdata_key: &Pubkey,
    programdata_account: &mut SolanaAccount,
    admin: Pubkey,
    treasury: Pubkey,
    mode: u8,
) -> ProgramResult {
    let mut ix = initialize_config(
        &SWAP_PROGRAM_ID,
        payer_key,
        authority_key,
        config_key,
        programdata_key,
        InitializeConfig {
            admin,
            treasury,
            mode,
        },
    )
    .unwrap();
    ix.accounts[1].is_signer = authority_is_signer;
    let mut system_program_dummy = SolanaAccount::default();
    do_process_instruction(
        ix,
        vec![
            payer_account,
            authority_account,
            config_account,
            programdata_account,
            &mut system_program_dummy,
        ],
    )
}

fn funded_payer() -> (Pubkey, SolanaAccount) {
    (
        Pubkey::new_unique(),
        SolanaAccount::new(10_000_000_000, 0, &system_program::id()),
    )
}

#[test]
fn test_initialize_config_success() {
    let (payer_key, mut payer_account) = funded_payer();
    let mut config = ConfigFixture::new();
    let admin = Pubkey::new_unique();
    let treasury = Pubkey::new_unique();
    config
        .init_config(&payer_key, &mut payer_account, admin, treasury, MODE_PERMISSIONLESS)
        .unwrap();

    let unpacked = ProtocolConfig::unpack_from_slice(&config.config_account.data).unwrap();
    assert_eq!(unpacked.version, CONFIG_VERSION);
    assert_eq!(unpacked.admin, admin);
    assert_eq!(unpacked.treasury, treasury);
    assert_eq!(unpacked.pending_admin, Pubkey::default());
    assert_eq!(unpacked.pool_creation_mode, MODE_PERMISSIONLESS);
    assert_eq!(config.config_account.owner, SWAP_PROGRAM_ID);
    let rent = Rent::default();
    assert_eq!(config.config_account.lamports, rent.minimum_balance(ProtocolConfig::LEN));
}

/// Mainnet ceremony shape: ONE signer account (the Squads vault, executing
/// by CPI) is both the payer and the upgrade authority. The runtime passes
/// a duplicated account as two AccountInfos sharing the same lamports and
/// data cells, which this test models by cloning one AccountInfo into both
/// slots. InitializeConfig must still create the config and take its rent
/// from that account.
#[test]
fn test_initialize_config_payer_is_the_upgrade_authority() {
    let mut config = ConfigFixture::new();
    let vault_key = config.upgrade_authority_key;
    let mut vault_account = SolanaAccount::new(10_000_000_000, 0, &system_program::id());
    let mut system_program_dummy = SolanaAccount::default();
    let ix = initialize_config(
        &SWAP_PROGRAM_ID,
        &vault_key,
        &vault_key,
        &config.config_key,
        &config.programdata_key,
        InitializeConfig {
            admin: vault_key,
            treasury: vault_key,
            mode: 0,
        },
    )
    .unwrap();
    assert!(ix.accounts[0].is_signer && ix.accounts[1].is_signer);
    test_syscall_stubs();
    OUTER_ACCOUNT_KEYS.with(|k| {
        *k.borrow_mut() = ix.accounts.iter().map(|m| m.pubkey).collect();
    });
    let system_id = system_program::id();
    let mut meta = vec![
        (&vault_key, true, &mut vault_account),
        (&config.config_key, false, &mut config.config_account),
        (&config.programdata_key, false, &mut config.programdata_account),
        (&system_id, false, &mut system_program_dummy),
    ];
    let infos = create_is_signer_account_infos(&mut meta);
    let slots = vec![
        infos[0].clone(),
        infos[0].clone(),
        infos[1].clone(),
        infos[2].clone(),
        infos[3].clone(),
    ];
    Processor::process_with_constraints(&SWAP_PROGRAM_ID, &slots, &ix.data, &SWAP_CONSTRAINTS)
        .unwrap();

    let unpacked = ProtocolConfig::unpack_from_slice(&slots[2].data.borrow()).unwrap();
    assert_eq!(unpacked.admin, vault_key);
    assert_eq!(unpacked.treasury, vault_key);
    assert_eq!(unpacked.pool_creation_mode, 0);
    assert_eq!(*slots[2].owner, SWAP_PROGRAM_ID);
    let rent = Rent::default().minimum_balance(ProtocolConfig::LEN);
    assert_eq!(slots[0].lamports(), 10_000_000_000 - rent);
}

#[test]
fn test_initialize_config_wrong_authority() {
    let ConfigFixture {
        config_key,
        mut config_account,
        programdata_key,
        mut programdata_account,
        ..
    } = ConfigFixture::new(); // programdata says authority = the fixture's OWN upgrade_authority_key
    let (payer_key, mut payer_account) = funded_payer();
    let wrong_authority_key = Pubkey::new_unique();
    let mut wrong_authority_account = SolanaAccount::new(0, 0, &system_program::id());
    let err = run_initialize_config_raw(
        &payer_key,
        &mut payer_account,
        &wrong_authority_key,
        &mut wrong_authority_account,
        true,
        &config_key,
        &mut config_account,
        &programdata_key,
        &mut programdata_account,
        Pubkey::new_unique(),
        Pubkey::new_unique(),
        MODE_PERMISSIONLESS,
    )
    .unwrap_err();
    assert_eq!(err, SwapError::InvalidConfigAuthority.into());
}

#[test]
fn test_initialize_config_unsigned_authority() {
    let ConfigFixture {
        upgrade_authority_key,
        mut upgrade_authority_account,
        config_key,
        mut config_account,
        programdata_key,
        mut programdata_account,
    } = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    let err = run_initialize_config_raw(
        &payer_key,
        &mut payer_account,
        &upgrade_authority_key,
        &mut upgrade_authority_account,
        false,
        &config_key,
        &mut config_account,
        &programdata_key,
        &mut programdata_account,
        Pubkey::new_unique(),
        Pubkey::new_unique(),
        MODE_PERMISSIONLESS,
    )
    .unwrap_err();
    assert_eq!(err, ProgramError::MissingRequiredSignature);
}

/// A well-formed ProgramData
/// account at a DIFFERENT address must be refused — the address is
/// DERIVED, never trusted.
#[test]
fn test_initialize_config_forged_programdata_address() {
    let ConfigFixture {
        upgrade_authority_key,
        mut upgrade_authority_account,
        config_key,
        mut config_account,
        mut programdata_account,
        ..
    } = ConfigFixture::new();
    let forged_programdata_key = Pubkey::new_unique();
    let (payer_key, mut payer_account) = funded_payer();
    let err = run_initialize_config_raw(
        &payer_key,
        &mut payer_account,
        &upgrade_authority_key,
        &mut upgrade_authority_account,
        true,
        &config_key,
        &mut config_account,
        &forged_programdata_key,
        &mut programdata_account,
        Pubkey::new_unique(),
        Pubkey::new_unique(),
        MODE_PERMISSIONLESS,
    )
    .unwrap_err();
    assert_eq!(err, SwapError::InvalidProgramData.into());
}

#[test]
fn test_initialize_config_wrong_programdata_owner() {
    let ConfigFixture {
        upgrade_authority_key,
        mut upgrade_authority_account,
        config_key,
        mut config_account,
        programdata_key,
        mut programdata_account,
    } = ConfigFixture::new();
    programdata_account.owner = system_program::id();
    let (payer_key, mut payer_account) = funded_payer();
    let err = run_initialize_config_raw(
        &payer_key,
        &mut payer_account,
        &upgrade_authority_key,
        &mut upgrade_authority_account,
        true,
        &config_key,
        &mut config_account,
        &programdata_key,
        &mut programdata_account,
        Pubkey::new_unique(),
        Pubkey::new_unique(),
        MODE_PERMISSIONLESS,
    )
    .unwrap_err();
    assert_eq!(err, SwapError::InvalidProgramData.into());
}

#[test]
fn test_initialize_config_wrong_discriminant() {
    let ConfigFixture {
        upgrade_authority_key,
        mut upgrade_authority_account,
        config_key,
        mut config_account,
        programdata_key,
        mut programdata_account,
    } = ConfigFixture::new();
    programdata_account.data[0..4].copy_from_slice(&2u32.to_le_bytes()); // Program, not ProgramData
    let (payer_key, mut payer_account) = funded_payer();
    let err = run_initialize_config_raw(
        &payer_key,
        &mut payer_account,
        &upgrade_authority_key,
        &mut upgrade_authority_account,
        true,
        &config_key,
        &mut config_account,
        &programdata_key,
        &mut programdata_account,
        Pubkey::new_unique(),
        Pubkey::new_unique(),
        MODE_PERMISSIONLESS,
    )
    .unwrap_err();
    assert_eq!(err, SwapError::InvalidProgramData.into());
}

/// `verify_program_data`'s `.get(..45)` guard must refuse a short
/// ProgramData account with the named error, not panic on the
/// unchecked `head[0..4]`/`head[12]`/`head[13..45]` slicing below it.
#[test]
fn test_initialize_config_short_programdata() {
    let ConfigFixture {
        upgrade_authority_key,
        mut upgrade_authority_account,
        config_key,
        mut config_account,
        programdata_key,
        mut programdata_account,
    } = ConfigFixture::new();
    programdata_account.data.truncate(44); // one byte short of the 45-byte head
    let (payer_key, mut payer_account) = funded_payer();
    let err = run_initialize_config_raw(
        &payer_key,
        &mut payer_account,
        &upgrade_authority_key,
        &mut upgrade_authority_account,
        true,
        &config_key,
        &mut config_account,
        &programdata_key,
        &mut programdata_account,
        Pubkey::new_unique(),
        Pubkey::new_unique(),
        MODE_PERMISSIONLESS,
    )
    .unwrap_err();
    assert_eq!(err, SwapError::InvalidProgramData.into());
}

#[test]
fn test_initialize_config_immutable_program() {
    let ConfigFixture {
        upgrade_authority_key,
        mut upgrade_authority_account,
        config_key,
        mut config_account,
        programdata_key,
        mut programdata_account,
    } = ConfigFixture::new();
    programdata_account.data[12] = 0; // Option flag = None
    let (payer_key, mut payer_account) = funded_payer();
    let err = run_initialize_config_raw(
        &payer_key,
        &mut payer_account,
        &upgrade_authority_key,
        &mut upgrade_authority_account,
        true,
        &config_key,
        &mut config_account,
        &programdata_key,
        &mut programdata_account,
        Pubkey::new_unique(),
        Pubkey::new_unique(),
        MODE_PERMISSIONLESS,
    )
    .unwrap_err();
    assert_eq!(err, SwapError::ImmutableProgram.into());
}

#[test]
fn test_initialize_config_double_init() {
    let mut config = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    config
        .init_config(
            &payer_key,
            &mut payer_account,
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            MODE_PERMISSIONLESS,
        )
        .unwrap();
    let err = config
        .init_config(
            &payer_key,
            &mut payer_account,
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            MODE_PERMISSIONLESS,
        )
        .unwrap_err();
    assert_eq!(err, SwapError::ConfigAlreadyInitialized.into());
}

/// The grief case: pre-funding the config PDA with 1 lamport
/// must NOT brick `InitializeConfig` — under bare `create_account` this
/// fails `AccountAlreadyInitialized`; under the grief-proof helper it
/// succeeds and ends rent-exempt.
#[test]
fn test_initialize_config_prefunded_pda_succeeds() {
    let mut config = ConfigFixture::new();
    config.config_account.lamports = 1;
    let (payer_key, mut payer_account) = funded_payer();
    let admin = Pubkey::new_unique();
    let treasury = Pubkey::new_unique();
    config
        .init_config(&payer_key, &mut payer_account, admin, treasury, MODE_PERMISSIONLESS)
        .unwrap();
    let unpacked = ProtocolConfig::unpack_from_slice(&config.config_account.data).unwrap();
    assert_eq!(unpacked.version, CONFIG_VERSION);
    let rent = Rent::default();
    assert_eq!(config.config_account.lamports, rent.minimum_balance(ProtocolConfig::LEN));
}

#[test]
fn test_initialize_config_default_admin() {
    let mut config = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    let err = config
        .init_config(
            &payer_key,
            &mut payer_account,
            Pubkey::default(),
            Pubkey::new_unique(),
            MODE_PERMISSIONLESS,
        )
        .unwrap_err();
    assert_eq!(err, SwapError::InvalidConfigValue.into());
}

#[test]
fn test_initialize_config_default_treasury() {
    let mut config = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    let err = config
        .init_config(
            &payer_key,
            &mut payer_account,
            Pubkey::new_unique(),
            Pubkey::default(),
            MODE_PERMISSIONLESS,
        )
        .unwrap_err();
    assert_eq!(err, SwapError::InvalidConfigValue.into());
}

#[test]
fn test_initialize_config_bad_mode() {
    let mut config = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    let err = config
        .init_config(&payer_key, &mut payer_account, Pubkey::new_unique(), Pubkey::new_unique(), 2)
        .unwrap_err();
    assert_eq!(err, SwapError::InvalidPoolCreationMode.into());
}

#[test]
fn test_initialize_config_wrong_config_address() {
    let ConfigFixture {
        upgrade_authority_key,
        mut upgrade_authority_account,
        mut config_account,
        programdata_key,
        mut programdata_account,
        ..
    } = ConfigFixture::new();
    let wrong_config_key = Pubkey::new_unique();
    let (payer_key, mut payer_account) = funded_payer();
    let err = run_initialize_config_raw(
        &payer_key,
        &mut payer_account,
        &upgrade_authority_key,
        &mut upgrade_authority_account,
        true,
        &wrong_config_key,
        &mut config_account,
        &programdata_key,
        &mut programdata_account,
        Pubkey::new_unique(),
        Pubkey::new_unique(),
        MODE_PERMISSIONLESS,
    )
    .unwrap_err();
    assert_eq!(err, SwapError::InvalidProgramAddress.into());
}

#[test]
fn test_set_treasury_success() {
    let mut config = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    let admin_key = Pubkey::new_unique();
    let treasury_key = Pubkey::new_unique();
    config
        .init_config(&payer_key, &mut payer_account, admin_key, treasury_key, MODE_PERMISSIONLESS)
        .unwrap();

    let new_treasury = Pubkey::new_unique();
    let ix = set_treasury(
        &SWAP_PROGRAM_ID,
        &config.config_key,
        &admin_key,
        SetTreasury { treasury: new_treasury },
    )
    .unwrap();
    let mut admin_dummy = SolanaAccount::default();
    do_process_instruction(ix, vec![&mut config.config_account, &mut admin_dummy]).unwrap();
    let unpacked = ProtocolConfig::unpack_from_slice(&config.config_account.data).unwrap();
    assert_eq!(unpacked.treasury, new_treasury);
    assert_eq!(unpacked.admin, admin_key); // untouched
}

#[test]
fn test_set_treasury_not_admin() {
    let mut config = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    let admin_key = Pubkey::new_unique();
    config
        .init_config(&payer_key, &mut payer_account, admin_key, Pubkey::new_unique(), MODE_PERMISSIONLESS)
        .unwrap();
    let non_admin_key = Pubkey::new_unique();
    let ix = set_treasury(
        &SWAP_PROGRAM_ID,
        &config.config_key,
        &non_admin_key,
        SetTreasury { treasury: Pubkey::new_unique() },
    )
    .unwrap();
    let mut non_admin_dummy = SolanaAccount::default();
    let err =
        do_process_instruction(ix, vec![&mut config.config_account, &mut non_admin_dummy]).unwrap_err();
    assert_eq!(err, SwapError::NotAdmin.into());
}

#[test]
fn test_set_treasury_unsigned_admin() {
    let mut config = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    let admin_key = Pubkey::new_unique();
    config
        .init_config(&payer_key, &mut payer_account, admin_key, Pubkey::new_unique(), MODE_PERMISSIONLESS)
        .unwrap();
    let mut ix = set_treasury(
        &SWAP_PROGRAM_ID,
        &config.config_key,
        &admin_key,
        SetTreasury { treasury: Pubkey::new_unique() },
    )
    .unwrap();
    ix.accounts[1].is_signer = false;
    let mut admin_dummy = SolanaAccount::default();
    let err = do_process_instruction(ix, vec![&mut config.config_account, &mut admin_dummy]).unwrap_err();
    assert_eq!(err, ProgramError::MissingRequiredSignature);
}

#[test]
fn test_set_treasury_no_config() {
    let config = ConfigFixture::new(); // never initialized
    let mut config_account = config.config_account;
    let admin_key = Pubkey::new_unique();
    let ix = set_treasury(
        &SWAP_PROGRAM_ID,
        &config.config_key,
        &admin_key,
        SetTreasury { treasury: Pubkey::new_unique() },
    )
    .unwrap();
    let mut admin_dummy = SolanaAccount::default();
    let err = do_process_instruction(ix, vec![&mut config_account, &mut admin_dummy]).unwrap_err();
    assert_eq!(err, SwapError::ConfigNotInitialized.into());
}

#[test]
fn test_set_treasury_default() {
    let mut config = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    let admin_key = Pubkey::new_unique();
    config
        .init_config(&payer_key, &mut payer_account, admin_key, Pubkey::new_unique(), MODE_PERMISSIONLESS)
        .unwrap();
    let ix = set_treasury(
        &SWAP_PROGRAM_ID,
        &config.config_key,
        &admin_key,
        SetTreasury { treasury: Pubkey::default() },
    )
    .unwrap();
    let mut admin_dummy = SolanaAccount::default();
    let err = do_process_instruction(ix, vec![&mut config.config_account, &mut admin_dummy]).unwrap_err();
    assert_eq!(err, SwapError::InvalidConfigValue.into());
}

/// A config-SHAPED account at a WRONG (non-derived) address, with an
/// attacker-chosen admin — `load_config`'s derivation compare must fire
/// BEFORE any field of the forged account is trusted.
#[test]
fn test_set_treasury_forged_config() {
    let forged_config_key = Pubkey::new_unique();
    let attacker_key = Pubkey::new_unique();
    let forged = ProtocolConfig {
        version: CONFIG_VERSION,
        admin: attacker_key,
        pending_admin: Pubkey::default(),
        treasury: Pubkey::new_unique(),
        pool_creation_mode: MODE_PERMISSIONLESS,
        create_fee_lamports: 0,
    };
    let mut forged_account = SolanaAccount::new(0, ProtocolConfig::LEN, &SWAP_PROGRAM_ID);
    forged.pack_into_slice(&mut forged_account.data);
    let ix = set_treasury(
        &SWAP_PROGRAM_ID,
        &forged_config_key,
        &attacker_key,
        SetTreasury { treasury: Pubkey::new_unique() },
    )
    .unwrap();
    let mut attacker_dummy = SolanaAccount::default();
    let err = do_process_instruction(ix, vec![&mut forged_account, &mut attacker_dummy]).unwrap_err();
    assert_eq!(err, SwapError::InvalidProgramAddress.into());
}

#[test]
fn test_transfer_admin_sets_pending_only() {
    let mut config = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    let admin_key = Pubkey::new_unique();
    config
        .init_config(&payer_key, &mut payer_account, admin_key, Pubkey::new_unique(), MODE_PERMISSIONLESS)
        .unwrap();
    let new_pending = Pubkey::new_unique();
    let ix = transfer_admin(
        &SWAP_PROGRAM_ID,
        &config.config_key,
        &admin_key,
        TransferAdmin { pending_admin: new_pending },
    )
    .unwrap();
    let mut admin_dummy = SolanaAccount::default();
    do_process_instruction(ix, vec![&mut config.config_account, &mut admin_dummy]).unwrap();
    let unpacked = ProtocolConfig::unpack_from_slice(&config.config_account.data).unwrap();
    assert_eq!(unpacked.admin, admin_key, "admin UNCHANGED until AcceptAdmin");
    assert_eq!(unpacked.pending_admin, new_pending);
}

#[test]
fn test_transfer_admin_not_admin() {
    let mut config = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    let admin_key = Pubkey::new_unique();
    config
        .init_config(&payer_key, &mut payer_account, admin_key, Pubkey::new_unique(), MODE_PERMISSIONLESS)
        .unwrap();
    let non_admin_key = Pubkey::new_unique();
    let ix = transfer_admin(
        &SWAP_PROGRAM_ID,
        &config.config_key,
        &non_admin_key,
        TransferAdmin { pending_admin: Pubkey::new_unique() },
    )
    .unwrap();
    let mut non_admin_dummy = SolanaAccount::default();
    let err =
        do_process_instruction(ix, vec![&mut config.config_account, &mut non_admin_dummy]).unwrap_err();
    assert_eq!(err, SwapError::NotAdmin.into());
}

#[test]
fn test_accept_admin_success() {
    let mut config = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    let admin_key = Pubkey::new_unique();
    config
        .init_config(&payer_key, &mut payer_account, admin_key, Pubkey::new_unique(), MODE_PERMISSIONLESS)
        .unwrap();
    let new_admin = Pubkey::new_unique();
    let ix_transfer = transfer_admin(
        &SWAP_PROGRAM_ID,
        &config.config_key,
        &admin_key,
        TransferAdmin { pending_admin: new_admin },
    )
    .unwrap();
    let mut admin_dummy = SolanaAccount::default();
    do_process_instruction(ix_transfer, vec![&mut config.config_account, &mut admin_dummy]).unwrap();

    let ix_accept = accept_admin(&SWAP_PROGRAM_ID, &config.config_key, &new_admin).unwrap();
    let mut pending_dummy = SolanaAccount::default();
    do_process_instruction(ix_accept, vec![&mut config.config_account, &mut pending_dummy]).unwrap();

    let unpacked = ProtocolConfig::unpack_from_slice(&config.config_account.data).unwrap();
    assert_eq!(unpacked.admin, new_admin);
    assert_eq!(unpacked.pending_admin, Pubkey::default(), "cleared on accept");
}

#[test]
fn test_accept_admin_wrong_key() {
    let mut config = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    let admin_key = Pubkey::new_unique();
    config
        .init_config(&payer_key, &mut payer_account, admin_key, Pubkey::new_unique(), MODE_PERMISSIONLESS)
        .unwrap();
    let new_admin = Pubkey::new_unique();
    let ix_transfer = transfer_admin(
        &SWAP_PROGRAM_ID,
        &config.config_key,
        &admin_key,
        TransferAdmin { pending_admin: new_admin },
    )
    .unwrap();
    let mut admin_dummy = SolanaAccount::default();
    do_process_instruction(ix_transfer, vec![&mut config.config_account, &mut admin_dummy]).unwrap();

    let wrong_key = Pubkey::new_unique();
    let ix_accept = accept_admin(&SWAP_PROGRAM_ID, &config.config_key, &wrong_key).unwrap();
    let mut wrong_dummy = SolanaAccount::default();
    let err =
        do_process_instruction(ix_accept, vec![&mut config.config_account, &mut wrong_dummy]).unwrap_err();
    assert_eq!(err, SwapError::NotPendingAdmin.into());
}

#[test]
fn test_accept_admin_unsigned() {
    let mut config = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    let admin_key = Pubkey::new_unique();
    config
        .init_config(&payer_key, &mut payer_account, admin_key, Pubkey::new_unique(), MODE_PERMISSIONLESS)
        .unwrap();
    let new_admin = Pubkey::new_unique();
    let ix_transfer = transfer_admin(
        &SWAP_PROGRAM_ID,
        &config.config_key,
        &admin_key,
        TransferAdmin { pending_admin: new_admin },
    )
    .unwrap();
    let mut admin_dummy = SolanaAccount::default();
    do_process_instruction(ix_transfer, vec![&mut config.config_account, &mut admin_dummy]).unwrap();

    let mut ix_accept = accept_admin(&SWAP_PROGRAM_ID, &config.config_key, &new_admin).unwrap();
    ix_accept.accounts[1].is_signer = false;
    let mut pending_dummy = SolanaAccount::default();
    let err = do_process_instruction(ix_accept, vec![&mut config.config_account, &mut pending_dummy])
        .unwrap_err();
    assert_eq!(err, ProgramError::MissingRequiredSignature);
}

#[test]
fn test_accept_admin_none_pending() {
    let mut config = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    config
        .init_config(&payer_key, &mut payer_account, Pubkey::new_unique(), Pubkey::new_unique(), MODE_PERMISSIONLESS)
        .unwrap();
    let some_signer = Pubkey::new_unique();
    let ix_accept = accept_admin(&SWAP_PROGRAM_ID, &config.config_key, &some_signer).unwrap();
    let mut some_dummy = SolanaAccount::default();
    let err =
        do_process_instruction(ix_accept, vec![&mut config.config_account, &mut some_dummy]).unwrap_err();
    assert_eq!(err, SwapError::NotPendingAdmin.into());
}

#[test]
fn test_transfer_admin_cancel() {
    let mut config = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    let admin_key = Pubkey::new_unique();
    config
        .init_config(&payer_key, &mut payer_account, admin_key, Pubkey::new_unique(), MODE_PERMISSIONLESS)
        .unwrap();
    let proposed_pending = Pubkey::new_unique();
    let ix1 = transfer_admin(
        &SWAP_PROGRAM_ID,
        &config.config_key,
        &admin_key,
        TransferAdmin { pending_admin: proposed_pending },
    )
    .unwrap();
    let mut admin_dummy1 = SolanaAccount::default();
    do_process_instruction(ix1, vec![&mut config.config_account, &mut admin_dummy1]).unwrap();

    // Cancel: TransferAdmin(default) clears pending.
    let ix2 = transfer_admin(
        &SWAP_PROGRAM_ID,
        &config.config_key,
        &admin_key,
        TransferAdmin { pending_admin: Pubkey::default() },
    )
    .unwrap();
    let mut admin_dummy2 = SolanaAccount::default();
    do_process_instruction(ix2, vec![&mut config.config_account, &mut admin_dummy2]).unwrap();
    let unpacked = ProtocolConfig::unpack_from_slice(&config.config_account.data).unwrap();
    assert_eq!(unpacked.pending_admin, Pubkey::default());

    // The previously-proposed key can no longer accept.
    let ix_accept = accept_admin(&SWAP_PROGRAM_ID, &config.config_key, &proposed_pending).unwrap();
    let mut proposed_dummy = SolanaAccount::default();
    let err = do_process_instruction(ix_accept, vec![&mut config.config_account, &mut proposed_dummy])
        .unwrap_err();
    assert_eq!(err, SwapError::NotPendingAdmin.into());
}

#[test]
fn test_old_admin_retains_until_accept() {
    let mut config = ConfigFixture::new();
    let (payer_key, mut payer_account) = funded_payer();
    let admin_key = Pubkey::new_unique();
    config
        .init_config(&payer_key, &mut payer_account, admin_key, Pubkey::new_unique(), MODE_PERMISSIONLESS)
        .unwrap();
    let new_admin = Pubkey::new_unique();
    let ix_transfer = transfer_admin(
        &SWAP_PROGRAM_ID,
        &config.config_key,
        &admin_key,
        TransferAdmin { pending_admin: new_admin },
    )
    .unwrap();
    let mut admin_dummy = SolanaAccount::default();
    do_process_instruction(ix_transfer, vec![&mut config.config_account, &mut admin_dummy]).unwrap();

    // No typo-brick window: the OLD admin still passes SetTreasury.
    let ix_set = set_treasury(
        &SWAP_PROGRAM_ID,
        &config.config_key,
        &admin_key,
        SetTreasury { treasury: Pubkey::new_unique() },
    )
    .unwrap();
    let mut admin_dummy2 = SolanaAccount::default();
    do_process_instruction(ix_set, vec![&mut config.config_account, &mut admin_dummy2]).unwrap();
}

// ---- Part C: CreatePool policy gate + SetPoolCreation ----------------

/// The definitive red this closes: before the config gate existed, CreatePool had
/// no gate at all and SUCCEEDED with no config. Now absence
/// fails CLOSED.
#[test]
fn test_create_pool_no_config() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    fx.config_account = SolanaAccount::new(0, ProtocolConfig::LEN, &system_program::id());
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::PoolCreationNotConfigured.into());
}

#[test]
fn test_create_pool_mode0_non_admin() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    let ix = set_pool_creation(
        &SWAP_PROGRAM_ID,
        &fx.config_key,
        &fx.admin_key,
        SetPoolCreation { mode: MODE_ADMIN_ONLY },
    )
    .unwrap();
    let mut admin_dummy = SolanaAccount::default();
    do_process_instruction(ix, vec![&mut fx.config_account, &mut admin_dummy]).unwrap();

    assert_ne!(fx.payer_key, fx.admin_key);
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::PoolCreationRestricted.into());
}

#[test]
fn test_create_pool_mode0_admin_payer_succeeds() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    let ix = set_pool_creation(
        &SWAP_PROGRAM_ID,
        &fx.config_key,
        &fx.admin_key,
        SetPoolCreation { mode: MODE_ADMIN_ONLY },
    )
    .unwrap();
    let mut admin_dummy = SolanaAccount::default();
    do_process_instruction(ix, vec![&mut fx.config_account, &mut admin_dummy]).unwrap();

    fx.payer_key = fx.admin_key; // payer IS the admin
    fx.rebind_sources_to_payer(); // the admin seeds from ITS OWN accounts
    run_create_pool(&mut fx, &None).unwrap();
}

#[test]
fn test_create_pool_mode1_any_payer_succeeds() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    assert_ne!(fx.payer_key, fx.admin_key, "permissionlessness must be meaningful here");
    run_create_pool(&mut fx, &None).unwrap();
}

#[test]
fn test_set_pool_creation_flip() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    let ix0 = set_pool_creation(
        &SWAP_PROGRAM_ID,
        &fx.config_key,
        &fx.admin_key,
        SetPoolCreation { mode: MODE_ADMIN_ONLY },
    )
    .unwrap();
    let mut admin_dummy0 = SolanaAccount::default();
    do_process_instruction(ix0, vec![&mut fx.config_account, &mut admin_dummy0]).unwrap();
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::PoolCreationRestricted.into());

    let ix1 = set_pool_creation(
        &SWAP_PROGRAM_ID,
        &fx.config_key,
        &fx.admin_key,
        SetPoolCreation { mode: MODE_PERMISSIONLESS },
    )
    .unwrap();
    let mut admin_dummy1 = SolanaAccount::default();
    do_process_instruction(ix1, vec![&mut fx.config_account, &mut admin_dummy1]).unwrap();
    run_create_pool(&mut fx, &None).unwrap();
}

#[test]
fn test_set_pool_creation_not_admin() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    let non_admin_key = Pubkey::new_unique();
    let ix = set_pool_creation(
        &SWAP_PROGRAM_ID,
        &fx.config_key,
        &non_admin_key,
        SetPoolCreation { mode: MODE_ADMIN_ONLY },
    )
    .unwrap();
    let mut non_admin_dummy = SolanaAccount::default();
    let err = do_process_instruction(ix, vec![&mut fx.config_account, &mut non_admin_dummy]).unwrap_err();
    assert_eq!(err, SwapError::NotAdmin.into());
}

#[test]
fn test_set_pool_creation_bad_mode() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    let ix = set_pool_creation(
        &SWAP_PROGRAM_ID,
        &fx.config_key,
        &fx.admin_key,
        SetPoolCreation { mode: 2 },
    )
    .unwrap();
    let mut admin_dummy = SolanaAccount::default();
    let err = do_process_instruction(ix, vec![&mut fx.config_account, &mut admin_dummy]).unwrap_err();
    assert_eq!(err, SwapError::InvalidPoolCreationMode.into());
}

#[test]
fn test_set_pool_creation_no_config() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    fx.config_account = SolanaAccount::new(0, ProtocolConfig::LEN, &system_program::id());
    let ix = set_pool_creation(
        &SWAP_PROGRAM_ID,
        &fx.config_key,
        &fx.admin_key,
        SetPoolCreation { mode: MODE_PERMISSIONLESS },
    )
    .unwrap();
    let mut admin_dummy = SolanaAccount::default();
    let err = do_process_instruction(ix, vec![&mut fx.config_account, &mut admin_dummy]).unwrap_err();
    assert_eq!(err, SwapError::ConfigNotInitialized.into());
}

/// Mode ≥ 2 can never be WRITTEN by the setters (they validate
/// ≤ 1) — hand-forging it is the ONE deliberate hand-packed-state
/// exception, proving the fail-closed branch has no permissive third arm
/// even for a state the program itself would never produce.
#[test]
fn test_create_pool_forged_mode_falls_closed() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    let mut forged = ProtocolConfig::unpack_from_slice(&fx.config_account.data).unwrap();
    forged.pool_creation_mode = 7;
    forged.pack_into_slice(&mut fx.config_account.data);
    assert_ne!(fx.payer_key, fx.admin_key);
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::PoolCreationRestricted.into());
}

// ---- Pool creation fee (SetCreateFee / CollectCreateFees / CreatePool charge) ---

const ONE_SOL: u64 = 1_000_000_000;

fn fee_rent(len: usize) -> u64 {
    Rent::default().minimum_balance(len)
}

/// Runs the real tag-14 `SetCreateFee` against a fixture's config (106 bytes, so no resize).
fn set_fee(fx: &mut CreatePoolFixture, fee: u64) {
    let ix = set_create_fee(
        &SWAP_PROGRAM_ID,
        &fx.config_key,
        &fx.admin_key,
        SetCreateFee { create_fee_lamports: fee },
    )
    .unwrap();
    let mut admin = SolanaAccount::new(10_000_000_000, 0, &system_program::id());
    let mut system_dummy = SolanaAccount::default();
    do_process_instruction(ix, vec![&mut fx.config_account, &mut admin, &mut system_dummy])
        .unwrap();
}

fn config_of(account: &SolanaAccount) -> ProtocolConfig {
    ProtocolConfig::unpack_from_slice(&account.data).unwrap()
}

/// What a creator pays in rents for one pool with no fee set (the same fixture, fee 0).
fn rents_for_one_pool() -> u64 {
    let mut free = cp_fixture_product();
    let before = free.payer_account.lamports;
    run_create_pool(&mut free, &None).unwrap();
    before - free.payer_account.lamports
}

#[test]
fn initialize_config_allocates_106_fee_0() {
    let fx = cp_fixture_product();
    assert_eq!(fx.config_account.data.len(), 106);
    assert_eq!(fx.config_account.lamports, fee_rent(106));
    let config = config_of(&fx.config_account);
    assert_eq!(config.version, CONFIG_VERSION);
    assert_eq!(config.create_fee_lamports, 0);
}

#[test]
fn create_pool_charges_fee_to_config_exactly_once() {
    let rents = rents_for_one_pool();
    let mut fx = cp_fixture_product();
    assert_ne!(fx.payer_key, fx.admin_key);
    set_fee(&mut fx, ONE_SOL);
    let payer_before = fx.payer_account.lamports;
    let config_before = fx.config_account.lamports;
    run_create_pool(&mut fx, &None).unwrap();
    assert_eq!(fx.pool_account.owner, SWAP_PROGRAM_ID, "the pool exists");
    assert_eq!(payer_before - fx.payer_account.lamports, rents + ONE_SOL);
    assert_eq!(fx.config_account.lamports - config_before, ONE_SOL);
    assert_eq!(config_of(&fx.config_account).create_fee_lamports, ONE_SOL, "config intact");
}

/// A 124-byte CreatePool carries the creator's max; at the live fee it charges as before.
#[test]
fn create_pool_fee_at_creator_max_charges_live_fee() {
    let rents = rents_for_one_pool();
    let mut fx = cp_fixture_product();
    set_fee(&mut fx, ONE_SOL);
    let payer_before = fx.payer_account.lamports;
    let mut ix = fx.ix();
    ix.data.extend_from_slice(&ONE_SOL.to_le_bytes());
    fx.run_ix(ix, &None).unwrap();
    assert_eq!(fx.pool_account.owner, SWAP_PROGRAM_ID, "the pool exists");
    assert_eq!(payer_before - fx.payer_account.lamports, rents + ONE_SOL);
}

/// A fee raised above the creator's max is refused before any account work.
#[test]
fn create_pool_fee_raised_above_creator_max_refused_pays_nothing() {
    let mut fx = cp_fixture_product();
    set_fee(&mut fx, ONE_SOL);
    let mut ix = fx.ix();
    ix.data.extend_from_slice(&ONE_SOL.to_le_bytes());
    set_fee(&mut fx, 2 * ONE_SOL);
    let payer_before = fx.payer_account.lamports;
    let config_before = fx.config_account.lamports;
    let err = fx.run_ix(ix, &None).unwrap_err();
    assert_eq!(err, SwapError::CreateFeeAboveMax.into());
    assert_eq!(fx.payer_account.lamports, payer_before);
    assert_eq!(fx.config_account.lamports, config_before);
    assert_ne!(fx.pool_account.owner, SWAP_PROGRAM_ID, "no pool was made");
}

/// The admin pays no fee, so any max (even 0) is accepted.
#[test]
fn create_pool_admin_exempt_with_max_zero() {
    let rents = rents_for_one_pool();
    let mut fx = cp_fixture_product();
    set_fee(&mut fx, ONE_SOL);
    fx.payer_key = fx.admin_key;
    fx.rebind_sources_to_payer();
    let payer_before = fx.payer_account.lamports;
    let mut ix = fx.ix();
    ix.data.extend_from_slice(&0u64.to_le_bytes());
    fx.run_ix(ix, &None).unwrap();
    assert_eq!(payer_before - fx.payer_account.lamports, rents, "admin pays rents only");
}

#[test]
fn create_pool_zero_fee_charges_nothing() {
    let rents = rents_for_one_pool();
    let mut fx = cp_fixture_product();
    let payer_before = fx.payer_account.lamports;
    let config_before = fx.config_account.lamports;
    run_create_pool(&mut fx, &None).unwrap();
    assert_eq!(payer_before - fx.payer_account.lamports, rents);
    assert_eq!(fx.config_account.lamports, config_before);
}

/// The old clients mark the config read-only. At fee 0 nothing is charged, so the create must
/// still work and must not ask the system program to credit the config; with the fee on, the
/// admin (exempt) is the same.
#[test]
fn create_pool_zero_fee_charges_nothing_and_accepts_readonly_config() {
    let rents = rents_for_one_pool();
    let mut fx = cp_fixture_product();
    let payer_before = fx.payer_account.lamports;
    let config_before = fx.config_account.lamports;
    let mut ix = fx.ix();
    assert!(ix.accounts[11].is_writable, "the builder marks the config writable");
    ix.accounts[11].is_writable = false; // an old client
    fx.run_ix(ix, &None).unwrap();
    assert_eq!(payer_before - fx.payer_account.lamports, rents);
    assert_eq!(fx.config_account.lamports, config_before);
    assert!(
        !logged_system_transfers().iter().any(|(_, to)| *to == fx.config_key),
        "no transfer to the config at fee 0"
    );

    // fee on, but the payer is the admin: exempt, so a read-only config works as well
    let mut fx = cp_fixture_product();
    set_fee(&mut fx, ONE_SOL);
    fx.payer_key = fx.admin_key;
    fx.rebind_sources_to_payer();
    let mut ix = fx.ix();
    ix.accounts[11].is_writable = false;
    fx.run_ix(ix, &None).unwrap();
    assert!(!logged_system_transfers().iter().any(|(_, to)| *to == fx.config_key));
}

/// The other side: with a fee due, a read-only config is a privilege escalation (the runtime
/// refuses it), so the create fails and pays nothing. This is why the builders must be live
/// before the fee goes above 0.
#[test]
fn create_pool_fee_due_with_readonly_config_fails_and_pays_nothing() {
    let mut fx = cp_fixture_product();
    set_fee(&mut fx, ONE_SOL);
    let payer_before = fx.payer_account.lamports;
    let config_before = fx.config_account.lamports;
    let mut ix = fx.ix();
    ix.accounts[11].is_writable = false;
    let err = fx.run_ix(ix, &None).unwrap_err();
    assert_eq!(err, ProgramError::Custom(TEST_PRIVILEGE_ESCALATION));
    assert_eq!(fx.payer_account.lamports, payer_before);
    assert_eq!(fx.config_account.lamports, config_before);
}

#[test]
fn create_pool_fee_is_one_logged_transfer_to_the_config() {
    let mut fx = cp_fixture_product();
    set_fee(&mut fx, ONE_SOL);
    run_create_pool(&mut fx, &None).unwrap();
    let to_config: Vec<_> = logged_system_transfers()
        .into_iter()
        .filter(|(_, to)| *to == fx.config_key)
        .collect();
    assert_eq!(to_config, vec![(fx.payer_key, fx.config_key)]);
}

#[test]
fn create_pool_admin_exempt() {
    let rents = rents_for_one_pool();
    let mut fx = cp_fixture_product();
    set_fee(&mut fx, ONE_SOL);
    fx.payer_key = fx.admin_key; // the payer IS the admin
    fx.rebind_sources_to_payer();
    let payer_before = fx.payer_account.lamports;
    let config_before = fx.config_account.lamports;
    run_create_pool(&mut fx, &None).unwrap();
    assert_eq!(payer_before - fx.payer_account.lamports, rents, "admin pays rents only");
    assert_eq!(fx.config_account.lamports, config_before, "no fee to the config");
}

#[test]
fn create_pool_fee_unaffordable_fails() {
    let mut fx = cp_fixture_product();
    set_fee(&mut fx, 20 * ONE_SOL); // the payer holds 10 SOL
    let payer_before = fx.payer_account.lamports;
    let config_before = fx.config_account.lamports;
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, ProgramError::InsufficientFunds);
    assert_eq!(fx.payer_account.lamports, payer_before);
    assert_eq!(fx.config_account.lamports, config_before);
    assert_eq!(fx.pool_account.owner, system_program::id(), "nothing was created");
}

#[test]
fn create_pool_refused_pays_no_fee() {
    // mode 0, non-admin payer
    let mut fx = cp_fixture_product();
    set_fee(&mut fx, ONE_SOL);
    let ix = set_pool_creation(
        &SWAP_PROGRAM_ID,
        &fx.config_key,
        &fx.admin_key,
        SetPoolCreation { mode: MODE_ADMIN_ONLY },
    )
    .unwrap();
    let mut admin_dummy = SolanaAccount::default();
    do_process_instruction(ix, vec![&mut fx.config_account, &mut admin_dummy]).unwrap();
    let payer_before = fx.payer_account.lamports;
    let config_before = fx.config_account.lamports;
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::PoolCreationRestricted.into());
    assert_eq!(fx.payer_account.lamports, payer_before);
    assert_eq!(fx.config_account.lamports, config_before);

    // a fee_bps that disagrees with the fees
    let mut fx = cp_fixture_product();
    set_fee(&mut fx, ONE_SOL);
    let payer_before = fx.payer_account.lamports;
    let config_before = fx.config_account.lamports;
    let mut ix = fx.ix();
    ix.data = SwapInstruction::CreatePool(CreatePool {
        fees: fx.fees.clone(),
        swap_curve: fx.swap_curve.clone(),
        fee_bps: fx.fee_bps + 1,
        seed_a: fx.seed_a,
        seed_b: fx.seed_b,
        max_create_fee_lamports: u64::MAX,
    })
    .pack();
    let err = fx.run_ix(ix, &None).unwrap_err();
    assert_eq!(err, SwapError::FeeBpsMismatch.into());
    assert_eq!(fx.payer_account.lamports, payer_before);
    assert_eq!(fx.config_account.lamports, config_before);
}

#[test]
fn create_pool_duplicate_pays_no_fee() {
    let mut first = cp_fixture_product();
    set_fee(&mut first, ONE_SOL);
    run_create_pool(&mut first, &None).unwrap();
    let config_after_first = first.config_account.lamports;
    let mut second = first.second_creator();
    let payer_before = second.payer_account.lamports;
    let err = run_create_pool(&mut second, &None).unwrap_err();
    assert_eq!(err, SwapError::AlreadyInUse.into());
    assert_eq!(second.payer_account.lamports, payer_before, "the loser pays nothing");
    assert_eq!(second.config_account.lamports, config_after_first, "no second fee");
}

#[test]
fn set_create_fee_success_and_zero() {
    let mut fx = cp_fixture_product();
    let head_before = config_of(&fx.config_account);
    set_fee(&mut fx, 123_456_789);
    let config = config_of(&fx.config_account);
    assert_eq!(config.create_fee_lamports, 123_456_789);
    assert_eq!(
        ProtocolConfig { create_fee_lamports: 0, ..config },
        ProtocolConfig { create_fee_lamports: 0, ..head_before },
        "only the fee changed"
    );
    assert_eq!(fx.config_account.data.len(), 106);
    set_fee(&mut fx, 0);
    assert_eq!(config_of(&fx.config_account).create_fee_lamports, 0);
}

#[test]
fn set_create_fee_not_admin() {
    let mut fx = cp_fixture_product();
    let ix = set_create_fee(
        &SWAP_PROGRAM_ID,
        &fx.config_key,
        &Pubkey::new_unique(),
        SetCreateFee { create_fee_lamports: ONE_SOL },
    )
    .unwrap();
    let mut other = SolanaAccount::new(10_000_000_000, 0, &system_program::id());
    let mut system_dummy = SolanaAccount::default();
    let err = do_process_instruction(
        ix,
        vec![&mut fx.config_account, &mut other, &mut system_dummy],
    )
    .unwrap_err();
    assert_eq!(err, SwapError::NotAdmin.into());
    assert_eq!(config_of(&fx.config_account).create_fee_lamports, 0);
}

#[test]
fn set_create_fee_unsigned() {
    let mut fx = cp_fixture_product();
    let mut ix = set_create_fee(
        &SWAP_PROGRAM_ID,
        &fx.config_key,
        &fx.admin_key,
        SetCreateFee { create_fee_lamports: ONE_SOL },
    )
    .unwrap();
    ix.accounts[1].is_signer = false;
    let mut admin = SolanaAccount::new(10_000_000_000, 0, &system_program::id());
    let mut system_dummy = SolanaAccount::default();
    let err =
        do_process_instruction(ix, vec![&mut fx.config_account, &mut admin, &mut system_dummy])
            .unwrap_err();
    assert_eq!(err, ProgramError::MissingRequiredSignature);
}

#[test]
fn set_create_fee_no_config() {
    let mut fx = cp_fixture_product();
    fx.config_account = SolanaAccount::new(0, ProtocolConfig::LEN, &system_program::id());
    let ix = set_create_fee(
        &SWAP_PROGRAM_ID,
        &fx.config_key,
        &fx.admin_key,
        SetCreateFee { create_fee_lamports: ONE_SOL },
    )
    .unwrap();
    let mut admin = SolanaAccount::new(10_000_000_000, 0, &system_program::id());
    let mut system_dummy = SolanaAccount::default();
    let err =
        do_process_instruction(ix, vec![&mut fx.config_account, &mut admin, &mut system_dummy])
            .unwrap_err();
    assert_eq!(err, SwapError::ConfigNotInitialized.into());
}

/// An account laid out the way the BPF loader serializes it (u32 original length 4 bytes
/// before the key, u64 data length 8 bytes before the data, spare capacity after), so the
/// real `AccountInfo::resize` runs on the host. `backing` is u64-aligned.
struct LoaderLayout {
    backing: Vec<u64>,
}

impl LoaderLayout {
    const KEY_AT: usize = 4;
    const LEN_AT: usize = 40;
    const DATA_AT: usize = 48;

    fn new(key: &Pubkey, data: &[u8]) -> Self {
        let mut backing = vec![0u64; 128]; // 1,024 bytes
        let base = backing.as_mut_ptr() as *mut u8;
        unsafe {
            *(base as *mut u32) = data.len() as u32;
            std::ptr::copy_nonoverlapping(key.as_ref().as_ptr(), base.add(Self::KEY_AT), 32);
            *(base.add(Self::LEN_AT) as *mut u64) = data.len() as u64;
            std::ptr::copy_nonoverlapping(data.as_ptr(), base.add(Self::DATA_AT), data.len());
        }
        Self { backing }
    }

    fn key(&self) -> &Pubkey {
        unsafe { &*((self.backing.as_ptr() as *const u8).add(Self::KEY_AT) as *const Pubkey) }
    }

    #[allow(clippy::mut_from_ref)]
    fn data(&self, len: usize) -> &mut [u8] {
        unsafe {
            std::slice::from_raw_parts_mut(
                (self.backing.as_ptr() as *mut u8).add(Self::DATA_AT),
                len,
            )
        }
    }
}

/// 98 bytes: the head of a live config with the fee field dropped (the devnet shape).
fn v1_config_bytes(fx: &CreatePoolFixture) -> Vec<u8> {
    fx.config_account.data[..ProtocolConfig::LEN_V1].to_vec()
}

/// The loader-layout resize test and the rent arithmetic both want the same facts.
#[test]
fn set_create_fee_resizes_v1_config() {
    let fx = cp_fixture_product();
    let head = v1_config_bytes(&fx);
    let config_key = fx.config_key;
    let layout = LoaderLayout::new(&config_key, &head);
    let mut config_lamports = fee_rent(ProtocolConfig::LEN_V1);
    let owner = SWAP_PROGRAM_ID;
    let config_info = AccountInfo::new(
        layout.key(),
        false,
        true,
        &mut config_lamports,
        layout.data(ProtocolConfig::LEN_V1),
        &owner,
        false,
        0,
    );
    let admin_key = fx.admin_key;
    let mut admin_lamports = 10_000_000_000u64;
    let mut admin_data: [u8; 0] = [];
    let system_owner = system_program::id();
    let admin_info = AccountInfo::new(
        &admin_key,
        true,
        true,
        &mut admin_lamports,
        &mut admin_data,
        &system_owner,
        false,
        0,
    );
    let system_key = system_program::id();
    let mut system_lamports = 1u64;
    let mut system_data: [u8; 0] = [];
    let native_loader = Pubkey::new_unique();
    let system_info = AccountInfo::new(
        &system_key,
        false,
        false,
        &mut system_lamports,
        &mut system_data,
        &native_loader,
        true,
        0,
    );
    test_syscall_stubs();
    OUTER_ACCOUNT_KEYS.with(|k| {
        *k.borrow_mut() = vec![config_key, admin_key, system_program::id()];
    });
    let data = SwapInstruction::SetCreateFee(SetCreateFee { create_fee_lamports: ONE_SOL }).pack();
    let accounts = [config_info.clone(), admin_info.clone(), system_info];
    Processor::process_with_constraints(&SWAP_PROGRAM_ID, &accounts, &data, &None).unwrap();

    assert_eq!(config_info.data_len(), ProtocolConfig::LEN);
    let paid = fee_rent(ProtocolConfig::LEN) - fee_rent(ProtocolConfig::LEN_V1);
    assert_eq!(paid, 55_680, "the admin pays the rent difference once");
    assert_eq!(**admin_info.lamports.borrow(), 10_000_000_000 - paid);
    assert_eq!(**config_info.lamports.borrow(), fee_rent(ProtocolConfig::LEN));
    let stored = ProtocolConfig::unpack_from_slice(&config_info.data.borrow()).unwrap();
    assert_eq!(stored.create_fee_lamports, ONE_SOL);
    assert_eq!(&config_info.data.borrow()[..ProtocolConfig::LEN_V1], &head[..], "head unchanged");
}

#[test]
fn admin_ops_on_v1_config_keep_98_bytes() {
    let mut fx = cp_fixture_product();
    fx.config_account.data.truncate(ProtocolConfig::LEN_V1);
    fx.config_account.lamports = fee_rent(ProtocolConfig::LEN_V1);
    assert_eq!(config_of(&fx.config_account).create_fee_lamports, 0);

    let new_treasury = Pubkey::new_unique();
    let mut admin_dummy = SolanaAccount::default();
    do_process_instruction(
        set_treasury(
            &SWAP_PROGRAM_ID,
            &fx.config_key,
            &fx.admin_key,
            SetTreasury { treasury: new_treasury },
        )
        .unwrap(),
        vec![&mut fx.config_account, &mut admin_dummy],
    )
    .unwrap();
    let pending = Pubkey::new_unique();
    do_process_instruction(
        transfer_admin(
            &SWAP_PROGRAM_ID,
            &fx.config_key,
            &fx.admin_key,
            TransferAdmin { pending_admin: pending },
        )
        .unwrap(),
        vec![&mut fx.config_account, &mut admin_dummy],
    )
    .unwrap();
    let mut pending_dummy = SolanaAccount::default();
    do_process_instruction(
        accept_admin(&SWAP_PROGRAM_ID, &fx.config_key, &pending).unwrap(),
        vec![&mut fx.config_account, &mut pending_dummy],
    )
    .unwrap();
    do_process_instruction(
        set_pool_creation(
            &SWAP_PROGRAM_ID,
            &fx.config_key,
            &pending,
            SetPoolCreation { mode: MODE_PERMISSIONLESS },
        )
        .unwrap(),
        vec![&mut fx.config_account, &mut pending_dummy],
    )
    .unwrap();

    assert_eq!(fx.config_account.data.len(), ProtocolConfig::LEN_V1, "still 98 bytes");
    let config = config_of(&fx.config_account);
    assert_eq!(config.treasury, new_treasury);
    assert_eq!(config.admin, pending);
    assert_eq!(config.pending_admin, Pubkey::default());
    assert_eq!(config.create_fee_lamports, 0);

    // CreatePool still works against the 98-byte config (fee 0).
    let rents = rents_for_one_pool();
    let payer_before = fx.payer_account.lamports;
    let config_before = fx.config_account.lamports;
    run_create_pool(&mut fx, &None).unwrap();
    assert_eq!(payer_before - fx.payer_account.lamports, rents);
    assert_eq!(fx.config_account.lamports, config_before);
}

fn run_collect_fees(
    fx: &mut CreatePoolFixture,
    treasury_key: &Pubkey,
    treasury: &mut SolanaAccount,
) -> ProgramResult {
    let ix = collect_create_fees(&SWAP_PROGRAM_ID, &fx.config_key, treasury_key).unwrap();
    do_process_instruction(ix, vec![&mut fx.config_account, treasury])
}

#[test]
fn collect_create_fees_moves_excess_to_treasury() {
    let mut fx = cp_fixture_product();
    set_fee(&mut fx, ONE_SOL);
    run_create_pool(&mut fx, &None).unwrap();
    assert_eq!(fx.config_account.lamports, fee_rent(106) + ONE_SOL);
    let mut treasury = SolanaAccount::new(0, 0, &system_program::id());
    let treasury_key = fx.treasury_key;
    run_collect_fees(&mut fx, &treasury_key, &mut treasury).unwrap();
    assert_eq!(treasury.lamports, ONE_SOL);
    assert_eq!(fx.config_account.lamports, fee_rent(106), "the rent floor stays");
    assert_eq!(config_of(&fx.config_account).create_fee_lamports, ONE_SOL, "state intact");
    // A second sweep has nothing to move.
    run_collect_fees(&mut fx, &treasury_key, &mut treasury).unwrap();
    assert_eq!(treasury.lamports, ONE_SOL);
    assert_eq!(fx.config_account.lamports, fee_rent(106));
}

#[test]
fn collect_create_fees_wrong_treasury() {
    let mut fx = cp_fixture_product();
    fx.config_account.lamports += 5_000;
    let mut stranger = SolanaAccount::new(0, 0, &system_program::id());
    let stranger_key = Pubkey::new_unique();
    let config_before = fx.config_account.lamports;
    let err = run_collect_fees(&mut fx, &stranger_key, &mut stranger).unwrap_err();
    assert_eq!(err, SwapError::InvalidTreasuryDestination.into());
    assert_eq!(fx.config_account.lamports, config_before);
    assert_eq!(stranger.lamports, 0);
}

#[test]
fn collect_create_fees_nothing_to_collect() {
    let mut fx = cp_fixture_product();
    let mut treasury = SolanaAccount::new(0, 0, &system_program::id());
    let treasury_key = fx.treasury_key;
    run_collect_fees(&mut fx, &treasury_key, &mut treasury).unwrap();
    assert_eq!(treasury.lamports, 0);
    assert_eq!(fx.config_account.lamports, fee_rent(106));
}

#[test]
fn collect_create_fees_on_v1_config_uses_its_own_floor() {
    let mut fx = cp_fixture_product();
    fx.config_account.data.truncate(ProtocolConfig::LEN_V1);
    fx.config_account.lamports = fee_rent(ProtocolConfig::LEN_V1) + 7_000;
    let mut treasury = SolanaAccount::new(0, 0, &system_program::id());
    let treasury_key = fx.treasury_key;
    run_collect_fees(&mut fx, &treasury_key, &mut treasury).unwrap();
    assert_eq!(treasury.lamports, 7_000);
    assert_eq!(fx.config_account.lamports, fee_rent(ProtocolConfig::LEN_V1));
}

#[test]
fn collect_create_fees_no_config() {
    let mut fx = cp_fixture_product();
    fx.config_account = SolanaAccount::new(0, ProtocolConfig::LEN, &system_program::id());
    let mut treasury = SolanaAccount::new(0, 0, &system_program::id());
    let treasury_key = fx.treasury_key;
    let err = run_collect_fees(&mut fx, &treasury_key, &mut treasury).unwrap_err();
    assert_eq!(err, SwapError::ConfigNotInitialized.into());
}

// ---- Part D: grief-proof CreatePool PDA creation ----------------------

#[test]
fn test_create_pool_prefunded_pool_pda_succeeds() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    fx.pool_account.lamports = 1;
    run_create_pool(&mut fx, &None).unwrap();
    let swap_state = SwapVersion::unpack(&fx.pool_account.data).unwrap();
    assert!(swap_state.is_initialized());
}

#[test]
fn test_create_pool_prefunded_lp_mint_pda_succeeds() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    fx.lp_mint_account.lamports = 1;
    run_create_pool(&mut fx, &None).unwrap();
}

#[test]
fn test_create_pool_prefunded_dest_pda_succeeds() {
    let mut fx = behavior_fixture(&spl_token::id(), &spl_token::id(), &spl_token::id());
    fx.dest_account.lamports = 1;
    run_create_pool(&mut fx, &None).unwrap();
}

// ---- Part E: atomic seeding + the remaining creation
// invariants. Host-side halves of the acceptance criteria; the
// all-or-nothing PROPERTY is a runtime property proven on-chain
// on both lanes. What these pin is
// the program's contract that makes it hold: every refusal fires before
// the first CPI, and the seed moves only inside a create that
// initializes the pool. -----------------------------------------------

fn cp_fixture_product() -> CreatePoolFixture {
    CreatePoolFixture::new(
        &spl_token::id(),
        &spl_token::id(),
        &spl_token::id(),
        1_000_000,
        2_000_000,
        30,
        tier_fees(25, 5),
        SwapCurve {
            curve_type: CurveType::ConstantProduct,
            calculator: Arc::new(ConstantProductCurve {}),
        },
    )
}

/// A fixture whose every key and PDA is consistent with mint A > mint B (the
/// reverse-order twin of `cp_fixture_product`).
fn cp_fixture_unsorted() -> CreatePoolFixture {
    CreatePoolFixture::new_unsorted(
        &spl_token::id(),
        &spl_token::id(),
        &spl_token::id(),
        1_000_000,
        2_000_000,
        30,
        tier_fees(25, 5),
        SwapCurve {
            curve_type: CurveType::ConstantProduct,
            calculator: Arc::new(ConstantProductCurve {}),
        },
    )
}

/// One canonical pool per (pair, fee tier): CreatePool refuses mint A > mint B bytewise, so
/// nobody can squat the reverse-order twin. The refusal is the named `UnsortedMints`, raised
/// before any account is created or any token moves.
#[test]
fn test_create_pool_refuses_unsorted_mints() {
    let mut fx = cp_fixture_unsorted();
    assert!(fx.mint_a_key.to_bytes() > fx.mint_b_key.to_bytes());
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::UnsortedMints.into());
    assert_eq!(err, ProgramError::Custom(50));
    assert_eq!(fx.pool_account.owner, system_program::id(), "nothing was created");
    assert_eq!(fx.lp_mint_account.owner, system_program::id(), "no LP mint");
    assert_eq!(fx.dest_account.owner, system_program::id(), "no destination");
    assert_eq!(CreatePoolFixture::amount_of(&fx.source_a_account), fx.seed_a, "no token moved");
    assert_eq!(CreatePoolFixture::amount_of(&fx.source_b_account), fx.seed_b, "no token moved");
    assert_eq!(CreatePoolFixture::amount_of(&fx.vault_a_account), 0);
    assert_eq!(CreatePoolFixture::amount_of(&fx.vault_b_account), 0);
}

/// The same pair in sorted order is created, and is the pool's one address.
#[test]
fn test_create_pool_sorted_succeeds() {
    let mut fx = cp_fixture_product();
    assert!(fx.mint_a_key.to_bytes() < fx.mint_b_key.to_bytes());
    run_create_pool(&mut fx, &None).unwrap();
    assert_eq!(fx.pool_account.owner, SWAP_PROGRAM_ID);
    let (expected, _) = Pubkey::find_program_address(
        &[
            b"cp_pool",
            fx.mint_a_key.as_ref(),
            fx.mint_b_key.as_ref(),
            &fx.fee_bps.to_le_bytes(),
        ],
        &SWAP_PROGRAM_ID,
    );
    assert_eq!(fx.pool_key, expected);
}

/// The comparison is bytewise over the 32 key bytes (Raydium's `<`), so the FIRST differing
/// byte decides, whatever the later bytes say. Equal keys stay a `RepeatedMint` refusal.
#[test]
fn test_create_pool_mint_order_is_bytewise() {
    let mut low = [7u8; 32];
    let mut high = [7u8; 32];
    low[0] = 1;
    high[0] = 2;
    low[31] = 200; // the last byte favours `low` as larger; the first byte decides
    high[31] = 1;
    for (a, b) in [(low, high), (high, low), ([5u8; 32], [5u8; 32])] {
        let mut fx = cp_fixture_product();
        fx.mint_a_key = Pubkey::new_from_array(a);
        fx.mint_b_key = Pubkey::new_from_array(b);
        let err = run_create_pool(&mut fx, &None).unwrap_err();
        if a == b {
            assert_eq!(err, SwapError::RepeatedMint.into());
        } else if a < b {
            // Sorted: passes the order check and fails later (the fixture's PDAs belong to
            // other mints).
            assert_ne!(err, SwapError::UnsortedMints.into());
        } else {
            assert_eq!(err, SwapError::UnsortedMints.into());
        }
    }
}

/// The order check runs before the extension scan and every PDA derivation, so an unsorted
/// pair is refused as `UnsortedMints` whatever else is wrong with it.
#[test]
fn test_create_pool_unsorted_is_refused_before_derivations() {
    let mut fx = cp_fixture_unsorted();
    fx.pool_key = Pubkey::new_unique(); // alone, a wrong pool address is InvalidProgramAddress
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::UnsortedMints.into());
}

/// A pool with the given seeds, created through CreatePool (so mint A < mint B).
fn sorted_pool(a: u64, b: u64) -> (SwapAccountInfo, Pubkey) {
    let user_key = Pubkey::new_unique();
    let mut accounts = SwapAccountInfo::new(
        &user_key,
        tier_fees(25, 5),
        SwapTransferFees::default(),
        SwapCurve {
            curve_type: CurveType::ConstantProduct,
            calculator: Arc::new(ConstantProductCurve {}),
        },
        a,
        b,
        &spl_token::id(),
        &spl_token::id(),
        &spl_token::id(),
    );
    accounts.initialize_swap().unwrap();
    (accounts, user_key)
}

/// Swap, Deposit and Withdraw run the same on a legacy reverse-order pool as on a sorted pool
/// with the same reserves: only creation is gated. Both pools run the same three operations
/// from the same starting reserves (A: 10M, B: 20M) and must land on identical balances.
#[test]
fn test_legacy_reverse_order_pool_swaps_deposits_withdraws_unchanged() {
    fn run(accounts: &mut SwapAccountInfo, user_key: &Pubkey) -> Vec<u64> {
        let trader = Pubkey::new_unique();
        let (a_key, mut a_account, b_key, mut b_account, _pk, _pa) =
            accounts.setup_token_accounts(user_key, &trader, 1_000_000, 0, 0);
        let (vault_a, vault_b) = (accounts.token_a_key, accounts.token_b_key);
        // Swap A -> B, then B -> A (exact-in).
        accounts
            .swap(&trader, &a_key, &mut a_account, &vault_a, &vault_b, &b_key, &mut b_account, 1_000_000, 0)
            .unwrap();
        let got_b = token_amount(&b_account);
        accounts
            .swap(&trader, &b_key, &mut b_account, &vault_b, &vault_a, &a_key, &mut a_account, got_b / 2, 0)
            .unwrap();
        // Deposit, then withdraw what was minted.
        let depositor = Pubkey::new_unique();
        let (da_key, mut da_account, db_key, mut db_account, dp_key, mut dp_account) =
            accounts.setup_token_accounts(user_key, &depositor, 5_000_000, 10_000_000, 0);
        let pool_amount: u64 = (INITIAL_SWAP_POOL_AMOUNT / 10).try_into().unwrap();
        accounts
            .deposit_all_token_types(
                &depositor, &da_key, &mut da_account, &db_key, &mut db_account, &dp_key,
                &mut dp_account, pool_amount, 5_000_000, 10_000_000,
            )
            .unwrap();
        accounts
            .withdraw_all_token_types(
                &depositor, &dp_key, &mut dp_account, &da_key, &mut da_account, &db_key,
                &mut db_account, pool_amount, 0, 0,
            )
            .unwrap();
        vec![
            token_amount(&a_account),
            token_amount(&b_account),
            token_amount(&da_account),
            token_amount(&db_account),
            token_amount(&dp_account),
            token_amount(&accounts.token_a_account),
            token_amount(&accounts.token_b_account),
        ]
    }
    let (mut sorted, sorted_user) = sorted_pool(10_000_000, 20_000_000);
    // The legacy pool is built with the sides exchanged, then relabelled, so that its side A
    // (now the higher mint) holds 10M and its side B 20M, like `sorted`.
    let (legacy, legacy_user) = sorted_pool(20_000_000, 10_000_000);
    let mut legacy = legacy.into_legacy_reverse_order();
    assert!(legacy.token_a_mint_key.to_bytes() > legacy.token_b_mint_key.to_bytes());
    assert_eq!(token_amount(&legacy.token_a_account), 10_000_000);
    assert_eq!(token_amount(&legacy.token_b_account), 20_000_000);
    assert_eq!(run(&mut sorted, &sorted_user), run(&mut legacy, &legacy_user));
}

/// The seed moves source → vault INSIDE CreatePool, and the creator
/// holds the initial LP. Before atomic seeding the vaults had to be funded by an
/// earlier transaction (this fixture's empty vaults would have failed
/// with EmptySupply).
#[test]
fn test_create_pool_seeds_vaults_inside_the_instruction() {
    let mut fx = cp_fixture_product();
    assert_eq!(CreatePoolFixture::amount_of(&fx.vault_a_account), 0);
    assert_eq!(CreatePoolFixture::amount_of(&fx.vault_b_account), 0);
    run_create_pool(&mut fx, &None).unwrap();
    assert_eq!(CreatePoolFixture::amount_of(&fx.vault_a_account), 1_000_000);
    assert_eq!(CreatePoolFixture::amount_of(&fx.vault_b_account), 2_000_000);
    assert_eq!(CreatePoolFixture::amount_of(&fx.source_a_account), 0);
    assert_eq!(CreatePoolFixture::amount_of(&fx.source_b_account), 0);
    let dest = StateWithExtensions::<Account>::unpack(&fx.dest_account.data).unwrap();
    assert_eq!(dest.base.owner, fx.payer_key);
    assert_eq!(
        u128::from(dest.base.amount),
        INITIAL_SWAP_POOL_AMOUNT - u128::from(MINIMUM_LP_SUPPLY)
    );
    let state = SwapVersion::unpack(&fx.pool_account.data).unwrap();
    assert_eq!(*state.token_a_mint(), fx.mint_a_key);
    assert_eq!(*state.token_b_mint(), fx.mint_b_key);
}

/// A second creator aiming at an existing pool
/// is refused at `AlreadyInUse` — a policy check that runs before any
/// derivation, CPI or transfer — so the loser keeps every seed asset
/// and receives no LP, and the existing pool's reserves are untouched.
/// (Before atomic seeding the app funded the vaults in a separate transaction; that
/// transaction succeeded and the seed became reserves of the winner's
/// pool.)
#[test]
fn test_create_pool_duplicate_leaves_second_creator_whole() {
    let mut first = cp_fixture_product();
    run_create_pool(&mut first, &None).unwrap();
    let mut second = first.second_creator();
    assert_ne!(second.payer_key, first.payer_key);
    let err = run_create_pool(&mut second, &None).unwrap_err();
    assert_eq!(err, SwapError::AlreadyInUse.into());
    assert_eq!(CreatePoolFixture::amount_of(&second.source_a_account), second.seed_a);
    assert_eq!(CreatePoolFixture::amount_of(&second.source_b_account), second.seed_b);
    assert_eq!(CreatePoolFixture::amount_of(&second.vault_a_account), 1_000_000);
    assert_eq!(CreatePoolFixture::amount_of(&second.vault_b_account), 2_000_000);
    let dest = StateWithExtensions::<Account>::unpack(&second.dest_account.data).unwrap();
    assert_eq!(dest.base.owner, first.payer_key, "initial LP stays with the first creator");
}

/// A vault holding a THIRD mint under the
/// canonical (A, B) address is refused before any asset moves.
#[test]
fn test_create_pool_vault_of_foreign_mint_is_refused() {
    let mut fx = cp_fixture_product();
    let (mint_c_key, mut mint_c_account) =
        create_mint(&spl_token::id(), &fx.payer_key, None, None, &TransferFee::default());
    let (vault_c_key, vault_c_account) = mint_token(
        &spl_token::id(),
        &mint_c_key,
        &mut mint_c_account,
        &fx.payer_key,
        &fx.authority_key,
        0,
    );
    fx.vault_a_key = vault_c_key;
    fx.vault_a_account = vault_c_account;
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::VaultMintMismatch.into());
    assert_eq!(CreatePoolFixture::amount_of(&fx.source_a_account), fx.seed_a);
    assert_eq!(fx.pool_account.owner, system_program::id(), "nothing was created");
}

/// A vault that holds the right mint and is owned by the pool authority
/// but is NOT the authority's canonical associated token account is
/// refused before any asset moves. Discovery (app `findPool`, the
/// ceremony's verifier) derives the vaults as ATAs; a pool recorded over
/// any other account would sit at the canonical (A, B, fee) address and
/// be undiscoverable — a permissionless creator could occupy the pair.
#[test]
fn test_create_pool_vault_must_be_the_canonical_ata() {
    let mut fx = cp_fixture_product();
    // A plain token account of mint A owned by the authority, at a
    // non-ATA address.
    let (stray_key, stray_account) = mint_token(
        &spl_token::id(),
        &fx.mint_a_key,
        &mut fx.mint_a_account,
        &fx.payer_key,
        &fx.authority_key,
        0,
    );
    assert_ne!(stray_key, fx.vault_a_key, "the fixture's own vault must already be the canonical ATA");
    fx.vault_a_key = stray_key;
    fx.vault_a_account = stray_account;
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::VaultNotCanonical.into());
    assert_eq!(fx.pool_account.owner, system_program::id(), "nothing was created");
    assert_eq!(CreatePoolFixture::amount_of(&fx.source_a_account), fx.seed_a, "no seed moved");
}

/// A Token-2022 mint carrying exactly one extra extension, initialised
/// through the real token program (extension init ix, then
/// InitializeMint) — the fixture for the allow-list tests.
fn create_mint_2022_with(ext: ExtensionType, init_ix: Instruction, authority: &Pubkey) -> (Pubkey, SolanaAccount) {
    let program_id = spl_token_2022::id();
    let mint_key = init_ix.accounts[0].pubkey;
    let space = ExtensionType::try_calculate_account_len::<Mint>(&[ext]).unwrap();
    let mut mint_account = SolanaAccount::new(Rent::default().minimum_balance(space), space, &program_id);
    let mut rent_sysvar_account = create_account_for_test(&Rent::free());
    do_process_instruction(init_ix, vec![&mut mint_account]).unwrap();
    // A frozen default state requires a freeze authority (TokenError::MintCannotFreeze otherwise).
    let freeze = if ext == ExtensionType::DefaultAccountState { Some(authority) } else { None };
    do_process_instruction(
        initialize_mint(&program_id, &mint_key, authority, freeze, 6).unwrap(),
        vec![&mut mint_account, &mut rent_sysvar_account],
    )
    .unwrap();
    (mint_key, mint_account)
}

/// A traded mint whose Token-2022 extensions let the issuer
/// drain the vault, trap liquidity or freeze new accounts is refused
/// before any CPI. The fixture puts the hostile mint on side A with a
/// canonical vault + funded source, so ONLY the extension check can be
/// the refusal. Transfer fees are NOT in this list (accounted, see the
/// transfer-fee tests); a freeze authority is NOT in this list (USDC).
#[test_case("permanent delegate"; "permanent_delegate")]
#[test_case("transfer hook"; "transfer_hook")]
#[test_case("non transferable"; "non_transferable")]
#[test_case("default frozen"; "default_frozen")]
fn test_create_pool_refuses_hostile_mint_extension(kind: &str) {
    let payer = Pubkey::new_unique();
    let mint_key = Pubkey::new_unique();
    let tp = spl_token_2022::id();
    let (ext, init_ix) = match kind {
        "permanent delegate" => (
            ExtensionType::PermanentDelegate,
            spl_token_2022::instruction::initialize_permanent_delegate(&tp, &mint_key, &payer).unwrap(),
        ),
        "transfer hook" => (
            ExtensionType::TransferHook,
            spl_token_2022::extension::transfer_hook::instruction::initialize(&tp, &mint_key, Some(payer), None).unwrap(),
        ),
        "non transferable" => (
            ExtensionType::NonTransferable,
            spl_token_2022::instruction::initialize_non_transferable_mint(&tp, &mint_key).unwrap(),
        ),
        _ => (
            ExtensionType::DefaultAccountState,
            spl_token_2022::extension::default_account_state::instruction::initialize_default_account_state(
                &tp,
                &mint_key,
                &spl_token_2022::state::AccountState::Frozen,
            )
            .unwrap(),
        ),
    };
    // Build a normal fixture, then swap mint A for the hostile mint with a
    // canonical vault (empty, authority-owned) and a funded payer source.
    let mut fx = CreatePoolFixture::new(
        &tp, &tp, &tp, 1_000_000, 2_000_000, 30, tier_fees(25, 5),
        SwapCurve { curve_type: CurveType::ConstantProduct, calculator: Arc::new(ConstantProductCurve {}) },
    );
    let (hostile_key, mut hostile_account) = create_mint_2022_with(ext, init_ix, &payer);
    // Re-derive the pool for the new mint pair; keep mint B.
    let (pool_key, _) = Pubkey::find_program_address(
        &[b"cp_pool", hostile_key.as_ref(), fx.mint_b_key.as_ref(), &fx.fee_bps.to_le_bytes()],
        &SWAP_PROGRAM_ID,
    );
    let (authority_key, _) = Pubkey::find_program_address(&[pool_key.as_ref()], &SWAP_PROGRAM_ID);
    let (lp_key, _) = Pubkey::find_program_address(&[b"cp_lp", pool_key.as_ref()], &SWAP_PROGRAM_ID);
    let (dest_key, _) = Pubkey::find_program_address(&[b"cp_dest", pool_key.as_ref()], &SWAP_PROGRAM_ID);
    // Vault B moves to the new authority; source B is re-owned by the new payer.
    let (vault_b_key, vault_b_account) = mint_token_at(
        canonical_vault(&authority_key, &tp, &fx.mint_b_key), &tp, &fx.mint_b_key, &mut fx.mint_b_account, &fx.payer_key, &authority_key, 0,
    );
    let (source_b_key, source_b_account) = mint_token(&tp, &fx.mint_b_key, &mut fx.mint_b_account, &fx.payer_key, &payer, 2_000_000);
    // Frozen default state: the hostile mint's accounts come out frozen —
    // that is precisely why it must be refused before any account is
    // read/created; for the fixture, build them via the token program
    // only when it allows (frozen accounts still pack fine).
    let (vault_a_key, vault_a_account) = if kind == "default frozen" || kind == "non transferable" {
        let k = canonical_vault(&authority_key, &tp, &hostile_key);
        let space = ExtensionType::try_calculate_account_len::<Account>(&[ExtensionType::ImmutableOwner]).unwrap();
        let mut acc = SolanaAccount::new(Rent::default().minimum_balance(space), space, &tp);
        let mut packed = Account { mint: hostile_key, owner: authority_key, amount: 0, delegate: COption::None, state: spl_token_2022::state::AccountState::Initialized, is_native: COption::None, delegated_amount: 0, close_authority: COption::None };
        packed.state = spl_token_2022::state::AccountState::Initialized;
        Account::pack(packed, &mut acc.data[..Account::LEN]).unwrap();
        (k, acc)
    } else {
        mint_token_at(canonical_vault(&authority_key, &tp, &hostile_key), &tp, &hostile_key, &mut hostile_account, &payer, &authority_key, 0)
    };
    let (source_a_key, source_a_account) = if kind == "default frozen" || kind == "non transferable" {
        let k = Pubkey::new_unique();
        let space = ExtensionType::try_calculate_account_len::<Account>(&[ExtensionType::ImmutableOwner]).unwrap();
        let mut acc = SolanaAccount::new(Rent::default().minimum_balance(space), space, &tp);
        let packed = Account { mint: hostile_key, owner: payer, amount: 1_000_000, delegate: COption::None, state: spl_token_2022::state::AccountState::Initialized, is_native: COption::None, delegated_amount: 0, close_authority: COption::None };
        Account::pack(packed, &mut acc.data[..Account::LEN]).unwrap();
        (k, acc)
    } else {
        mint_token(&tp, &hostile_key, &mut hostile_account, &payer, &payer, 1_000_000)
    };
    fx.payer_key = payer;
    fx.payer_account = SolanaAccount::new(10_000_000_000, 0, &system_program::id());
    fx.mint_a_key = hostile_key; fx.mint_a_account = hostile_account;
    fx.pool_key = pool_key; fx.authority_key = authority_key; fx.lp_mint_key = lp_key; fx.dest_key = dest_key;
    fx.vault_a_key = vault_a_key; fx.vault_a_account = vault_a_account;
    fx.vault_b_key = vault_b_key; fx.vault_b_account = vault_b_account;
    fx.source_a_key = source_a_key; fx.source_a_account = source_a_account;
    fx.source_b_key = source_b_key; fx.source_b_account = source_b_account;
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::UnsupportedMintExtension.into(), "{kind}");
    assert_eq!(fx.pool_account.owner, system_program::id(), "nothing was created ({kind})");
}

// ---- Token-2022 mint ALLOW-list at CreatePool (default deny) -------------

/// One TLV entry written straight into a mint's data: (extension type id, value bytes,
/// declared length). A declared length larger than the bytes present builds a malformed entry.
type RawTlv = (u16, Vec<u8>, u16);

fn raw_entry(ty: u16, value_len: usize) -> RawTlv {
    (ty, vec![7u8; value_len], value_len as u16)
}

/// A real Token-2022 mint at `key`: the listed extensions are initialised through the token
/// program's own instructions, then `InitializeMint` runs, then `raw` entries are appended
/// to the TLV area (extension types the init instructions here cannot build, or that
/// spl-token-2022 6.0.0 cannot parse at all).
fn build_mint_2022(
    key: &Pubkey,
    init_ixs: Vec<(ExtensionType, Instruction)>,
    raw: Vec<RawTlv>,
    freeze_authority: Option<&Pubkey>,
) -> SolanaAccount {
    let tp = spl_token_2022::id();
    let types: Vec<ExtensionType> = init_ixs.iter().map(|(t, _)| *t).collect();
    // InitializeMint insists on the exact length for the extension types present, so the raw
    // entries get their room only after it ran.
    let fixed = ExtensionType::try_calculate_account_len::<Mint>(&types).unwrap();
    let extra: usize = raw.iter().map(|(_, v, _)| 4 + v.len()).sum();
    let space = fixed.max(166) + extra;
    assert_ne!(space, 355, "a mint of exactly multisig size is padded by the token program");
    let mut account = SolanaAccount::new(Rent::default().minimum_balance(space), fixed, &tp);
    let mut rent_sysvar_account = create_account_for_test(&Rent::free());
    for (_, ix) in init_ixs {
        do_process_instruction(ix, vec![&mut account]).unwrap();
    }
    do_process_instruction(
        initialize_mint(&tp, key, &Pubkey::new_unique(), freeze_authority, 6).unwrap(),
        vec![&mut account, &mut rent_sysvar_account],
    )
    .unwrap();
    account.data.resize(space, 0);
    if !raw.is_empty() {
        account.data[165] = 1; // AccountType::Mint
        let mut off = 166;
        loop {
            let ty = u16::from_le_bytes([account.data[off], account.data[off + 1]]);
            if ty == 0 {
                break;
            }
            let len = u16::from_le_bytes([account.data[off + 2], account.data[off + 3]]) as usize;
            off += 4 + len;
        }
        for (ty, value, declared) in raw {
            account.data[off..off + 2].copy_from_slice(&ty.to_le_bytes());
            account.data[off + 2..off + 4].copy_from_slice(&declared.to_le_bytes());
            let end = (off + 4 + value.len()).min(account.data.len());
            account.data[off + 4..end].copy_from_slice(&value[..end - off - 4]);
            off += 4 + value.len();
        }
    }
    account
}

/// The mint for one case of the allow-list table.
fn mint_2022_for_kind(kind: &str, key: &Pubkey) -> SolanaAccount {
    let tp = spl_token_2022::id();
    let auth = Pubkey::new_unique();
    let prog = Pubkey::new_unique();
    let one = |ext: ExtensionType, ix: Instruction| build_mint_2022(key, vec![(ext, ix)], vec![], None);
    match kind {
        "transfer fee" => one(
            ExtensionType::TransferFeeConfig,
            initialize_transfer_fee_config(&tp, key, Some(&auth), Some(&auth), 0, 0).unwrap(),
        ),
        "metadata pointer" => one(
            ExtensionType::MetadataPointer,
            spl_token_2022::extension::metadata_pointer::instruction::initialize(&tp, key, Some(auth), Some(*key)).unwrap(),
        ),
        "token metadata" => build_mint_2022(key, vec![], vec![raw_entry(19, 120)], None),
        "group pointer" => one(
            ExtensionType::GroupPointer,
            spl_token_2022::extension::group_pointer::instruction::initialize(&tp, key, Some(auth), Some(*key)).unwrap(),
        ),
        "token group" => build_mint_2022(key, vec![], vec![raw_entry(21, 80)], None),
        "group member pointer" => one(
            ExtensionType::GroupMemberPointer,
            spl_token_2022::extension::group_member_pointer::instruction::initialize(&tp, key, Some(auth), Some(*key)).unwrap(),
        ),
        "token group member" => build_mint_2022(key, vec![], vec![raw_entry(23, 72)], None),
        "mint close authority" => one(
            ExtensionType::MintCloseAuthority,
            initialize_mint_close_authority(&tp, key, Some(&auth)).unwrap(),
        ),
        "interest bearing" => one(
            ExtensionType::InterestBearingConfig,
            spl_token_2022::extension::interest_bearing_mint::instruction::initialize(&tp, key, Some(auth), 100).unwrap(),
        ),
        "default initialized" => build_mint_2022(
            key,
            vec![(
                ExtensionType::DefaultAccountState,
                spl_token_2022::extension::default_account_state::instruction::initialize_default_account_state(
                    &tp, key, &spl_token_2022::state::AccountState::Initialized,
                )
                .unwrap(),
            )],
            vec![],
            Some(&auth),
        ),
        // The token program refuses to initialise a hook with both fields empty; that state is
        // reached by an authority that clears its program and then revokes itself, so the
        // 64 value bytes (authority, program id) are zeroed here.
        "hook unset" => {
            let mut account = one(
                ExtensionType::TransferHook,
                spl_token_2022::extension::transfer_hook::instruction::initialize(&tp, key, Some(auth), Some(prog)).unwrap(),
            );
            assert_eq!(u16::from_le_bytes([account.data[166], account.data[167]]), 14, "TransferHook is first");
            account.data[170..234].fill(0);
            account
        }
        // Fee + confidential transfer + confidential fee config: token-2022 only accepts the
        // three together (check_for_invalid_mint_extension_combinations).
        "confidential transfer" => build_mint_2022(
            key,
            vec![
                (
                    ExtensionType::TransferFeeConfig,
                    initialize_transfer_fee_config(&tp, key, Some(&auth), Some(&auth), 0, 0).unwrap(),
                ),
                (
                    ExtensionType::ConfidentialTransferMint,
                    spl_token_2022::extension::confidential_transfer::instruction::initialize_mint(
                        &tp, key, Some(auth), false, None,
                    )
                    .unwrap(),
                ),
                (
                    ExtensionType::ConfidentialTransferFeeConfig,
                    spl_token_2022::extension::confidential_transfer_fee::instruction::initialize_confidential_transfer_fee_config(
                        &tp, key, Some(auth), Default::default(),
                    )
                    .unwrap(),
                ),
            ],
            vec![],
            None,
        ),
        "permanent delegate" => one(
            ExtensionType::PermanentDelegate,
            spl_token_2022::instruction::initialize_permanent_delegate(&tp, key, &auth).unwrap(),
        ),
        "non transferable" => one(
            ExtensionType::NonTransferable,
            spl_token_2022::instruction::initialize_non_transferable_mint(&tp, key).unwrap(),
        ),
        "default frozen" => build_mint_2022(
            key,
            vec![(
                ExtensionType::DefaultAccountState,
                spl_token_2022::extension::default_account_state::instruction::initialize_default_account_state(
                    &tp, key, &spl_token_2022::state::AccountState::Frozen,
                )
                .unwrap(),
            )],
            vec![],
            Some(&auth),
        ),
        "hook armed" => one(
            ExtensionType::TransferHook,
            spl_token_2022::extension::transfer_hook::instruction::initialize(&tp, key, None, Some(prog)).unwrap(),
        ),
        "hook armed with authority" => one(
            ExtensionType::TransferHook,
            spl_token_2022::extension::transfer_hook::instruction::initialize(&tp, key, Some(auth), Some(prog)).unwrap(),
        ),
        // Authority set, program unset: inert today, but the authority can arm it later.
        "hook armable" => one(
            ExtensionType::TransferHook,
            spl_token_2022::extension::transfer_hook::instruction::initialize(&tp, key, Some(auth), None).unwrap(),
        ),
        // Types the pinned 6.0.0 cannot parse (Pausable, ScaledUiAmount arrive in later
        // releases) and an id nobody has defined.
        "unknown 25" => build_mint_2022(key, vec![], vec![raw_entry(25, 36)], None),
        "unknown 26" => build_mint_2022(key, vec![], vec![raw_entry(26, 1)], None),
        "unknown 27" => build_mint_2022(key, vec![], vec![raw_entry(27, 33)], None),
        // PermissionedBurn in spl-token-2022-interface 3.1.1 (newer than the pinned 6.0.0).
        "unknown 28" => build_mint_2022(key, vec![], vec![raw_entry(28, 33)], None),
        "unknown 65535" => build_mint_2022(key, vec![], vec![raw_entry(u16::MAX, 4)], None),
        // An allowed extension first, an unknown one after it.
        "allowed then unknown" => build_mint_2022(
            key,
            vec![(
                ExtensionType::MetadataPointer,
                spl_token_2022::extension::metadata_pointer::instruction::initialize(&tp, key, Some(auth), Some(*key)).unwrap(),
            )],
            vec![raw_entry(26, 1)],
            None,
        ),
        // The pinned crate knows ConfidentialMintBurn; it is not on the allow-list.
        "confidential mint burn" => build_mint_2022(
            key,
            vec![(
                ExtensionType::ConfidentialTransferMint,
                spl_token_2022::extension::confidential_transfer::instruction::initialize_mint(
                    &tp, key, Some(auth), false, None,
                )
                .unwrap(),
            )],
            vec![raw_entry(24, 100)],
            None,
        ),
        // A known, allowed type whose declared length runs past the buffer.
        "truncated entry" => build_mint_2022(key, vec![], vec![(3, vec![0u8; 2], 500)], None),
        other => panic!("unknown kind {other}"),
    }
}

/// A plain 165-byte Token-2022 token account with a balance (no account extensions).
fn packed_token_account(mint: &Pubkey, owner: &Pubkey, amount: u64) -> SolanaAccount {
    let tp = spl_token_2022::id();
    let mut account = SolanaAccount::new(Rent::default().minimum_balance(Account::LEN), Account::LEN, &tp);
    Account::pack(
        Account {
            mint: *mint,
            owner: *owner,
            amount,
            delegate: COption::None,
            state: spl_token_2022::state::AccountState::Initialized,
            is_native: COption::None,
            delegated_amount: 0,
            close_authority: COption::None,
        },
        &mut account.data,
    )
    .unwrap();
    account
}

/// A Token-2022/Token-2022 fixture whose mint A is `mint_a_account` at a key that sorts below
/// every `Pubkey::new_unique()`, with canonical empty vaults and a funded source on side A.
fn fixture_with_mint_a_2022(kind: &str) -> CreatePoolFixture {
    let tp = spl_token_2022::id();
    let mut fx = CreatePoolFixture::new(
        &tp, &tp, &tp, 1_000_000, 2_000_000, 30, tier_fees(25, 5),
        SwapCurve { curve_type: CurveType::ConstantProduct, calculator: Arc::new(ConstantProductCurve {}) },
    );
    let mut key_bytes = [0u8; 32];
    key_bytes[31] = 7;
    let a_key = Pubkey::new_from_array(key_bytes);
    let a_account = mint_2022_for_kind(kind, &a_key);
    let (pool_key, _) = Pubkey::find_program_address(
        &[b"cp_pool", a_key.as_ref(), fx.mint_b_key.as_ref(), &fx.fee_bps.to_le_bytes()],
        &SWAP_PROGRAM_ID,
    );
    let (authority_key, _) = Pubkey::find_program_address(&[pool_key.as_ref()], &SWAP_PROGRAM_ID);
    fx.pool_key = pool_key;
    fx.authority_key = authority_key;
    fx.lp_mint_key = Pubkey::find_program_address(&[b"cp_lp", pool_key.as_ref()], &SWAP_PROGRAM_ID).0;
    fx.dest_key = Pubkey::find_program_address(&[b"cp_dest", pool_key.as_ref()], &SWAP_PROGRAM_ID).0;
    let (vault_b_key, vault_b_account) = mint_token_at(
        canonical_vault(&authority_key, &tp, &fx.mint_b_key), &tp, &fx.mint_b_key,
        &mut fx.mint_b_account, &fx.payer_key, &authority_key, 0,
    );
    fx.vault_b_key = vault_b_key;
    fx.vault_b_account = vault_b_account;
    fx.mint_a_key = a_key;
    fx.mint_a_account = a_account;
    fx.vault_a_key = canonical_vault(&authority_key, &tp, &a_key);
    fx.vault_a_account = packed_token_account(&a_key, &authority_key, 0);
    fx.source_a_key = Pubkey::new_unique();
    fx.source_a_account = packed_token_account(&a_key, &fx.payer_key, fx.seed_a);
    assert!(fx.mint_a_key.to_bytes() < fx.mint_b_key.to_bytes(), "fixture must be sorted");
    fx
}

/// Mirror of `fixture_with_mint_a_2022` with the extension mint on side B: mint B sits at
/// `[0xFF; 32]`, above every `Pubkey::new_unique()`, so the pair stays sorted. Mint A is the
/// fixture's plain Token-2022 mint.
fn fixture_with_mint_b_2022(kind: &str) -> CreatePoolFixture {
    let tp = spl_token_2022::id();
    let mut fx = CreatePoolFixture::new(
        &tp, &tp, &tp, 1_000_000, 2_000_000, 30, tier_fees(25, 5),
        SwapCurve { curve_type: CurveType::ConstantProduct, calculator: Arc::new(ConstantProductCurve {}) },
    );
    let b_key = Pubkey::new_from_array([0xFF; 32]);
    assert!(fx.mint_a_key.to_bytes() < b_key.to_bytes(), "fixture must be sorted");
    let b_account = mint_2022_for_kind(kind, &b_key);
    let (pool_key, _) = Pubkey::find_program_address(
        &[b"cp_pool", fx.mint_a_key.as_ref(), b_key.as_ref(), &fx.fee_bps.to_le_bytes()],
        &SWAP_PROGRAM_ID,
    );
    let (authority_key, _) = Pubkey::find_program_address(&[pool_key.as_ref()], &SWAP_PROGRAM_ID);
    fx.pool_key = pool_key;
    fx.authority_key = authority_key;
    fx.lp_mint_key = Pubkey::find_program_address(&[b"cp_lp", pool_key.as_ref()], &SWAP_PROGRAM_ID).0;
    fx.dest_key = Pubkey::find_program_address(&[b"cp_dest", pool_key.as_ref()], &SWAP_PROGRAM_ID).0;
    let (vault_a_key, vault_a_account) = mint_token_at(
        canonical_vault(&authority_key, &tp, &fx.mint_a_key), &tp, &fx.mint_a_key,
        &mut fx.mint_a_account, &fx.payer_key, &authority_key, 0,
    );
    fx.vault_a_key = vault_a_key;
    fx.vault_a_account = vault_a_account;
    fx.mint_b_key = b_key;
    fx.mint_b_account = b_account;
    fx.vault_b_key = canonical_vault(&authority_key, &tp, &b_key);
    fx.vault_b_account = packed_token_account(&b_key, &authority_key, 0);
    fx.source_b_key = Pubkey::new_unique();
    fx.source_b_account = packed_token_account(&b_key, &fx.payer_key, fx.seed_b);
    fx
}

/// Side B: the gate runs on mint B too. Dropping the call for B must fail these.
#[test_case("permanent delegate"; "permanent_delegate")]
#[test_case("hook armable"; "transfer_hook_armable")]
#[test_case("unknown 26"; "unknown_type_26")]
#[test_case("truncated entry"; "truncated_tlv_entry")]
fn test_create_pool_refuses_unlisted_mint_extension_on_side_b(kind: &str) {
    let mut fx = fixture_with_mint_b_2022(kind);
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::UnsupportedMintExtension.into(), "{kind}");
    assert_eq!(fx.pool_account.owner, system_program::id(), "nothing was created ({kind})");
    assert_eq!(CreatePoolFixture::amount_of(&fx.source_b_account), fx.seed_b, "no seed moved ({kind})");
    assert_eq!(CreatePoolFixture::amount_of(&fx.vault_b_account), 0, "vault untouched ({kind})");
}

#[test]
fn test_create_pool_allows_inert_hook_on_side_b() {
    let mut fx = fixture_with_mint_b_2022("hook unset");
    run_create_pool(&mut fx, &None).unwrap();
    assert_eq!(fx.pool_account.owner, SWAP_PROGRAM_ID);
    assert_eq!(CreatePoolFixture::amount_of(&fx.vault_b_account), fx.seed_b);
}

/// Every ALLOW entry creates a pool, and the seed lands in the vault.
#[test_case("transfer fee"; "transfer_fee")]
#[test_case("metadata pointer"; "metadata_pointer")]
#[test_case("token metadata"; "token_metadata")]
#[test_case("group pointer"; "group_pointer")]
#[test_case("token group"; "token_group")]
#[test_case("group member pointer"; "group_member_pointer")]
#[test_case("token group member"; "token_group_member")]
#[test_case("mint close authority"; "mint_close_authority")]
#[test_case("interest bearing"; "interest_bearing")]
#[test_case("default initialized"; "default_account_state_initialized")]
#[test_case("hook unset"; "transfer_hook_unset_both")]
#[test_case("confidential transfer"; "confidential_transfer_with_fee_config")]
fn test_create_pool_allows_listed_mint_extension(kind: &str) {
    let mut fx = fixture_with_mint_a_2022(kind);
    run_create_pool(&mut fx, &None).unwrap_or_else(|e| panic!("{kind}: {e:?}"));
    assert_eq!(fx.pool_account.owner, SWAP_PROGRAM_ID, "pool created ({kind})");
    assert_eq!(CreatePoolFixture::amount_of(&fx.vault_a_account), fx.seed_a, "seed landed ({kind})");
}

/// Every REFUSE entry, and anything unknown or unparseable, fails with
/// UnsupportedMintExtension before any account is created or any token moves.
#[test_case("permanent delegate"; "permanent_delegate")]
#[test_case("non transferable"; "non_transferable")]
#[test_case("default frozen"; "default_account_state_frozen")]
#[test_case("hook armed"; "transfer_hook_program_set")]
#[test_case("hook armed with authority"; "transfer_hook_program_and_authority_set")]
#[test_case("hook armable"; "transfer_hook_authority_set_program_unset")]
#[test_case("confidential mint burn"; "confidential_mint_burn")]
#[test_case("unknown 25"; "unknown_type_25")]
#[test_case("unknown 26"; "unknown_type_26_pausable_in_later_crates")]
#[test_case("unknown 27"; "unknown_type_27")]
#[test_case("unknown 28"; "unknown_type_28_permissioned_burn_in_later_crates")]
#[test_case("unknown 65535"; "unknown_type_max")]
#[test_case("allowed then unknown"; "allowed_extension_then_unknown")]
#[test_case("truncated entry"; "truncated_tlv_entry")]
fn test_create_pool_refuses_unlisted_mint_extension(kind: &str) {
    let mut fx = fixture_with_mint_a_2022(kind);
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::UnsupportedMintExtension.into(), "{kind}");
    assert_eq!(fx.pool_account.owner, system_program::id(), "nothing was created ({kind})");
    assert_eq!(CreatePoolFixture::amount_of(&fx.source_a_account), fx.seed_a, "no seed moved ({kind})");
    assert_eq!(CreatePoolFixture::amount_of(&fx.vault_a_account), 0, "vault untouched ({kind})");
}

/// The premise of the unknown-type tests: the pinned crate cannot parse these ids.
#[test]
fn test_pinned_token_2022_cannot_parse_ids_used_as_unknown() {
    for id in [25u16, 26, 27, 28, u16::MAX] {
        assert!(ExtensionType::try_from(id).is_err(), "id {id} parses in the pinned crate");
    }
}

/// The TLV walk itself: terminator, trailing byte, truncation, unknown ids.
#[test]
fn test_mint_tlv_walk_fails_closed() {
    fn entry(ty: u16, len: u16, value: &[u8]) -> Vec<u8> {
        let mut v = ty.to_le_bytes().to_vec();
        v.extend_from_slice(&len.to_le_bytes());
        v.extend_from_slice(value);
        v
    }
    let ok = |tlv: &[u8]| Processor::check_mint_tlv(tlv, &|_| Ok(()));
    // Empty, or zero padding (type 0 ends the list).
    assert!(ok(&[]).is_ok());
    assert!(ok(&[0, 0, 0, 0, 0, 0]).is_ok());
    // One allowed entry (metadata pointer, id 18), then padding.
    let mut tlv = entry(18, 4, &[1, 2, 3, 4]);
    tlv.extend_from_slice(&[0u8; 8]);
    assert!(ok(&tlv).is_ok());
    // Header cut after the type.
    assert!(ok(&[18, 0, 4]).is_err());
    // Value runs past the buffer.
    assert!(ok(&entry(18, 10, &[1, 2])).is_err());
    // Unknown id, with and without a body.
    assert!(ok(&entry(40, 0, &[])).is_err());
    assert!(ok(&entry(0xFFFF, 2, &[1, 2])).is_err());
    // A known type that is not on the list.
    assert!(ok(&entry(12, 32, &[0u8; 32])).is_err());
    // A hostile entry hidden behind an allowed one.
    let mut tlv = entry(18, 2, &[1, 2]);
    tlv.extend(entry(12, 32, &[0u8; 32]));
    assert!(ok(&tlv).is_err());
}

/// A source account of a different mint than the side it seeds is
/// refused before any asset moves (the token program would refuse the
/// transfer too, but only after the PDAs had been created).
#[test]
fn test_create_pool_source_of_foreign_mint_is_refused() {
    let mut fx = cp_fixture_product();
    let (mint_c_key, mut mint_c_account) =
        create_mint(&spl_token::id(), &fx.payer_key, None, None, &TransferFee::default());
    let (source_c_key, source_c_account) = mint_token(
        &spl_token::id(),
        &mint_c_key,
        &mut mint_c_account,
        &fx.payer_key,
        &fx.payer_key,
        fx.seed_a,
    );
    fx.source_a_key = source_c_key;
    fx.source_a_account = source_c_account;
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::SourceMintMismatch.into());
    assert_eq!(fx.pool_account.owner, system_program::id(), "nothing was created");
}

/// The pool address at a VALID but non-canonical bump for
/// the same (mint_a, mint_b, fee_bps) is no longer constructable — the
/// program derives the canonical bump itself and compares.
#[test]
fn test_create_pool_non_canonical_bump_is_unconstructable() {
    let mut fx = cp_fixture_product();
    let (canonical, canonical_bump) = Pubkey::find_program_address(
        &[
            b"cp_pool",
            fx.mint_a_key.as_ref(),
            fx.mint_b_key.as_ref(),
            &fx.fee_bps.to_le_bytes(),
        ],
        &SWAP_PROGRAM_ID,
    );
    assert_eq!(canonical, fx.pool_key);
    // The next-lower bump that still yields a valid off-curve address.
    let twin = (0..canonical_bump)
        .rev()
        .find_map(|bump| {
            Pubkey::create_program_address(
                &[
                    b"cp_pool",
                    fx.mint_a_key.as_ref(),
                    fx.mint_b_key.as_ref(),
                    &fx.fee_bps.to_le_bytes(),
                    &[bump],
                ],
                &SWAP_PROGRAM_ID,
            )
            .ok()
        })
        .expect("some lower bump is valid");
    assert_ne!(twin, canonical);
    fx.pool_key = twin;
    // Keep the dependent PDAs consistent with the twin so ONLY the pool
    // compare can be the refusal.
    fx.authority_key = Pubkey::find_program_address(&[twin.as_ref()], &SWAP_PROGRAM_ID).0;
    fx.lp_mint_key = Pubkey::find_program_address(&[b"cp_lp", twin.as_ref()], &SWAP_PROGRAM_ID).0;
    fx.dest_key = Pubkey::find_program_address(&[b"cp_dest", twin.as_ref()], &SWAP_PROGRAM_ID).0;
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::InvalidProgramAddress.into());
}

/// Each side's token program must be the program that OWNS the mint —
/// a substituted program can move nothing, so the pool would sit over
/// an unfunded vault.
#[test]
fn test_create_pool_side_token_program_must_own_mint() {
    let mut fx = cp_fixture_product();
    fx.token_a_program_id = spl_token_2022::id(); // mint A is classic spl-token
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::IncorrectTokenProgramId.into());
}

/// A zero seed on either side is refused by the curve's own supply rule
/// (ConstantProduct: both > 0) BEFORE anything is derived or created — a
/// pool can never be "created" over tokens someone else left in a vault.
#[test]
fn test_create_pool_zero_seed_is_refused_before_any_cpi() {
    let mut fx = cp_fixture_product();
    // Pre-donate to vault A: the donation must not stand in for a seed.
    let (_k, donated) = mint_token(
        &spl_token::id(),
        &fx.mint_a_key,
        &mut fx.mint_a_account,
        &fx.payer_key,
        &fx.authority_key,
        5_000,
    );
    fx.vault_a_account = donated;
    fx.seed_a = 0;
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, SwapError::EmptySupply.into());
    assert_eq!(fx.pool_account.owner, system_program::id(), "nothing was created");
}

/// A seed the creator cannot cover fails the WHOLE create — the token
/// program refuses the transfer, the runtime rolls back the PDA
/// creations, and no pool exists afterwards.
#[test]
fn test_create_pool_unaffordable_seed_fails_whole() {
    let mut fx = cp_fixture_product();
    fx.seed_a = fx.seed_a + 1;
    let err = run_create_pool(&mut fx, &None).unwrap_err();
    assert_eq!(err, TokenError::InsufficientFunds.into());
    assert_eq!(fx.pool_account.owner, system_program::id(), "rolled back");
    assert_eq!(CreatePoolFixture::amount_of(&fx.vault_a_account), 0);
}

/// With a Token-2022 transfer-fee mint the pool
/// records exactly what LANDED (seed minus the fee the creator bore),
/// and the initial LP supply is the curve's constant. Zero / capped /
/// maximum fee cases.
#[test_case(0, 0, 10_000_000; "zero fee")]
#[test_case(100, 1_000_000_000, 9_900_000; "one percent, uncapped")]
#[test_case(100, 1_000, 9_999_000; "one percent, capped at 1000")]
#[test_case(10_000, 1_000_000_000, 0; "maximum fee (100%) leaves nothing — EmptySupply")]
fn test_create_pool_transfer_fee_mint_records_what_landed(
    fee_bps: u16,
    maximum_fee: u64,
    expected_vault_a: u64,
) {
    let fee = TransferFee {
        epoch: 0.into(),
        transfer_fee_basis_points: fee_bps.into(),
        maximum_fee: maximum_fee.into(),
    };
    let mut fx = CreatePoolFixture::new_with_transfer_fees(
        &spl_token_2022::id(),
        &spl_token_2022::id(),
        &spl_token_2022::id(),
        10_000_000,
        20_000_000,
        30,
        tier_fees(25, 5),
        SwapCurve {
            curve_type: CurveType::ConstantProduct,
            calculator: Arc::new(ConstantProductCurve {}),
        },
        &fee,
        &TransferFee::default(),
        false,
    );
    let res = run_create_pool(&mut fx, &None);
    if expected_vault_a == 0 {
        assert_eq!(res.unwrap_err(), SwapError::EmptySupply.into());
        return;
    }
    res.unwrap();
    assert_eq!(CreatePoolFixture::amount_of(&fx.vault_a_account), expected_vault_a);
    assert_eq!(CreatePoolFixture::amount_of(&fx.vault_b_account), 20_000_000);
    let lp_mint = StateWithExtensions::<Mint>::unpack(&fx.lp_mint_account.data).unwrap();
    assert_eq!(
        u128::from(lp_mint.base.supply),
        INITIAL_SWAP_POOL_AMOUNT - u128::from(MINIMUM_LP_SUPPLY)
    );
}

/// Deposits, transfer-fee portion (deposit_all):
/// the vault receives at least the curve amount the minted LP is priced
/// on — the depositor pays the transfer fee on top — and the slippage
/// bound applies to what the depositor pays. A vault that received only
/// `curve - fee` while LP was minted for `curve` would over-mint against reserves.
#[test]
fn test_deposit_all_transfer_fee_mint_vault_receives_curve_amount() {
    let (mut accounts, user_key) = rb_fixture_token2022_fee(10_000_000, 20_000_000);
    let depositor_key = Pubkey::new_unique();
    let funded = 10_000_000u64;
    let (a_key, mut a_account, b_key, mut b_account, lp_key, mut lp_account) =
        accounts.setup_token_accounts(&user_key, &depositor_key, funded, funded, 0);
    let pool_supply = StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data)
        .unwrap()
        .base
        .supply
        + MINIMUM_LP_SUPPLY; // effective supply
    let vault_a_before = StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data)
        .unwrap()
        .base
        .amount;
    let vault_b_before = StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data)
        .unwrap()
        .base
        .amount;
    let pool_token_amount = 10_000_000u64; // 1% of the initial supply
    let want = accounts
        .swap_curve
        .calculator
        .pool_tokens_to_trading_tokens(
            u128::from(pool_token_amount),
            u128::from(pool_supply),
            u128::from(vault_a_before),
            u128::from(vault_b_before),
            RoundDirection::Ceiling,
        )
        .unwrap();
    let curve_a = to_u64(want.token_a_amount).unwrap();
    let transfer_fee_a = accounts.transfer_fees.token_a;
    let fee_on_gross = |gross: u64| transfer_fee_a.calculate_fee(gross).unwrap();

    // (a) a bound equal to the curve amount is NOT enough — the
    // depositor pays the fee on top, and the guard sees what they pay.
    let err = accounts
        .deposit_all_token_types(
            &depositor_key, &a_key, &mut a_account, &b_key, &mut b_account, &lp_key, &mut lp_account,
            pool_token_amount, curve_a, u64::MAX,
        )
        .unwrap_err();
    assert_eq!(err, SwapError::ExceededSlippage.into());

    // (b) with room for the fee: the vault receives the curve amount
    // (never less), the depositor paid vault_delta + fee(paid), LP == ask.
    accounts
        .deposit_all_token_types(
            &depositor_key, &a_key, &mut a_account, &b_key, &mut b_account, &lp_key, &mut lp_account,
            pool_token_amount, u64::MAX, u64::MAX,
        )
        .unwrap();
    let vault_a_after = StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data)
        .unwrap()
        .base
        .amount;
    let landed = vault_a_after - vault_a_before;
    let paid = funded - StateWithExtensions::<Account>::unpack(&a_account.data).unwrap().base.amount;
    assert!(landed >= curve_a, "vault must receive at least the curve amount (got {landed}, curve {curve_a})");
    assert!(landed <= curve_a + 1, "inverse-fee rounding may over-deliver by at most 1 (got {landed}, curve {curve_a})");
    assert_eq!(paid - landed, fee_on_gross(paid), "the depositor bore exactly the token program's fee");
    assert!(paid > landed, "fee-bearing mint: paid strictly more than landed");
    let lp = StateWithExtensions::<Account>::unpack(&lp_account.data).unwrap().base.amount;
    assert_eq!(lp, pool_token_amount);
}

/// Deposits, transfer-fee portion
/// (deposit_single exact-in): LP is issued against what LANDS (sent minus
/// fee), never against what was sent (computing it on the
/// sent amount would over-mint, since the vault receives less).
#[test]
fn test_deposit_single_transfer_fee_mint_lp_from_what_landed() {
    let (mut accounts, user_key) = rb_fixture_token2022_fee(10_000_000, 20_000_000);
    let depositor_key = Pubkey::new_unique();
    let sent = 1_000_000u64;
    let (a_key, mut a_account, _b_key, _b_account, lp_key, mut lp_account) =
        accounts.setup_token_accounts(&user_key, &depositor_key, sent, 0, 0);
    let pool_supply = StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data)
        .unwrap()
        .base
        .supply
        + MINIMUM_LP_SUPPLY; // effective supply
    let vault_a_before = StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data)
        .unwrap()
        .base
        .amount;
    let vault_b = StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data)
        .unwrap()
        .base
        .amount;
    let fee = accounts.transfer_fees.token_a.calculate_fee(sent).unwrap();
    assert!(fee > 0);
    let net = sent - fee;
    let curve = accounts.swap_curve.clone();
    let fees = accounts.fees.clone();
    let lp_for = |amount: u64| {
        to_u64(
            curve
                .deposit_single_token_type(
                    u128::from(amount),
                    u128::from(vault_a_before),
                    u128::from(vault_b),
                    u128::from(pool_supply),
                    TradeDirection::AtoB,
                    &fees,
                )
                .unwrap()
                .0,
        )
        .unwrap()
    };
    let lp_on_net = lp_for(net);
    let lp_on_sent = lp_for(sent);
    assert!(lp_on_net < lp_on_sent, "the two must differ for this test to have teeth");

    accounts
        .deposit_single_token_type_exact_amount_in(
            &depositor_key, &a_key, &mut a_account, &lp_key, &mut lp_account, sent, 0,
        )
        .unwrap();
    let vault_a_after = StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data)
        .unwrap()
        .base
        .amount;
    assert_eq!(vault_a_after - vault_a_before, net, "the vault received sent minus fee");
    let lp = StateWithExtensions::<Account>::unpack(&lp_account.data).unwrap().base.amount;
    assert_eq!(lp, lp_on_net, "LP priced on what landed");
}

// ---- Part B: CollectProtocolFees + the outflow invariant --------

fn treasury_dest_accounts(
    accounts: &mut SwapAccountInfo,
    mint_authority_key: &Pubkey,
) -> (Pubkey, SolanaAccount, Pubkey, SolanaAccount) {
    let token_a_program_id = accounts.token_a_program_id;
    let token_b_program_id = accounts.token_b_program_id;
    let treasury_key = accounts.treasury_key;
    let (dest_a_key, dest_a_account) = mint_token(
        &token_a_program_id,
        &accounts.token_a_mint_key,
        &mut accounts.token_a_mint_account,
        mint_authority_key,
        &treasury_key,
        0,
    );
    let (dest_b_key, dest_b_account) = mint_token(
        &token_b_program_id,
        &accounts.token_b_mint_key,
        &mut accounts.token_b_mint_account,
        mint_authority_key,
        &treasury_key,
        0,
    );
    (dest_a_key, dest_a_account, dest_b_key, dest_b_account)
}

fn collect_ix(accounts: &SwapAccountInfo, dest_a: &Pubkey, dest_b: &Pubkey) -> Instruction {
    collect_protocol_fees(
        &SWAP_PROGRAM_ID,
        &accounts.swap_key,
        &accounts.authority_key,
        &accounts.token_a_key,
        &accounts.token_b_key,
        dest_a,
        dest_b,
        &accounts.token_a_mint_key,
        &accounts.token_b_mint_key,
        &accounts.config_key,
        &accounts.token_a_program_id,
        &accounts.token_b_program_id,
    )
    .unwrap()
}

#[allow(clippy::too_many_arguments)]
fn run_collect(
    accounts: &mut SwapAccountInfo,
    dest_a_key: &Pubkey,
    dest_a_account: &mut SolanaAccount,
    dest_b_key: &Pubkey,
    dest_b_account: &mut SolanaAccount,
) -> ProgramResult {
    let ix = collect_ix(accounts, dest_a_key, dest_b_key);
    let mut authority_dummy = SolanaAccount::default();
    let mut mint_a_dummy = accounts.token_a_mint_account.clone();
    let mut mint_b_dummy = accounts.token_b_mint_account.clone();
    let mut config_dummy = accounts.config_account.clone();
    let mut token_program_a_dummy = SolanaAccount::default();
    let mut token_program_b_dummy = SolanaAccount::default();
    do_process_instruction(
        ix,
        vec![
            &mut accounts.swap_account,
            &mut authority_dummy,
            &mut accounts.token_a_account,
            &mut accounts.token_b_account,
            dest_a_account,
            dest_b_account,
            &mut mint_a_dummy,
            &mut mint_b_dummy,
            &mut config_dummy,
            &mut token_program_a_dummy,
            &mut token_program_b_dummy,
        ],
    )
}

/// Per-side programs (NOT hardcoded `spl_token::id()`) so this also
/// works unchanged on a mixed-vault fixture (`rb_fixture_mixed`) —
/// behavior-neutral for every existing single-program caller, since
/// `token_a_program_id == token_b_program_id` there.
fn accrue_both_directions(accounts: &mut SwapAccountInfo, user_key: &Pubkey) {
    let swapper_key = Pubkey::new_unique();
    let swap_token_a_key = accounts.token_a_key;
    let swap_token_b_key = accounts.token_b_key;
    let token_a_program_id = accounts.token_a_program_id;
    let token_b_program_id = accounts.token_b_program_id;

    let (user_a_key, mut user_a_account) = mint_token(
        &token_a_program_id,
        &accounts.token_a_mint_key,
        &mut accounts.token_a_mint_account,
        user_key,
        &swapper_key,
        100_000,
    );
    let (user_b_key, mut user_b_account) = mint_token(
        &token_b_program_id,
        &accounts.token_b_mint_key,
        &mut accounts.token_b_mint_account,
        user_key,
        &swapper_key,
        0,
    );
    accounts
        .swap(
            &swapper_key,
            &user_a_key,
            &mut user_a_account,
            &swap_token_a_key,
            &swap_token_b_key,
            &user_b_key,
            &mut user_b_account,
            100_000,
            0,
        )
        .unwrap();

    let (user_b2_key, mut user_b2_account) = mint_token(
        &token_b_program_id,
        &accounts.token_b_mint_key,
        &mut accounts.token_b_mint_account,
        user_key,
        &swapper_key,
        200_000,
    );
    let (user_a2_key, mut user_a2_account) = mint_token(
        &token_a_program_id,
        &accounts.token_a_mint_key,
        &mut accounts.token_a_mint_account,
        user_key,
        &swapper_key,
        0,
    );
    accounts
        .swap(
            &swapper_key,
            &user_b2_key,
            &mut user_b2_account,
            &swap_token_b_key,
            &swap_token_a_key,
            &user_a2_key,
            &mut user_a2_account,
            200_000,
            0,
        )
        .unwrap();
}

/// Mixed-vault pool: vault A runs Token-2022,
/// vault B runs classic SPL — a SUPPORTED, test-pinned shape (the
/// "mixed-pool-token-2022" `test_case` rows above `test_deposit` et
/// al.: `(pool_token_program_id, token_a_program_id, token_b_program_id)
/// = (spl_token_2022, spl_token_2022, spl_token)`).
fn rb_fixture_mixed(token_a_amount: u64, token_b_amount: u64) -> (SwapAccountInfo, Pubkey) {
    let user_key = Pubkey::new_unique();
    let fees = Fees {
        trade_fee_numerator: 1,
        trade_fee_denominator: 10,
        owner_trade_fee_numerator: 1,
        owner_trade_fee_denominator: 10,
        owner_withdraw_fee_numerator: 0,
        owner_withdraw_fee_denominator: 0,
        host_fee_numerator: 0,
        host_fee_denominator: 0,
    };
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(ConstantProductCurve {}),
    };
    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees,
        SwapTransferFees::default(),
        swap_curve,
        token_a_amount,
        token_b_amount,
        &spl_token_2022::id(),
        &spl_token_2022::id(),
        &spl_token::id(),
    );
    accounts.initialize_swap().unwrap();
    (accounts, user_key)
}

#[test]
fn test_collect_moves_exactly_counters_and_zeroes() {
    let (mut accounts, user_key) = rb_fixture(10_000_000, 20_000_000);
    accrue_both_directions(&mut accounts, &user_key);

    let swap_state = SwapVersion::unpack(&accounts.swap_account.data).unwrap();
    let counter_a_before = swap_state.protocol_fees_a();
    let counter_b_before = swap_state.protocol_fees_b();
    assert!(counter_a_before > 0);
    assert!(counter_b_before > 0);

    let vault_a_before =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap().base.amount;
    let vault_b_before =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap().base.amount;

    let (dest_a_key, mut dest_a_account, dest_b_key, mut dest_b_account) =
        treasury_dest_accounts(&mut accounts, &user_key);
    let dest_a_before =
        StateWithExtensions::<Account>::unpack(&dest_a_account.data).unwrap().base.amount;
    let dest_b_before =
        StateWithExtensions::<Account>::unpack(&dest_b_account.data).unwrap().base.amount;

    run_collect(&mut accounts, &dest_a_key, &mut dest_a_account, &dest_b_key, &mut dest_b_account)
        .unwrap();

    let vault_a_after =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap().base.amount;
    let vault_b_after =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap().base.amount;
    let dest_a_after =
        StateWithExtensions::<Account>::unpack(&dest_a_account.data).unwrap().base.amount;
    let dest_b_after =
        StateWithExtensions::<Account>::unpack(&dest_b_account.data).unwrap().base.amount;

    // Conservation, exact.
    assert_eq!(vault_a_after, vault_a_before - counter_a_before);
    assert_eq!(vault_b_after, vault_b_before - counter_b_before);
    assert_eq!(dest_a_after, dest_a_before + counter_a_before);
    assert_eq!(dest_b_after, dest_b_before + counter_b_before);

    // The counters reset.
    let swap_state_after = SwapVersion::unpack(&accounts.swap_account.data).unwrap();
    assert_eq!(swap_state_after.protocol_fees_a(), 0);
    assert_eq!(swap_state_after.protocol_fees_b(), 0);

    // LP neutrality — the arithmetic identity.
    assert_eq!(vault_a_before - counter_a_before, vault_a_after);
    assert_eq!(vault_b_before - counter_b_before, vault_b_after);

    // Quote-parity probe: a twin pool built directly at the POST-COLLECT
    // LP-owned reserves (no counters) must quote an identical probe swap
    // — collect changes NOTHING pool math can see.
    let (mut twin, twin_user) = rb_fixture(vault_a_after, vault_b_after);
    let probe_amount = 10_000u64;
    let quote = |fx: &mut SwapAccountInfo, fx_user: &Pubkey| -> u64 {
        let prober_key = Pubkey::new_unique();
        let (prober_a_key, mut prober_a_account) = mint_token(
            &spl_token::id(),
            &fx.token_a_mint_key,
            &mut fx.token_a_mint_account,
            fx_user,
            &prober_key,
            probe_amount,
        );
        let (prober_b_key, mut prober_b_account) = mint_token(
            &spl_token::id(),
            &fx.token_b_mint_key,
            &mut fx.token_b_mint_account,
            fx_user,
            &prober_key,
            0,
        );
        let fx_token_a_key = fx.token_a_key;
        let fx_token_b_key = fx.token_b_key;
        fx.swap(
            &prober_key,
            &prober_a_key,
            &mut prober_a_account,
            &fx_token_a_key,
            &fx_token_b_key,
            &prober_b_key,
            &mut prober_b_account,
            probe_amount,
            0,
        )
        .unwrap();
        StateWithExtensions::<Account>::unpack(&prober_b_account.data).unwrap().base.amount
    };
    let collected_quote = quote(&mut accounts, &user_key);
    let twin_quote = quote(&mut twin, &twin_user);
    assert_eq!(
        collected_quote, twin_quote,
        "post-collect swap quote must match a fresh pool at the same LP-owned reserves"
    );
}

/// A mixed-vault pool (vault A = Token-2022,
/// vault B = classic SPL) must be fully collectible in ONE call — each
/// side served by its OWN token program. A single shared
/// program could only ever match one side's vault; the other side's
/// `transfer_checked` CPI would dispatch through the wrong token program
/// and fail with `IncorrectProgramId`, reverting the whole instruction and
/// permanently stranding that side's counter (no other instruction can
/// move it either — `lp_owned` excludes it from LP withdraw too).
#[test]
fn test_collect_mixed_vault_programs() {
    let (mut accounts, user_key) = rb_fixture_mixed(10_000_000, 20_000_000);
    accrue_both_directions(&mut accounts, &user_key);

    let swap_state = SwapVersion::unpack(&accounts.swap_account.data).unwrap();
    let counter_a_before = swap_state.protocol_fees_a();
    let counter_b_before = swap_state.protocol_fees_b();
    assert!(counter_a_before > 0);
    assert!(counter_b_before > 0);

    let vault_a_before =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap().base.amount;
    let vault_b_before =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap().base.amount;

    let (dest_a_key, mut dest_a_account, dest_b_key, mut dest_b_account) =
        treasury_dest_accounts(&mut accounts, &user_key);
    let dest_a_before =
        StateWithExtensions::<Account>::unpack(&dest_a_account.data).unwrap().base.amount;
    let dest_b_before =
        StateWithExtensions::<Account>::unpack(&dest_b_account.data).unwrap().base.amount;

    run_collect(&mut accounts, &dest_a_key, &mut dest_a_account, &dest_b_key, &mut dest_b_account)
        .unwrap();

    let vault_a_after =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap().base.amount;
    let vault_b_after =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap().base.amount;
    let dest_a_after =
        StateWithExtensions::<Account>::unpack(&dest_a_account.data).unwrap().base.amount;
    let dest_b_after =
        StateWithExtensions::<Account>::unpack(&dest_b_account.data).unwrap().base.amount;

    // Both-sides invariant: each side debited/credited EXACTLY its own
    // counter, via its own program.
    assert_eq!(vault_a_after, vault_a_before - counter_a_before);
    assert_eq!(vault_b_after, vault_b_before - counter_b_before);
    assert_eq!(dest_a_after, dest_a_before + counter_a_before);
    assert_eq!(dest_b_after, dest_b_before + counter_b_before);

    let swap_state_after = SwapVersion::unpack(&accounts.swap_account.data).unwrap();
    assert_eq!(swap_state_after.protocol_fees_a(), 0);
    assert_eq!(swap_state_after.protocol_fees_b(), 0);
}

/// A caller-supplied token program that does NOT match the side
/// it's paired with must be refused by name (`IncorrectTokenProgramId`)
/// — not by whatever the CPI happens to fail with several steps later.
/// `rb_fixture` is single-program (both sides classic SPL); passing
/// Token-2022 for side A while vault A is actually classic SPL pins the
/// per-side check that guards mixed-vault correctness above.
#[test]
fn test_collect_wrong_side_a_token_program() {
    let (mut accounts, user_key) = rb_fixture(10_000_000, 20_000_000);
    accrue_both_directions(&mut accounts, &user_key);
    let (dest_a_key, mut dest_a_account, dest_b_key, mut dest_b_account) =
        treasury_dest_accounts(&mut accounts, &user_key);

    let ix = collect_protocol_fees(
        &SWAP_PROGRAM_ID,
        &accounts.swap_key,
        &accounts.authority_key,
        &accounts.token_a_key,
        &accounts.token_b_key,
        &dest_a_key,
        &dest_b_key,
        &accounts.token_a_mint_key,
        &accounts.token_b_mint_key,
        &accounts.config_key,
        &spl_token_2022::id(), // WRONG: vault A is actually classic SPL
        &accounts.token_b_program_id,
    )
    .unwrap();
    let mut authority_dummy = SolanaAccount::default();
    let mut mint_a_dummy = accounts.token_a_mint_account.clone();
    let mut mint_b_dummy = accounts.token_b_mint_account.clone();
    let mut config_dummy = accounts.config_account.clone();
    let mut token_program_a_dummy = SolanaAccount::default();
    let mut token_program_b_dummy = SolanaAccount::default();
    let err = do_process_instruction(
        ix,
        vec![
            &mut accounts.swap_account,
            &mut authority_dummy,
            &mut accounts.token_a_account,
            &mut accounts.token_b_account,
            &mut dest_a_account,
            &mut dest_b_account,
            &mut mint_a_dummy,
            &mut mint_b_dummy,
            &mut config_dummy,
            &mut token_program_a_dummy,
            &mut token_program_b_dummy,
        ],
    )
    .unwrap_err();
    assert_eq!(err, SwapError::IncorrectTokenProgramId.into());
}

/// B-side twin of the A-side check above: the second `if *vault_b_info.owner
/// != *token_program_b_info.key` in processor.rs. Same
/// `rb_fixture` (single-program, both sides classic SPL); passing
/// Token-2022 for side B while vault B is actually classic SPL pins the
/// B-side arm of the per-side check.
#[test]
fn test_collect_wrong_side_b_token_program() {
    let (mut accounts, user_key) = rb_fixture(10_000_000, 20_000_000);
    accrue_both_directions(&mut accounts, &user_key);
    let (dest_a_key, mut dest_a_account, dest_b_key, mut dest_b_account) =
        treasury_dest_accounts(&mut accounts, &user_key);

    let ix = collect_protocol_fees(
        &SWAP_PROGRAM_ID,
        &accounts.swap_key,
        &accounts.authority_key,
        &accounts.token_a_key,
        &accounts.token_b_key,
        &dest_a_key,
        &dest_b_key,
        &accounts.token_a_mint_key,
        &accounts.token_b_mint_key,
        &accounts.config_key,
        &accounts.token_a_program_id,
        &spl_token_2022::id(), // WRONG: vault B is actually classic SPL
    )
    .unwrap();
    let mut authority_dummy = SolanaAccount::default();
    let mut mint_a_dummy = accounts.token_a_mint_account.clone();
    let mut mint_b_dummy = accounts.token_b_mint_account.clone();
    let mut config_dummy = accounts.config_account.clone();
    let mut token_program_a_dummy = SolanaAccount::default();
    let mut token_program_b_dummy = SolanaAccount::default();
    let err = do_process_instruction(
        ix,
        vec![
            &mut accounts.swap_account,
            &mut authority_dummy,
            &mut accounts.token_a_account,
            &mut accounts.token_b_account,
            &mut dest_a_account,
            &mut dest_b_account,
            &mut mint_a_dummy,
            &mut mint_b_dummy,
            &mut config_dummy,
            &mut token_program_a_dummy,
            &mut token_program_b_dummy,
        ],
    )
    .unwrap_err();
    assert_eq!(err, SwapError::IncorrectTokenProgramId.into());
}

#[test]
fn test_collect_second_call_moves_zero() {
    let (mut accounts, user_key) = rb_fixture(10_000_000, 20_000_000);
    accrue_both_directions(&mut accounts, &user_key);

    let (dest_a_key, mut dest_a_account, dest_b_key, mut dest_b_account) =
        treasury_dest_accounts(&mut accounts, &user_key);
    run_collect(&mut accounts, &dest_a_key, &mut dest_a_account, &dest_b_key, &mut dest_b_account)
        .unwrap();

    let vault_a_mid =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap().base.amount;
    let vault_b_mid =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap().base.amount;
    let dest_a_mid = StateWithExtensions::<Account>::unpack(&dest_a_account.data).unwrap().base.amount;
    let dest_b_mid = StateWithExtensions::<Account>::unpack(&dest_b_account.data).unwrap().base.amount;

    run_collect(&mut accounts, &dest_a_key, &mut dest_a_account, &dest_b_key, &mut dest_b_account)
        .unwrap();

    let vault_a_after =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap().base.amount;
    let vault_b_after =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap().base.amount;
    let dest_a_after = StateWithExtensions::<Account>::unpack(&dest_a_account.data).unwrap().base.amount;
    let dest_b_after = StateWithExtensions::<Account>::unpack(&dest_b_account.data).unwrap().base.amount;

    assert_eq!(vault_a_after, vault_a_mid);
    assert_eq!(vault_b_after, vault_b_mid);
    assert_eq!(dest_a_after, dest_a_mid);
    assert_eq!(dest_b_after, dest_b_mid);
}

#[test]
fn test_collect_wrong_destination_owner() {
    let (mut accounts, user_key) = rb_fixture(10_000_000, 20_000_000);
    accrue_both_directions(&mut accounts, &user_key);

    let random_key = Pubkey::new_unique();
    let (dest_a_key, mut dest_a_account) = mint_token(
        &spl_token::id(),
        &accounts.token_a_mint_key,
        &mut accounts.token_a_mint_account,
        &user_key,
        &random_key, // NOT the treasury
        0,
    );
    let (_dest_b_key, _dest_b_account, dest_b_key, mut dest_b_account) =
        treasury_dest_accounts(&mut accounts, &user_key);
    let err = run_collect(&mut accounts, &dest_a_key, &mut dest_a_account, &dest_b_key, &mut dest_b_account)
        .unwrap_err();
    assert_eq!(err, SwapError::InvalidTreasuryDestination.into());
}

#[test]
fn test_collect_dest_mint_mismatch() {
    let (mut accounts, user_key) = rb_fixture(10_000_000, 20_000_000);
    accrue_both_directions(&mut accounts, &user_key);

    let treasury_key = accounts.treasury_key;
    // dest_a is a treasury-owned account of MINT B, not mint A.
    let (dest_a_key, mut dest_a_account) = mint_token(
        &spl_token::id(),
        &accounts.token_b_mint_key,
        &mut accounts.token_b_mint_account,
        &user_key,
        &treasury_key,
        0,
    );
    let (_dest_a_key2, _dest_a_account2, dest_b_key, mut dest_b_account) =
        treasury_dest_accounts(&mut accounts, &user_key);
    let err = run_collect(&mut accounts, &dest_a_key, &mut dest_a_account, &dest_b_key, &mut dest_b_account)
        .unwrap_err();
    assert_eq!(err, SwapError::InvalidTreasuryDestination.into());
}

/// A destination that IS a valid treasury account (right
/// owner, right mint) but is referenced under vault_a's OWN key.
#[test]
fn test_collect_dest_is_vault() {
    let (mut accounts, user_key) = rb_fixture(10_000_000, 20_000_000);
    accrue_both_directions(&mut accounts, &user_key);

    let vault_a_key = accounts.token_a_key;
    let treasury_key = accounts.treasury_key;
    let (_real_key, mut fake_dest_account) = mint_token(
        &spl_token::id(),
        &accounts.token_a_mint_key,
        &mut accounts.token_a_mint_account,
        &user_key,
        &treasury_key,
        0,
    );
    let (_dest_a_key, _dest_a_account, dest_b_key, mut dest_b_account) =
        treasury_dest_accounts(&mut accounts, &user_key);
    let err = run_collect(
        &mut accounts,
        &vault_a_key, // dest_a KEY == vault_a's own key
        &mut fake_dest_account,
        &dest_b_key,
        &mut dest_b_account,
    )
    .unwrap_err();
    assert_eq!(err, SwapError::InvalidTreasuryDestination.into());
}

#[test]
fn test_collect_no_config() {
    let (mut accounts, user_key) = rb_fixture(10_000_000, 20_000_000);
    accounts.config_account = SolanaAccount::new(0, ProtocolConfig::LEN, &system_program::id());
    let (dest_a_key, mut dest_a_account, dest_b_key, mut dest_b_account) =
        treasury_dest_accounts(&mut accounts, &user_key);
    let err = run_collect(&mut accounts, &dest_a_key, &mut dest_a_account, &dest_b_key, &mut dest_b_account)
        .unwrap_err();
    assert_eq!(err, SwapError::ConfigNotInitialized.into());
}

/// Property test — pins that no signer gate exists on any meta. No
/// mutant claims this; it IS the assertion that nobody adds one.
#[test]
fn test_collect_permissionless() {
    let (mut accounts, user_key) = rb_fixture(10_000_000, 20_000_000);
    accrue_both_directions(&mut accounts, &user_key);
    let (dest_a_key, mut dest_a_account, dest_b_key, mut dest_b_account) =
        treasury_dest_accounts(&mut accounts, &user_key);
    let ix = collect_ix(&accounts, &dest_a_key, &dest_b_key);
    assert!(
        ix.accounts.iter().all(|m| !m.is_signer),
        "CollectProtocolFees must be permissionless: no meta may require a signature"
    );
    run_collect(&mut accounts, &dest_a_key, &mut dest_a_account, &dest_b_key, &mut dest_b_account)
        .unwrap();
    let dest_a_amount =
        StateWithExtensions::<Account>::unpack(&dest_a_account.data).unwrap().base.amount;
    assert!(dest_a_amount > 0);
}

#[test]
fn test_collect_wrong_vault() {
    let (mut accounts, user_key) = rb_fixture(10_000_000, 20_000_000);
    accrue_both_directions(&mut accounts, &user_key);

    let attacker_key = Pubkey::new_unique();
    let (attacker_vault_key, mut attacker_vault_account) = mint_token(
        &spl_token::id(),
        &accounts.token_a_mint_key,
        &mut accounts.token_a_mint_account,
        &user_key,
        &attacker_key,
        0,
    );
    let (dest_a_key, mut dest_a_account, dest_b_key, mut dest_b_account) =
        treasury_dest_accounts(&mut accounts, &user_key);
    let ix = collect_protocol_fees(
        &SWAP_PROGRAM_ID,
        &accounts.swap_key,
        &accounts.authority_key,
        &attacker_vault_key,
        &accounts.token_b_key,
        &dest_a_key,
        &dest_b_key,
        &accounts.token_a_mint_key,
        &accounts.token_b_mint_key,
        &accounts.config_key,
        &accounts.token_a_program_id,
        &accounts.token_b_program_id,
    )
    .unwrap();
    let mut authority_dummy = SolanaAccount::default();
    let mut mint_a_dummy = accounts.token_a_mint_account.clone();
    let mut mint_b_dummy = accounts.token_b_mint_account.clone();
    let mut config_dummy = accounts.config_account.clone();
    let mut token_program_a_dummy = SolanaAccount::default();
    let mut token_program_b_dummy = SolanaAccount::default();
    let err = do_process_instruction(
        ix,
        vec![
            &mut accounts.swap_account,
            &mut authority_dummy,
            &mut attacker_vault_account,
            &mut accounts.token_b_account,
            &mut dest_a_account,
            &mut dest_b_account,
            &mut mint_a_dummy,
            &mut mint_b_dummy,
            &mut config_dummy,
            &mut token_program_a_dummy,
            &mut token_program_b_dummy,
        ],
    )
    .unwrap_err();
    assert_eq!(err, SwapError::IncorrectSwapAccount.into());
}

/// The design's headline: retroactivity by live read — collect ALWAYS
/// pays whoever `config.treasury` names NOW, never a cached value.
#[test]
fn test_collect_respects_retarget() {
    let (mut accounts, user_key) = rb_fixture(10_000_000, 20_000_000);
    accrue_both_directions(&mut accounts, &user_key);

    let (old_dest_a_key, mut old_dest_a_account, old_dest_b_key, mut old_dest_b_account) =
        treasury_dest_accounts(&mut accounts, &user_key);

    let new_treasury_key = Pubkey::new_unique();
    let ix = set_treasury(
        &SWAP_PROGRAM_ID,
        &accounts.config_key,
        &accounts.admin_key,
        SetTreasury { treasury: new_treasury_key },
    )
    .unwrap();
    let mut admin_dummy = SolanaAccount::default();
    do_process_instruction(ix, vec![&mut accounts.config_account, &mut admin_dummy]).unwrap();

    // Destinations owned by the old treasury are refused now.
    let err = run_collect(
        &mut accounts,
        &old_dest_a_key,
        &mut old_dest_a_account,
        &old_dest_b_key,
        &mut old_dest_b_account,
    )
    .unwrap_err();
    assert_eq!(err, SwapError::InvalidTreasuryDestination.into());

    // Destinations owned by the new treasury succeed.
    let (new_dest_a_key, mut new_dest_a_account) = mint_token(
        &spl_token::id(),
        &accounts.token_a_mint_key,
        &mut accounts.token_a_mint_account,
        &user_key,
        &new_treasury_key,
        0,
    );
    let (new_dest_b_key, mut new_dest_b_account) = mint_token(
        &spl_token::id(),
        &accounts.token_b_mint_key,
        &mut accounts.token_b_mint_account,
        &user_key,
        &new_treasury_key,
        0,
    );
    run_collect(
        &mut accounts,
        &new_dest_a_key,
        &mut new_dest_a_account,
        &new_dest_b_key,
        &mut new_dest_b_account,
    )
    .unwrap();
}

fn rb_fixture_token2022_fee(token_a_amount: u64, token_b_amount: u64) -> (SwapAccountInfo, Pubkey) {
    let user_key = Pubkey::new_unique();
    let fees = Fees {
        trade_fee_numerator: 1,
        trade_fee_denominator: 10,
        owner_trade_fee_numerator: 1,
        owner_trade_fee_denominator: 10,
        owner_withdraw_fee_numerator: 0,
        owner_withdraw_fee_denominator: 0,
        host_fee_numerator: 0,
        host_fee_denominator: 0,
    };
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(ConstantProductCurve {}),
    };
    let transfer_fees = SwapTransferFees {
        token_a: TransferFee {
            epoch: 0.into(),
            transfer_fee_basis_points: 100.into(),
            maximum_fee: 1_000_000_000.into(),
        },
        token_b: TransferFee::default(),
    };
    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees,
        transfer_fees,
        swap_curve,
        token_a_amount,
        token_b_amount,
        &spl_token_2022::id(),
        &spl_token_2022::id(),
        &spl_token_2022::id(),
    );
    accounts.initialize_swap().unwrap();
    (accounts, user_key)
}

#[test]
fn test_collect_token2022_fee_mint() {
    let (mut accounts, user_key) = rb_fixture_token2022_fee(10_000_000, 20_000_000);
    let swapper_key = Pubkey::new_unique();
    let swap_token_a_key = accounts.token_a_key;
    let swap_token_b_key = accounts.token_b_key;
    let (user_a_key, mut user_a_account) = mint_token(
        &spl_token_2022::id(),
        &accounts.token_a_mint_key,
        &mut accounts.token_a_mint_account,
        &user_key,
        &swapper_key,
        100_000,
    );
    let (user_b_key, mut user_b_account) = mint_token(
        &spl_token_2022::id(),
        &accounts.token_b_mint_key,
        &mut accounts.token_b_mint_account,
        &user_key,
        &swapper_key,
        0,
    );
    accounts
        .swap(
            &swapper_key,
            &user_a_key,
            &mut user_a_account,
            &swap_token_a_key,
            &swap_token_b_key,
            &user_b_key,
            &mut user_b_account,
            100_000,
            0,
        )
        .unwrap();

    let swap_state = SwapVersion::unpack(&accounts.swap_account.data).unwrap();
    let counter_a = swap_state.protocol_fees_a();
    assert!(counter_a > 0);

    let vault_a_before =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap().base.amount;

    let treasury_key = accounts.treasury_key;
    let (dest_a_key, mut dest_a_account) = mint_token(
        &spl_token_2022::id(),
        &accounts.token_a_mint_key,
        &mut accounts.token_a_mint_account,
        &user_key,
        &treasury_key,
        0,
    );
    let (dest_b_key, mut dest_b_account) = mint_token(
        &spl_token_2022::id(),
        &accounts.token_b_mint_key,
        &mut accounts.token_b_mint_account,
        &user_key,
        &treasury_key,
        0,
    );
    let dest_a_before =
        StateWithExtensions::<Account>::unpack(&dest_a_account.data).unwrap().base.amount;

    run_collect(&mut accounts, &dest_a_key, &mut dest_a_account, &dest_b_key, &mut dest_b_account)
        .unwrap();

    let vault_a_after =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap().base.amount;
    let dest_a_after =
        StateWithExtensions::<Account>::unpack(&dest_a_account.data).unwrap().base.amount;

    // Vault debit is EXACTLY the counter — a transfer fee never touches it.
    assert_eq!(vault_a_after, vault_a_before - counter_a);

    // Treasury's CREDIT is shaved by the epoch fee.
    let mint_a_data = accounts.token_a_mint_account.data.clone();
    let mint_a = StateWithExtensions::<Mint>::unpack(&mint_a_data).unwrap();
    let fee_config = mint_a.get_extension::<TransferFeeConfig>().unwrap();
    let epoch_fee = fee_config.calculate_epoch_fee(0, counter_a).unwrap();
    assert!(epoch_fee > 0, "fixture must actually exercise a nonzero fee");
    assert_eq!(dest_a_after, dest_a_before + counter_a - epoch_fee);

    let swap_state_after = SwapVersion::unpack(&accounts.swap_account.data).unwrap();
    assert_eq!(swap_state_after.protocol_fees_a(), 0);
}

fn assert_vault_equals_lp_owned_plus_counter(accounts: &SwapAccountInfo) {
    let swap_state = SwapVersion::unpack(&accounts.swap_account.data).unwrap();
    let vault_a =
        StateWithExtensions::<Account>::unpack(&accounts.token_a_account.data).unwrap().base.amount;
    let vault_b =
        StateWithExtensions::<Account>::unpack(&accounts.token_b_account.data).unwrap().base.amount;
    let counter_a = swap_state.protocol_fees_a();
    let counter_b = swap_state.protocol_fees_b();
    // `checked_sub` panics (via unwrap) if the invariant `counter <=
    // vault` is ever violated — that panic IS the assertion.
    let lp_owned_a = vault_a.checked_sub(counter_a).unwrap();
    let lp_owned_b = vault_b.checked_sub(counter_b).unwrap();
    assert_eq!(vault_a, lp_owned_a + counter_a);
    assert_eq!(vault_b, lp_owned_b + counter_b);
}

#[test]
fn test_collect_then_swap_then_collect() {
    let (mut accounts, user_key) = rb_fixture(10_000_000, 20_000_000);
    let swapper_key = Pubkey::new_unique();
    let swap_token_a_key = accounts.token_a_key;
    let swap_token_b_key = accounts.token_b_key;

    let do_swap_a_to_b = |accounts: &mut SwapAccountInfo, amount: u64| {
        let (ua, mut ua_acc) = mint_token(
            &spl_token::id(),
            &accounts.token_a_mint_key,
            &mut accounts.token_a_mint_account,
            &user_key,
            &swapper_key,
            amount,
        );
        let (ub, mut ub_acc) = mint_token(
            &spl_token::id(),
            &accounts.token_b_mint_key,
            &mut accounts.token_b_mint_account,
            &user_key,
            &swapper_key,
            0,
        );
        accounts
            .swap(&swapper_key, &ua, &mut ua_acc, &swap_token_a_key, &swap_token_b_key, &ub, &mut ub_acc, amount, 0)
            .unwrap();
    };
    let do_swap_b_to_a = |accounts: &mut SwapAccountInfo, amount: u64| {
        let (ub, mut ub_acc) = mint_token(
            &spl_token::id(),
            &accounts.token_b_mint_key,
            &mut accounts.token_b_mint_account,
            &user_key,
            &swapper_key,
            amount,
        );
        let (ua, mut ua_acc) = mint_token(
            &spl_token::id(),
            &accounts.token_a_mint_key,
            &mut accounts.token_a_mint_account,
            &user_key,
            &swapper_key,
            0,
        );
        accounts
            .swap(&swapper_key, &ub, &mut ub_acc, &swap_token_b_key, &swap_token_a_key, &ua, &mut ua_acc, amount, 0)
            .unwrap();
    };

    do_swap_a_to_b(&mut accounts, 100_000);
    assert_vault_equals_lp_owned_plus_counter(&accounts);

    do_swap_b_to_a(&mut accounts, 150_000);
    assert_vault_equals_lp_owned_plus_counter(&accounts);

    let (dest_a_key, mut dest_a_account, dest_b_key, mut dest_b_account) =
        treasury_dest_accounts(&mut accounts, &user_key);
    run_collect(&mut accounts, &dest_a_key, &mut dest_a_account, &dest_b_key, &mut dest_b_account)
        .unwrap();
    assert_vault_equals_lp_owned_plus_counter(&accounts);

    do_swap_a_to_b(&mut accounts, 80_000);
    assert_vault_equals_lp_owned_plus_counter(&accounts);

    run_collect(&mut accounts, &dest_a_key, &mut dest_a_account, &dest_b_key, &mut dest_b_account)
        .unwrap();
    assert_vault_equals_lp_owned_plus_counter(&accounts);
}

// =======================================================================
// Audit hardening: the permanent LP floor, the
// single-sided exact-out refusal at the reserve, no deposit at supply 0,
// and the pool authority is never the user transfer authority.
// =======================================================================

/// Sets the LP mint supply and the creator-held LP account to `supply`
/// by state surgery (the pool is built over plain spl-token).
fn set_lp_supply(accounts: &mut SwapAccountInfo, supply: u64) {
    let mut mint = Mint::unpack(&accounts.pool_mint_account.data).unwrap();
    mint.supply = supply;
    Mint::pack(mint, &mut accounts.pool_mint_account.data).unwrap();
    let mut lp = Account::unpack(&accounts.pool_token_account.data).unwrap();
    lp.amount = supply;
    Account::pack(lp, &mut accounts.pool_token_account.data).unwrap();
}

fn lp_supply(accounts: &SwapAccountInfo) -> u64 {
    StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data)
        .unwrap()
        .base
        .supply
}

/// A 0.30% pool of 10,000 USDC against about $10,000
/// of SOL, all LP held by one key (the launch vault). A single-sided
/// withdrawal of 9,985 to 10,000 USDC used to burn the whole supply and
/// leave the SOL behind. It is now refused and nothing moves; 9,984 USDC
/// still works and leaves far more than the floor.
#[test]
fn test_scenario_c_near_full_single_sided_withdraw_is_refused() {
    let user_key = Pubkey::new_unique();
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
    let usdc = 10_000_000_000u64; // 10,000 USDC at 6 decimals
    let sol = 100_000_000_000u64; // 100 SOL at 9 decimals, about $10,000
    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees,
        SwapTransferFees::default(),
        SwapCurve {
            curve_type: CurveType::ConstantProduct,
            calculator: Arc::new(ConstantProductCurve {}),
        },
        usdc,
        sol,
        &spl_token::id(),
        &spl_token::id(),
        &spl_token::id(),
    );
    accounts.initialize_swap().unwrap();
    let supply_before = lp_supply(&accounts);
    assert_eq!(supply_before, 1_000_000_000 - MINIMUM_LP_SUPPLY);

    // 9,985, 9,990 and the whole 10,000 USDC: all refused.
    for request in [9_985_000_000u64, 9_990_000_000, usdc] {
        let (a_key, mut a_account, _b_key, _b_account, _pk, _pa) =
            accounts.setup_token_accounts(&user_key, &user_key, 0, 0, 0);
        let pool_key = accounts.pool_token_key;
        let mut pool_account = accounts.pool_token_account.clone();
        let result = accounts.withdraw_single_token_type_exact_amount_out(
            &user_key,
            &pool_key,
            &mut pool_account,
            &a_key,
            &mut a_account,
            request,
            u64::MAX,
        );
        assert_eq!(
            result,
            Err(SwapError::ZeroTradingTokens.into()),
            "request {request} must be refused"
        );
        assert_eq!(lp_supply(&accounts), supply_before, "nothing may be burned");
        let got = StateWithExtensions::<Account>::unpack(&a_account.data)
            .unwrap()
            .base
            .amount;
        assert_eq!(got, 0, "nothing may be paid out");
    }

    // 9,984 USDC still works and leaves about 1% of the supply.
    let (a_key, mut a_account, _b_key, _b_account, _pk, _pa) =
        accounts.setup_token_accounts(&user_key, &user_key, 0, 0, 0);
    let pool_key = accounts.pool_token_key;
    let mut pool_account = accounts.pool_token_account.clone();
    accounts
        .withdraw_single_token_type_exact_amount_out(
            &user_key,
            &pool_key,
            &mut pool_account,
            &a_key,
            &mut a_account,
            9_984_000_000,
            u64::MAX,
        )
        .unwrap();
    let left = lp_supply(&accounts);
    assert!(left >= MINIMUM_LP_SUPPLY);
    assert!(left < supply_before / 50, "about 1% is left, got {left}");
    let got = StateWithExtensions::<Account>::unpack(&a_account.data)
        .unwrap()
        .base
        .amount;
    assert_eq!(got, 9_984_000_000);
}

/// The curve itself refuses once the fee-grossed amount reaches the
/// reserve, instead of charging the whole supply.
#[test]
fn test_curve_single_sided_exact_out_refuses_at_the_reserve() {
    use crate::curve::constant_product::withdraw_single_token_type_exact_out as exact_out;
    let supply = 1_000_000_000u128;
    // At and above the reserve: None.
    for request in [1_000_000u128, 1_000_001] {
        assert_eq!(
            exact_out(
                request,
                1_000_000,
                5_000_000,
                supply,
                TradeDirection::AtoB,
                RoundDirection::Ceiling
            ),
            None
        );
    }
    // Just below the reserve: a real, large price, never more than the
    // supply.
    let burn = exact_out(
        999_999,
        1_000_000,
        5_000_000,
        supply,
        TradeDirection::AtoB,
        RoundDirection::Ceiling,
    )
    .unwrap();
    assert!(burn > 0 && burn <= supply);
}

#[test]
fn test_effective_lp_supply_helper() {
    assert_eq!(Processor::effective_lp_supply(0), u128::from(MINIMUM_LP_SUPPLY));
    assert_eq!(
        Processor::effective_lp_supply(u64::MAX),
        u128::from(u64::MAX) + u128::from(MINIMUM_LP_SUPPLY)
    );
}

/// WithdrawAll: the whole minted supply can be redeemed (the locked units
/// stay in the pool), and one more unit than exists cannot.
#[test]
fn test_withdraw_all_whole_minted_supply() {
    let (mut accounts, user_key) = rb_fixture(1_000_000, 2_000_000);
    let supply = lp_supply(&accounts);
    let (a_key, mut a_account, b_key, mut b_account, _pk, _pa) =
        accounts.setup_token_accounts(&user_key, &Pubkey::new_unique(), 0, 0, 0);
    let pool_key = accounts.pool_token_key;
    let mut pool_account = accounts.pool_token_account.clone();
    assert!(accounts
        .withdraw_all_token_types(
            &user_key, &pool_key, &mut pool_account, &a_key, &mut a_account, &b_key,
            &mut b_account, supply + 1, 0, 0,
        )
        .is_err());
    assert_eq!(lp_supply(&accounts), supply);
    accounts
        .withdraw_all_token_types(
            &user_key, &pool_key, &mut pool_account, &a_key, &mut a_account, &b_key,
            &mut b_account, supply, 0, 0,
        )
        .unwrap();
    assert_eq!(lp_supply(&accounts), 0);
}

/// WithdrawSingle prices on the effective supply: the same request burns
/// slightly fewer LP than it would against the minted supply alone.
#[test]
fn test_withdraw_single_prices_on_effective_supply() {
    let (mut accounts, user_key) = rb_fixture(1_000_000, 2_000_000);
    set_lp_supply(&mut accounts, 1_500);
    let (lp_a, lp_b) = lp_reserves(&accounts);
    let fees = accounts.fees.clone();
    let curve = accounts.swap_curve.clone();
    let eff = effective_supply(&accounts);
    assert_eq!(eff, 2_500);
    let want = curve
        .withdraw_single_token_type_exact_out(
            100_000, lp_a, lp_b, eff, TradeDirection::AtoB, &fees,
        )
        .unwrap()
        .0;
    let (a_key, mut a_account, _b_key, _b_account, _pk, _pa) =
        accounts.setup_token_accounts(&user_key, &user_key, 0, 0, 0);
    let pool_key = accounts.pool_token_key;
    let mut pool_account = accounts.pool_token_account.clone();
    accounts
        .withdraw_single_token_type_exact_amount_out(
            &user_key, &pool_key, &mut pool_account, &a_key, &mut a_account, 100_000,
            want as u64,
        )
        .unwrap();
    assert_eq!(u128::from(1_500u64) - u128::from(lp_supply(&accounts)), want);
}

/// A pool whose minted LP supply is 0 (holders burned it outside the
/// program) still takes deposits, priced on the effective supply: the
/// locked units make the supply 1,000, never 0.
#[test]
fn test_deposits_priced_on_effective_supply_at_zero_minted() {
    let (mut accounts, user_key) = rb_fixture(1_000_000, 2_000_000);
    set_lp_supply(&mut accounts, 0);
    let depositor = Pubkey::new_unique();

    let (a_key, mut a_account, b_key, mut b_account, pool_key, mut pool_account) =
        accounts.setup_token_accounts(&user_key, &depositor, 1_000_000, 2_000_000, 0);
    // 500 of 1,000 effective LP is half the reserves, rounded up.
    accounts
        .deposit_all_token_types(
            &depositor, &a_key, &mut a_account, &b_key, &mut b_account, &pool_key,
            &mut pool_account, 500, 1_000_000, 2_000_000,
        )
        .unwrap();
    assert_eq!(lp_supply(&accounts), 500);
    assert_eq!(token_amount(&a_account), 500_000);
    assert_eq!(token_amount(&b_account), 1_000_000);
}

/// One instruction of each kind that moves a user's tokens or burns a
/// user's LP, with `user` as the user transfer authority and fresh
/// random keys everywhere else.
fn user_instructions(
    pool_authority: &Pubkey,
    user: &Pubkey,
) -> Vec<(&'static str, Instruction)> {
    let tp = spl_token::id();
    let k = || Pubkey::new_unique();
    vec![
        (
            "Swap",
            swap(
                &SWAP_PROGRAM_ID, &tp, &tp, &tp, &k(), pool_authority, user, &k(), &k(),
                &k(), &k(), &k(), &k(), &k(),
                Swap { amount_in: 1, minimum_amount_out: 0 },
            )
            .unwrap(),
        ),
        (
            "SwapExactOut",
            swap_exact_out(
                &SWAP_PROGRAM_ID, &tp, &tp, &tp, &k(), pool_authority, user, &k(), &k(),
                &k(), &k(), &k(), &k(), &k(),
                SwapExactOut { amount_out: 1, maximum_amount_in: 1 },
            )
            .unwrap(),
        ),
        (
            "DepositAllTokenTypes",
            deposit_all_token_types(
                &SWAP_PROGRAM_ID, &tp, &tp, &tp, &k(), pool_authority, user, &k(), &k(),
                &k(), &k(), &k(), &k(), &k(), &k(),
                DepositAllTokenTypes {
                    pool_token_amount: 1,
                    maximum_token_a_amount: 1,
                    maximum_token_b_amount: 1,
                },
            )
            .unwrap(),
        ),
        (
            "WithdrawAllTokenTypes",
            withdraw_all_token_types(
                &SWAP_PROGRAM_ID, &tp, &tp, &tp, &k(), pool_authority, user, &k(), &k(),
                &k(), &k(), &k(), &k(), &k(), &k(),
                WithdrawAllTokenTypes {
                    pool_token_amount: 1,
                    minimum_token_a_amount: 0,
                    minimum_token_b_amount: 0,
                },
            )
            .unwrap(),
        ),
        (
            "DepositSingleTokenTypeExactAmountIn",
            deposit_single_token_type_exact_amount_in(
                &SWAP_PROGRAM_ID, &tp, &tp, &k(), pool_authority, user, &k(), &k(), &k(),
                &k(), &k(), &k(),
                DepositSingleTokenTypeExactAmountIn {
                    source_token_amount: 1,
                    minimum_pool_token_amount: 0,
                },
            )
            .unwrap(),
        ),
        (
            "WithdrawSingleTokenTypeExactAmountOut",
            withdraw_single_token_type_exact_amount_out(
                &SWAP_PROGRAM_ID, &tp, &tp, &k(), pool_authority, user, &k(), &k(), &k(),
                &k(), &k(), &k(),
                WithdrawSingleTokenTypeExactAmountOut {
                    destination_token_amount: 1,
                    maximum_pool_token_amount: 1,
                },
            )
            .unwrap(),
        ),
    ]
}

/// The delegate exploit: a victim approves the pool authority as
/// delegate on their token A account; a Swap that names the pool
/// authority as the user transfer authority must be refused and the
/// victim's balance must not move.
#[test]
fn test_victim_delegate_to_pool_authority_cannot_be_spent_by_swap() {
    let (mut accounts, user_key) = rb_fixture(10_000_000, 20_000_000);
    let victim_key = Pubkey::new_unique();
    let attacker_key = Pubkey::new_unique();
    let swap_token_a_key = accounts.token_a_key;
    let swap_token_b_key = accounts.token_b_key;
    let authority_key = accounts.authority_key;

    let (victim_a_key, mut victim_a_account) = mint_token(
        &spl_token::id(),
        &accounts.token_a_mint_key,
        &mut accounts.token_a_mint_account,
        &user_key,
        &victim_key,
        100,
    );
    let (attacker_b_key, mut attacker_b_account) = mint_token(
        &spl_token::id(),
        &accounts.token_b_mint_key,
        &mut accounts.token_b_mint_account,
        &user_key,
        &attacker_key,
        0,
    );
    // The victim approves the pool authority as delegate for 100 units.
    do_process_instruction(
        approve(
            &spl_token::id(),
            &victim_a_key,
            &authority_key,
            &victim_key,
            &[],
            100,
        )
        .unwrap(),
        vec![
            &mut victim_a_account,
            &mut SolanaAccount::default(),
            &mut SolanaAccount::default(),
        ],
    )
    .unwrap();

    let (source_mint_key, mut source_mint_account) = accounts.get_token_mint(&swap_token_a_key);
    let (destination_mint_key, mut destination_mint_account) =
        accounts.get_token_mint(&swap_token_b_key);
    let mut swap_source_account = accounts.get_token_account(&swap_token_a_key).clone();
    let mut swap_destination_account = accounts.get_token_account(&swap_token_b_key).clone();
    let tp = spl_token::id();
    let result = do_process_instruction(
        swap(
            &SWAP_PROGRAM_ID,
            &tp,
            &tp,
            &accounts.pool_token_program_id,
            &accounts.swap_key,
            &authority_key,
            &authority_key,
            &victim_a_key,
            &swap_token_a_key,
            &swap_token_b_key,
            &attacker_b_key,
            &accounts.pool_mint_key,
            &source_mint_key,
            &destination_mint_key,
            Swap { amount_in: 100, minimum_amount_out: 0 },
        )
        .unwrap(),
        vec![
            &mut accounts.swap_account,
            &mut SolanaAccount::default(),
            &mut SolanaAccount::default(),
            &mut victim_a_account,
            &mut swap_source_account,
            &mut swap_destination_account,
            &mut attacker_b_account,
            &mut accounts.pool_mint_account,
            &mut source_mint_account,
            &mut destination_mint_account,
            &mut SolanaAccount::default(),
            &mut SolanaAccount::default(),
            &mut SolanaAccount::default(),
        ],
    );
    assert_eq!(result, Err(SwapError::InvalidInput.into()));
    let victim = StateWithExtensions::<Account>::unpack(&victim_a_account.data).unwrap();
    assert_eq!(victim.base.amount, 100, "the victim's balance must not move");
    let attacker = StateWithExtensions::<Account>::unpack(&attacker_b_account.data).unwrap();
    assert_eq!(attacker.base.amount, 0);
}

/// Each instruction that moves a user's tokens or burns a user's LP
/// refuses the pool authority as the user transfer authority. The check
/// runs before any account is read, so empty accounts are enough; the
/// control run with an ordinary authority must NOT give `InvalidInput`.
#[test]
fn test_pool_authority_is_refused_as_user_transfer_authority() {
    let pool_authority = Pubkey::new_unique();
    let run = |ix: Instruction| -> ProgramResult {
        let mut store: Vec<SolanaAccount> =
            ix.accounts.iter().map(|_| SolanaAccount::default()).collect();
        do_process_instruction(ix, store.iter_mut().collect())
    };
    let refused = user_instructions(&pool_authority, &pool_authority);
    let control = user_instructions(&pool_authority, &Pubkey::new_unique());
    assert_eq!(refused.len(), 6);
    for ((name, bad), (_, good)) in refused.into_iter().zip(control) {
        assert_eq!(
            run(bad),
            Err(SwapError::InvalidInput.into()),
            "{name}: the pool authority must be refused as the user transfer authority"
        );
        assert_ne!(
            run(good),
            Err(SwapError::InvalidInput.into()),
            "{name}: an ordinary user transfer authority must not hit the refusal"
        );
    }
}
// =======================================================================
// Audit hardening: the virtual LP lock and Token-2022
// outgoing transfer fees. `effective supply = mint supply +
// MINIMUM_LP_SUPPLY`: the locked units are counted, never minted.
// =======================================================================

fn token_amount(account: &SolanaAccount) -> u64 {
    StateWithExtensions::<Account>::unpack(&account.data)
        .unwrap()
        .base
        .amount
}

/// Effective LP supply the program prices on.
fn effective_supply(accounts: &SwapAccountInfo) -> u128 {
    u128::from(lp_supply(accounts)) + u128::from(MINIMUM_LP_SUPPLY)
}

/// LP-owned reserves (vault minus the protocol-fee counter) of both sides.
fn lp_reserves(accounts: &SwapAccountInfo) -> (u128, u128) {
    let state = SwapVersion::unpack(&accounts.swap_account.data).unwrap();
    (
        u128::from(token_amount(&accounts.token_a_account) - state.protocol_fees_a()),
        u128::from(token_amount(&accounts.token_b_account) - state.protocol_fees_b()),
    )
}

/// Burns LP straight through the token program, as the holder may.
fn burn_lp_directly(accounts: &mut SwapAccountInfo, owner: &Pubkey, amount: u64) {
    let ix = spl_token_2022::instruction::burn(
        &accounts.pool_token_program_id,
        &accounts.pool_token_key,
        &accounts.pool_mint_key,
        owner,
        &[],
        amount,
    )
    .unwrap();
    do_process_instruction(
        ix,
        vec![
            &mut accounts.pool_token_account,
            &mut accounts.pool_mint_account,
            &mut SolanaAccount::default(),
        ],
    )
    .unwrap();
}

/// The creator burns every LP unit that was ever minted. The
/// canonical address still cannot be re-created, and deposits still work,
/// priced on the effective supply.
#[test]
fn test_direct_lp_burn_cannot_close_canonical_pool() {
    let (mut accounts, user_key) = rb_fixture(1_000_000, 2_000_000);
    let minted = lp_supply(&accounts);
    assert_eq!(
        u128::from(minted) + u128::from(MINIMUM_LP_SUPPLY),
        INITIAL_SWAP_POOL_AMOUNT,
        "the lock is counted but never minted"
    );
    burn_lp_directly(&mut accounts, &user_key, minted);
    assert_eq!(lp_supply(&accounts), 0);

    // The tuple stays taken.
    assert_eq!(
        accounts.initialize_swap(),
        Err(SwapError::AlreadyInUse.into())
    );

    // A single-sided deposit still works and mints LP.
    let depositor = Pubkey::new_unique();
    let (a_key, mut a_account, b_key, mut b_account, lp_key, mut lp_account) =
        accounts.setup_token_accounts(&user_key, &depositor, 1_000_000, 2_000_000, 0);
    accounts
        .deposit_single_token_type_exact_amount_in(
            &depositor, &a_key, &mut a_account, &lp_key, &mut lp_account, 10_000, 0,
        )
        .unwrap();
    let after_single = token_amount(&lp_account);
    assert!(after_single > 0);
    assert_eq!(lp_supply(&accounts), after_single);

    // And so does a balanced deposit.
    accounts
        .deposit_all_token_types(
            &depositor, &a_key, &mut a_account, &b_key, &mut b_account, &lp_key,
            &mut lp_account, 100, u64::MAX, u64::MAX,
        )
        .unwrap();
    assert_eq!(token_amount(&lp_account), after_single + 100);
}

/// The locked units are not in any account, so nobody can burn
/// or withdraw them. Redeeming every minted LP leaves exactly the locked
/// share of the reserves in the vaults; one more LP cannot be spent.
#[test]
fn test_locked_lp_never_withdrawable() {
    let (mut accounts, user_key) = rb_fixture(1_000_000_000, 2_000_000_000);
    let minted = lp_supply(&accounts);
    let (a_key, mut a_account, b_key, mut b_account, _pk, _pa) =
        accounts.setup_token_accounts(&user_key, &user_key, 0, 0, 0);
    let pool_key = accounts.pool_token_key;
    let mut pool_account = accounts.pool_token_account.clone();
    accounts
        .withdraw_all_token_types(
            &user_key, &pool_key, &mut pool_account, &a_key, &mut a_account, &b_key,
            &mut b_account, minted, 0, 0,
        )
        .unwrap();
    assert_eq!(lp_supply(&accounts), 0);
    // 1,000 of 1,000,000,000 effective LP: 1/1e6 of each reserve stays.
    assert_eq!(token_amount(&accounts.token_a_account), 1_000);
    assert_eq!(token_amount(&accounts.token_b_account), 2_000);
    assert_eq!(token_amount(&a_account), 1_000_000_000 - 1_000);
    assert_eq!(token_amount(&b_account), 2_000_000_000 - 2_000);

    // Nobody holds any LP: one more unit cannot be burned.
    assert!(accounts
        .withdraw_all_token_types(
            &user_key, &pool_key, &mut pool_account, &a_key, &mut a_account, &b_key,
            &mut b_account, 1, 0, 0,
        )
        .is_err());
    assert_eq!(token_amount(&accounts.token_a_account), 1_000);
    assert_eq!(token_amount(&accounts.token_b_account), 2_000);
}

/// Classic-SPL results do not move: the exact-out swap and both
/// withdrawals pay exactly the curve's number, with no transfer-fee gross-up.
#[test]
fn test_classic_spl_results_unchanged_by_fee_handling() {
    let (mut accounts, user_key) = rb_fixture(10_000_000, 20_000_000);
    let (lp_a, lp_b) = lp_reserves(&accounts);
    let fees = accounts.fees.clone();
    let curve = accounts.swap_curve.clone();
    let swapper = Pubkey::new_unique();
    let (a_key, mut a_account, b_key, mut b_account, _pk, _pa) =
        accounts.setup_token_accounts(&user_key, &swapper, 5_000_000, 5_000_000, 0);
    let (sa, sb) = (accounts.token_a_key, accounts.token_b_key);

    // Exact-out B -> A: the user gets exactly `amount_out`, and pays what
    // the curve says.
    let want = curve
        .swap_for_exact_out(10_000, lp_b, lp_a, TradeDirection::BtoA, &fees)
        .unwrap();
    accounts
        .swap_exact_out(
            &swapper, &b_key, &mut b_account, &sb, &sa, &a_key, &mut a_account, 10_000,
            u64::MAX,
        )
        .unwrap();
    let paid = 5_000_000 - token_amount(&b_account);
    assert_eq!(token_amount(&a_account), 5_010_000);
    assert_eq!(u128::from(paid), want.source_amount_swapped);
    assert_eq!(want.destination_amount_swapped, 10_000);

    // WithdrawAll pays the curve floor on the effective supply.
    let (lp_a, lp_b) = lp_reserves(&accounts);
    let eff = effective_supply(&accounts);
    let burn = 100_000_000u64;
    let want = curve
        .calculator
        .pool_tokens_to_trading_tokens(u128::from(burn), eff, lp_a, lp_b, RoundDirection::Floor)
        .unwrap();
    let (wa_key, mut wa, wb_key, mut wb, _pk, _pa) =
        accounts.setup_token_accounts(&user_key, &user_key, 0, 0, 0);
    let pool_key = accounts.pool_token_key;
    let mut pool_account = accounts.pool_token_account.clone();
    accounts
        .withdraw_all_token_types(
            &user_key, &pool_key, &mut pool_account, &wa_key, &mut wa, &wb_key, &mut wb, burn,
            want.token_a_amount as u64, want.token_b_amount as u64,
        )
        .unwrap();
    assert_eq!(u128::from(token_amount(&wa)), want.token_a_amount);
    assert_eq!(u128::from(token_amount(&wb)), want.token_b_amount);

    // WithdrawSingle pays exactly the requested amount.
    let (lp_a, lp_b) = lp_reserves(&accounts);
    let eff = effective_supply(&accounts);
    let burn_single = curve
        .withdraw_single_token_type_exact_out(
            50_000, lp_a, lp_b, eff, TradeDirection::AtoB, &fees,
        )
        .unwrap()
        .0;
    let before = token_amount(&wa);
    accounts
        .withdraw_single_token_type_exact_amount_out(
            &user_key, &pool_key, &mut pool_account, &wa_key, &mut wa, 50_000,
            burn_single as u64,
        )
        .unwrap();
    assert_eq!(token_amount(&wa) - before, 50_000);
    assert_eq!(eff - effective_supply(&accounts), burn_single);
}

/// A Token-2022 mint with a fee config of 0 bps behaves exactly like a
/// classic mint (gross == net, no extra transfer).
#[test]
fn test_zero_bps_transfer_fee_mint_matches_classic() {
    let make = |program: &Pubkey, fees: SwapTransferFees| {
        let user_key = Pubkey::new_unique();
        let fee_cfg = Fees {
            trade_fee_numerator: 25,
            trade_fee_denominator: 10_000,
            owner_trade_fee_numerator: 5,
            owner_trade_fee_denominator: 10_000,
            owner_withdraw_fee_numerator: 0,
            owner_withdraw_fee_denominator: 0,
            host_fee_numerator: 0,
            host_fee_denominator: 0,
        };
        let mut accounts = SwapAccountInfo::new(
            &user_key,
            fee_cfg,
            fees,
            SwapCurve {
                curve_type: CurveType::ConstantProduct,
                calculator: Arc::new(ConstantProductCurve {}),
            },
            10_000_000,
            20_000_000,
            program,
            program,
            program,
        );
        accounts.initialize_swap().unwrap();
        let swapper = Pubkey::new_unique();
        let (a_key, mut a_account, b_key, mut b_account, _pk, _pa) =
            accounts.setup_token_accounts(&user_key, &swapper, 0, 5_000_000, 0);
        let (sa, sb) = (accounts.token_a_key, accounts.token_b_key);
        accounts
            .swap_exact_out(
                &swapper, &b_key, &mut b_account, &sb, &sa, &a_key, &mut a_account, 10_000,
                u64::MAX,
            )
            .unwrap();
        (
            token_amount(&a_account),
            token_amount(&b_account),
            token_amount(&accounts.token_a_account),
            token_amount(&accounts.token_b_account),
        )
    };
    let classic = make(&spl_token::id(), SwapTransferFees::default());
    let zero_bps = make(
        &spl_token_2022::id(),
        SwapTransferFees {
            token_a: TransferFee {
                epoch: 0.into(),
                transfer_fee_basis_points: 0.into(),
                maximum_fee: 1_000_000.into(),
            },
            token_b: TransferFee::default(),
        },
    );
    assert_eq!(classic, zero_bps);
    assert_eq!(classic.0, 10_000);
}

fn fee_pool() -> (SwapAccountInfo, Pubkey) {
    // Side A carries a 100 bps Token-2022 transfer fee.
    rb_fixture_token2022_fee(10_000_000, 20_000_000)
}

/// SwapExactOut `amount_out` is what the user receives. With a
/// 100 bps fee on the destination, 10,000 nets exactly 10,000 or the
/// instruction fails closed.
#[test]
fn test_swap_exact_out_transfer_fee_destination_never_short() {
    let (mut accounts, user_key) = fee_pool();
    let swapper = Pubkey::new_unique();
    let (a_key, mut a_account, b_key, mut b_account, _pk, _pa) =
        accounts.setup_token_accounts(&user_key, &swapper, 0, 5_000_000, 0);
    let (sa, sb) = (accounts.token_a_key, accounts.token_b_key);
    let vault_a_before = token_amount(&accounts.token_a_account);
    let res = accounts.swap_exact_out(
        &swapper, &b_key, &mut b_account, &sb, &sa, &a_key, &mut a_account, 10_000, u64::MAX,
    );
    res.unwrap();
    assert_eq!(token_amount(&a_account), 10_000, "the recipient nets exactly amount_out");
    // The vault paid the grossed-up amount, which the LPs'
    // reserve accounting also lost.
    assert_eq!(vault_a_before - token_amount(&accounts.token_a_account), 10_102);
}

/// Exact-out with a capped fee: the gross-up respects
/// `maximum_fee`, and the net still equals `amount_out`.
#[test]
fn test_swap_exact_out_transfer_fee_respects_maximum_fee() {
    let user_key = Pubkey::new_unique();
    let transfer_fees = SwapTransferFees {
        token_a: TransferFee {
            epoch: 0.into(),
            transfer_fee_basis_points: 100.into(),
            maximum_fee: 50.into(),
        },
        token_b: TransferFee::default(),
    };
    let mut accounts = SwapAccountInfo::new(
        &user_key,
        Fees {
            trade_fee_numerator: 25,
            trade_fee_denominator: 10_000,
            owner_trade_fee_numerator: 5,
            owner_trade_fee_denominator: 10_000,
            owner_withdraw_fee_numerator: 0,
            owner_withdraw_fee_denominator: 0,
            host_fee_numerator: 0,
            host_fee_denominator: 0,
        },
        transfer_fees,
        SwapCurve {
            curve_type: CurveType::ConstantProduct,
            calculator: Arc::new(ConstantProductCurve {}),
        },
        10_000_000,
        20_000_000,
        &spl_token_2022::id(),
        &spl_token_2022::id(),
        &spl_token_2022::id(),
    );
    accounts.initialize_swap().unwrap();
    let swapper = Pubkey::new_unique();
    let (a_key, mut a_account, b_key, mut b_account, _pk, _pa) =
        accounts.setup_token_accounts(&user_key, &swapper, 0, 5_000_000, 0);
    let (sa, sb) = (accounts.token_a_key, accounts.token_b_key);
    let vault_before = token_amount(&accounts.token_a_account);
    accounts
        .swap_exact_out(
            &swapper, &b_key, &mut b_account, &sb, &sa, &a_key, &mut a_account, 100_000,
            u64::MAX,
        )
        .unwrap();
    assert_eq!(token_amount(&a_account), 100_000);
    assert_eq!(vault_before - token_amount(&accounts.token_a_account), 100_050);
}

/// WithdrawAll's minimums are minimum NET receipts.
#[test]
fn test_withdraw_all_minimum_is_net_of_transfer_fee() {
    let (mut accounts, user_key) = fee_pool();
    let burn = 100_000_000u64; // 10% of the effective supply
    let (wa_key, mut wa, wb_key, mut wb, _pk, _pa) =
        accounts.setup_token_accounts(&user_key, &user_key, 0, 0, 0);
    let pool_key = accounts.pool_token_key;
    let mut pool_account = accounts.pool_token_account.clone();
    let supply_before = lp_supply(&accounts);

    // 10% of 10,000,000 is the gross 1,000,000; the net is 990,000.
    // A minimum equal to the gross entitlement is above the net receipt.
    assert_eq!(
        accounts.withdraw_all_token_types(
            &user_key, &pool_key, &mut pool_account, &wa_key, &mut wa, &wb_key, &mut wb, burn,
            1_000_000, 0,
        ),
        Err(SwapError::ExceededSlippage.into())
    );
    assert_eq!(lp_supply(&accounts), supply_before, "nothing is burned");
    assert_eq!(token_amount(&wa), 0);

    // A minimum equal to the net lands.
    accounts
        .withdraw_all_token_types(
            &user_key, &pool_key, &mut pool_account, &wa_key, &mut wa, &wb_key, &mut wb, burn,
            990_000, 2_000_000,
        )
        .unwrap();
    assert_eq!(token_amount(&wa), 990_000);
    assert_eq!(token_amount(&wb), 2_000_000);
}

/// WithdrawSingleTokenTypeExactAmountOut pays the requested
/// amount to the recipient, net of the fee, and burns LP for the gross.
#[test]
fn test_withdraw_single_exact_out_nets_requested_amount() {
    let (mut accounts, user_key) = fee_pool();
    let (wa_key, mut wa, _wb_key, _wb, _pk, _pa) =
        accounts.setup_token_accounts(&user_key, &user_key, 0, 0, 0);
    let pool_key = accounts.pool_token_key;
    let mut pool_account = accounts.pool_token_account.clone();
    let vault_before = token_amount(&accounts.token_a_account);
    let (lp_a, lp_b) = lp_reserves(&accounts);
    let eff = effective_supply(&accounts);
    let fees = accounts.fees.clone();
    let curve = accounts.swap_curve.clone();
    // Gross for a 100,000 net at 100 bps is 101,011.
    let gross = 101_011u128;
    let burn_gross = curve
        .withdraw_single_token_type_exact_out(gross, lp_a, lp_b, eff, TradeDirection::AtoB, &fees)
        .unwrap()
        .0 as u64;
    // A bound at the price of the NET amount is too low.
    let burn_net = curve
        .withdraw_single_token_type_exact_out(
            100_000, lp_a, lp_b, eff, TradeDirection::AtoB, &fees,
        )
        .unwrap()
        .0 as u64;
    assert!(burn_net < burn_gross);
    assert_eq!(
        accounts.withdraw_single_token_type_exact_amount_out(
            &user_key, &pool_key, &mut pool_account, &wa_key, &mut wa, 100_000, burn_net,
        ),
        Err(SwapError::ExceededSlippage.into())
    );
    accounts
        .withdraw_single_token_type_exact_amount_out(
            &user_key, &pool_key, &mut pool_account, &wa_key, &mut wa, 100_000, burn_gross,
        )
        .unwrap();
    assert_eq!(token_amount(&wa), 100_000, "the recipient nets the requested amount");
    assert_eq!(vault_before - token_amount(&accounts.token_a_account), 101_011);
    assert_eq!(eff - effective_supply(&accounts), u128::from(burn_gross));
}

/// A request whose gross-up reaches the LP-owned reserve fails
/// closed instead of paying a short amount.
#[test]
fn test_withdraw_single_exact_out_gross_up_reaching_reserve_fails_closed() {
    let (mut accounts, user_key) = fee_pool();
    let (wa_key, mut wa, _wb_key, _wb, _pk, _pa) =
        accounts.setup_token_accounts(&user_key, &user_key, 0, 0, 0);
    let pool_key = accounts.pool_token_key;
    let mut pool_account = accounts.pool_token_account.clone();
    let (lp_a, _) = lp_reserves(&accounts);
    // The net request clears the curve's own fee gross-up but not the
    // transfer-fee gross-up, so only the transfer-fee check refuses it.
    let request = (lp_a * 885 / 1000) as u64;
    assert!(accounts
        .withdraw_single_token_type_exact_amount_out(
            &user_key, &pool_key, &mut pool_account, &wa_key, &mut wa, request, u64::MAX,
        )
        .is_err());
    assert_eq!(token_amount(&wa), 0);
}

/// Runs a random sequence of pool operations and checks, after each one
/// that succeeds, that the geometric-mean reserve per effective LP token
/// never decreases: `a1*b1*S0^2 >= a0*b0*S1^2`.
fn run_value_per_lp_sequence(seed_a: u64, seed_b: u64, ops: &[(u8, u64)]) {
    let (mut accounts, user_key) = rb_fixture(seed_a, seed_b);
    let mut creator = accounts.pool_token_account.clone();
    let pool_key = accounts.pool_token_key;
    let (sa, sb) = (accounts.token_a_key, accounts.token_b_key);
    for &(kind, raw) in ops {
        let (a0, b0) = lp_reserves(&accounts);
        let s0 = effective_supply(&accounts);
        let actor = Pubkey::new_unique();
        let (a_key, mut a_acc, b_key, mut b_acc, lp_key, mut lp_acc) =
            accounts.setup_token_accounts(&user_key, &actor, 10_000_000_000, 10_000_000_000, 0);
        let res = match kind % 5 {
            0 => accounts.swap(
                &actor, &a_key, &mut a_acc, &sa, &sb, &b_key, &mut b_acc,
                1 + raw % 100_000_000, 0,
            ),
            1 => accounts.swap(
                &actor, &b_key, &mut b_acc, &sb, &sa, &a_key, &mut a_acc,
                1 + raw % 100_000_000, 0,
            ),
            2 => accounts.deposit_all_token_types(
                &actor, &a_key, &mut a_acc, &b_key, &mut b_acc, &lp_key, &mut lp_acc,
                1 + raw % (u64::try_from(s0).unwrap() / 5), u64::MAX, u64::MAX,
            ),
            3 => {
                let held = token_amount(&creator);
                if held == 0 {
                    continue;
                }
                accounts.withdraw_all_token_types(
                    &user_key, &pool_key, &mut creator, &a_key, &mut a_acc, &b_key, &mut b_acc,
                    1 + raw % held, 0, 0,
                )
            }
            _ => {
                if raw % 2 == 0 {
                    accounts.deposit_single_token_type_exact_amount_in(
                        &actor, &a_key, &mut a_acc, &lp_key, &mut lp_acc,
                        1 + raw % 100_000_000, 0,
                    )
                } else {
                    if token_amount(&creator) == 0 {
                        continue;
                    }
                    accounts.withdraw_single_token_type_exact_amount_out(
                        &user_key, &pool_key, &mut creator, &a_key, &mut a_acc,
                        1 + raw % (u64::try_from(a0).unwrap() / 2 + 1), u64::MAX,
                    )
                }
            }
        };
        if res.is_err() {
            continue;
        }
        let (a1, b1) = lp_reserves(&accounts);
        let s1 = effective_supply(&accounts);
        assert!(s1 >= u128::from(MINIMUM_LP_SUPPLY));
        let (Some(after), Some(before)) = (
            a1.checked_mul(b1).and_then(|k| k.checked_mul(s0 * s0)),
            a0.checked_mul(b0).and_then(|k| k.checked_mul(s1 * s1)),
        ) else {
            continue;
        };
        assert!(
            after >= before,
            "value per effective LP fell: ({a0},{b0},{s0}) -> ({a1},{b1},{s1}) op {kind}/{raw}"
        );
    }
}

proptest::proptest! {
    #![proptest_config(proptest::prelude::ProptestConfig::with_cases(48))]
    #[test]
    fn prop_lp_value_per_effective_token_never_decreases(
        seed_a in 1_000_000u64..100_000_000,
        seed_b in 1_000_000u64..100_000_000,
        ops in proptest::collection::vec((0u8..5, 1u64..u64::MAX), 1..10),
    ) {
        run_value_per_lp_sequence(seed_a, seed_b, &ops);
    }
}


// Token-program safeguards. Every token CPI builds its instruction with spl-token-2022 builders that refuse a program id other than
// spl-token or spl-token-2022, so a caller-supplied source or destination program can never be invoked. These cases pass the
// CORRECT pool token program and one fake side program, so the refusal is the builder's and not the earlier pool-program check.

struct FakeSide {
    a: bool,
    b: bool,
}

// The stub logs a CPI before it refuses an unknown program, so a log entry for the foreign id means the builder let it through.
fn assert_no_cpi_to(foreign: Pubkey) {
    assert!(CPI_LOG.with(|l| l.borrow().iter().all(|(p, _)| *p != foreign)));
}

fn fake_side_setup(program_id: Pubkey) -> (SwapAccountInfo, Pubkey) {
    let user_key = Pubkey::new_unique();
    let fees = Fees {
        trade_fee_numerator: 1,
        trade_fee_denominator: 4,
        owner_trade_fee_numerator: 1,
        owner_trade_fee_denominator: 10,
        owner_withdraw_fee_numerator: 1,
        owner_withdraw_fee_denominator: 5,
        host_fee_numerator: 9,
        host_fee_denominator: 100,
    };
    let swap_curve = SwapCurve {
        curve_type: CurveType::ConstantProduct,
        calculator: Arc::new(ConstantProductCurve {}),
    };
    let mut accounts = SwapAccountInfo::new(
        &user_key,
        fees,
        SwapTransferFees::default(),
        swap_curve,
        1000,
        5000,
        &program_id,
        &program_id,
        &program_id,
    );
    accounts.initialize_swap().unwrap();
    (accounts, user_key)
}

#[test_case(spl_token::id(), FakeSide { a: true, b: false }; "token-fake-source")]
#[test_case(spl_token::id(), FakeSide { a: false, b: true }; "token-fake-destination")]
#[test_case(spl_token_2022::id(), FakeSide { a: true, b: false }; "token-2022-fake-source")]
#[test_case(spl_token_2022::id(), FakeSide { a: false, b: true }; "token-2022-fake-destination")]
fn test_swap_refuses_foreign_side_token_program(program_id: Pubkey, fake: FakeSide) {
    let (mut accounts, user_key) = fake_side_setup(program_id);
    let swapper_key = Pubkey::new_unique();
    let (token_a_key, mut token_a_account, token_b_key, mut token_b_account, _pool_key, _pool_account) =
        accounts.setup_token_accounts(&user_key, &swapper_key, 200, 1000, 0);
    let source_program = if fake.a { Pubkey::new_unique() } else { program_id };
    let destination_program = if fake.b { Pubkey::new_unique() } else { program_id };
    let foreign = if fake.a { source_program } else { destination_program };
    assert_eq!(
        Err(ProgramError::IncorrectProgramId),
        do_process_instruction(
            swap(
                &SWAP_PROGRAM_ID,
                &source_program,
                &destination_program,
                &program_id,
                &accounts.swap_key,
                &accounts.authority_key,
                &swapper_key,
                &token_a_key,
                &accounts.token_a_key,
                &accounts.token_b_key,
                &token_b_key,
                &accounts.pool_mint_key,
                &accounts.token_a_mint_key,
                &accounts.token_b_mint_key,
                Swap { amount_in: 200, minimum_amount_out: 1 },
            )
            .unwrap(),
            vec![
                &mut accounts.swap_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                &mut token_a_account,
                &mut accounts.token_a_account,
                &mut accounts.token_b_account,
                &mut token_b_account,
                &mut accounts.pool_mint_account,
                &mut accounts.token_a_mint_account,
                &mut accounts.token_b_mint_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
        )
    );
    assert_no_cpi_to(foreign);
}

#[test_case(spl_token::id(), FakeSide { a: true, b: false }; "token-fake-a")]
#[test_case(spl_token::id(), FakeSide { a: false, b: true }; "token-fake-b")]
#[test_case(spl_token_2022::id(), FakeSide { a: true, b: false }; "token-2022-fake-a")]
#[test_case(spl_token_2022::id(), FakeSide { a: false, b: true }; "token-2022-fake-b")]
fn test_deposit_refuses_foreign_side_token_program(program_id: Pubkey, fake: FakeSide) {
    let (mut accounts, user_key) = fake_side_setup(program_id);
    let depositor_key = Pubkey::new_unique();
    let pool_amount = INITIAL_SWAP_POOL_AMOUNT / 10;
    let (token_a_key, mut token_a_account, token_b_key, mut token_b_account, pool_key, mut pool_account) =
        accounts.setup_token_accounts(&user_key, &depositor_key, 100, 500, 0);
    let program_a = if fake.a { Pubkey::new_unique() } else { program_id };
    let program_b = if fake.b { Pubkey::new_unique() } else { program_id };
    let foreign = if fake.a { program_a } else { program_b };
    assert_eq!(
        Err(ProgramError::IncorrectProgramId),
        do_process_instruction(
            deposit_all_token_types(
                &SWAP_PROGRAM_ID,
                &program_a,
                &program_b,
                &program_id,
                &accounts.swap_key,
                &accounts.authority_key,
                &depositor_key,
                &token_a_key,
                &token_b_key,
                &accounts.token_a_key,
                &accounts.token_b_key,
                &accounts.pool_mint_key,
                &pool_key,
                &accounts.token_a_mint_key,
                &accounts.token_b_mint_key,
                DepositAllTokenTypes {
                    pool_token_amount: pool_amount.try_into().unwrap(),
                    maximum_token_a_amount: 100,
                    maximum_token_b_amount: 500,
                },
            )
            .unwrap(),
            vec![
                &mut accounts.swap_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                &mut token_a_account,
                &mut token_b_account,
                &mut accounts.token_a_account,
                &mut accounts.token_b_account,
                &mut accounts.pool_mint_account,
                &mut pool_account,
                &mut accounts.token_a_mint_account,
                &mut accounts.token_b_mint_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
        )
    );
    assert_no_cpi_to(foreign);
}

#[test_case(spl_token::id(), FakeSide { a: true, b: false }; "token-fake-a")]
#[test_case(spl_token::id(), FakeSide { a: false, b: true }; "token-fake-b")]
#[test_case(spl_token_2022::id(), FakeSide { a: true, b: false }; "token-2022-fake-a")]
#[test_case(spl_token_2022::id(), FakeSide { a: false, b: true }; "token-2022-fake-b")]
fn test_withdraw_refuses_foreign_side_token_program(program_id: Pubkey, fake: FakeSide) {
    let (mut accounts, user_key) = fake_side_setup(program_id);
    let withdrawer_key = Pubkey::new_unique();
    let withdraw_amount = INITIAL_SWAP_POOL_AMOUNT / 40;
    let (token_a_key, mut token_a_account, token_b_key, mut token_b_account, pool_key, mut pool_account) =
        accounts.setup_token_accounts(&user_key, &withdrawer_key, 0, 0, withdraw_amount.try_into().unwrap());
    let program_a = if fake.a { Pubkey::new_unique() } else { program_id };
    let program_b = if fake.b { Pubkey::new_unique() } else { program_id };
    let foreign = if fake.a { program_a } else { program_b };
    assert_eq!(
        Err(ProgramError::IncorrectProgramId),
        do_process_instruction(
            withdraw_all_token_types(
                &SWAP_PROGRAM_ID,
                &program_id,
                &program_a,
                &program_b,
                &accounts.swap_key,
                &accounts.authority_key,
                &withdrawer_key,
                &accounts.pool_mint_key,
                &pool_key,
                &accounts.token_a_key,
                &accounts.token_b_key,
                &token_a_key,
                &token_b_key,
                &accounts.token_a_mint_key,
                &accounts.token_b_mint_key,
                WithdrawAllTokenTypes {
                    pool_token_amount: withdraw_amount.try_into().unwrap(),
                    minimum_token_a_amount: 0,
                    minimum_token_b_amount: 0,
                },
            )
            .unwrap(),
            vec![
                &mut accounts.swap_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                &mut accounts.pool_mint_account,
                &mut pool_account,
                &mut accounts.token_a_account,
                &mut accounts.token_b_account,
                &mut token_a_account,
                &mut token_b_account,
                &mut accounts.token_a_mint_account,
                &mut accounts.token_b_mint_account,
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
                &mut SolanaAccount::default(),
            ],
        )
    );
    assert_no_cpi_to(foreign);
}

// Canary: if a spl-token-2022 bump loosened the builders' program-id check, a foreign program id could receive the pool
// authority's signature (the only way that hazard could become real). Cargo.lock pins the version; this fails first if it changes.
#[test]
fn test_spl_token_2022_builders_refuse_a_foreign_program_id() {
    let foreign = Pubkey::new_unique();
    let key = Pubkey::new_unique();
    let owner = Pubkey::new_unique();
    let refused = Err(ProgramError::IncorrectProgramId);
    assert_eq!(
        refused,
        spl_token_2022::instruction::transfer_checked(&foreign, &key, &key, &key, &owner, &[], 1, 6).map(|_| ())
    );
    assert_eq!(refused, spl_token_2022::instruction::mint_to(&foreign, &key, &key, &owner, &[], 1).map(|_| ()));
    assert_eq!(refused, spl_token_2022::instruction::burn(&foreign, &key, &key, &owner, &[], 1).map(|_| ()));
    assert_eq!(refused, spl_token_2022::instruction::initialize_mint2(&foreign, &key, &owner, None, 6).map(|_| ()));
    assert_eq!(refused, spl_token_2022::instruction::initialize_account3(&foreign, &key, &key, &owner).map(|_| ()));
}

// ── Vectors made by the Lean model of LP mint and burn (formal/RomeDexFees) ───────────────────────────
//
// The rows of `contracts/test/vectors/lean-fees.json` for `lp_owned`, `effective_lp_supply`, `deposit_all` and `withdraw_all`
// (the others are replayed by `curve::base::test::lean_vectors`). `lp_owned` and `effective_lp_supply` run the real functions.
// `deposit_all` and `withdraw_all` run the REAL handlers, `process_deposit_all_token_types` and `process_withdraw_all_token_types`,
// through the same instruction path as every other test of this file (`SwapAccountInfo::{deposit,withdraw}_all_token_types`): the
// pool's vaults, protocol-fee counters and LP supply are set to the row's values, the handler runs with no slippage bound
// (maximum `u64::MAX`, minimum 0, no transfer fee), and what the vaults took in or paid out is compared with the model's amounts.
// A row the model refuses must be refused by the handler. A row the model returns is returned by the handler too, with one
// exception that is the token program's and outside the model: a vault, the LP supply or an LP burn that the token program
// itself refuses (a vault above `u64::MAX` after a deposit, a mint above `u64::MAX`, a burn above the supply); there the handler
// must refuse. The slippage bounds and the transfer-fee gross-up are outside the model and outside these rows.

mod lean_vectors {
    use super::*;

    const PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../contracts/test/vectors/lean-fees.json");

    fn n(s: &str) -> u128 {
        s.parse().unwrap_or_else(|_| panic!("not a u128: {s}"))
    }

    fn u(s: &str) -> u64 {
        s.parse().unwrap_or_else(|_| panic!("not a u64: {s}"))
    }

    fn want(res: &[&str]) -> Option<Vec<u128>> {
        match res[0] {
            "none" => {
                assert_eq!(res.len(), 1);
                None
            }
            "some" => Some(res[1..].iter().map(|s| n(s)).collect()),
            other => panic!("a result is none or some, not {other}"),
        }
    }

    fn set_token_amount(account: &mut SolanaAccount, amount: u64) {
        let mut t = Account::unpack_from_slice(&account.data[..Account::LEN]).unwrap();
        t.amount = amount;
        t.pack_into_slice(&mut account.data[..Account::LEN]);
    }

    fn set_supply(account: &mut SolanaAccount, supply: u64) {
        let mut m = Mint::unpack(&account.data).unwrap();
        m.supply = supply;
        Mint::pack(m, &mut account.data).unwrap();
    }

    /// The pool of the row: vaults, counters and minted LP supply set directly.
    fn set_pool(accounts: &mut SwapAccountInfo, minted: u64, va: u64, vb: u64, pa: u64, pb: u64) {
        set_token_amount(&mut accounts.token_a_account, va);
        set_token_amount(&mut accounts.token_b_account, vb);
        set_supply(&mut accounts.pool_mint_account, minted);
        let mut data = accounts.swap_account.data.clone();
        let mut v2 = SwapV2::unpack_from_slice(&data[1..]).unwrap();
        v2.protocol_fees_a = pa;
        v2.protocol_fees_b = pb;
        v2.pack_into_slice(&mut data[1..]);
        accounts.swap_account.data = data;
    }

    /// What the real `process_deposit_all_token_types` took into the vaults: `None` when it refused, else the amounts paid into the
    /// vaults of token A and B. Also checks the LP minted to the depositor is the pool-token amount.
    #[allow(clippy::too_many_arguments)]
    fn handler_deposit(
        accounts: &mut SwapAccountInfo,
        user_key: &Pubkey,
        pool_token_amount: u64,
        minted: u64,
        va: u64,
        vb: u64,
        pa: u64,
        pb: u64,
    ) -> Option<Vec<u128>> {
        let depositor_key = Pubkey::new_unique();
        let (a_key, mut a_account, b_key, mut b_account, pool_key, mut pool_account) =
            accounts.setup_token_accounts(user_key, &depositor_key, 0, 0, 0);
        set_token_amount(&mut a_account, u64::MAX);
        set_token_amount(&mut b_account, u64::MAX);
        set_pool(accounts, minted, va, vb, pa, pb);
        let res = accounts.deposit_all_token_types(
            &depositor_key,
            &a_key,
            &mut a_account,
            &b_key,
            &mut b_account,
            &pool_key,
            &mut pool_account,
            pool_token_amount,
            u64::MAX,
            u64::MAX,
        );
        if res.is_err() {
            return None;
        }
        assert_eq!(token_amount(&pool_account), pool_token_amount, "the depositor is minted the pool tokens asked for");
        assert_eq!(StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data).unwrap().base.supply, minted + pool_token_amount);
        Some(vec![
            u128::from(token_amount(&accounts.token_a_account) - va),
            u128::from(token_amount(&accounts.token_b_account) - vb),
        ])
    }

    /// What the real `process_withdraw_all_token_types` paid out of the vaults: `None` when it refused, else the amounts paid to the
    /// withdrawer, which must equal what left the vaults, with the pool tokens burned.
    #[allow(clippy::too_many_arguments)]
    fn handler_withdraw(
        accounts: &mut SwapAccountInfo,
        user_key: &Pubkey,
        pool_token_amount: u64,
        minted: u64,
        va: u64,
        vb: u64,
        pa: u64,
        pb: u64,
    ) -> Option<Vec<u128>> {
        let withdrawer_key = Pubkey::new_unique();
        let (a_key, mut a_account, b_key, mut b_account, pool_key, mut pool_account) =
            accounts.setup_token_accounts(user_key, &withdrawer_key, 0, 0, 0);
        set_token_amount(&mut pool_account, pool_token_amount);
        set_pool(accounts, minted, va, vb, pa, pb);
        let res = accounts.withdraw_all_token_types(
            &withdrawer_key,
            &pool_key,
            &mut pool_account,
            &a_key,
            &mut a_account,
            &b_key,
            &mut b_account,
            pool_token_amount,
            0,
            0,
        );
        if res.is_err() {
            return None;
        }
        let paid_a = token_amount(&a_account);
        let paid_b = token_amount(&b_account);
        assert_eq!(va - token_amount(&accounts.token_a_account), paid_a, "what the vault lost is what the withdrawer got (A)");
        assert_eq!(vb - token_amount(&accounts.token_b_account), paid_b, "what the vault lost is what the withdrawer got (B)");
        assert_eq!(token_amount(&pool_account), 0, "the pool tokens are burned");
        assert_eq!(StateWithExtensions::<Mint>::unpack(&accounts.pool_mint_account.data).unwrap().base.supply, minted - pool_token_amount);
        Some(vec![u128::from(paid_a), u128::from(paid_b)])
    }

    /// A row the model returns that the token program itself refuses, which is outside the model.
    fn token_program_refuses_deposit(pt: u64, minted: u64, va: u64, vb: u64, model: &[u128]) -> bool {
        minted.checked_add(pt).is_none()
            || va.checked_add(model[0] as u64).is_none()
            || vb.checked_add(model[1] as u64).is_none()
    }

    #[test]
    fn rust_returns_what_the_lean_model_returns_on_lp_mint_and_burn() {
        let text = std::fs::read_to_string(PATH).expect("contracts/test/vectors/lean-fees.json is missing");
        let (mut accounts, user_key) = rb_fixture(1_000_000, 1_000_000);
        let mut counts = std::collections::BTreeMap::<String, (usize, usize)>::new();
        let mut token_program_refused = 0usize;
        for line in text.lines().filter(|l| l.starts_with("[\"")) {
            let cells: Vec<&str> = line.split('"').skip(1).step_by(2).collect();
            let op = cells[0];
            let (got, expected) = match op {
                "lp_owned" => (
                    Processor::lp_owned(u(cells[1]), u(cells[2])).ok().map(|v| vec![u128::from(v)]),
                    want(&cells[3..]),
                ),
                "effective_lp_supply" => (Some(vec![Processor::effective_lp_supply(u(cells[1]))]), want(&cells[2..])),
                "deposit_all" => {
                    let (pt, m, va, vb, pa, pb) = (u(cells[1]), u(cells[2]), u(cells[3]), u(cells[4]), u(cells[5]), u(cells[6]));
                    let expected = want(&cells[7..]);
                    let got = handler_deposit(&mut accounts, &user_key, pt, m, va, vb, pa, pb);
                    match (&expected, &got) {
                        (Some(model), None) if token_program_refuses_deposit(pt, m, va, vb, model) => {
                            token_program_refused += 1;
                            continue;
                        }
                        _ => (got, expected),
                    }
                }
                "withdraw_all" => {
                    let (pt, m, va, vb, pa, pb) = (u(cells[1]), u(cells[2]), u(cells[3]), u(cells[4]), u(cells[5]), u(cells[6]));
                    let expected = want(&cells[7..]);
                    let got = handler_withdraw(&mut accounts, &user_key, pt, m, va, vb, pa, pb);
                    match (&expected, &got) {
                        // A burn above the minted supply: the token program refuses it, outside the model.
                        (Some(_), None) if pt > m => {
                            token_program_refused += 1;
                            continue;
                        }
                        _ => {
                            // Above the supply the burn fails before any payout, so a row the model refuses is refused there too.
                            if pt > m {
                                assert_eq!(got, None, "a burn above the supply is refused: {line}");
                                assert_eq!(expected, None, "a refused burn is a refused row: {line}");
                            }
                            (got, expected)
                        }
                    }
                }
                // The fee, curve, swap and validation rows are replayed by `curve::base::test::lean_vectors`.
                "calculate_fee" | "checked_ceil_div" | "pre_trading_fee_amount" | "swap_to_exact_out" | "swap"
                | "swap_for_exact_out" | "pool_tokens_to_trading_tokens" | "fees_validate" => continue,
                other => panic!("unknown operation {other} in {line}"),
            };
            assert_eq!(got, expected, "the real handler and the Lean model differ on {line}");
            let e = counts.entry(op.to_string()).or_default();
            if got.is_some() {
                e.0 += 1;
            } else {
                e.1 += 1;
            }
        }
        assert_eq!(counts.len(), 4, "an operation is missing from the file: {counts:?}");
        for (op, (some, none)) in &counts {
            assert!(*some > 50 || op == "effective_lp_supply", "{op}: too few rows that return ({some})");
            assert!(*none > 5 || op == "effective_lp_supply", "{op}: too few rows that fail closed ({none})");
        }
        eprintln!("lean_vectors: the real handlers ran {counts:?}; {token_program_refused} rows left to the token program");
        // Rows the token program refuses are a small, named part of the file, not a way for a row to escape the comparison.
        assert!(token_program_refused < 600, "too many rows left to the token program: {token_program_refused}");
    }
}
