//! Replay of whole operation sequences through the real handlers, comparing the full state after every operation.
//!
//! `Processor::process` runs with the real SPL token processor behind a syscall stub (the system program calls the handlers make are
//! stubbed too: create account, transfer, allocate and assign), over accounts that hold the bytes the chain would hold. After every operation the test decodes the pool (every field and
//! the bitmap), every slot of every existing tick array, every position, both vault balances and every user balance, and compares them
//! with the expected state. A refused call must leave all of it as it was: the world copies every account before a call and restores it on
//! an error, as the runtime reverts a failed instruction (a handler packs state before it moves tokens, and writes tick arrays back on
//! drop, so a later failure would otherwise leave a state the chain never has).
//!
//! The expected states come from two files in one format: `contracts/test/vectors/clmm-state-sequences.json`, a small file of sequences with
//! hand-written expected values, and `contracts/test/vectors/lean-clmm-state.json`, which the Lean model of the state machine writes
//! (formal/RomeDexClmmState). The tests at the end give the replay wrong expected values and require it to fail.

use {
    super::*,
    crate::{
        curve::tick_math::{MAX_SQRT_PRICE, MAX_TICK, MIN_SQRT_PRICE, MIN_TICK},
        state::{
            tick_array_count, unpack_tick_array_header, POOL_LEN, POSITION_LEN, POSITION_SEED, POOL_SEED, TICK_ARRAY_HEADER_LEN,
            TICK_ARRAY_LEN, TICK_ARRAY_SEED, TICK_ARRAY_SIZE, TICK_LEN,
        },
    },
    solana_program::{
        account_info::AccountInfo,
        entrypoint::{ProgramResult, SUCCESS},
        instruction::Instruction,
        program_error::ProgramError,
        program_pack::Pack,
        program_stubs,
        rent::Rent,
        system_program,
        sysvar::Sysvar,
    },
    std::{
        cell::Cell,
        collections::BTreeMap,
        fmt::Debug,
        str::FromStr,
        sync::Once,
    },
};

/// The program id every world runs under.
const PROGRAM: Pubkey = Pubkey::new_from_array([0x5c; 32]);
/// The pool's mints, in the canonical order.
const MINTS: [Pubkey; 2] = [Pubkey::new_from_array([1; 32]), Pubkey::new_from_array([2; 32])];
/// What the payer holds: enough for every account a sequence creates.
const PAYER_LAMPORTS: u64 = 1_000_000_000_000_000;
/// The runtime's "sysvar not supported" code, which the default stub returns.
const UNSUPPORTED_SYSVAR: u64 = 17 << 32;

/// The `ClmmError` variants in code order, as the file names them.
const ERROR_NAMES: [&str; 15] = [
    "TickOutOfBounds",
    "SqrtPriceOutOfBounds",
    "MathOverflow",
    "ZeroLiquidity",
    "InvalidTickRange",
    "InvalidTickArraySequence",
    "InvalidInstruction",
    "AlreadyInitialized",
    "Uninitialized",
    "AddressMismatch",
    "InvalidTokenAccount",
    "IncorrectTokenProgram",
    "Unauthorized",
    "SlippageExceeded",
    "InvalidParams",
];

/// A refusal as the file writes it: the `ClmmError` variant, `Token(..)` around an error a token or system call returned (its codes
/// overlap the program's), else the program error's text.
fn error_name(e: &ProgramError, from_cpi: bool) -> String {
    match e {
        _ if from_cpi => format!("Token({e:?})"),
        ProgramError::Custom(code) if (*code as usize) < ERROR_NAMES.len() => ERROR_NAMES[*code as usize].to_string(),
        other => format!("{other:?}"),
    }
}

// ── the syscall stub ──────────────────────────────────────────────────

std::thread_local! {
    /// The program id of the world running on this thread; `None` outside a replay, where the stub does what the default one does.
    static ACTIVE: Cell<Option<Pubkey>> = const { Cell::new(None) };
    /// Whether a CPI of the current call returned an error.
    static CPI_FAILED: Cell<bool> = const { Cell::new(false) };
}

struct Stubs;

impl program_stubs::SyscallStubs for Stubs {
    fn sol_log(&self, _message: &str) {}

    fn sol_invoke_signed(&self, ix: &Instruction, infos: &[AccountInfo], seeds: &[&[&[u8]]]) -> ProgramResult {
        let Some(program) = ACTIVE.with(|a| a.get()) else {
            return Ok(());
        };
        let mut accounts: Vec<AccountInfo> = Vec::with_capacity(ix.accounts.len());
        for meta in &ix.accounts {
            let mut info = infos.iter().find(|i| *i.key == meta.pubkey).expect("a CPI account the handler did not pass").clone();
            let pda_signs = seeds.iter().any(|s| Pubkey::create_program_address(s, &program).is_ok_and(|k| k == *info.key));
            if let Err(e) = cpi_privileges(meta, &info, pda_signs) {
                CPI_FAILED.with(|c| c.set(true));
                return Err(e);
            }
            // The callee sees what the instruction asked for, not what the caller's account info says.
            info.is_signer = meta.is_signer;
            info.is_writable = meta.is_writable;
            accounts.push(info);
        }
        let result = if ix.program_id == system_program::id() {
            system_instruction(&ix.data, &accounts)
        } else if ix.program_id == spl_token::id() {
            spl_token::processor::Processor::process(&ix.program_id, &accounts, &ix.data)
        } else {
            Err(ProgramError::IncorrectProgramId)
        };
        if result.is_err() {
            CPI_FAILED.with(|c| c.set(true));
        }
        result
    }

    fn sol_get_rent_sysvar(&self, var_addr: *mut u8) -> u64 {
        if ACTIVE.with(|a| a.get()).is_none() {
            return UNSUPPORTED_SYSVAR;
        }
        // SAFETY: the caller passes the address of a `Rent`.
        unsafe { *(var_addr as *mut Rent) = Rent::default() };
        SUCCESS
    }
}

/// The error of a CPI that asks for a privilege the caller does not hold (the chain's `PrivilegeEscalation`; the program-error space has no variant of that
/// name, and no vector reaches it).
const PRIVILEGE_ESCALATION: u32 = 0x7fff_fff0;

/// The check the chain makes on each account of a CPI: a signer or writable account in the instruction must be one the caller holds that privilege
/// for, in its own instruction (a signer also by the seeds of a program address the caller derives). The flag bytes of the caller's account info are what the harness
/// built, standing for the caller's privileges; a callee gets the privileges of the instruction's meta, not those of the info.
fn cpi_privileges(meta: &solana_program::instruction::AccountMeta, caller: &AccountInfo, pda_signs: bool) -> ProgramResult {
    if meta.is_signer && !(caller.is_signer || pda_signs) {
        return Err(ProgramError::Custom(PRIVILEGE_ESCALATION));
    }
    if meta.is_writable && !caller.is_writable {
        return Err(ProgramError::Custom(PRIVILEGE_ESCALATION));
    }
    Ok(())
}

fn install_stubs() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        program_stubs::set_syscall_stubs(Box::new(Stubs));
    });
}

