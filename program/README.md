# rome-dex `program` — the constant-product core

A fork of Solana Labs' [`spl-token-swap`](https://github.com/solana-labs/solana-program-library/tree/master/token-swap)
(Apache-2.0; the upstream licence text is in `../LICENSES/Apache-2.0.txt`, and `../NOTICE` lists what Rome modified; Rome's modifications are under the Rome Protocol licence in `../LICENSE`) with Rome's parity layer on top.
The x·y=k math (`src/curve/`) is the audited upstream; the novel work is the
layer that lets **both** a Solana wallet and an EVM user's `external_auth` PDA
drive one pool: authority-agnostic instructions, exact-out, a no-ephemeral-
signer `CreatePool` that seeds the pool inside the instruction, protocol-fee
counters collected to a config-pinned treasury, and an admin config with a
pool-creation mode.

## Build / test

```bash
cargo test --lib                         # 331 host tests (default lane)
cargo test --lib --features production   # 291 (production build: no ConstantPrice/Offset curves)
cargo build-sbf --arch v3 --features production    # -> target/deploy/rome_dex.so (declares the devnet id 6uGAEN6U…)
cargo build-sbf --arch v3 --features production,mainnet   # the release build: declares the mainnet id 396y8Z3J…
```

`cargo test --lib` also regenerates the JS golden vectors under
`contracts/test/vectors/dex_*.hex`; CI diffs them against the committed files.

## Token-2022 mint policy (CreatePool)

Default deny. Each traded mint's TLV area is walked once, at `CreatePool`; an
extension type that is not in the first table, an id the pinned `spl-token-2022`
6.0.0 cannot parse (Pausable, ScaledUiAmount, PermissionedBurn, anything newer) and a malformed
entry are all refused with `UnsupportedMintExtension` (47) before any CPI or
transfer. Classic SPL mints have no TLV and pass. Swap, deposit and withdraw do
not re-check, because a mint's extension set is fixed at `InitializeMint` (Token-2022
`Reallocate` only grows token accounts), so one walk at `CreatePool` covers the pool's life.
The exception is `TokenMetadata`, `TokenGroup` and `TokenGroupMember`, which `spl-token-2022`
6.0.0 lets the authority add to an initialised mint; all three are allowed below, so the
conclusion holds.

| Extension | Verdict | Why |
|---|---|---|
| `TransferFeeConfig` | allow | The fee is accounted on both paths, including the net-receipt limits. |
| `MetadataPointer`, `TokenMetadata` | allow | Metadata only; no effect on transfers. |
| `GroupPointer`, `TokenGroup`, `GroupMemberPointer`, `TokenGroupMember` | allow | Grouping metadata only; no effect on transfers. |
| `MintCloseAuthority` | allow | A mint can only be closed at supply 0 (`processor.rs:1200` in spl-token-2022 6.0.0), and the vaults hold supply. |
| `InterestBearingConfig` | allow | Display only: the token program uses it in the amount-to-UI conversions (`processor.rs:1366`, `:1388`); raw balances and transfers are unchanged. |
| `DefaultAccountState` = Initialized | allow | New accounts start usable. A freeze authority is allowed as before (USDC/USDT). The freeze authority can switch the default to Frozen later (spl-token-2022 6.0.0 `default_account_state/processor.rs:45-74`). That affects only accounts opened afterwards, not the existing vaults, and is the same power as the freeze authority already allowed. With no freeze authority the state is fixed. |
| `TransferHook`, program id AND authority both unset | allow | Inert: the transfer invokes a hook only when a program id is set (`processor.rs:517`). With the authority unset nobody can set one later. |
| `ConfidentialTransferMint`, `ConfidentialTransferFeeConfig` | allow | Confidential balances cannot touch the vault's plain `amount`; see below. Token-2022 only admits a fee mint with a confidential-transfer mint together with the fee config (`extension/mod.rs:1326`). |
| `DefaultAccountState` = Frozen | refuse | Every account the pool or a user opens starts frozen. |
| `TransferHook` with a program id set | refuse | Every transfer needs the hook's extra accounts, which this program never passes: liquidity would be trapped. |
| `TransferHook` with an authority set, program unset | refuse | Inert today, but the authority can arm it later and trap the vaults. |
| `PermanentDelegate` | refuse | The issuer can move or burn vault tokens. Admin-curated badges come later with the stock-token work. |
| `NonTransferable` | refuse | Tokens cannot move. |
| `ConfidentialMintBurn` | refuse | Not needed; confidential supply is outside what the pool reasons about. |
| any other known type, any unknown id, a truncated entry | refuse | Default deny. |

