# rome-dex `farm` — liquidity-mining farm (dual-lane)

A lean native Solana program (not a fork): a MasterChef-style single farm —
stake a rome-dex LP mint, earn a reward SPL mint over time
(`acc_reward_per_share` accumulator), claim, unstake. It reuses the DEX's
authority-agnostic seam: every hot-path instruction takes the staker as one
`authority` signer over the staker's own LP/reward ATAs plus a
`(farm, authority)` `UserStake` PDA, so it works identically for a Solana
wallet and an EVM user's `external_auth` PDA (the CPI precompile auto-signs).

## Build / test

```bash
cargo test --lib          # 30 host tests
cargo build-sbf --arch v3 # -> target/deploy/rome_dex_farm.so
```

## Model

- Reward-mint authority and LP-vault owner = the farm authority PDA `[farm]`;
  emissions are minted on claim via `invoke_signed`.
- Emission rate `reward_per_second` is an owner knob (`SetRewardPerSecond`),
  capped at `MAX_REWARD_PER_SECOND`.
- `UserStake` PDAs are created permissionlessly and payer-funded
  (`InitUserStake`) so the EVM hot path never creates program accounts inside
  the CPI.

## Instructions

| tag | instruction | signer | accounts |
|---|---|---|---|
| 0 | `InitFarm { reward_per_second }` | the farm account itself (the keypair that just created it — stops a front-run installing another owner) | farm, authority PDA, LP mint, reward mint, LP vault, owner, token program |
| 1 | `InitUserStake` | payer | farm, authority (staker), user-stake PDA `[farm, authority]`, payer, system program |
| 2 | `Stake { amount }` | authority | farm, authority PDA, authority, user stake, authority's LP ATA, LP vault, token program |
| 3 | `Unstake { amount }` | authority | as `Stake` |
| 4 | `Claim` | authority | farm, authority PDA, authority, user stake, reward mint, authority's reward ATA, token program |
| 5 | `SetRewardPerSecond { reward_per_second }` | owner | farm, owner |
| 6 | `EmergencyUnstake` | authority | arithmetic-free exit of the whole stake |

### `InitUserStake` — grief-proof allocation

The `(farm, authority)` address is public and precomputable. A bare
`system_instruction::create_account` fails **permanently** on a target that
already holds lamports, so a third party could donate one lamport and brick a
user's stake address forever. `InitUserStake` therefore:

1. requires the target to be an **empty, system-owned** account — a foreign
   owner or existing data is refused by name (`IncompatibleTarget`); an
   already-program-owned target is `AlreadyInitialized`;
2. tops the rent up from the payer only if the balance is below rent-exempt
   (an over-funded target is adopted as-is);
3. `allocate` + `assign` under the PDA seeds, then packs the empty stake.

Tests: `init_user_stake_prefunded_one_lamport_initializes` (red on the old
code), `..._overfunded_target_initializes_without_topup`,
`..._rejects_foreign_owned_target`, `..._rejects_system_target_with_data`,
`..._rejects_already_initialized`, `..._rejects_wrong_pda`. The host suite
mimics the system program's create/transfer/allocate/assign so these run
against real account effects.

## Errors (`FarmError`, `Custom(n)`)

0 AlreadyInitialized · 1 Uninitialized · 2 AddressMismatch · 3 InvalidTokenAccount ·
4 InvalidRewardMintAuthority · 5 Unauthorized · 6 InsufficientStake · 7 Overflow ·
8 InvalidInstruction · 9 IncorrectTokenProgram · 10 RewardRateTooHigh · 11 IncompatibleTarget

## On-chain proof

The setup script and the on-chain farm test run dual-lane stake / accrue / claim / unstake on a live LP mint.