/// The four system instructions the handlers invoke, in `create_pda_account`: `CreateAccount` (tag 0) for an address that holds nothing, and
/// for one that already holds lamports (a donation) `Transfer` (tag 2) to rent exemption, then `Allocate` (tag 8) and `Assign` (tag 1). An
/// account is created in the size it will have (a host account cannot grow), so `Allocate` checks the length it is given against the account's
/// and does not resize. Anything else the handlers might call fails loudly.
fn system_instruction(data: &[u8], accounts: &[AccountInfo]) -> ProgramResult {
    let tag = u32::from_le_bytes(data.get(..4).ok_or(ProgramError::InvalidInstructionData)?.try_into().unwrap());
    match tag {
        0 => {
            let lamports = u64::from_le_bytes(data[4..12].try_into().unwrap());
            let space = u64::from_le_bytes(data[12..20].try_into().unwrap());
            let owner = Pubkey::new_from_array(data[20..52].try_into().unwrap());
            let (funder, new) = (&accounts[0], &accounts[1]);
            if !funder.is_signer || !new.is_signer {
                return Err(ProgramError::MissingRequiredSignature);
            }
            if *new.owner != system_program::id() || new.lamports() != 0 {
                return Err(ProgramError::AccountAlreadyInitialized);
            }
            if new.data_len() != space as usize {
                return Err(ProgramError::AccountDataTooSmall);
            }
            if funder.lamports() < lamports {
                return Err(ProgramError::InsufficientFunds);
            }
            **funder.try_borrow_mut_lamports()? -= lamports;
            **new.try_borrow_mut_lamports()? += lamports;
            new.assign(&owner);
            Ok(())
        }
        2 => {
            let amount = u64::from_le_bytes(data[4..12].try_into().unwrap());
            let (from, to) = (&accounts[0], &accounts[1]);
            if !from.is_signer {
                return Err(ProgramError::MissingRequiredSignature);
            }
            if from.lamports() < amount {
                return Err(ProgramError::InsufficientFunds);
            }
            **from.try_borrow_mut_lamports()? -= amount;
            **to.try_borrow_mut_lamports()? += amount;
            Ok(())
        }
        1 => {
            let owner = Pubkey::new_from_array(data.get(4..36).ok_or(ProgramError::InvalidInstructionData)?.try_into().unwrap());
            let account = &accounts[0];
            if !account.is_signer {
                return Err(ProgramError::MissingRequiredSignature);
            }
            account.assign(&owner);
            Ok(())
        }
        8 => {
            let space = u64::from_le_bytes(data.get(4..12).ok_or(ProgramError::InvalidInstructionData)?.try_into().unwrap());
            let account = &accounts[0];
            if !account.is_signer {
                return Err(ProgramError::MissingRequiredSignature);
            }
            if *account.owner != system_program::id() {
                return Err(ProgramError::AccountAlreadyInitialized);
            }
            if account.data_len() != space as usize {
                return Err(ProgramError::AccountDataTooSmall);
            }
            Ok(())
        }
        _ => Err(ProgramError::InvalidInstructionData),
    }
}

// ── the world ─────────────────────────────────────────────────────────

fn token_account(mint: &Pubkey, owner: &Pubkey, amount: u64) -> Vec<u8> {
    let mut data = vec![0u8; spl_token::state::Account::LEN];
    spl_token::state::Account {
        mint: *mint,
        owner: *owner,
        amount,
        state: spl_token::state::AccountState::Initialized,
        ..spl_token::state::Account::default()
    }
    .pack_into_slice(&mut data);
    data
}

fn token_amount(acct: &Acct) -> u64 {
    spl_token::state::Account::unpack(&acct.data).expect("a token account").amount
}

#[derive(Clone)]
struct User {
    wallet: Pubkey,
    atas: [Pubkey; 2],
}

/// One pool, its vaults and users, and every account the handlers touch, keyed by address. A clone is a twin world: the same accounts and
/// addresses, to run one more call on and compare.
#[derive(Clone)]
pub(super) struct World {
    fee_pips: u32,
    spacing: u16,
    pool: Pubkey,
    bump: u8,
    vaults: [Pubkey; 2],
    payer: Pubkey,
    users: Vec<User>,
    accounts: BTreeMap<Pubkey, Acct>,
    arrays: BTreeMap<i32, (Pubkey, u8)>,
    positions: BTreeMap<(usize, i32, i32), (Pubkey, u8)>,
    /// Whether a failed call is rolled back. Turned off by the test that shows why it is needed, and by the owner and pool laws, so that a refusal is shown to write nothing by itself.
    rollback: bool,
    /// Whether the last call's error came from a CPI.
    from_cpi: bool,
}

fn num<T: FromStr>(s: &str) -> T
where
    T::Err: Debug,
{
    s.parse().unwrap_or_else(|e| panic!("not a number: {s}: {e:?}"))
}

impl World {
    /// A pool at `fee_pips` and `spacing` with no state yet (`init_pool` is the first operation), and users holding `balances`.
    pub(super) fn new(fee_pips: u32, spacing: u16, balances: &[[u64; 2]]) -> World {
        install_stubs();
        let (pool, bump) = Pubkey::find_program_address(&[POOL_SEED, MINTS[0].as_ref(), MINTS[1].as_ref(), &fee_pips.to_le_bytes()], &PROGRAM);
        let mut accounts = BTreeMap::new();
        let mut add = |key: Pubkey, mut acct: Acct, lamports: u64| {
            acct.key = key;
            acct.lamports = lamports;
            accounts.insert(key, acct);
        };
        let mut pool_acct = Acct::new(system_program::id(), false, vec![0u8; POOL_LEN]);
        pool_acct.lamports = 0;
        add(pool, pool_acct, 0);
        let mut vaults = [Pubkey::default(); 2];
        for (i, mint) in MINTS.iter().enumerate() {
            let (ata, _) = Pubkey::find_program_address(&[pool.as_ref(), spl_token::id().as_ref(), mint.as_ref()], &ATA_PROGRAM_ID);
            vaults[i] = ata;
            add(ata, Acct::new(spl_token::id(), false, token_account(mint, &pool, 0)), 1_000_000);
            add(*mint, Acct::new(spl_token::id(), false, vec![]), 1_000_000);
        }
        let payer = Pubkey::new_unique();
        add(payer, Acct::new(system_program::id(), true, vec![]), PAYER_LAMPORTS);
        add(system_program::id(), Acct::new(system_program::id(), false, vec![]), 1);
        add(spl_token::id(), token_program_acct(), 1);
        let mut users = Vec::new();
        for amounts in balances {
            let wallet = Pubkey::new_unique();
            add(wallet, Acct::new(system_program::id(), true, vec![]), 1_000_000);
            let mut atas = [Pubkey::default(); 2];
            for (i, mint) in MINTS.iter().enumerate() {
                atas[i] = Pubkey::new_unique();
                add(atas[i], Acct::new(spl_token::id(), false, token_account(mint, &wallet, amounts[i])), 1_000_000);
            }
            users.push(User { wallet, atas });
        }
        World {
            fee_pips,
            spacing,
            pool,
            bump,
            vaults,
            payer,
            users,
            accounts,
            arrays: BTreeMap::new(),
            positions: BTreeMap::new(),
            rollback: true,
            from_cpi: false,
        }
    }

    fn span(&self) -> i64 {
        TICK_ARRAY_SIZE as i64 * self.spacing as i64
    }

    /// The start of the array holding `tick`, worked out here and not by the program's function.
    fn start_of(&self, tick: i32) -> i32 {
        ((tick as i64).div_euclid(self.span()) * self.span()) as i32
    }

    /// The account an array start maps to: created system-owned and empty the first time it is named, as an address nobody has
    /// initialized yet is.
    fn array_account(&mut self, start: i32) -> Pubkey {
        if let Some((key, _)) = self.arrays.get(&start) {
            return *key;
        }
        let (key, bump) = Pubkey::find_program_address(&[TICK_ARRAY_SEED, self.pool.as_ref(), &start.to_le_bytes()], &PROGRAM);
        let mut acct = Acct::new(system_program::id(), false, vec![0u8; TICK_ARRAY_LEN]);
        acct.key = key;
        acct.lamports = 0;
        self.accounts.insert(key, acct);
        self.arrays.insert(start, (key, bump));
        key
    }

    /// The position account of `(user, lo, hi)`: system-owned until opened, with the eight bytes `AccountInfo::resize` needs in front.
    fn position_account(&mut self, user: usize, lo: i32, hi: i32) -> Pubkey {
        if let Some((key, _)) = self.positions.get(&(user, lo, hi)) {
            return *key;
        }
        let owner = self.users[user].wallet;
        let (key, bump) = Pubkey::find_program_address(
            &[POSITION_SEED, self.pool.as_ref(), owner.as_ref(), &lo.to_le_bytes(), &hi.to_le_bytes()],
            &PROGRAM,
        );
        let mut acct = Acct::new(system_program::id(), false, vec![0u8; 8 + POSITION_LEN]);
        acct.key = key;
        acct.lamports = 0;
        self.accounts.insert(key, acct);
        self.positions.insert((user, lo, hi), (key, bump));
        key
    }

    /// Run one handler call over `keys` (a key may appear twice), restoring every account if it fails.
    fn call(&mut self, data: &[u8], keys: &[Pubkey]) -> ProgramResult {
        let backup: Vec<(Pubkey, u64, Pubkey, Vec<u8>)> =
            self.accounts.values().map(|a| (a.key, a.lamports, a.owner, a.data.clone())).collect();
        ACTIVE.with(|a| a.set(Some(PROGRAM)));
        CPI_FAILED.with(|c| c.set(false));
        let result = self.invoke(data, keys);
        ACTIVE.with(|a| a.set(None));
        self.from_cpi = CPI_FAILED.with(|c| c.get());
        if result.is_err() && self.rollback {
            for (key, lamports, owner, data) in backup {
                let acct = self.accounts.get_mut(&key).expect("the account is still in the world");
                acct.lamports = lamports;
                acct.owner = owner;
                acct.data = data;
            }
        }
        result
    }

