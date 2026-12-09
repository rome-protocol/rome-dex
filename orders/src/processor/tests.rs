use super::*;
use std::{cell::RefCell, sync::Once};

#[test]
fn check_dex_program_pins_target() {
    assert!(Processor::check_dex_program(&DEX_PROGRAM_ID).is_ok());
    let err = Processor::check_dex_program(&Pubkey::new_unique()).unwrap_err();
    assert_eq!(err, OrderError::IncorrectDexProgram.into());
}

#[test]
fn check_token_program_pins_spl() {
    assert!(Processor::check_token_program(&spl::id()).is_ok());
    let err = Processor::check_token_program(&Pubkey::new_unique()).unwrap_err();
    assert_eq!(err, OrderError::IncorrectTokenProgram.into());
}

// ── close_filled refund-before-close fixtures ──────────────────────────
//
// `solana_program::program::invoke_signed` (what `escrow_transfer` and
// `close_escrow` call) dispatches to `program_stubs::sol_invoke_signed` on
// a non-`solana` target, which forwards to the installed `SyscallStubs`.
// That trait's `sol_invoke_signed` IS overridable at the pinned
// solana-program 2.1.0 (resolves to 2.3.0; confirmed by reading
// solana-cpi 2.2.1 / solana-program-2.3.0's `program.rs`), so a recording
// stub can capture the emitted CPI sequence — decoding the SPL tag +
// amount straight out of `Instruction::data` — without touching real SPL
// runtime state. Stub installation follows the `farm` crate's pattern:
// `std::sync::Once`, since syscall stubs are process-global but cargo
// runs tests on separate threads; the per-test recording buffer itself is
// a `thread_local`, cleared at the start of each test.

#[derive(Debug, Clone, PartialEq, Eq)]
enum RecordedIx {
    Transfer { amount: u64, source: Pubkey, destination: Pubkey },
    CloseAccount { destination: Pubkey },
    /// The swap CPI into the DEX: target program, (key, is_signer, is_writable) per meta, data.
    Swap { program_id: Pubkey, metas: Vec<(Pubkey, bool, bool)>, data: Vec<u8> },
    SysCreate { lamports: u64, space: u64, owner: Pubkey },
    SysTransfer { amount: u64, to: Pubkey },
    SysAllocate { space: u64 },
    SysAssign { owner: Pubkey },
}

thread_local! {
    static RECORDED: RefCell<Vec<RecordedIx>> = RefCell::new(Vec::new());
    // crank_expired reaches Clock::get(); only one syscall-stub impl can be
    // installed globally, so the recorder serves the clock too. Per-thread
    // so parallel tests cannot race on "now".
    static NOW: std::cell::Cell<i64> = const { std::cell::Cell::new(0) };
    // Lamports the stubbed swap credits to its destination token account
    // (what a real swap into a native wSOL account does).
    static SWAP_CREDIT: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
}

fn move_lamports(infos: &[AccountInfo], from: &Pubkey, to: &Pubkey, amount: Option<u64>) {
    let find = |k: &Pubkey| infos.iter().find(|i| i.key == k).expect("account passed to the CPI");
    let (src, dst) = (find(from), find(to));
    let n = amount.unwrap_or_else(|| src.lamports());
    **src.try_borrow_mut_lamports().unwrap() -= n;
    **dst.try_borrow_mut_lamports().unwrap() += n;
}

struct RecordingStubs;
impl solana_program::program_stubs::SyscallStubs for RecordingStubs {
    fn sol_invoke_signed(
        &self,
        instruction: &Instruction,
        account_infos: &[AccountInfo],
        _signers_seeds: &[&[&[u8]]],
    ) -> ProgramResult {
        let data = &instruction.data;
        if instruction.program_id == system_program::id() {
            return system_stub(instruction, account_infos);
        }
        if instruction.program_id == DEX_PROGRAM_ID {
            let credit = SWAP_CREDIT.with(|c| c.replace(0));
            if credit > 0 {
                // The swap's destination is its 7th account; the credit comes out of the pool vault side.
                let dst = instruction.accounts[6].pubkey;
                let vault = instruction.accounts[5].pubkey;
                move_lamports(account_infos, &vault, &dst, Some(credit));
            }
            RECORDED.with(|r| {
                r.borrow_mut().push(RecordedIx::Swap {
                    program_id: instruction.program_id,
                    metas: instruction
                        .accounts
                        .iter()
                        .map(|m| (m.pubkey, m.is_signer, m.is_writable))
                        .collect(),
                    data: data.clone(),
                })
            });
            return Ok(());
        }
        // SPL Transfer's accounts are [source, destination, authority];
        // CloseAccount's are [account, destination, authority] — pin
        // both source and destination so a mutant that swaps the refund
        // destination (e.g. to a self-transfer, or to the wrong party)
        // shows up as a recorded-value mismatch, not just a tag/amount
        // match.
        let rec = match data[0] {
            3 => RecordedIx::Transfer {
                amount: u64::from_le_bytes(data[1..9].try_into().unwrap()),
                source: instruction.accounts[0].pubkey,
                destination: instruction.accounts[1].pubkey,
            },
            9 => {
                // A real close sends every lamport (rent and any wSOL balance) to the destination.
                let (from, to) = (instruction.accounts[0].pubkey, instruction.accounts[1].pubkey);
                if from != to {
                    move_lamports(account_infos, &from, &to, None);
                }
                RecordedIx::CloseAccount { destination: to }
            }
            other => panic!("unexpected CPI tag in close_filled test: {other}"),
        };
        RECORDED.with(|r| r.borrow_mut().push(rec));
        Ok(())
    }

    fn sol_get_rent_sysvar(&self, var_addr: *mut u8) -> u64 {
        unsafe { std::ptr::write(var_addr as *mut Rent, Rent::default()) };
        solana_program::entrypoint::SUCCESS
    }

    fn sol_get_clock_sysvar(&self, var_addr: *mut u8) -> u64 {
        let clock = solana_program::clock::Clock {
            slot: 0,
            epoch_start_timestamp: 0,
            epoch: 0,
            leader_schedule_epoch: 0,
            unix_timestamp: NOW.with(|n| n.get()),
        };
        unsafe { std::ptr::write(var_addr as *mut solana_program::clock::Clock, clock) };
        solana_program::entrypoint::SUCCESS
    }
}

