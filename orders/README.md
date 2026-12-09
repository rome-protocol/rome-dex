# rome-dex `orders` — limit orders + DCA (dual-lane, permissionless keeper)

A lean native Solana program (not a fork) that parks a swap intent into a
per-order escrow, executed later by a **permissionless keeper**. Same
authority-agnostic seam as the DEX core and `farm/`: the order `owner` is one
signer, so it works identically for a Solana wallet and an EVM user's Rome
`external_auth` PDA. Program id `ordWTztCBW7fpoq6eLHQBp2aeoB17CAbmAx6FjtfQ7C` (devnet; the `mainnet` build feature declares the mainnet id `vGYV4JwdxwakJYGn2pZfEvuYK3itDGk1wLGNHHsynnN`). The swap CPI is pinned to the
current canonical dex `6uGAEN6UJgJUcDoUNHtGQoGwcSRSx4nEBtsYtfkhyaey` (13-account `swap`,
no fee account, swap state writable); the `mainnet` build feature pins `MAINNET_DEX_PROGRAM_ID` instead (it refuses to
compile while that constant is the all-zero placeholder). The order account layout (230 bytes) is frozen.

Native SOL: the owner's wSOL account decides. If the owner has a wSOL account at the address the order records (an
EVM-lane user's wSOL is an ERC20 balance in that account, so the EVM lane creates it at placement), a SOL fill and a SOL
refund go there as wSOL, as for any token, and the keeper pays nothing. If it does not exist (a Solana wallet that holds
SOL as lamports), the owner is paid plain lamports and the keeper pays no rent: a fill swaps into a wSOL account of the
order PDA that the keeper funds for that one transaction, the program closes it, pays the owner the output and returns
the rent to the keeper; a wSOL escrow is closed straight to the owner. The program reads the account's state, so a
keeper cannot pick lamports over an existing account. A plain-SOL payout below the rent-exempt minimum to an owner
holding no lamports is refused with `PayoutBelowRent` and waits.

## Model
- **Limit**: `tranche_in == amount_in_total`, `interval_secs == 0` (one shot).
- **DCA**: `tranche_in < amount_in_total`, `interval_secs > 0` (a tranche per interval).
- The keeper fee (`keeper_fee_bps` of the input tranche, at most 0.50%, `MAX_KEEPER_FEE_BPS`) is taken from
  the input in the input token; it rounds down and the rest is swapped straight into the owner's account, so
  the owner nets the full swap output. There is no output escrow: `Order.output_escrow` stays in the layout
  but is always the default key.
- `min_out_per_tranche` is the swap's own slippage floor (scaled down proportionally, rounded up, for a final partial
  tranche), so an underpriced or premature fill reverts on-chain.
- `Place` refuses a floor of zero (`ZeroMinimum`) for a limit and a DCA order alike.
- The destination account is recorded at `Place` and validated (owner, mint) at `Execute`.
- Status 2 and 3 (`STATUS_CANCELLED`, `STATUS_EXPIRED`) are reserved: cancelling or cranking closes the account.

## Instructions
| tag | ix | signer | notes |
|---|---|---|---|
| 0 | `Place` | owner + payer | funds owner→input escrow; creates order PDA; validates the input escrow |
| 1 | `Execute` | none (permissionless) | keeper fee from the input, then CPI the DEX swap into the owner's ATA; 13 accounts (see `instruction.rs`), swap state writable |
| 2 | `Cancel` | owner | refund input escrow to owner, close the order |
| 3 | `CrankExpired` | none (permissionless) | refund to owner after expiry, close the order |
| 4 | `CloseFilled` | none (permissionless) | refund any escrow residue to the owner, close the order |

Order PDA: `[b"order", owner, nonce]`. The input escrow is a token account owned by that PDA and holds the
unexecuted funds; the app or keeper creates it and `Place` validates it.

## Security invariants (audit lessons baked in)
1. **Pinned CPI target** — the swap program id must equal the hardcoded DEX id
   (`check_dex_program`); the token program must equal SPL (`check_token_program`).
   This is the arbitrary-CPI class that hit `farm/` (a no-op substitute program).
2. **Match, don't trust** — every account `Execute`/`Cancel`/`CrankExpired`
   touches (escrow, dst, pool) is matched against immutable
   `Order` state, never taken from the (untrusted) keeper.
3. **Effects-first** — `remaining_in` is debited and the order re-packed before
   the swap CPI, so a re-entrant/double execute sees the reduced remainder.
4. **Fee bounded + owner-favouring** — `keeper_fee_bps ≤ 50`, the fee rounds down, and the fee plus the
   swapped input equals the tranche exactly.
5. **No stranded funds** — `Cancel` works in any open state, and returns all rent to the owner; `CrankExpired`
   refunds permissionlessly, and only ever to the owner's own account.

## Build / test
```
cd orders && cargo test --lib   # unit + adversarial tests (src/*/tests.rs)
cargo build-sbf --arch v3         # → target/deploy/rome_dex_orders.so (devnet program id, devnet dex id)
cargo build-sbf --arch v3 --features mainnet   # mainnet program id, mainnet dex id
```