    /// Run one instruction of the token program itself over the accounts it names, restoring every account if it fails.
    fn call_token(&mut self, ix: &Instruction) -> ProgramResult {
        let backup: Vec<(Pubkey, u64, Pubkey, Vec<u8>)> =
            self.accounts.values().map(|a| (a.key, a.lamports, a.owner, a.data.clone())).collect();
        let keys: Vec<Pubkey> = ix.accounts.iter().map(|m| m.pubkey).collect();
        let mut taken: Vec<Acct> = keys.iter().map(|k| self.accounts.remove(k).expect("the account is in the world")).collect();
        let result = {
            let infos: Vec<AccountInfo> = taken.iter_mut().map(|a| a.info()).collect();
            spl_token::processor::Processor::process(&ix.program_id, &infos, &ix.data)
        };
        for acct in taken {
            self.accounts.insert(acct.key, acct);
        }
        self.from_cpi = result.is_err();
        if result.is_err() && self.rollback {
            for (key, lamports, owner, data) in backup {
                let acct = self.accounts.get_mut(&key).expect("the account is still in the world");
                acct.lamports = lamports;
                acct.owner = owner;
                acct.data = data;
            }
        }
        result
    }

    fn invoke(&mut self, data: &[u8], keys: &[Pubkey]) -> ProgramResult {
        let mut unique: Vec<Pubkey> = Vec::new();
        for key in keys {
            if !unique.contains(key) {
                unique.push(*key);
            }
        }
        let resizable: Vec<bool> = unique.iter().map(|k| self.positions.values().any(|(p, _)| p == k)).collect();
        let mut taken: Vec<Acct> = unique.iter().map(|k| self.accounts.remove(k).expect("the account is in the world")).collect();
        let result = {
            let infos: Vec<AccountInfo> =
                taken.iter_mut().zip(&resizable).map(|(a, resizable)| if *resizable { a.info_resizable() } else { a.info() }).collect();
            // An account named twice is one account: the clones share their data.
            let ordered: Vec<AccountInfo> =
                keys.iter().map(|k| infos[unique.iter().position(|u| u == k).expect("a unique key")].clone()).collect();
            Processor::process(&PROGRAM, &ordered, data)
        };
        for acct in taken {
            self.accounts.insert(acct.key, acct);
        }
        result
    }

    /// The array accounts a modify call takes: `auto` is the arrays of the two bounds, one start is both bounds' array, two are lower and upper.
    fn modify_arrays(&mut self, spec: &str, lo: i32, hi: i32) -> [Pubkey; 2] {
        let starts: Vec<i32> = if spec == "auto" {
            vec![self.start_of(lo), self.start_of(hi)]
        } else {
            let v: Vec<i32> = spec.split(';').map(num).collect();
            if v.len() == 1 {
                vec![v[0], v[0]]
            } else {
                v
            }
        };
        [self.array_account(starts[0]), self.array_account(starts[1])]
    }

    /// One operation, as the cells of an `op` row after `op`.
    pub(super) fn apply(&mut self, c: &[&str]) -> ProgramResult {
        let (pool, token) = (self.pool, spl_token::id());
        match c[0] {
            "init_pool" => {
                let mut data = vec![0u8, self.bump];
                data.extend(self.fee_pips.to_le_bytes());
                data.extend(self.spacing.to_le_bytes());
                data.extend(num::<u128>(c[1]).to_le_bytes());
                let keys = [pool, MINTS[0], MINTS[1], self.vaults[0], self.vaults[1], self.payer, system_program::id()];
                self.call(&data, &keys)
            }
            "init_array" => {
                let start: i32 = num(c[1]);
                let key = self.array_account(start);
                let mut data = vec![1u8];
                data.extend(start.to_le_bytes());
                data.push(self.arrays[&start].1);
                self.call(&data, &[pool, key, self.payer, system_program::id()])
            }
            "open" => {
                let (user, lo, hi): (usize, i32, i32) = (num(c[1]), num(c[2]), num(c[3]));
                let key = self.position_account(user, lo, hi);
                let mut data = vec![2u8];
                data.extend(lo.to_le_bytes());
                data.extend(hi.to_le_bytes());
                data.push(self.positions[&(user, lo, hi)].1);
                self.call(&data, &[pool, key, self.users[user].wallet, self.payer, system_program::id()])
            }
            "increase" | "decrease" => {
                let (user, lo, hi): (usize, i32, i32) = (num(c[1]), num(c[2]), num(c[3]));
                let key = self.position_account(user, lo, hi);
                let mut data = vec![if c[0] == "increase" { 3u8 } else { 4u8 }];
                data.extend(num::<u128>(c[4]).to_le_bytes());
                data.extend(num::<u64>(c[5]).to_le_bytes());
                data.extend(num::<u64>(c[6]).to_le_bytes());
                let [lower, upper] = self.modify_arrays(c[7], lo, hi);
                let u = &self.users[user];
                let keys = [pool, key, u.wallet, u.atas[0], u.atas[1], self.vaults[0], self.vaults[1], token, lower, upper];
                self.call(&data, &keys)
            }
            "collect" => {
                let (user, lo, hi): (usize, i32, i32) = (num(c[1]), num(c[2]), num(c[3]));
                let key = self.position_account(user, lo, hi);
                let u = &self.users[user];
                let keys = [pool, key, u.wallet, u.atas[0], u.atas[1], self.vaults[0], self.vaults[1], token];
                self.call(&[5u8], &keys)
            }
            "close" => {
                let (user, lo, hi): (usize, i32, i32) = (num(c[1]), num(c[2]), num(c[3]));
                let key = self.position_account(user, lo, hi);
                let wallet = self.users[user].wallet;
                self.call(&[6u8], &[key, wallet])
            }
            "swap" => {
                let user: usize = num(c[1]);
                let zero_for_one = c[2] == "1";
                let mut data = vec![7u8, zero_for_one as u8];
                data.extend(num::<u64>(c[3]).to_le_bytes());
                data.extend(num::<u64>(c[4]).to_le_bytes());
                data.extend(num::<u128>(c[5]).to_le_bytes());
                let u = &self.users[user];
                let (src, dst) = if zero_for_one { (u.atas[0], u.atas[1]) } else { (u.atas[1], u.atas[0]) };
                let mut keys = vec![pool, u.wallet, src, dst, self.vaults[0], self.vaults[1], token];
                if c[6] != "-" {
                    for start in c[6].split(';') {
                        keys.push(self.array_account(num(start)));
                    }
                }
                self.call(&data, &keys)
            }
            "set_price" => {
                let mut data = vec![8u8];
                data.extend(num::<u128>(c[1]).to_le_bytes());
                self.call(&data, &[pool])
            }
            "donate" => {
                // A plain token transfer from a user into a vault, which anyone may make: the real token program, no handler of the pool.
                let (user, token): (usize, usize) = (num(c[1]), num(c[2]));
                let u = &self.users[user];
                let ix = spl_token::instruction::transfer(&spl_token::id(), &u.atas[token], &self.vaults[token], &u.wallet, &[], num(c[3]))
                    .expect("a transfer instruction");
                self.call_token(&ix)
            }
            other => panic!("unknown operation {other}"),
        }
    }

    // ── the state, decoded from the account bytes ─────────────────────