/// The system program as the runtime enforces it for these tests: `create_account` fails on an
/// address that already holds lamports. Account data is preallocated by the fixture.
fn system_stub(instruction: &Instruction, infos: &[AccountInfo]) -> ProgramResult {
    let d = &instruction.data;
    let tag = u32::from_le_bytes(d[0..4].try_into().unwrap());
    let u64_at = |i: usize| u64::from_le_bytes(d[i..i + 8].try_into().unwrap());
    let key_at = |i: usize| Pubkey::new_from_array(d[i..i + 32].try_into().unwrap());
    let find = |k: &Pubkey| infos.iter().find(|i| i.key == k).expect("account passed to the CPI");
    let rec = match tag {
        0 => {
            let target = find(&instruction.accounts[1].pubkey);
            if target.lamports() > 0 {
                return Err(ProgramError::Custom(0)); // SystemError::AccountAlreadyInUse
            }
            move_lamports(infos, &instruction.accounts[0].pubkey, target.key, Some(u64_at(4)));
            target.assign(&key_at(20));
            RecordedIx::SysCreate { lamports: u64_at(4), space: u64_at(12), owner: key_at(20) }
        }
        1 => {
            find(&instruction.accounts[0].pubkey).assign(&key_at(4));
            RecordedIx::SysAssign { owner: key_at(4) }
        }
        2 => {
            move_lamports(infos, &instruction.accounts[0].pubkey, &instruction.accounts[1].pubkey, Some(u64_at(4)));
            RecordedIx::SysTransfer { amount: u64_at(4), to: instruction.accounts[1].pubkey }
        }
        8 => RecordedIx::SysAllocate { space: u64_at(4) },
        other => panic!("unexpected system instruction in place test: {other}"),
    };
    RECORDED.with(|r| r.borrow_mut().push(rec));
    Ok(())
}

static STUBS_INIT: Once = Once::new();

/// Install the recording stub (once) and clear this thread's recorded-CPI
/// buffer for the calling test.
fn record_cpis() {
    STUBS_INIT.call_once(|| {
        solana_program::program_stubs::set_syscall_stubs(Box::new(RecordingStubs));
    });
    RECORDED.with(|r| r.borrow_mut().clear());
}

/// Set this thread's clock for the calling test (stub installed by
/// `record_cpis`, which every test that needs either calls first).
fn set_clock(now: i64) {
    record_cpis();
    NOW.with(|n| n.set(now));
}

fn recorded() -> Vec<RecordedIx> {
    RECORDED.with(|r| r.borrow().clone())
}

/// A fabricated account, owning its own buffers so `AccountInfo::new` can
/// borrow them for the duration of one call.
///
/// `data` carries 8 bytes of leading slack before the logical account
/// bytes. `AccountInfo::resize` writes the new length 8 bytes *before*
/// the data pointer it's given (see `solana-account-info-2.3.0/src/lib.rs:166-174`) —
/// on-chain those bytes are the runtime's serialized input-buffer length
/// prefix, so the write is valid there. A host fixture that hands
/// `AccountInfo::new` a bare `Vec<u8>` has no such prefix, so that write
/// lands in the allocator's own chunk header: harmless on macOS (whose
/// allocator keeps metadata elsewhere) but corrupts glibc's malloc
/// bookkeeping, surfacing as `free(): invalid pointer` at process exit.
/// Owning the 8 bytes ourselves keeps the write inside memory we hold.
struct Acc {
    key: Pubkey,
    lamports: u64,
    data: Vec<u8>,
    owner: Pubkey,
    signer: bool,
}

impl Acc {
    fn new(key: Pubkey, owner: Pubkey, data: Vec<u8>) -> Self {
        let mut acc = Acc { key, lamports: 0, data: Vec::new(), owner, signer: false };
        acc.set_data(data);
        acc
    }
    fn with_lamports(mut self, lamports: u64) -> Self {
        self.lamports = lamports;
        self
    }
    fn signing(mut self) -> Self {
        self.signer = true;
        self
    }
    fn info(&mut self) -> AccountInfo<'_> {
        AccountInfo::new(&self.key, self.signer, true, &mut self.lamports, &mut self.data[8..], &self.owner, false, 0)
    }
    /// Logical account bytes, i.e. `data` minus the leading 8-byte slack
    /// `AccountInfo::resize` needs to write into. Tests that want to
    /// read or rewrite an account's contents must go through this /
    /// `set_data`, never the raw `data` field.
    fn data(&self) -> &[u8] {
        &self.data[8..]
    }
    fn set_data(&mut self, data: Vec<u8>) {
        let mut buf = vec![0u8; 8 + data.len()];
        buf[8..].copy_from_slice(&data);
        self.data = buf;
    }
}

fn accounts_of<'a>(accs: Vec<&'a mut Acc>) -> Vec<AccountInfo<'a>> {
    accs.into_iter().map(Acc::info).collect()
}

fn token_account_data(mint: Pubkey, owner: Pubkey, amount: u64) -> Vec<u8> {
    let account = spl::state::Account {
        mint,
        owner,
        amount,
        delegate: solana_program::program_option::COption::None,
        state: spl::state::AccountState::Initialized,
        is_native: solana_program::program_option::COption::None,
        delegated_amount: 0,
        close_authority: solana_program::program_option::COption::None,
    };
    let mut data = vec![0u8; spl::state::Account::LEN];
    spl::state::Account::pack(account, &mut data).unwrap();
    data
}

fn order_data(order: &Order) -> Vec<u8> {
    let mut data = vec![0u8; ORDER_LEN];
    order.pack(&mut data);
    data
}

/// A packed FILLED order + its escrow ATA (owned by the order PDA) + a
/// candidate refund destination. `owner_src_authority` overrides the
/// refund destination's SPL `owner` (authority) field — `None` means the
/// happy path (== the order's owner); `Some(x)` exercises the guard.
struct CloseFilledFixture {
    program_id: Pubkey,
    order: Acc,
    owner: Acc,
    escrow: Acc,
    owner_src: Acc,
    tok_prog: Acc,
}

fn close_filled_fixture(escrow_amount: u64, owner_src_authority: Option<Pubkey>) -> CloseFilledFixture {
    let program_id = Pubkey::new_unique();
    let owner_key = Pubkey::new_unique();
    let nonce: u64 = 3;
    let (order_key, bump) =
        Pubkey::find_program_address(&[b"order", owner_key.as_ref(), &nonce.to_le_bytes()], &program_id);
    let escrow_key = Pubkey::new_unique();
    let mint = Pubkey::new_unique();

    let order = Order {
        is_initialized: true,
        bump,
        status: STATUS_FILLED,
        owner: owner_key,
        pool: Pubkey::new_unique(),
        input_escrow: escrow_key,
        output_escrow: Pubkey::new_unique(),
        dst_ata: Pubkey::new_unique(),
        nonce,
        a_to_b: true,
        amount_in_total: 1_000_000,
        remaining_in: 0,
        tranche_in: 1_000_000,
        min_out_per_tranche: 0,
        interval_secs: 0,
        last_exec_ts: 0,
        expiry_ts: 0,
        keeper_fee_bps: 0,
    };

    CloseFilledFixture {
        order: Acc::new(order_key, program_id, order_data(&order)),
        owner: Acc::new(owner_key, Pubkey::default(), vec![]),
        escrow: Acc::new(escrow_key, spl::id(), token_account_data(mint, order_key, escrow_amount)),
        owner_src: Acc::new(
            Pubkey::new_unique(),
            spl::id(),
            token_account_data(mint, owner_src_authority.unwrap_or(owner_key), 0),
        ),
        tok_prog: Acc::new(spl::id(), Pubkey::default(), vec![]),
        program_id,
    }
}

impl CloseFilledFixture {
    fn call(&mut self) -> ProgramResult {
        let infos = accounts_of(vec![
            &mut self.order,
            &mut self.owner,
            &mut self.escrow,
            &mut self.owner_src,
            &mut self.tok_prog,
        ]);
        Processor::close_filled(&self.program_id, &infos)
    }
}