**Why confidential transfers are allowed.** Every instruction that changes a
confidential balance does `get_extension_mut::<ConfidentialTransferAccount>()`
on the token account (`extension/confidential_transfer/processor.rs:321`, `:361`,
`:443`, `:552`, `:809`, `:871`, `:945`, `:1010`), and confidential withheld fees need
`ConfidentialTransferFeeAmount` on the account (`confidential_transfer_fee/processor.rs:316`).
A pool vault carries neither: account initialisation adds only the extensions the
mint requires (`extension/mod.rs:1276-1297`, no confidential one), and adding one
later (`Reallocate`, `extension/reallocate.rs:40`) needs the vault owner, which is
the pool authority PDA that only this program signs for, and this program never
issues a Token-2022 confidential instruction. `ConfigureAccountWithRegistry` can
reallocate with any payer (`:119-127`), but it still requires a registry whose
`owner` equals the vault owner (`:250`), and only that owner can create one.
`ConfigureAccount` needs the owner's signature (`confidential_transfer/processor.rs:235-244`)
or an ElGamal registry whose `owner` equals the account owner
(`:250`); creating that registry needs the owner to sign
(`spl-elgamal-registry` 0.1.1 `processor.rs:37`, `:73`). A plain transfer into the
vault is gated on the destination's confidential state only if the extension is
present (`processor.rs:476-479`). So the vault's `amount` is always its whole
balance, which is all the pool accounting reads.

## Instructions

| tag | instruction | signer | data |
|---|---|---|---|
| 0 | `Initialize` | — | **retired** → `InstructionRetired` (29) |
| 1 | `Swap` | user transfer authority | `amount_in u64, minimum_amount_out u64` |
| 2 | `DepositAllTokenTypes` | user transfer authority | `pool_token_amount, max_a, max_b` |
| 3 | `WithdrawAllTokenTypes` | user transfer authority | `pool_token_amount, min_a, min_b` |
| 4 | `DepositSingleTokenTypeExactAmountIn` | user transfer authority | `source_amount, min_pool_tokens` — pool account (0) writable: the owner fee is booked |
| 5 | `WithdrawSingleTokenTypeExactAmountOut` | user transfer authority | `destination_amount, max_pool_tokens` — pool account (0) writable: the owner fee is booked |
| 6 | `SwapExactOut` | user transfer authority | `amount_out, maximum_amount_in` |
| 7 | `CreatePool` | creator (payer + seed-transfer authority) | `fee_bps u16, seed_a u64, seed_b u64, fees(64), curve(33)[, max_create_fee_lamports u64]` — 116 B (no bound) or 124 B (the program refuses a creation fee above the max, `CreateFeeAboveMax`) |
| 8 | `InitializeConfig` | payer + upgrade authority | `admin 32, treasury 32, mode 1` |
| 9 | `SetTreasury` | admin | `treasury 32` |
| 10 | `TransferAdmin` | admin | `pending_admin 32` |
| 11 | `AcceptAdmin` | pending admin | — |
| 12 | `CollectProtocolFees` | anyone | — |
| 13 | `SetPoolCreation` | admin | `mode 1` (0 admin-only, 1 permissionless) |
| 14 | `SetCreateFee` | admin (signer, writable) | `create_fee_lamports u64` — 9 B. Accounts: config (w), admin (s,w), system. Grows a 98 B config to 106 B (admin pays the rent difference); 0 = off |
| 15 | `CollectCreateFees` | anyone | — accounts: config (w), treasury (w, must equal `config.treasury`). Moves the lamports above the config's rent floor |

### `CreatePool` (tag 7) — accounts

```
 0 [s,w] creator / payer / seed-transfer authority (wallet, or external_auth PDA under CPI)
 1 [w]   pool state PDA        [b"cp_pool", mint_a, mint_b, fee_bps_le]   (canonical bump, derived in-program)
 2 []    pool authority PDA    [pool]
 3 []    mint A                4 []  mint B                                (mint A < mint B bytewise, else UnsortedMints 50; no PermanentDelegate / NonTransferable / default-frozen; TransferHook only if inert, see the mint policy)
 5 [w]   vault A = authority's CANONICAL ATA of mint A under mint A's token program (pre-created, empty; vault.mint MUST == 3)
 6 [w]   vault B = authority's CANONICAL ATA of mint B                     (vault.mint MUST == 4)
 7 [w]   LP mint PDA           [b"cp_lp", pool]        (created here)
 8 [w]   destination LP PDA    [b"cp_dest", pool]      (created here, owner = creator)
 9 []    pool (LP) token program      10 [] system program      11 [w] config PDA [b"config"] (writable: the creation fee is paid into it)
12 [w]   creator's source token account, mint A (seed_a pulled from here)
13 [w]   creator's source token account, mint B
14 []    token program owning mint A     15 [] token program owning mint B
```