    pub(super) fn view(&self) -> View {
        let mut view = View::default();
        let pool = &self.accounts[&self.pool];
        if pool.owner == PROGRAM {
            let p = Pool::unpack(&pool.data).expect("the pool decodes");
            assert!(p.is_initialized);
            assert_eq!(
                (p.bump, p.mint_0, p.mint_1, p.vault_0, p.vault_1, p.fee_pips, p.tick_spacing),
                (self.bump, MINTS[0], MINTS[1], self.vaults[0], self.vaults[1], self.fee_pips, self.spacing),
                "the pool's identity fields never change"
            );
            let first = (MIN_TICK as i64).div_euclid(self.span()) * self.span();
            let bits = tick_array_count(self.spacing);
            let mut bitmap = Vec::new();
            for (i, byte) in p.tick_array_bitmap.iter().enumerate() {
                for bit in 0..8 {
                    if (byte >> bit) & 1 == 1 {
                        assert!(i * 8 + bit < bits, "a bit past the band is set");
                        bitmap.push((first + (i * 8 + bit) as i64 * self.span()) as i32);
                    }
                }
            }
            view.pool = Some(PoolView {
                cur: p.current_tick,
                sqrt: p.sqrt_price,
                liq: p.liquidity,
                fg0: p.fee_growth_global_0,
                fg1: p.fee_growth_global_1,
                pos_liq: p.position_liquidity,
                bitmap,
            });
        }
        for (&start, &(key, bump)) in &self.arrays {
            let acct = &self.accounts[&key];
            if acct.owner != PROGRAM {
                continue;
            }
            assert_eq!(unpack_tick_array_header(&acct.data).expect("the header decodes"), (bump, self.pool, start));
            let mut ticks = BTreeMap::new();
            for k in 0..TICK_ARRAY_SIZE {
                let off = TICK_ARRAY_HEADER_LEN + k * TICK_LEN;
                let tick = Tick::unpack(&acct.data[off..off + TICK_LEN]);
                if tick != Tick::default() {
                    ticks.insert(start + k as i32 * self.spacing as i32, tick);
                }
            }
            view.arrays.insert(start, ticks);
        }
        for (&(user, lo, hi), &(key, bump)) in &self.positions {
            let acct = &self.accounts[&key];
            if acct.owner != PROGRAM {
                continue;
            }
            let p = Position::unpack(&acct.data[8..]).expect("the position decodes");
            assert!(p.is_initialized);
            assert_eq!(
                (p.bump, p.pool, p.owner, p.tick_lower, p.tick_upper),
                (bump, self.pool, self.users[user].wallet, lo, hi),
                "a position's identity fields never change"
            );
            view.positions.insert(
                (user, lo, hi),
                [
                    p.liquidity,
                    p.fee_growth_inside_0_last,
                    p.fee_growth_inside_1_last,
                    p.tokens_owed_0 as u128,
                    p.tokens_owed_1 as u128,
                ],
            );
        }
        view.vaults = [token_amount(&self.accounts[&self.vaults[0]]), token_amount(&self.accounts[&self.vaults[1]])];
        view.users = self
            .users
            .iter()
            .map(|u| [token_amount(&self.accounts[&u.atas[0]]), token_amount(&self.accounts[&u.atas[1]])])
            .collect();
        view
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct PoolView {
    pub(super) cur: i32,
    pub(super) sqrt: u128,
    pub(super) liq: u128,
    pub(super) fg0: u128,
    pub(super) fg1: u128,
    pub(super) pos_liq: u128,
    /// The starts of the arrays whose bit is set, ascending.
    pub(super) bitmap: Vec<i32>,
}

/// The state a replay compares: what the file's rows describe and the world decodes.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct View {
    /// `None` until the pool is initialized.
    pub(super) pool: Option<PoolView>,
    /// Each existing array's start, to its ticks other than the all-zero one.
    pub(super) arrays: BTreeMap<i32, BTreeMap<i32, Tick>>,
    /// `(user, lower, upper)` to `[liquidity, last growth 0, last growth 1, owed 0, owed 1]`.
    pub(super) positions: BTreeMap<(usize, i32, i32), [u128; 5]>,
    pub(super) vaults: [u64; 2],
    pub(super) users: Vec<[u64; 2]>,
}

/// One state row of the file applied to the expected state.
fn apply_row(expected: &mut View, row: &[&str]) {
    match row[0] {
        "pool" => {
            let bitmap = if row[7] == "-" { Vec::new() } else { row[7].split(';').map(num).collect() };
            expected.pool = Some(PoolView {
                cur: num(row[1]),
                sqrt: num(row[2]),
                liq: num(row[3]),
                fg0: num(row[4]),
                fg1: num(row[5]),
                pos_liq: num(row[6]),
                bitmap,
            });
        }
        "array" => {
            expected.arrays.entry(num(row[1])).or_default();
        }
        "tick" => {
            let start: i32 = num(row[1]);
            let tick: i32 = num(row[2]);
            let value = Tick {
                liquidity_gross: num(row[3]),
                liquidity_net: num(row[4]),
                fee_growth_outside_0: num(row[5]),
                fee_growth_outside_1: num(row[6]),
            };
            let ticks = expected.arrays.get_mut(&start).expect("a tick row names an array that exists");
            if value == Tick::default() {
                ticks.remove(&tick);
            } else {
                ticks.insert(tick, value);
            }
        }
        "pos" => {
            expected.positions.insert(
                (num(row[1]), num(row[2]), num(row[3])),
                [num(row[4]), num(row[5]), num(row[6]), num(row[7]), num(row[8])],
            );
        }
        "posdel" => {
            expected.positions.remove(&(num(row[1]), num(row[2]), num(row[3])));
        }
        "vaults" => expected.vaults = [num(row[1]), num(row[2])],
        "bal" => {
            let user: usize = num(row[1]);
            expected.users[user] = [num(row[2]), num(row[3])];
        }
        other => panic!("unknown state row {other}"),
    }
}

/// What a replay did, for the test to count.
#[derive(Default, Debug)]
struct Stats {
    sequences: Vec<String>,
    ok: BTreeMap<String, usize>,
    refused: BTreeMap<String, usize>,
    /// How many refusals carried each error name.
    errors: BTreeMap<String, usize>,
}

/// Replays every sequence of `text`, panicking with the row on the first difference.
fn replay(text: &str) -> Stats {
    let lines: Vec<&str> = text.lines().filter(|l| l.starts_with("[\"")).collect();
    // A row is a JSON array of strings with no escapes: the odd pieces between the quotes.
    let rows: Vec<Vec<&str>> = lines.iter().map(|l| l.split('"').skip(1).step_by(2).collect()).collect();
    let mut stats = Stats::default();
    let mut world: Option<World> = None;
    let mut expected = View::default();
    let mut name = String::new();
    let mut i = 0;
    while i < rows.len() {
        let row = &rows[i];
        match row[0] {
            "seq" => {
                name = row[1].to_string();
                let users: usize = num(row[4]);
                let balances: Vec<[u64; 2]> = (0..users).map(|u| [num(row[5 + 2 * u]), num(row[6 + 2 * u])]).collect();
                let w = World::new(num(row[2]), num(row[3]), &balances);
                expected = View { users: balances, ..View::default() };
                assert_eq!(w.view(), expected, "{name}: the world does not start as the sequence says");
                world = Some(w);
                stats.sequences.push(name.clone());
                i += 1;
            }
            "op" => {
                let w = world.as_mut().expect("an op row follows a seq row");
                let (op_line, result) = (lines[i], &rows[i + 1]);
                i += 2;
                let mut deltas: Vec<&Vec<&str>> = Vec::new();
                while i < rows.len() && rows[i][0] != "op" && rows[i][0] != "seq" {
                    deltas.push(&rows[i]);
                    i += 1;
                }
                let got = w.apply(&row[1..]);
                let got_name = match &got {
                    Ok(()) => "ok".to_string(),
                    Err(e) => error_name(e, w.from_cpi),
                };
                let want_name = if result[0] == "ok" { "ok".to_string() } else { result[1].to_string() };
                assert_eq!(got_name, want_name, "{name}: {op_line}: the result");
                if result[0] == "ok" {
                    for delta in deltas {
                        apply_row(&mut expected, delta);
                    }
                    *stats.ok.entry(row[1].to_string()).or_default() += 1;
                } else {
                    assert!(deltas.is_empty(), "{name}: {op_line}: a refused call has no state rows");
                    *stats.refused.entry(row[1].to_string()).or_default() += 1;
                    *stats.errors.entry(want_name.clone()).or_default() += 1;
                }
                assert_eq!(w.view(), expected, "{name}: after {op_line}: the full state");
            }
            other => panic!("a {other} row outside a sequence"),
        }
    }
    stats
}

const PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../contracts/test/vectors/clmm-state-sequences.json");

fn file() -> String {
    std::fs::read_to_string(PATH).expect("contracts/test/vectors/clmm-state-sequences.json is missing")
}

#[test]
fn error_names_are_the_error_codes() {
    assert_eq!(ClmmError::InvalidParams as usize + 1, ERROR_NAMES.len());
    // Every variant of the enum, in any order: its code indexes the table at its own name.
    let all = [
        ClmmError::TickOutOfBounds,
        ClmmError::SqrtPriceOutOfBounds,
        ClmmError::MathOverflow,
        ClmmError::ZeroLiquidity,
        ClmmError::InvalidTickRange,
        ClmmError::InvalidTickArraySequence,
        ClmmError::InvalidInstruction,
        ClmmError::AlreadyInitialized,
        ClmmError::Uninitialized,
        ClmmError::AddressMismatch,
        ClmmError::InvalidTokenAccount,
        ClmmError::IncorrectTokenProgram,
        ClmmError::Unauthorized,
        ClmmError::SlippageExceeded,
        ClmmError::InvalidParams,
    ];
    assert_eq!(all.len(), ERROR_NAMES.len());
    let mut seen = [false; 15];
    for e in &all {
        let code = e.clone() as usize;
        assert_eq!(ERROR_NAMES[code], format!("{e:?}"), "the name at code {code}");
        assert_eq!(error_name(&ProgramError::from(e.clone()), false), format!("{e:?}"));
        assert!(!std::mem::replace(&mut seen[code], true), "code {code} listed twice");
    }
    for (name, e) in [
        ("TickOutOfBounds", ClmmError::TickOutOfBounds),
        ("ZeroLiquidity", ClmmError::ZeroLiquidity),
        ("SlippageExceeded", ClmmError::SlippageExceeded),
        ("InvalidParams", ClmmError::InvalidParams),
    ] {
        assert_eq!(error_name(&ProgramError::from(e), false), name);
    }
    assert_eq!(error_name(&ProgramError::Custom(1), false), "SqrtPriceOutOfBounds");
    assert_eq!(error_name(&ProgramError::Custom(1), true), "Token(Custom(1))", "the token program's InsufficientFunds has the same code");
}

#[test]
fn the_real_handlers_end_in_the_states_the_file_expects() {
    let stats = replay(&file());
    for edge in [
        "lifecycle",
        "zero_duration_open_then_full_close",
        "downward_cross_on_a_tick_and_a_step_that_moves_nothing",
        "crossing_cap_16",
        "tick_array_window_edges",
        "band_edges",
        "set_price",
        "refusals_change_nothing",
    ] {
        assert!(stats.sequences.iter().any(|s| s == edge), "the file has no sequence {edge}");
    }
    for op in ["init_pool", "init_array", "open", "increase", "decrease", "collect", "close", "swap", "set_price"] {
        assert!(stats.ok.get(op).copied().unwrap_or(0) > 0, "no operation {op} succeeds in the file: {stats:?}");
    }
    for op in ["init_pool", "init_array", "open", "increase", "decrease", "close", "swap", "set_price"] {
        assert!(stats.refused.get(op).copied().unwrap_or(0) > 0, "no operation {op} is refused in the file: {stats:?}");
    }
    assert!(stats.ok.values().sum::<usize>() > 100 && stats.refused.values().sum::<usize>() > 20, "{stats:?}");
}

const MODEL_PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../contracts/test/vectors/lean-clmm-state.json");

/// The sequences the Lean model of the state machine writes, run through the real handlers and the real token program: every operation's verdict (`ok`, or the same
/// refusal) and the whole state after it must be the model's.
#[test]
fn lean_vectors_the_real_handlers_end_in_the_states_the_model_expects() {
    let text = std::fs::read_to_string(MODEL_PATH).expect("contracts/test/vectors/lean-clmm-state.json is missing");
    let stats = replay(&text);
    // Every tier has each scripted edge.
    for tier in ["_500_8", "_3000_64", "_10000_128"] {
        for edge in [
            "lifecycle",
            "flash_open_then_close",
            "close_needs_nothing_owed",
            "downward_cross_on_a_tick",
            "crossing_cap_16",
            "crossing_cap_16_wide",
            "tick_array_window_edges",
            "band_edges",
            "band_price",
            "set_price",
            "zero_delta_pokes",
            "refusals",
            "token_limits",
        ] {
            let name = format!("{edge}{tier}");
            assert!(stats.sequences.iter().any(|s| *s == name), "the file has no sequence {name}");
        }
    }
    assert!(stats.sequences.iter().any(|s| s.starts_with("bad_tier_")), "the file has no sequence of a tier that is refused");
    assert!(stats.sequences.iter().filter(|s| s.starts_with("random_")).count() >= 100, "too few random sequences");
    // Every operation succeeds and is refused somewhere.
    let ops = ["init_pool", "init_array", "open", "increase", "decrease", "collect", "close", "swap", "set_price", "donate"];
    for op in ops {
        assert!(stats.ok.get(op).copied().unwrap_or(0) >= 20, "too few operations {op} succeed in the file: {stats:?}");
        assert!(stats.refused.get(op).copied().unwrap_or(0) >= 5, "too few operations {op} are refused in the file: {stats:?}");
    }
    // Every refusal the handlers can reach from well-formed accounts, each seen more than once.
    for name in [
        "TickOutOfBounds",
        "SqrtPriceOutOfBounds",
        "MathOverflow",
        "ZeroLiquidity",
        "InvalidTickRange",
        "InvalidTickArraySequence",
        "AlreadyInitialized",
        "SlippageExceeded",
        "InvalidParams",
        "IllegalOwner",
        "Token(Custom(1))",
        "Token(Custom(14))",
    ] {
        assert!(stats.errors.get(name).copied().unwrap_or(0) >= 2, "too few refusals {name} in the file: {:?}", stats.errors);
    }
    let (ok, refused): (usize, usize) = (stats.ok.values().sum(), stats.refused.values().sum());
    assert!(ok >= 3000 && refused >= 500, "ok {ok}, refused {refused}: {stats:?}");
}

// ── the replay catches a wrong state ──────────────────────────────────

/// `text` with cell `cell` of the first row that starts with `prefix` and holds a number increased by one.
fn bump_cell(text: &str, prefix: &str, cell: usize) -> String {
    let mut done = false;
    text.lines()
        .map(|line| {
            if !done && line.starts_with(prefix) {
                done = true;
                let mut cells: Vec<String> = line.trim_end_matches(',').split('"').skip(1).step_by(2).map(str::to_string).collect();
                let value: i128 = cells[cell].parse().expect("a number cell");
                cells[cell] = (value + 1).to_string();
                let row = cells.iter().map(|c| format!("\"{c}\"")).collect::<Vec<_>>().join(",");
                format!("[{row}]{}", if line.ends_with(',') { "," } else { "" })
            } else {
                line.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// `text` without the first row that starts with `prefix`.
fn drop_row(text: &str, prefix: &str) -> String {
    let mut done = false;
    text.lines()
        .filter(|line| {
            let drop = !done && line.starts_with(prefix);
            done |= drop;
            !drop
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
#[should_panic(expected = "the full state")]
fn a_wrong_pool_liquidity_is_caught() {
    replay(&bump_cell(&file(), "[\"pool\",\"0\",\"18446744073709551616\",\"1", 3));
}

#[test]
#[should_panic(expected = "the full state")]
fn a_wrong_vault_balance_is_caught() {
    replay(&bump_cell(&file(), "[\"vaults\"", 1));
}

#[test]
#[should_panic(expected = "the full state")]
fn a_wrong_user_balance_is_caught() {
    replay(&bump_cell(&file(), "[\"bal\"", 2));
}

#[test]
#[should_panic(expected = "the full state")]
fn a_wrong_tick_value_is_caught() {
    replay(&bump_cell(&file(), "[\"tick\"", 5));
}

#[test]
#[should_panic(expected = "the full state")]
fn a_wrong_position_value_is_caught() {
    replay(&bump_cell(&file(), "[\"pos\",\"0\",\"-128\",\"128\",\"1", 4));
}

#[test]
#[should_panic(expected = "the full state")]
fn a_missing_state_row_is_caught() {
    replay(&drop_row(&file(), "[\"tick\""));
}

#[test]
#[should_panic(expected = "the full state")]
fn a_missing_bitmap_bit_is_caught() {
    replay(&file().replacen(",\"-5632;0\"]", ",\"0\"]", 1));
}

#[test]
#[should_panic(expected = "the result")]
fn a_wrong_refusal_name_is_caught() {
    replay(&file().replacen("[\"err\",\"SlippageExceeded\"]", "[\"err\",\"InvalidParams\"]", 1));
}

#[test]
#[should_panic(expected = "the result")]
fn a_call_expected_to_succeed_that_is_refused_is_caught() {
    replay(&file().replacen("[\"err\",\"AlreadyInitialized\"]", "[\"ok\"]", 1));
}

fn model_file() -> String {
    std::fs::read_to_string(MODEL_PATH).expect("contracts/test/vectors/lean-clmm-state.json is missing")
}

#[test]
#[should_panic(expected = "the full state")]
fn a_wrong_tick_in_the_model_file_is_caught() {
    replay(&bump_cell(&model_file(), "[\"tick\"", 5));
}

#[test]
#[should_panic(expected = "the full state")]
fn a_wrong_position_in_the_model_file_is_caught() {
    replay(&bump_cell(&model_file(), "[\"pos\"", 4));
}

#[test]
#[should_panic(expected = "the full state")]
fn a_wrong_pool_in_the_model_file_is_caught() {
    replay(&bump_cell(&model_file(), "[\"pool\"", 6));
}

#[test]
#[should_panic(expected = "the full state")]
fn a_missing_vault_row_in_the_model_file_is_caught() {
    replay(&drop_row(&model_file(), "[\"vaults\""));
}

#[test]
#[should_panic(expected = "the result")]
fn a_wrong_refusal_in_the_model_file_is_caught() {
    replay(&model_file().replacen("[\"err\",\"IllegalOwner\"]", "[\"err\",\"InvalidParams\"]", 1));
}

#[test]
fn without_the_rollback_a_refused_call_would_leave_a_changed_state() {
    // The call below fails at the token transfer, after the handler packed the pool and the position and wrote the ticks.
    let run = |rollback: bool| {
        let mut w = World::new(3000, 64, &[[1000, 1000]]);
        w.rollback = rollback;
        for op in [
            &["init_pool", "18446744073709551616"][..],
            &["init_array", "-5632"],
            &["init_array", "0"],
            &["open", "0", "-128", "128"],
        ] {
            w.apply(op).unwrap();
        }
        let before = w.view();
        let refused = w.apply(&["increase", "0", "-128", "128", "1000000000000", "18446744073709551615", "18446744073709551615", "auto"]);
        (refused, before, w.view())
    };
    let (refused, before, after) = run(true);
    assert_eq!(refused, Err(ProgramError::Custom(1)));
    assert_eq!(before, after, "with the rollback a refused call changes nothing");
    let (refused, before, after) = run(false);
    assert_eq!(refused, Err(ProgramError::Custom(1)));
    assert_ne!(before, after, "the handler writes state before the transfer fails, so the rollback is what restores it");
}

/// The handlers' path for an address that already holds lamports: `Transfer` to rent exemption when it is below, then `Allocate` and `Assign`.
/// The sequence file has no row for it, so the replay does not reach it; this test does, for each of the three accounts a handler creates.
#[test]
fn a_donated_account_is_topped_up_allocated_and_assigned() {
    let rent = |len: usize| Rent::default().minimum_balance(len);
    for which in ["pool", "array", "position"] {
        let len = match which {
            "pool" => POOL_LEN,
            "array" => TICK_ARRAY_LEN,
            _ => POSITION_LEN,
        };
        // The lamports the address holds before the call, and what the payer then pays: the shortfall, or nothing at or above rent.
        for (donated, paid) in [(1u64, rent(len) - 1), (rent(len) - 1, 1), (rent(len), 0), (rent(len) + 5, 0)] {
            let setup = |w: &mut World| {
                if which != "pool" {
                    w.apply(&["init_pool", "18446744073709551616"]).unwrap();
                }
                if which == "position" {
                    w.apply(&["init_array", "-5632"]).unwrap();
                    w.apply(&["init_array", "0"]).unwrap();
                }
            };
            let op: &[&str] = match which {
                "pool" => &["init_pool", "18446744073709551616"],
                "array" => &["init_array", "0"],
                _ => &["open", "0", "-128", "128"],
            };
            // The same calls on an address nobody donated to.
            let mut plain = World::new(3000, 64, &[[1000, 1000]]);
            setup(&mut plain);
            plain.apply(op).unwrap();

            let mut w = World::new(3000, 64, &[[1000, 1000]]);
            setup(&mut w);
            let key = match which {
                "pool" => w.pool,
                "array" => w.array_account(0),
                _ => w.position_account(0, -128, 128),
            };
            w.accounts.get_mut(&key).unwrap().lamports = donated;
            let payer_before = w.accounts[&w.payer].lamports;
            assert_eq!(w.accounts[&key].owner, system_program::id(), "{which}: the donated address starts system-owned");
            w.apply(op).unwrap_or_else(|e| panic!("{which} holding {donated}: {e:?}"));

            let acct = &w.accounts[&key];
            assert_eq!(acct.owner, PROGRAM, "{which} holding {donated}: assigned to the program");
            assert_eq!(acct.lamports, donated.max(rent(len)), "{which} holding {donated}: rent-exempt, nothing taken above it");
            assert_eq!(payer_before - w.accounts[&w.payer].lamports, paid, "{which} holding {donated}: the payer pays only the shortfall");
            assert_eq!(w.view(), plain.view(), "{which} holding {donated}: the same state as without a donation");
        }
    }
}

fn freeze(w: &mut World, key: Pubkey) {
    let acct = w.accounts.get_mut(&key).expect("the account is in the world");
    let mut a = spl_token::state::Account::unpack(&acct.data).expect("a token account");
    a.state = spl_token::state::AccountState::Frozen;
    a.pack_into_slice(&mut acct.data);
}

/// A handler skips a transfer of zero tokens. The token program accepts a zero transfer between two ordinary accounts, so a handler that sent one would change nothing the
/// replay sees; it refuses one that touches a frozen account, so here every token account is frozen: a collect with nothing owed, and a swap in a pool with no liquidity (the price
/// moves to the band edge and no token moves), must still succeed.
#[test]
fn a_zero_amount_never_reaches_a_frozen_token_account() {
    let mut w = World::new(3000, 64, &[[1000, 1000]]);
    for op in [&["init_pool", "18446744073709551616"][..], &["init_array", "-5632"], &["init_array", "0"], &["open", "0", "-128", "128"]] {
        w.apply(op).unwrap();
    }
    let u = w.users[0].clone();
    for key in [u.atas[0], u.atas[1], w.vaults[0], w.vaults[1]] {
        freeze(&mut w, key);
    }
    w.apply(&["collect", "0", "-128", "128"]).expect("nothing is owed, so no transfer");
    w.apply(&["swap", "0", "1", "1000", "0", "0", "-"]).expect("no liquidity, so no token moves");
    assert_eq!(w.view().vaults, [0, 0]);
}

/// The account checks of the handlers, which the sequence file cannot reach because the replay gives every handler the accounts it should get. Each call below changes one thing about an
/// otherwise correct call (a bump, a key, a signer, the owner recorded in a vault) so that exactly one operand of a check holds, and the handler must refuse it with the refusal of that check.
#[test]
fn a_handler_refuses_a_wrong_account() {
    fn refusal(e: ClmmError) -> ProgramResult {
        Err(e.into())
    }
    let price = 1u128 << 64;
    let init_data = |w: &World, bump: u8| {
        let mut d = vec![0u8, bump];
        d.extend(w.fee_pips.to_le_bytes());
        d.extend(w.spacing.to_le_bytes());
        d.extend(price.to_le_bytes());
        d
    };
    let init_keys = |w: &World, pool: Pubkey| [pool, MINTS[0], MINTS[1], w.vaults[0], w.vaults[1], w.payer, system_program::id()];

    // init_pool: the right key with a wrong bump, a wrong key with the right bump, a vault the pool does not own.
    let mut w = World::new(3000, 64, &[[1_000_000_000_000, 1_000_000_000_000]]);
    assert_eq!(w.call(&init_data(&w, w.bump ^ 1), &init_keys(&w, w.pool)), refusal(ClmmError::AddressMismatch), "pool: a wrong bump");
    let other = w.array_account(0);
    assert_eq!(w.call(&init_data(&w, w.bump), &init_keys(&w, other)), refusal(ClmmError::AddressMismatch), "pool: a wrong key");
    let good = w.accounts[&w.vaults[0]].data.clone();
    w.accounts.get_mut(&w.vaults[0]).unwrap().data = token_account(&MINTS[0], &Pubkey::new_unique(), 0);
    assert_eq!(w.call(&init_data(&w, w.bump), &init_keys(&w, w.pool)), refusal(ClmmError::InvalidTokenAccount), "pool: a vault with another owner");
    w.accounts.get_mut(&w.vaults[0]).unwrap().data = good;
    w.apply(&["init_pool", "18446744073709551616"]).unwrap();

    // init_tick_array and open_position: a wrong bump.
    let array = w.array_account(0);
    let bump = w.arrays[&0].1;
    let mut data = vec![1u8];
    data.extend(0i32.to_le_bytes());
    data.push(bump ^ 1);
    assert_eq!(w.call(&data, &[w.pool, array, w.payer, system_program::id()]), refusal(ClmmError::AddressMismatch), "array: a wrong bump");
    w.apply(&["init_array", "-5632"]).unwrap();
    w.apply(&["init_array", "0"]).unwrap();
    let position = w.position_account(0, -128, 128);
    let bump = w.positions[&(0, -128, 128)].1;
    let wallet = w.users[0].wallet;
    let mut data = vec![2u8];
    data.extend((-128i32).to_le_bytes());
    data.extend(128i32.to_le_bytes());
    data.push(bump ^ 1);
    assert_eq!(w.call(&data, &[w.pool, position, wallet, w.payer, system_program::id()]), refusal(ClmmError::AddressMismatch), "position: a wrong bump");
    w.apply(&["open", "0", "-128", "128"]).unwrap();
    w.apply(&["increase", "0", "-128", "128", "1000000", "18446744073709551615", "18446744073709551615", "auto"]).unwrap();

    // increase, collect and swap: the first vault key is the second vault's, the second is right; then the owner is right but does not sign.
    let u = w.users[0].clone();
    let (lower, upper) = (w.array_account(-5632), w.array_account(0));
    let (v0, v1, token, pool) = (w.vaults[0], w.vaults[1], spl_token::id(), w.pool);
    let mut inc = vec![3u8];
    inc.extend(1000u128.to_le_bytes());
    inc.extend(u64::MAX.to_le_bytes());
    inc.extend(u64::MAX.to_le_bytes());
    let mut swap = vec![7u8, 1];
    swap.extend(1000u64.to_le_bytes());
    swap.extend(0u64.to_le_bytes());
    swap.extend(0u128.to_le_bytes());
    let before = w.view();
    assert_eq!(w.call(&inc, &[pool, position, wallet, u.atas[0], u.atas[1], v1, v1, token, lower, upper]), refusal(ClmmError::InvalidTokenAccount), "increase: a wrong vault");
    assert_eq!(w.call(&[5u8], &[pool, position, wallet, u.atas[0], u.atas[1], v1, v1, token]), refusal(ClmmError::InvalidTokenAccount), "collect: a wrong vault");
    assert_eq!(w.call(&swap, &[pool, wallet, u.atas[0], u.atas[1], v1, v1, token, lower, upper]), refusal(ClmmError::InvalidTokenAccount), "swap: a wrong vault");
    w.accounts.get_mut(&wallet).unwrap().signer = false;
    assert_eq!(w.call(&inc, &[pool, position, wallet, u.atas[0], u.atas[1], v0, v1, token, lower, upper]), refusal(ClmmError::Unauthorized), "increase: no signature");
    assert_eq!(w.call(&[5u8], &[pool, position, wallet, u.atas[0], u.atas[1], v0, v1, token]), refusal(ClmmError::Unauthorized), "collect: no signature");
    assert_eq!(w.call(&[6u8], &[position, wallet]), refusal(ClmmError::Unauthorized), "close: no signature");
    w.accounts.get_mut(&wallet).unwrap().signer = true;
    assert_eq!(w.view(), before, "a refused call changes nothing");
}

// ── the owner and pool guards, as one law over every handler that takes a position ─────────────────────────────

/// The handlers that act on an existing position. `increase` and `decrease` are one function, `modify_liquidity`. `open_position` creates a
/// position (its owner need not sign, as its doc says) and `swap` takes none, so neither is in the law.
#[derive(Clone, Copy, Debug)]
enum PositionHandler {
    Increase,
    Decrease,
    Collect,
    Close,
}

const POSITION_HANDLERS: [PositionHandler; 4] =
    [PositionHandler::Increase, PositionHandler::Decrease, PositionHandler::Collect, PositionHandler::Close];

impl PositionHandler {
    /// The function of `processor.rs` the instruction dispatches to.
    fn function(self) -> &'static str {
        match self {
            PositionHandler::Increase | PositionHandler::Decrease => "modify_liquidity",
            PositionHandler::Collect => "collect",
            PositionHandler::Close => "close_position",
        }
    }

    /// Whether the handler takes the pool account, and so checks the position's `pool` against it. `ClosePosition` takes `[position, owner]` only.
    fn takes_pool(self) -> bool {
        !matches!(self, PositionHandler::Close)
    }

    /// The range of user 0's position the handler is given: a funded one with fees owed, and for close an empty one.
    fn range(self) -> (i32, i32) {
        match self {
            PositionHandler::Close => (-128, 128),
            _ => (-640, 640),
        }
    }

    /// The call (instruction data and accounts) of user 0's position, with `signer`'s wallet in the owner place and `signer`'s own token accounts
    /// as the payer or the payee. The pool, the vaults and the arrays are the right ones.
    fn call_of(self, w: &mut World, signer: usize) -> (Vec<u8>, Vec<Pubkey>) {
        let (lo, hi) = self.range();
        let position = w.positions[&(0, lo, hi)].0;
        let s = w.users[signer].clone();
        let (pool, v0, v1, token) = (w.pool, w.vaults[0], w.vaults[1], spl_token::id());
        match self {
            PositionHandler::Increase | PositionHandler::Decrease => {
                let [lower, upper] = w.modify_arrays("auto", lo, hi);
                let (tag, bound) = if matches!(self, PositionHandler::Increase) { (3u8, u64::MAX) } else { (4u8, 0u64) };
                let mut data = vec![tag];
                data.extend(1000u128.to_le_bytes());
                data.extend(bound.to_le_bytes());
                data.extend(bound.to_le_bytes());
                (data, vec![pool, position, s.wallet, s.atas[0], s.atas[1], v0, v1, token, lower, upper])
            }
            PositionHandler::Collect => (vec![5u8], vec![pool, position, s.wallet, s.atas[0], s.atas[1], v0, v1, token]),
            PositionHandler::Close => (vec![6u8], vec![position, s.wallet]),
        }
    }

    /// What the handler does for the owner, read from the two views: not only that the state changed, but how.
    fn did_its_work(self, before: &View, after: &View) -> bool {
        let (lo, hi) = self.range();
        let key = (0, lo, hi);
        let held = |v: &View| v.users[0][0] as u128 + v.users[0][1] as u128;
        match self {
            PositionHandler::Increase => {
                after.positions[&key][0] == before.positions[&key][0] + 1000 && held(after) < held(before)
            }
            PositionHandler::Decrease => {
                after.positions[&key][0] + 1000 == before.positions[&key][0] && held(after) > held(before)
            }
            PositionHandler::Collect => {
                let owed = before.positions[&key];
                owed[3] > 0
                    && owed[4] > 0
                    && after.positions[&key][3..] == [0, 0]
                    && after.users[0][0] as u128 == before.users[0][0] as u128 + owed[3]
                    && after.users[0][1] as u128 == before.users[0][1] as u128 + owed[4]
            }
            PositionHandler::Close => before.positions.contains_key(&key) && !after.positions.contains_key(&key),
        }
    }
}

/// Two users hold tokens; user 0 has a funded position that earned fees in both tokens and has them checkpointed as owed (a swap each way, then a
/// small decrease), and an empty position.
fn guarded_world() -> World {
    let mut w = World::new(3000, 64, &[[1_000_000_000_000_000, 1_000_000_000_000_000], [1_000_000_000_000_000, 1_000_000_000_000_000]]);
    let max = u64::MAX.to_string();
    w.apply(&["init_pool", &(1u128 << 64).to_string()]).unwrap();
    for start in ["-5632", "0", "-16896", "16896"] {
        w.apply(&["init_array", start]).unwrap();
    }
    w.apply(&["open", "0", "-640", "640"]).unwrap();
    w.apply(&["open", "0", "-128", "128"]).unwrap();
    w.apply(&["increase", "0", "-640", "640", "1000000000000", &max, &max, "auto"]).unwrap();
    w.apply(&["swap", "1", "1", "1000000000", "0", "0", "0;-5632"]).unwrap();
    w.apply(&["swap", "1", "0", "1000000000", "0", "0", "-5632;0"]).unwrap();
    w.apply(&["decrease", "0", "-640", "640", "1000", "0", "0", "auto"]).unwrap();
    let owed = w.view().positions[&(0, -640, 640)];
    assert!(owed[3] > 0 && owed[4] > 0, "the funded position has fees owed in both tokens");
    w
}

/// Every account of the world: lamports, owner and data.
fn snapshot(w: &World) -> Vec<(Pubkey, u64, Pubkey, Vec<u8>)> {
    w.accounts.values().map(|a| (a.key, a.lamports, a.owner, a.data.clone())).collect()
}

/// Write `pool` as the stored pool of user 0's position of the handler.
fn set_stored_pool(w: &mut World, h: PositionHandler, pool: Pubkey) {
    let (lo, hi) = h.range();
    let key = w.positions[&(0, lo, hi)].0;
    let acct = w.accounts.get_mut(&key).expect("the position is in the world");
    let mut p = Position::unpack(&acct.data[8..]).expect("the position decodes");
    p.pool = pool;
    p.pack(&mut acct.data[8..]);
}

/// The positive control of the two laws below: with the owner signing and the position in the pool the call is passed, every handler that takes a
/// position serves it and does its work.
#[test]
fn every_handler_that_takes_a_position_serves_its_owner_in_its_own_pool() {
    for h in POSITION_HANDLERS {
        let mut w = guarded_world();
        let before = w.view();
        let (data, keys) = h.call_of(&mut w, 0);
        let snap = snapshot(&w);
        assert_eq!(w.call(&data, &keys), Ok(()), "{h:?}");
        assert_ne!(snapshot(&w), snap, "{h:?}: the call changes the accounts");
        assert!(h.did_its_work(&before, &w.view()), "{h:?}: it did its work");
    }
}

/// The owner check is the only guard of a position: `load_position` does not derive the position's address, and the payout goes to whichever token
/// account the call names. The law, on every handler that takes a position: a signer who is not the position's owner, with their own wallet and token
/// accounts, is refused with `Unauthorized`, and the refusal changes nothing (the world does not roll the call back here). Were the check gone, increase would
/// credit liquidity the owner paid nothing for, decrease and collect would pay the owner's principal and fees to the other user, and close would pay them the rent.
#[test]
fn a_signer_who_is_not_the_owner_is_refused_by_every_handler_that_takes_a_position() {
    for h in POSITION_HANDLERS {
        let mut w = guarded_world();
        w.rollback = false;
        let (data, keys) = h.call_of(&mut w, 1);
        assert!(w.accounts[&w.users[1].wallet].signer, "the other user signs");
        let snap = snapshot(&w);
        assert_eq!(w.call(&data, &keys), Err(ClmmError::Unauthorized.into()), "{h:?}");
        assert_eq!(snapshot(&w), snap, "{h:?}: a refused call changes nothing");
        // The same call by the owner is passed, so the signer was the whole difference.
        let (data, keys) = h.call_of(&mut w, 0);
        assert_eq!(w.call(&data, &keys), Ok(()), "{h:?}: the owner is served");
    }
}

/// The pool check is the only thing that ties a position to the pool whose vaults and tick arrays a call is given. The law, on every handler that
/// takes the pool account (all but close, whose accounts are the position and the owner): a position of another pool, passed by its owner who signs, with the
/// right pool, vaults and arrays, is refused with `InvalidTokenAccount`, and the refusal changes nothing. Were the check gone, the position's liquidity
/// and fee checkpoints would be applied to this pool's ticks, and its owed amounts paid out of this pool's vaults.
#[test]
fn a_position_of_another_pool_is_refused_by_every_handler_that_takes_the_pool() {
    let other = World::new(500, 8, &[]).pool;
    for h in POSITION_HANDLERS.into_iter().filter(|h| h.takes_pool()) {
        let mut w = guarded_world();
        assert_ne!(w.pool, other);
        w.rollback = false;
        let home = w.pool;
        set_stored_pool(&mut w, h, other);
        let (data, keys) = h.call_of(&mut w, 0);
        let snap = snapshot(&w);
        assert_eq!(w.call(&data, &keys), Err(ClmmError::InvalidTokenAccount.into()), "{h:?}");
        assert_eq!(snapshot(&w), snap, "{h:?}: a refused call changes nothing");
        // The same position with its own pool recorded is passed, so the stored pool was the whole difference.
        set_stored_pool(&mut w, h, home);
        assert_eq!(w.call(&data, &keys), Ok(()), "{h:?}: the position of this pool is served");
    }
}

/// The two laws are over the handlers in `POSITION_HANDLERS`. A handler of `processor.rs` that loads a position and is not in that list would be
/// outside them, so the number of `load_position` calls in the source must be the number of functions the list names.
#[test]
fn the_owner_and_pool_laws_cover_every_function_that_loads_a_position() {
    let source = include_str!("../../processor.rs");
    let mut functions: Vec<&str> = POSITION_HANDLERS.iter().map(|h| h.function()).collect();
    functions.sort_unstable();
    functions.dedup();
    for f in &functions {
        assert!(source.contains(&format!("fn {f}(")), "processor.rs has no function {f}");
    }
    assert_eq!(
        source.matches("Self::load_position(").count(),
        functions.len(),
        "a handler loads a position and POSITION_HANDLERS does not name it: add it, with its call, to the two laws"
    );
}

/// The stub's CPI check is the chain's: a meta may ask for a signer or a writable account only if the caller holds it (a signer also through the seeds of a
/// program address), and an instruction that asks for less than the caller holds is allowed.
#[test]
fn a_cpi_asks_only_for_privileges_the_caller_holds() {
    use solana_program::instruction::AccountMeta;
    let key = Pubkey::new_unique();
    let owner = Pubkey::new_unique();
    for (caller_signer, caller_writable) in [(false, false), (false, true), (true, false), (true, true)] {
        let (mut lamports, mut data) = (0u64, Vec::<u8>::new());
        let caller = AccountInfo::new(&key, caller_signer, caller_writable, &mut lamports, &mut data, &owner, false, 0);
        for (meta_signer, meta_writable) in [(false, false), (false, true), (true, false), (true, true)] {
            let meta = AccountMeta { pubkey: key, is_signer: meta_signer, is_writable: meta_writable };
            for pda_signs in [false, true] {
                let allowed = (!meta_signer || caller_signer || pda_signs) && (!meta_writable || caller_writable);
                assert_eq!(
                    cpi_privileges(&meta, &caller, pda_signs).is_ok(),
                    allowed,
                    "caller (signer {caller_signer}, writable {caller_writable}), meta (signer {meta_signer}, writable {meta_writable}), pda {pda_signs}"
                );
            }
        }
    }
}

#[test]
fn the_stub_leaves_other_tests_alone() {
    // A thread that is not replaying gets the default behavior for a CPI and the rent sysvar: a CPI returns Ok and changes nothing, the rent sysvar is
    // unsupported. (The log output is dropped on every thread; the default prints it.)
    install_stubs();
    assert!(ACTIVE.with(|a| a.get()).is_none());
    assert!(Rent::get().is_err());

    let key = Pubkey::new_unique();
    let owner = spl_token::id();
    let (mut lamports, mut data) = (7u64, vec![1u8, 2, 3]);
    let info = AccountInfo::new(&key, true, true, &mut lamports, &mut data, &owner, false, 0);
    // A token transfer and a system transfer, each naming the account: the real processors would refuse or change them.
    for program_id in [spl_token::id(), system_program::id()] {
        let ix = Instruction::new_with_bytes(program_id, &[3, 1, 0, 0, 0, 0, 0, 0, 0], vec![solana_program::instruction::AccountMeta::new(key, true)]);
        assert_eq!(solana_program::program::invoke(&ix, &[info.clone()]), Ok(()));
    }
    assert!(!CPI_FAILED.with(|c| c.get()));
    assert_eq!((info.lamports(), info.data.borrow().to_vec()), (7, vec![1, 2, 3]), "a CPI on a thread that is not replaying changes nothing");
}

/// The band edges of the pool's price are what a swap to either limit stores, the rest of the sequence file checks them step by step.
#[test]
fn the_band_constants_are_the_ones_the_file_uses() {
    assert_eq!((MIN_TICK, MAX_TICK), (-443_636, 443_636));
    assert_eq!((MIN_SQRT_PRICE, MAX_SQRT_PRICE), (4_295_048_016, 79_226_673_515_399_013_880_257_568_879));
}