// The refund-destination guard unpacks `owner_src` as a token account but
// never checked WHICH PROGRAM owns it, so a foreign-program account whose
// bytes happen to decode with `owner == order.owner` satisfied it. Harmless
// on every reachable path today (SPL rejects a non-token destination when
// funds actually move, and the zero-balance path moves nothing), but the
// guard read as validating a token account while only validating bytes that
// decode like one.
// crank_expired carries the identical guard, so it needs its own test —
// the close_filled test above passes even with crank's copy deleted.
// Reuses the close_filled fixture: crank takes the same first four
// accounts, and the guard runs before any status check, so an OPEN-vs-
// FILLED difference cannot mask the refusal.
#[test]
fn crank_expired_rejects_owner_src_not_owned_by_token_program() {
    // crank needs an OPEN, EXPIRED order, so rebuild the order account as
    // OPEN and put the clock past its expiry. The guard sits after those
    // checks, so both must pass for the refusal to be the thing observed.
    let mut fx = close_filled_fixture(7, None);
    let mut order = Order::unpack(fx.order.data()).unwrap();
    order.status = crate::state::STATUS_OPEN;
    order.expiry_ts = 100;
    fx.order.set_data(order_data(&order));
    set_clock(1_000);
    fx.owner_src.owner = Pubkey::new_unique();
    let infos = accounts_of(vec![
        &mut fx.order,
        &mut fx.owner,
        &mut fx.escrow,
        &mut fx.owner_src,
        &mut fx.tok_prog,
    ]);
    assert_eq!(
        Processor::crank_expired(&fx.program_id, &infos).unwrap_err(),
        OrderError::InvalidTokenAccount.into(),
        "crank_expired must reject a non-token-program refund destination too"
    );
}

#[test]
fn close_filled_rejects_owner_src_not_owned_by_token_program() {
    let mut fx = close_filled_fixture(7, None);
    // Same bytes, same decoded authority — only the owning program differs.
    fx.owner_src.owner = Pubkey::new_unique();
    assert_eq!(
        fx.call().unwrap_err(),
        OrderError::InvalidTokenAccount.into(),
        "a non-token-program account must not satisfy the refund-destination guard"
    );
}

// The theft guard: `close_filled` reads the 5th account and refuses an `owner_src`
// not owned by the order's owner, before any CPI.
#[test]
fn close_filled_rejects_owner_src_not_owned_by_order_owner() {
    record_cpis();
    let stranger = Pubkey::new_unique();
    let mut f = close_filled_fixture(1, Some(stranger));
    let err = f.call().unwrap_err();
    assert_eq!(err, OrderError::InvalidTokenAccount.into());
    assert!(recorded().is_empty(), "the guard must reject before any CPI is attempted");
}

// `close_filled` refunds the escrow's remaining balance before closing it, so the
// recorded sequence is a transfer followed by `CloseAccount`. The
// source/destination asserts additionally pin *where* the refund goes:
// a mutant that redirects it to the wrong owner account, or to the
// escrow itself (an SPL self-transfer, a no-op), must also fail here.
#[test]
fn close_filled_refunds_full_balance_before_close() {
    record_cpis();
    let mut f = close_filled_fixture(7, None);
    let escrow_key = f.escrow.key;
    let owner_src_key = f.owner_src.key;
    let owner_key = f.owner.key;
    f.call().unwrap();
    assert_eq!(
        recorded(),
        vec![
            RecordedIx::Transfer { amount: 7, source: escrow_key, destination: owner_src_key },
            RecordedIx::CloseAccount { destination: owner_key },
        ]
    );
}

// Guard: a zero escrow balance skips the transfer CPI (refund_escrow's
// documented early-return) but the refund-destination check still runs
// unconditionally — a wrong `owner_src` on a zero-balance order is still
// rejected, not silently allowed through.
#[test]
fn close_filled_zero_balance_emits_close_only() {
    record_cpis();
    let mut f = close_filled_fixture(0, None);
    let owner_key = f.owner.key;
    f.call().unwrap();
    assert_eq!(recorded(), vec![RecordedIx::CloseAccount { destination: owner_key }]);

    record_cpis();
    let stranger = Pubkey::new_unique();
    let mut wrong = close_filled_fixture(0, Some(stranger));
    let err = wrong.call().unwrap_err();
    assert_eq!(err, OrderError::InvalidTokenAccount.into());
}

// Regression: the existing FILLED-only status gate still rejects
// an OPEN order.
#[test]
fn close_filled_rejects_open_status() {
    record_cpis();
    let mut f = close_filled_fixture(0, None);
    let mut order = Order::unpack(f.order.data()).unwrap();
    order.status = crate::state::STATUS_OPEN;
    order.remaining_in = 1_000_000;
    f.order.set_data(order_data(&order));
    let err = f.call().unwrap_err();
    assert_eq!(err, OrderError::NotOpen.into());
}

// ── Execute: the swap CPI against the current dex ──────────────────────
//
// The current canonical dex `swap` takes 13 accounts (no fee account), with
// the swap state WRITABLE (it writes the protocol-fee counters) and three
// token-program slots (source, destination, pool) at the end. The recorded
// CPI is compared against that exact layout (program/src/instruction.rs
// `swap`). An end-to-end fill against a real pool of that dex is exercised
// on Hadrian after the in-place upgrade (the program crate needs the SBF
// runtime, which the host unit tests here do not have).

struct ExecuteFixture {
    program_id: Pubkey,
    dex_key: Pubkey,
    order: Acc,
    input_escrow: Acc,
    dst_ata: Acc,
    keeper_fee: Acc,
    dex: Acc,
    pool: Acc,
    pool_authority: Acc,
    src_vault: Acc,
    dst_vault: Acc,
    pool_mint: Acc,
    src_mint: Acc,
    dst_mint: Acc,
    tok_prog: Acc,
}

const EXEC_NOW: i64 = 1_000;

fn execute_fixture() -> ExecuteFixture {
    let program_id = Pubkey::new_unique();
    let owner = Pubkey::new_unique();
    let nonce: u64 = 5;
    let (order_key, bump) =
        Pubkey::find_program_address(&[b"order", owner.as_ref(), &nonce.to_le_bytes()], &program_id);
    let src_mint = Pubkey::new_unique();
    let dst_mint = Pubkey::new_unique();
    let pool = Pubkey::new_unique();
    let escrow = Pubkey::new_unique();
    let dst_ata = Pubkey::new_unique();
    let order = Order {
        is_initialized: true,
        bump,
        status: crate::state::STATUS_OPEN,
        owner,
        pool,
        input_escrow: escrow,
        output_escrow: Pubkey::default(),
        dst_ata,
        nonce,
        a_to_b: true,
        amount_in_total: 1_000_000,
        remaining_in: 1_000_000,
        tranche_in: 1_000_000,
        min_out_per_tranche: 990_000,
        interval_secs: 0,
        last_exec_ts: 0,
        expiry_ts: EXEC_NOW + 1_000,
        keeper_fee_bps: 10,
    };
    let plain = |key: Pubkey| Acc::new(key, Pubkey::default(), vec![]);
    ExecuteFixture {
        program_id,
        dex_key: DEX_PROGRAM_ID,
        order: Acc::new(order_key, program_id, order_data(&order)),
        input_escrow: Acc::new(escrow, spl::id(), token_account_data(src_mint, order_key, 1_000_000)),
        dst_ata: Acc::new(dst_ata, spl::id(), token_account_data(dst_mint, owner, 0)),
        keeper_fee: Acc::new(
            Pubkey::new_unique(),
            spl::id(),
            token_account_data(src_mint, Pubkey::new_unique(), 0),
        ),
        dex: plain(DEX_PROGRAM_ID),
        pool: plain(pool),
        pool_authority: plain(Pubkey::new_unique()),
        src_vault: plain(Pubkey::new_unique()),
        dst_vault: plain(Pubkey::new_unique()),
        pool_mint: plain(Pubkey::new_unique()),
        src_mint: plain(src_mint),
        dst_mint: plain(dst_mint),
        tok_prog: plain(spl::id()),
    }
}