**Creation fee.** After the pool exists, `CreatePool` transfers `config.create_fee_lamports` from the
payer (account 0) to the config PDA (account 11), unless the fee is 0 or the payer is `config.admin`. It is the last
step, so a refused or duplicate create pays nothing. The config is 106 bytes (`create_fee_lamports` u64 LE at offset 98);
a 98-byte config reads fee 0 and keeps working until `SetCreateFee` grows it. `InitializeConfig` writes fee 0.

**Sorted mints.** `mint_a` must sort below `mint_b`, compared bytewise over the 32
pubkey bytes (Raydium CPMM's rule), so each (pair, fee tier) has one canonical
pool address and the reverse-order twin cannot be squatted. The caller picks
the order; a wrong one is refused with `UnsortedMints` (50) before any CPI or
transfer. The instruction keeps 16 accounts and the same data layout. Only
creation is gated: pools made earlier in the reverse order keep working.

In one sentence: every refusal fires before the first CPI, the seed transfers
run before the pool is initialized, and a duplicate create leaves the loser
holding both seed assets with no LP.

### Other account layouts

The swap/deposit/withdraw/collect layouts are documented on the `SwapInstruction`
enum in [`src/instruction.rs`](src/instruction.rs), and mirrored (pinned by
tests) in `sdk/rome-dex.ts` and `app/lib/dexMetas.mjs`.

## State

`SwapV2` (308 bytes with the leading version byte `2`): `is_initialized`,
`bump_seed` (authority), `token_program_id`, `token_a`, `token_b` (vaults),
`pool_mint`, `token_a_mint`, `token_b_mint`, `fees` (64), `swap_curve` (33),
`protocol_fees_a`, `protocol_fees_b`. Offsets are pinned in `src/state.rs`
tests and mirrored by `app/lib/swapState.mjs`.

`ProtocolConfig` (`[b"config"]`): `version`, `admin`, `pending_admin`,
`treasury`, `pool_creation_mode` (`src/config.rs`).

## Fees

Trade fees stay in the pool for LPs; the owner-trade fee accrues into the
pool's `protocol_fees_*` counters and is collected permissionlessly to the
treasury. The single-sided deposit and withdraw book it too (the pool account is
writable in tags 4 and 5); LP pricing is unchanged. A combined-fee exact-out
gross covers the minimum of 1 on each fee (`post + 2`). LP-facing math always uses the LP-owned reserve `vault − counter`.
Token-2022 transfer fees: swaps, `DepositAllTokenTypes` (grossed-up transfer)
and `DepositSingleTokenTypeExactAmountIn` (LP on what lands) account for them.
Outgoing amounts are limits on the recipient's NET receipt: `SwapExactOut`'s
`amount_out`, `WithdrawSingleTokenTypeExactAmountOut`'s amount and
`WithdrawAllTokenTypes`' minimums. The vault pays the amount grossed up by the
destination mint's current-epoch fee (respecting `maximum_fee`), and the
instruction fails closed (`ExceededSlippage`) if the net is still short.
Classic mints and mints without a fee behave exactly as before.

The production build (`--features production`) pins the admissible curve
(ConstantProduct), the fee floor, and the **curated fee tiers with their exact
splits** (`src/constraints.rs::CURATED_FEE_TIERS`: 5 bps = 5/0, 30 bps = 25/5,
100 bps = 100/0, all over 10000). `CreatePool` refuses any other `fee_bps` or
any other split for a curated `fee_bps` (`FeeTierMismatch`, 48) before the seed
moves — the `fee_bps` bind alone only fixes the sum, and a same-sum pool with a
different split would occupy the canonical pair/tier address with no protocol
cut and never be discovered. Adding a tier is a program upgrade by design.

## LP supply

`CreatePool` mints the initial LP constant (1e9) **minus `MINIMUM_LP_SUPPLY`
(1,000)** to the creator. Every LP computation prices on the effective supply
`mint supply + 1,000`; the locked 1,000 are counted, never minted, so they cannot
be burned and the effective supply is never 0. Off-chain code that reads the LP
mint adds the same 1,000 (`sdk/quote.mjs::effectiveLpSupply`).
Error 49 `BelowMinimumLpSupply` is no longer raised.

## Errors (`SwapError`, `Custom(n)`)

0 AlreadyInUse · 1 InvalidProgramAddress · 2 InvalidOwner · 3 InvalidOutputOwner ·
4 ExpectedMint · 5 ExpectedAccount · 6 EmptySupply · 7 InvalidSupply · 8 InvalidDelegate ·
9 InvalidInput · 10 IncorrectSwapAccount · 11 IncorrectPoolMint · 12 InvalidOutput ·
13 CalculationFailure · 14 InvalidInstruction · 15 RepeatedMint · 16 ExceededSlippage ·
17 InvalidCloseAuthority · 18 InvalidFreezeAuthority · 19 IncorrectFeeAccount ·
20 ZeroTradingTokens · 21 FeeCalculationFailure · 22 ConversionFailure · 23 InvalidFee ·
24 IncorrectTokenProgramId · 25 UnsupportedCurveType · 26 InvalidCurve ·
27 UnsupportedCurveOperation · 28 InvalidFeeAccount · 29 InstructionRetired ·
30 FeeBpsMismatch · 31 ExceededLpReserve · 32 ConfigAlreadyInitialized ·
33 InvalidProgramData · 34 ImmutableProgram · 35 InvalidConfigAuthority ·
36 ConfigNotInitialized · 37 PoolCreationNotConfigured · 38 PoolCreationRestricted ·
39 NotAdmin · 40 NotPendingAdmin · 41 InvalidTreasuryDestination · 42 InvalidConfigValue ·
43 InvalidPoolCreationMode · 44 VaultMintMismatch · 45 SourceMintMismatch · 46 VaultNotCanonical ·
47 UnsupportedMintExtension · 48 FeeTierMismatch · 49 BelowMinimumLpSupply (no longer raised) ·
50 UnsortedMints · 51 CreateFeeAboveMax (new errors are appended, never renumbered)

## Test layout (`src/processor/tests.rs`)

Tests live beside each module (`src/<module>/tests.rs`, declared `#[cfg(test)] mod tests;`),
so the shipped files carry no test code. `src/instruction/builders.rs` (test-only) holds the
instruction builders no other crate uses (including the four deposit/withdraw token-type
builders); `swap` (used by the `orders` tests; not compiled in production) stays in `src/instruction.rs`.

The host runtime mimic (`do_process_instruction*`) dispatches CPIs to the real
`spl-token`/`spl-token-2022` processors and to a system-program mimic
(create/transfer/allocate/assign), and writes account state back only on
success. `CreatePoolFixture` (empty vaults, payer-owned funded sources) drives
the tag-7 tests; `SwapAccountInfo` drives everything else and creates its pool
through the real `CreatePool` path. Every guard has a named mutant that turns its test red.

## Design notes

- `CreatePool` takes the creation fee last, after every refusal, so a refused or duplicate
  create never pays; the admin is exempt and 0 turns the fee off.
- `CreatePool` seeds move before pool init because `init_pool_state` validates the vault
  balances (supply and delegate checks run on the funded vaults); the transaction is atomic
  either way.
- The `fee_bps` pool seed must equal the trade plus owner fee at 10000 denominators (floor
  rule in u128); the production build also pins the exact split of each curated tier.
- Production compiles `ConstantProduct` only; it does not compile the
  `ConstantPrice` and `Offset` curves: `SwapCurve::unpack` refuses their type bytes (1, 2) with
  `InvalidAccountData`. The default (devnet) build keeps both curves and creates them.
- Protocol fee counters use checked arithmetic so a fee is never silently lost.
- Production carries only what the entrypoint reaches (`Swap`, the instruction data type, stays for
  decode). Items with no production caller (`instruction::swap` and `SwapInstruction::pack`, which
  `orders` uses only as a dev-dependency, `normalized_value`, the `ProtocolConfig` `Pack` and
  `IsInitialized` impls, `IsInitialized` for `Fees` and `ConstantProductCurve`, `MODE_ADMIN_ONLY`, and the
  `Debug`, `Default` and `PartialEq` of `SwapCurve` with the derives that need them) are compiled in
  the default and test builds only (`cfg(any(test, not(feature = "production")))`).
- Instruction tag 0 and the retired error codes stay reserved; error codes are appended only.