impl ExecuteFixture {
    fn call(&mut self) -> ProgramResult {
        self.dex = Acc::new(self.dex_key, Pubkey::default(), vec![]);
        let infos = accounts_of(vec![
            &mut self.order,
            &mut self.input_escrow,
            &mut self.dst_ata,
            &mut self.keeper_fee,
            &mut self.dex,
            &mut self.pool,
            &mut self.pool_authority,
            &mut self.src_vault,
            &mut self.dst_vault,
            &mut self.pool_mint,
            &mut self.src_mint,
            &mut self.dst_mint,
            &mut self.tok_prog,
        ]);
        Processor::execute(&self.program_id, &infos)
    }
}

#[test]
fn execute_swap_cpi_matches_the_current_dex_13_account_swap() {
    set_clock(EXEC_NOW);
    let mut fx = execute_fixture();
    fx.call().unwrap();
    let rec = recorded();
    // keeper fee (10 bps of 1_000_000 = 1_000) first, then the swap.
    assert_eq!(rec.len(), 2, "{rec:?}");
    assert!(matches!(&rec[0], RecordedIx::Transfer { amount: 1_000, .. }));
    let RecordedIx::Swap { program_id, metas, data } = &rec[1] else {
        panic!("expected the swap CPI, got {:?}", rec[1]);
    };
    assert_eq!(*program_id, DEX_PROGRAM_ID);
    let tp = spl::id();
    // (key, signer, writable) in the order of program/src/instruction.rs `swap`.
    let expected = vec![
        (fx.pool.key, false, true), // swap state: WRITABLE
        (fx.pool_authority.key, false, false),
        (fx.order.key, true, false), // user_transfer_authority = order PDA
        (fx.input_escrow.key, false, true),
        (fx.src_vault.key, false, true),
        (fx.dst_vault.key, false, true),
        (fx.dst_ata.key, false, true),
        (fx.pool_mint.key, false, true),
        (fx.src_mint.key, false, false),
        (fx.dst_mint.key, false, false),
        (tp, false, false),
        (tp, false, false),
        (tp, false, false),
    ];
    assert_eq!(metas.len(), 13);
    assert_eq!(*metas, expected);
    // Data: tag 1, amount_in (tranche minus keeper fee), minimum_amount_out.
    let mut want = vec![1u8];
    want.extend_from_slice(&999_000u64.to_le_bytes());
    want.extend_from_slice(&990_000u64.to_le_bytes());
    assert_eq!(*data, want);

    // Pin against the dex's OWN client builder, so drift in
    // program/src/instruction.rs fails this test.
    let dex_ix = rome_dex::instruction::swap(
        &DEX_PROGRAM_ID,
        &tp,
        &tp,
        &tp,
        &fx.pool.key,
        &fx.pool_authority.key,
        &fx.order.key,
        &fx.input_escrow.key,
        &fx.src_vault.key,
        &fx.dst_vault.key,
        &fx.dst_ata.key,
        &fx.pool_mint.key,
        &fx.src_mint.key,
        &fx.dst_mint.key,
        rome_dex::instruction::Swap { amount_in: 999_000, minimum_amount_out: 990_000 },
    )
    .unwrap();
    assert_eq!(dex_ix.program_id, *program_id);
    let dex_metas: Vec<(Pubkey, bool, bool)> = dex_ix
        .accounts
        .iter()
        .map(|m| (m.pubkey, m.is_signer, m.is_writable))
        .collect();
    assert_eq!(*metas, dex_metas);
    assert_eq!(*data, dex_ix.data);
}

#[test]
fn execute_refuses_a_different_dex_program() {
    set_clock(EXEC_NOW);
    let mut fx = execute_fixture();
    // A real Rome DEX program that is not the one this build pins: the CLMM.
    fx.dex_key = solana_program::pubkey!("cLMnFFfMWiY2112VJ57PjBmYRZkSBLxPnpd7DuzMS5i");
    let err = fx.call().unwrap_err();
    assert_eq!(err, OrderError::IncorrectDexProgram.into());
    assert!(recorded().is_empty(), "no CPI may be emitted for a refused dex");
    // Any other key too.
    let mut fx = execute_fixture();
    fx.dex_key = Pubkey::new_unique();
    assert_eq!(fx.call().unwrap_err(), OrderError::IncorrectDexProgram.into());
}

#[test]
fn execute_takes_13_accounts_not_14() {
    set_clock(EXEC_NOW);
    let mut fx = execute_fixture();
    let infos = accounts_of(vec![
        &mut fx.order,
        &mut fx.input_escrow,
        &mut fx.dst_ata,
        &mut fx.keeper_fee,
        &mut fx.dex,
        &mut fx.pool,
        &mut fx.pool_authority,
        &mut fx.src_vault,
        &mut fx.dst_vault,
        &mut fx.pool_mint,
        &mut fx.src_mint,
        &mut fx.dst_mint,
    ]);
    // 12 accounts: the token program is missing.
    assert_eq!(
        Processor::execute(&fx.program_id, &infos).unwrap_err(),
        ProgramError::NotEnoughAccountKeys
    );
}

#[test]
fn execute_fails_closed_on_the_old_14_account_list() {
    // A keeper still sending the pre-upgrade list (fee account after the
    // pool mint) shifts src_mint/dst_mint/tok_prog by one: the token
    // program check refuses it before any transfer or swap.
    set_clock(EXEC_NOW);
    let mut fx = execute_fixture();
    let mut fee = Acc::new(Pubkey::new_unique(), Pubkey::default(), vec![]);
    let infos = accounts_of(vec![
        &mut fx.order,
        &mut fx.input_escrow,
        &mut fx.dst_ata,
        &mut fx.keeper_fee,
        &mut fx.dex,
        &mut fx.pool,
        &mut fx.pool_authority,
        &mut fx.src_vault,
        &mut fx.dst_vault,
        &mut fx.pool_mint,
        &mut fee,
        &mut fx.src_mint,
        &mut fx.dst_mint,
        &mut fx.tok_prog,
    ]);
    assert_eq!(
        Processor::execute(&fx.program_id, &infos).unwrap_err(),
        OrderError::IncorrectTokenProgram.into()
    );
    assert!(recorded().is_empty());
}

// Keeper-substitution refusals: one mutated account per case, no CPI emitted.

#[test]
fn execute_refuses_a_substituted_pool() {
    set_clock(EXEC_NOW);
    let mut fx = execute_fixture();
    fx.pool.key = Pubkey::new_unique();
    assert_eq!(fx.call().unwrap_err(), OrderError::InvalidTokenAccount.into());
    assert!(recorded().is_empty());
}

#[test]
fn execute_refuses_a_substituted_dst_ata() {
    set_clock(EXEC_NOW);
    let mut fx = execute_fixture();
    fx.dst_ata.key = Pubkey::new_unique();
    assert_eq!(fx.call().unwrap_err(), OrderError::InvalidTokenAccount.into());
    assert!(recorded().is_empty());
}

#[test]
fn execute_refuses_a_dst_ata_owned_by_someone_else() {
    set_clock(EXEC_NOW);
    let mut fx = execute_fixture();
    let dst_mint = fx.dst_mint.key;
    fx.dst_ata.set_data(token_account_data(dst_mint, Pubkey::new_unique(), 0));
    assert_eq!(fx.call().unwrap_err(), OrderError::InvalidTokenAccount.into());
    assert!(recorded().is_empty());
}

#[test]
fn execute_refuses_a_dst_ata_of_the_wrong_mint() {
    set_clock(EXEC_NOW);
    let mut fx = execute_fixture();
    let owner = spl::state::Account::unpack(fx.dst_ata.data()).unwrap().owner;
    fx.dst_ata.set_data(token_account_data(Pubkey::new_unique(), owner, 0));
    assert_eq!(fx.call().unwrap_err(), OrderError::InvalidTokenAccount.into());
    assert!(recorded().is_empty());
}

#[test]
fn execute_refuses_a_keeper_fee_account_of_the_wrong_mint() {
    set_clock(EXEC_NOW);
    let mut fx = execute_fixture();
    fx.keeper_fee
        .set_data(token_account_data(Pubkey::new_unique(), Pubkey::new_unique(), 0));
    assert_eq!(fx.call().unwrap_err(), OrderError::InvalidTokenAccount.into());
    assert!(recorded().is_empty());
}

#[test]
fn execute_refuses_a_non_spl_token_program() {
    set_clock(EXEC_NOW);
    let mut fx = execute_fixture();
    fx.tok_prog.key = Pubkey::new_unique();
    assert_eq!(fx.call().unwrap_err(), OrderError::IncorrectTokenProgram.into());
    assert!(recorded().is_empty());
}

// ── native SOL: plain lamports to the owner, no owner wSOL account ──────

const RESERVE: u64 = 2_039_280; // rent-exempt reserve of a token account
const OWNER_LAMPORTS: u64 = 5_000_000;
const ORDER_LAMPORTS: u64 = 1_700_000;

fn native_token_account_data(owner: Pubkey, amount: u64) -> Vec<u8> {
    let account = spl::state::Account {
        mint: spl::native_mint::id(),
        owner,
        amount,
        delegate: solana_program::program_option::COption::None,
        state: spl::state::AccountState::Initialized,
        is_native: solana_program::program_option::COption::Some(RESERVE),
        delegated_amount: 0,
        close_authority: solana_program::program_option::COption::None,
    };
    let mut data = vec![0u8; spl::state::Account::LEN];
    spl::state::Account::pack(account, &mut data).unwrap();
    data
}

/// An Execute whose output is native SOL and whose owner has no wSOL account:
/// the `dst_ata` slot holds the empty address recorded in the order, and
/// three more accounts follow the token program (a keeper-funded wSOL
/// account of the order PDA, the keeper that gets its rent back, the owner).
struct NativeFill {
    fx: ExecuteFixture,
    temp: Acc,
    rent_dest: Acc,
    owner: Acc,
    with_payout_accounts: bool,
}

fn native_fill() -> NativeFill {
    let mut fx = execute_fixture();
    let order = Order::unpack(fx.order.data()).unwrap();
    fx.order.lamports = ORDER_LAMPORTS;
    fx.dst_mint = Acc::new(spl::native_mint::id(), Pubkey::default(), vec![]);
    fx.dst_vault.lamports = 10_000_000;
    fx.dst_ata = Acc::new(order.dst_ata, Pubkey::default(), vec![]);
    NativeFill {
        temp: Acc::new(Pubkey::new_unique(), spl::id(), native_token_account_data(fx.order.key, 0))
            .with_lamports(RESERVE),
        rent_dest: Acc::new(Pubkey::new_unique(), Pubkey::default(), vec![]),
        owner: Acc::new(order.owner, Pubkey::default(), vec![]).with_lamports(OWNER_LAMPORTS),
        with_payout_accounts: true,
        fx,
    }
}

/// The same fill when the owner already holds the wSOL account the order records.
fn native_fill_with_owner_account() -> NativeFill {
    let mut nf = native_fill();
    let order = Order::unpack(nf.fx.order.data()).unwrap();
    nf.fx.dst_ata = Acc::new(order.dst_ata, spl::id(), native_token_account_data(order.owner, 0))
        .with_lamports(RESERVE);
    nf
}

impl NativeFill {
    fn call(&mut self) -> ProgramResult {
        let fx = &mut self.fx;
        fx.dex = Acc::new(fx.dex_key, Pubkey::default(), vec![]);
        let mut accs: Vec<&mut Acc> = vec![
            &mut fx.order,
            &mut fx.input_escrow,
            &mut fx.dst_ata,
            &mut fx.keeper_fee,
            &mut fx.dex,
            &mut fx.pool,
            &mut fx.pool_authority,
            &mut fx.src_vault,
            &mut fx.dst_vault,
            &mut fx.pool_mint,
            &mut fx.src_mint,
            &mut fx.dst_mint,
            &mut fx.tok_prog,
        ];
        if self.with_payout_accounts {
            accs.extend([&mut self.temp, &mut self.rent_dest, &mut self.owner]);
        }
        let infos = accounts_of(accs);
        Processor::execute(&fx.program_id, &infos)
    }
}

#[test]
fn native_fill_without_an_owner_account_pays_plain_sol_and_returns_the_rent_to_the_keeper() {
    set_clock(EXEC_NOW);
    SWAP_CREDIT.with(|c| c.set(250_000));
    let mut nf = native_fill();
    nf.call().unwrap();
    let rec = recorded();
    assert_eq!(rec.len(), 3, "{rec:?}");
    assert!(matches!(&rec[0], RecordedIx::Transfer { amount: 1_000, .. }));
    let RecordedIx::Swap { metas, .. } = &rec[1] else { panic!("expected the swap, got {:?}", rec[1]) };
    assert_eq!(metas[6].0, nf.temp.key, "the swap pays the order-owned wSOL account");
    assert_eq!(rec[2], RecordedIx::CloseAccount { destination: nf.fx.order.key });
    assert_eq!(nf.owner.lamports, OWNER_LAMPORTS + 250_000, "the owner receives the output as plain SOL");
    assert_eq!(nf.rent_dest.lamports, RESERVE, "the keeper gets its rent back");
    assert_eq!(nf.fx.order.lamports, ORDER_LAMPORTS, "the order account is left as it was");
    assert_eq!(nf.temp.lamports, 0);
}

#[test]
fn native_fill_with_an_owner_wsol_account_pays_that_account_and_never_plain_sol() {
    set_clock(EXEC_NOW);
    let mut nf = native_fill_with_owner_account();
    nf.with_payout_accounts = false;
    nf.call().unwrap();
    let rec = recorded();
    assert_eq!(rec.len(), 2, "{rec:?}");
    let RecordedIx::Swap { metas, .. } = &rec[1] else { panic!("expected the swap, got {:?}", rec[1]) };
    assert_eq!(metas[6].0, nf.fx.dst_ata.key, "the swap pays the owner's own wSOL account");
    assert_eq!(nf.owner.lamports, OWNER_LAMPORTS);
}

#[test]
fn native_fill_with_an_owner_wsol_account_refuses_the_plain_sol_accounts() {
    set_clock(EXEC_NOW);
    let mut nf = native_fill_with_owner_account();
    // the temporary wSOL account would be funded by the keeper and never closed
    assert_eq!(nf.call().unwrap_err(), OrderError::InvalidTokenAccount.into());
    assert!(recorded().is_empty());
}

#[test]
fn token_fill_refuses_extra_accounts() {
    set_clock(EXEC_NOW);
    let mut fx = execute_fixture();
    let mut extra = Acc::new(Pubkey::new_unique(), Pubkey::default(), vec![]);
    fx.dex = Acc::new(fx.dex_key, Pubkey::default(), vec![]);
    let infos = accounts_of(vec![
        &mut fx.order,
        &mut fx.input_escrow,
        &mut fx.dst_ata,
        &mut fx.keeper_fee,
        &mut fx.dex,
        &mut fx.pool,
        &mut fx.pool_authority,
        &mut fx.src_vault,
        &mut fx.dst_vault,
        &mut fx.pool_mint,
        &mut fx.src_mint,
        &mut fx.dst_mint,
        &mut fx.tok_prog,
        &mut extra,
    ]);
    assert_eq!(
        Processor::execute(&fx.program_id, &infos).unwrap_err(),
        OrderError::InvalidTokenAccount.into()
    );
    assert!(recorded().is_empty());
}

#[test]
fn native_fill_refuses_an_owner_account_that_is_not_the_owners() {
    set_clock(EXEC_NOW);
    let mut nf = native_fill_with_owner_account();
    nf.fx.dst_ata.set_data(native_token_account_data(Pubkey::new_unique(), 0));
    assert_eq!(nf.call().unwrap_err(), OrderError::InvalidTokenAccount.into());
    assert!(recorded().is_empty());
}

#[test]
fn native_fill_refuses_a_destination_slot_that_is_not_the_recorded_address() {
    set_clock(EXEC_NOW);
    let mut nf = native_fill();
    nf.fx.dst_ata.key = Pubkey::new_unique();
    assert_eq!(nf.call().unwrap_err(), OrderError::InvalidTokenAccount.into());
    assert!(recorded().is_empty());
}

#[test]
fn native_fill_refuses_a_destination_slot_owned_by_another_program() {
    set_clock(EXEC_NOW);
    let mut nf = native_fill();
    nf.fx.dst_ata.owner = Pubkey::new_unique();
    // neither a token account nor an empty system address: it takes the token path and fails to decode
    assert_eq!(nf.call().unwrap_err(), ProgramError::InvalidAccountData);
    assert!(recorded().is_empty());
}

#[test]
fn native_fill_refuses_a_temporary_account_not_owned_by_the_order() {
    set_clock(EXEC_NOW);
    let mut nf = native_fill();
    nf.temp.set_data(native_token_account_data(Pubkey::new_unique(), 0));
    assert_eq!(nf.call().unwrap_err(), OrderError::InvalidTokenAccount.into());
    assert!(recorded().is_empty());
}

#[test]
fn native_fill_refuses_a_temporary_account_of_another_mint() {
    set_clock(EXEC_NOW);
    let mut nf = native_fill();
    let order_key = nf.fx.order.key;
    nf.temp.set_data(token_account_data(Pubkey::new_unique(), order_key, 0));
    assert_eq!(nf.call().unwrap_err(), OrderError::InvalidTokenAccount.into());
    assert!(recorded().is_empty());
}

#[test]
fn native_fill_refuses_a_temporary_account_of_another_program() {
    set_clock(EXEC_NOW);
    let mut nf = native_fill();
    nf.temp.owner = Pubkey::new_unique();
    assert_eq!(nf.call().unwrap_err(), OrderError::InvalidTokenAccount.into());
    assert!(recorded().is_empty());
}

#[test]
fn native_fill_refuses_a_payout_account_that_is_not_the_owner() {
    set_clock(EXEC_NOW);
    let mut nf = native_fill();
    nf.owner.key = Pubkey::new_unique();
    assert_eq!(nf.call().unwrap_err(), OrderError::InvalidTokenAccount.into());
    assert!(recorded().is_empty());
}

#[test]
fn native_fill_without_the_payout_accounts_fails_closed() {
    set_clock(EXEC_NOW);
    let mut nf = native_fill();
    nf.with_payout_accounts = false;
    assert_eq!(nf.call().unwrap_err(), ProgramError::NotEnoughAccountKeys);
    assert!(recorded().is_empty());
}

#[test]
fn native_fill_below_the_rent_minimum_to_an_empty_owner_is_refused_by_name() {
    set_clock(EXEC_NOW);
    SWAP_CREDIT.with(|c| c.set(500_000)); // under the 890,880 rent-exempt minimum
    let mut nf = native_fill();
    nf.owner.lamports = 0;
    assert_eq!(nf.call().unwrap_err(), OrderError::PayoutBelowRent.into());
}

#[test]
fn native_fill_at_the_rent_minimum_to_an_empty_owner_goes_through() {
    set_clock(EXEC_NOW);
    SWAP_CREDIT.with(|c| c.set(890_880));
    let mut nf = native_fill();
    nf.owner.lamports = 0;
    nf.call().unwrap();
    assert_eq!(nf.owner.lamports, 890_880);
}

// ── refunds: a native escrow closes straight to the owner as lamports ──

struct RefundFixture {
    program_id: Pubkey,
    order: Acc,
    owner: Acc,
    escrow: Acc,
    owner_src: Acc,
    tp: Acc,
}

/// The owner's associated wSOL account address, derived independently of the program.
fn wsol_ata_of(owner: &Pubkey) -> Pubkey {
    let ata_program: Pubkey = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL".parse().unwrap();
    Pubkey::find_program_address(&[owner.as_ref(), spl::id().as_ref(), spl::native_mint::id().as_ref()], &ata_program).0
}

/// An order with `status`, whose escrow holds `amount` of `mint` (native: the lamports are reserve + amount).
fn refund_fixture(status: u8, native: bool, amount: u64) -> RefundFixture {
    let mut fx = close_filled_fixture(amount, None);
    let mut order = Order::unpack(fx.order.data()).unwrap();
    order.status = status;
    if status == crate::state::STATUS_OPEN {
        order.remaining_in = 1_000_000;
        order.expiry_ts = 100; // expired by `set_clock(1_000)`
    }
    fx.order.set_data(order_data(&order));
    fx.order.lamports = ORDER_LAMPORTS;
    if native {
        fx.escrow.set_data(native_token_account_data(fx.order.key, amount));
        fx.escrow.lamports = RESERVE + amount;
        // the owner has no wSOL account: the address a keeper names is the canonical one, empty
        fx.owner_src = Acc::new(wsol_ata_of(&fx.owner.key), Pubkey::default(), vec![]);
    }
    fx.owner.lamports = OWNER_LAMPORTS;
    RefundFixture {
        program_id: fx.program_id,
        order: fx.order,
        owner: fx.owner,
        escrow: fx.escrow,
        owner_src: fx.owner_src,
        tp: fx.tok_prog,
    }
}

impl RefundFixture {
    fn run(&mut self, f: fn(&Pubkey, &[AccountInfo]) -> ProgramResult) -> ProgramResult {
        self.owner.signer = true;
        let infos = accounts_of(vec![
            &mut self.order,
            &mut self.owner,
            &mut self.escrow,
            &mut self.owner_src,
            &mut self.tp,
        ]);
        f(&self.program_id, &infos)
    }
}

#[test]
fn crank_expired_native_escrow_pays_the_owner_plain_sol() {
    set_clock(1_000);
    let mut fx = refund_fixture(crate::state::STATUS_OPEN, true, 700_000);
    fx.run(Processor::crank_expired).unwrap();
    assert_eq!(recorded(), vec![RecordedIx::CloseAccount { destination: fx.owner.key }]);
    // wSOL balance + escrow rent + the order account's own rent
    assert_eq!(fx.owner.lamports, OWNER_LAMPORTS + RESERVE + 700_000 + ORDER_LAMPORTS);
}

#[test]
fn crank_expired_spl_escrow_still_transfers_then_closes() {
    set_clock(1_000);
    let mut fx = refund_fixture(crate::state::STATUS_OPEN, false, 700_000);
    fx.run(Processor::crank_expired).unwrap();
    assert_eq!(
        recorded(),
        vec![
            RecordedIx::Transfer { amount: 700_000, source: fx.escrow.key, destination: fx.owner_src.key },
            RecordedIx::CloseAccount { destination: fx.owner.key },
        ]
    );
}

#[test]
fn cancel_native_escrow_pays_the_owner_plain_sol() {
    set_clock(1_000);
    let mut fx = refund_fixture(crate::state::STATUS_OPEN, true, 700_000);
    fx.run(Processor::cancel).unwrap();
    assert_eq!(recorded(), vec![RecordedIx::CloseAccount { destination: fx.owner.key }]);
    assert_eq!(fx.owner.lamports, OWNER_LAMPORTS + RESERVE + 700_000 + ORDER_LAMPORTS);
}

#[test]
fn cancel_spl_escrow_still_transfers_then_closes() {
    set_clock(1_000);
    let mut fx = refund_fixture(crate::state::STATUS_OPEN, false, 700_000);
    fx.run(Processor::cancel).unwrap();
    assert_eq!(
        recorded(),
        vec![
            RecordedIx::Transfer { amount: 700_000, source: fx.escrow.key, destination: fx.owner_src.key },
            RecordedIx::CloseAccount { destination: fx.owner.key },
        ]
    );
}

#[test]
fn close_filled_native_residue_goes_to_the_owner_as_plain_sol() {
    record_cpis();
    let mut fx = refund_fixture(STATUS_FILLED, true, 5);
    fx.run(Processor::close_filled).unwrap();
    assert_eq!(recorded(), vec![RecordedIx::CloseAccount { destination: fx.owner.key }]);
    assert_eq!(fx.owner.lamports, OWNER_LAMPORTS + RESERVE + 5 + ORDER_LAMPORTS);
}

#[test]
fn cancel_refuses_a_signer_that_is_not_the_owner_on_a_native_escrow_too() {
    set_clock(1_000);
    let mut fx = refund_fixture(crate::state::STATUS_OPEN, true, 700_000);
    fx.owner.key = Pubkey::new_unique();
    assert_eq!(fx.run(Processor::cancel).unwrap_err(), OrderError::Unauthorized.into());
    assert!(recorded().is_empty());
}

fn give_owner_a_wsol_account(fx: &mut RefundFixture) {
    let key = wsol_ata_of(&fx.owner.key);
    fx.owner_src = Acc::new(key, spl::id(), native_token_account_data(fx.owner.key, 0)).with_lamports(RESERVE);
}

fn assert_wsol_goes_to_the_owner_account(fx: &RefundFixture) {
    assert_eq!(
        recorded(),
        vec![
            RecordedIx::Transfer { amount: 700_000, source: fx.escrow.key, destination: fx.owner_src.key },
            RecordedIx::CloseAccount { destination: fx.owner.key },
        ]
    );
}

#[test]
fn cancel_native_escrow_with_an_owner_wsol_account_refunds_wsol_there() {
    set_clock(1_000);
    let mut fx = refund_fixture(crate::state::STATUS_OPEN, true, 700_000);
    give_owner_a_wsol_account(&mut fx);
    fx.run(Processor::cancel).unwrap();
    assert_wsol_goes_to_the_owner_account(&fx);
}

#[test]
fn crank_expired_native_escrow_with_an_owner_wsol_account_refunds_wsol_there() {
    set_clock(1_000);
    let mut fx = refund_fixture(crate::state::STATUS_OPEN, true, 700_000);
    give_owner_a_wsol_account(&mut fx);
    fx.run(Processor::crank_expired).unwrap();
    assert_wsol_goes_to_the_owner_account(&fx);
}

#[test]
fn close_filled_native_residue_with_an_owner_wsol_account_goes_there() {
    record_cpis();
    let mut fx = refund_fixture(STATUS_FILLED, true, 700_000);
    give_owner_a_wsol_account(&mut fx);
    fx.run(Processor::close_filled).unwrap();
    assert_wsol_goes_to_the_owner_account(&fx);
}

#[test]
fn crank_expired_native_escrow_refuses_an_owner_account_of_someone_else() {
    set_clock(1_000);
    let mut fx = refund_fixture(crate::state::STATUS_OPEN, true, 700_000);
    let key = wsol_ata_of(&fx.owner.key);
    fx.owner_src = Acc::new(key, spl::id(), native_token_account_data(Pubkey::new_unique(), 0));
    assert_eq!(fx.run(Processor::crank_expired).unwrap_err(), OrderError::InvalidTokenAccount.into());
    assert!(recorded().is_empty());
}

#[test]
fn native_refunds_refuse_an_empty_destination_that_is_not_the_owners_wsol_address() {
    type Handler = fn(&Pubkey, &[AccountInfo]) -> ProgramResult;
    let cases: [(Handler, u8); 3] = [
        (Processor::cancel, crate::state::STATUS_OPEN),
        (Processor::crank_expired, crate::state::STATUS_OPEN),
        (Processor::close_filled, STATUS_FILLED),
    ];
    for (f, status) in cases {
        set_clock(1_000);
        let mut fx = refund_fixture(status, true, 700_000);
        fx.owner_src = Acc::new(Pubkey::new_unique(), Pubkey::default(), vec![]);
        assert_eq!(fx.run(f).unwrap_err(), OrderError::InvalidTokenAccount.into());
        assert!(recorded().is_empty());
    }
}

// ── place ──────────────────────────────────────────────────────────────

struct PlaceFixture {
    program_id: Pubkey,
    order: Acc,
    owner: Acc,
    escrow: Acc,
    owner_src: Acc,
    dst_ata: Acc,
    src_mint: Acc,
    dst_mint: Acc,
    pool: Acc,
    payer: Acc,
    tok_prog: Acc,
    sys_prog: Acc,
}

const PLACE_PAYER_LAMPORTS: u64 = 10_000_000_000;

fn place_fixture() -> PlaceFixture {
    set_clock(1_000);
    let program_id = Pubkey::new_unique();
    let owner_key = Pubkey::new_unique();
    let nonce: u64 = 7;
    let (order_key, _) =
        Pubkey::find_program_address(&[b"order", owner_key.as_ref(), &nonce.to_le_bytes()], &program_id);
    let mint = Pubkey::new_unique();
    PlaceFixture {
        order: Acc::new(order_key, system_program::id(), vec![0u8; ORDER_LEN]),
        owner: Acc::new(owner_key, system_program::id(), vec![]).signing(),
        escrow: Acc::new(Pubkey::new_unique(), spl::id(), token_account_data(mint, order_key, 0)),
        owner_src: Acc::new(Pubkey::new_unique(), spl::id(), token_account_data(mint, owner_key, 5_000)),
        dst_ata: Acc::new(Pubkey::new_unique(), spl::id(), vec![]),
        src_mint: Acc::new(mint, spl::id(), vec![]),
        dst_mint: Acc::new(Pubkey::new_unique(), spl::id(), vec![]),
        pool: Acc::new(Pubkey::new_unique(), Pubkey::new_unique(), vec![]),
        payer: Acc::new(Pubkey::new_unique(), system_program::id(), vec![])
            .with_lamports(PLACE_PAYER_LAMPORTS)
            .signing(),
        tok_prog: Acc::new(spl::id(), Pubkey::default(), vec![]),
        sys_prog: Acc::new(system_program::id(), Pubkey::default(), vec![]),
        program_id,
    }
}

impl PlaceFixture {
    fn bump(&self) -> u8 {
        Pubkey::find_program_address(&[b"order", self.owner.key.as_ref(), &7u64.to_le_bytes()], &self.program_id).1
    }

    fn call(&mut self) -> ProgramResult {
        self.call_with(1, 0)
    }

    fn call_with(&mut self, min_out: u64, interval_secs: u64) -> ProgramResult {
        let bump = self.bump();
        let infos = accounts_of(vec![
            &mut self.order,
            &mut self.owner,
            &mut self.escrow,
            &mut self.owner_src,
            &mut self.dst_ata,
            &mut self.src_mint,
            &mut self.dst_mint,
            &mut self.pool,
            &mut self.payer,
            &mut self.tok_prog,
            &mut self.sys_prog,
        ]);
        Processor::place(&self.program_id, &infos, 7, bump, true, 5_000, 5_000, min_out, interval_secs, 2_000, 10)
    }

    fn escrow_with_close_authority(&mut self, close_authority: COption<Pubkey>) {
        let mut acc = spl::state::Account::unpack(self.escrow.data()).unwrap();
        acc.close_authority = close_authority;
        let mut data = vec![0u8; spl::state::Account::LEN];
        spl::state::Account::pack(acc, &mut data).unwrap();
        self.escrow.set_data(data);
    }
}

fn rent_for_order() -> u64 {
    Rent::default().minimum_balance(ORDER_LEN)
}

use solana_program::program_option::COption;

#[test]
fn place_creates_the_order_with_one_create_account() {
    let mut fx = place_fixture();
    fx.call().unwrap();
    let ix = recorded();
    assert_eq!(
        ix[0],
        RecordedIx::SysCreate { lamports: rent_for_order(), space: ORDER_LEN as u64, owner: fx.program_id }
    );
    assert!(matches!(ix[1], RecordedIx::Transfer { amount: 5_000, .. }));
    assert_eq!(ix.len(), 2);
    assert!(Order::unpack(fx.order.data()).unwrap().is_initialized);
}

#[test]
fn place_refuses_a_zero_floor_for_a_limit_order_and_a_dca_order() {
    for interval_secs in [0, 60] {
        let mut fx = place_fixture();
        assert_eq!(fx.call_with(0, interval_secs).unwrap_err(), OrderError::ZeroMinimum.into());
        assert!(recorded().is_empty(), "no CPI before the refusal");
    }
}

#[test]
fn place_accepts_a_dca_order_with_a_floor() {
    let mut fx = place_fixture();
    fx.call_with(1, 60).unwrap();
}

#[test]
fn place_accepts_an_escrow_whose_close_authority_is_the_order_pda() {
    let mut fx = place_fixture();
    let order_key = fx.order.key;
    fx.escrow_with_close_authority(COption::Some(order_key));
    fx.call().unwrap();
}

#[test]
fn place_refuses_an_escrow_with_a_foreign_close_authority() {
    let mut fx = place_fixture();
    fx.escrow_with_close_authority(COption::Some(Pubkey::new_unique()));
    assert_eq!(fx.call().unwrap_err(), OrderError::InvalidTokenAccount.into());
    assert!(recorded().is_empty(), "no CPI before the refusal");
}

#[test]
fn place_succeeds_on_an_order_address_prefunded_with_one_lamport() {
    let mut fx = place_fixture();
    fx.order.lamports = 1;
    fx.call().unwrap();
    let ix = recorded();
    assert_eq!(ix[0], RecordedIx::SysTransfer { amount: rent_for_order() - 1, to: fx.order.key });
    assert_eq!(ix[1], RecordedIx::SysAllocate { space: ORDER_LEN as u64 });
    assert_eq!(ix[2], RecordedIx::SysAssign { owner: fx.program_id });
    assert_eq!(fx.order.lamports, rent_for_order());
    assert!(Order::unpack(fx.order.data()).unwrap().is_initialized);
}

#[test]
fn place_keeps_a_prefund_above_rent_as_part_of_the_order_account() {
    let mut fx = place_fixture();
    fx.order.lamports = rent_for_order() + 500;
    fx.call().unwrap();
    let ix = recorded();
    assert_eq!(ix[0], RecordedIx::SysAllocate { space: ORDER_LEN as u64 });
    assert_eq!(ix[1], RecordedIx::SysAssign { owner: fx.program_id });
    assert!(!ix.iter().any(|i| matches!(i, RecordedIx::SysTransfer { .. } | RecordedIx::SysCreate { .. })));
    assert_eq!(fx.order.lamports, rent_for_order() + 500, "the excess stays and returns to the owner at close");
    assert_eq!(fx.payer.lamports, PLACE_PAYER_LAMPORTS);
}

#[test]
fn closing_an_order_hands_the_account_back_to_the_system_program() {
    let mut fx = close_filled_fixture(0, None);
    fx.order.lamports = 5;
    fx.call().unwrap();
    assert_eq!(fx.order.owner, system_program::id());
    assert_eq!(fx.order.lamports, 0);
}
