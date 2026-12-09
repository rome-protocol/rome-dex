# rome-dex `clmm` — concentrated liquidity (dual-lane)

A purpose-built native Solana CLMM (not a fork or wrap). Positions are PDAs, not NFTs: an NFT mint needs an
ephemeral signer, which Rome's CPI cannot auto-sign. Same authority-agnostic seam as the DEX core, `farm/` and
`orders/`: every state-changing instruction takes one `authority` / `owner` signer, so it works for a Solana wallet and
for an EVM user's Rome `external_auth` PDA alike. Devnet program id `cLMnFFfMWiY2112VJ57PjBmYRZkSBLxPnpd7DuzMS5i` (the `mainnet` cargo feature declares the
mainnet id `EwfV96mJEe1qoYa3J6H2B1BvUV61DiTUDspDUsEZABPv`).

## Pool policy (devnet program cLMnFFfMWiY2112VJ57PjBmYRZkSBLxPnpd7DuzMS5i, the current build, deployed at slot 522812837)

| Item | Value | Source |
|---|---|---|
| Fee tiers (fee, tick spacing) | 0.05% / 8, 0.30% / 64, 1.00% / 128; any other pair is refused at `InitPool` | `src/processor.rs` `POOL_TIERS` |
| Ticks crossed per swap | at most 16 initialized ticks; the swap stops there with input left over | `src/engine.rs` `MAX_CROSSINGS_PER_SWAP` |
| Who may create a pool | anyone (`InitPool` is permissionless) | `src/processor.rs` |
| Who may reprice a pool | anyone, while no position holds liquidity (`SetPrice`); the first LP sends it just before `OpenPosition` and `IncreaseLiquidity` (on the EVM lane its own CPI transaction, so another caller can reprice in between; the amount caps bound what the deposit pays) | `src/engine.rs` `set_price` |
| Tick arrays per swap | at most 3, any order, only arrays that hold an initialized tick are needed | `src/processor.rs` `MAX_SWAP_ARRAYS`, `src/engine.rs` `next_target` |
| Creation fee | none; the creator pays rent only (the pool, its vaults and the tick arrays) | `src/processor.rs` `InitPool` (no fee transfer; only account-creation rent) |
| Protocol fee | none; all swap fees accrue to the LPs | no protocol-fee field in `src/state.rs` |
| Tokens | classic SPL only; Token-2022 is not supported | the token-program check in `src/processor.rs` |
| Freeze authority | allowed: a mint's freeze authority can freeze a vault, which halts that pool (swaps, both-sided decrease and collect stop until a thaw). An accepted issuer risk: a hostile issuer's mint authority is already a bigger power. `CollectProtocolFees` of the simple AMM is permissionless: each pool's protocol fees should be swept on a schedule (not set up yet), so a freeze strands only the fees booked since the last sweep. | `src/processor.rs` `init_pool` reads no mint |

The tier table, the 16-crossing cap and "no protocol fee" are read from this source; the deployed bytes are the CI
build recorded in the deployment records (`programs.clmm`). Spacing is not part of the pool PDA seed, so the first
creator of a (pair, fee) fixes it for good; the table is what keeps that safe.

## Accounts

| Account | PDA seeds |
|---|---|
| Pool | `[b"pool", mint_0, mint_1, fee_pips_le]` (mints in order; vaults are the pool's SPL ATAs) |
| Tick array | `[b"tick_array", pool, start_tick_index_le]` |
| Position | `[b"position", pool, owner, tick_lower_le, tick_upper_le]` |

## Instructions

`InitPool`, `InitTickArray`, `OpenPosition` (all three permissionless and payer-funded, so the EVM hot path never
creates program accounts inside a CPI), `IncreaseLiquidity`, `DecreaseLiquidity` (a zero delta is the fee poke),
`Collect`, `ClosePosition`, `Swap` (exact-in, 0 to 3 distinct tick arrays in any order: the arrays the path reads, which are the
ones the pool's bitmap marks as holding an initialized tick), `SetPrice` (tag 8, one writable pool account, no signer: moves a
pool no position holds liquidity in, so a pool created at an extreme price is repriced in one step).
Layout and account lists: `src/instruction.rs`.

## Build and test

```
cd clmm && cargo test --lib && cargo build-sbf --arch v3
```

On-chain checks run on both lanes. Release bytes come from the CI
artifact `clmm-program` of the program build workflow, the same way as `orders/`; upgrade the program from that
artifact, never from a local build.

## Design notes

- **Tick constants.** `SQRT_RATIOS` in `src/curve/tick_math.rs` come from exact BigInt fixed-point (repeated squaring of
  `isqrt(1.0001 * 2^128)`) and agree with an independent path (`1.0001^tick`, then integer square root) to about 2.5e-10
  across the full range. The tests assert both.
- **Crossing cap.** At most 16 initialized ticks are crossed per swap; the dearest swap the cap allows costs about 533K CU (see
  Compute under the bitmap note). A swap that hits the cap fills partially; the caller sends another.
- **Tick-array bitmap (squatting).** `InitPool` is permissionless, so anyone could open the one canonical pool of a pair and fee at an
  extreme price and hold a dust position there. `SetPrice` alone is refused while a position holds liquidity, and repairing the
  price then needed swaps through every tick array between, each an existing account (5,670 bytes, about 0.04 SOL of rent that is
  never returned, at most 3 per swap): hundreds of them. The pool therefore keeps a bitmap of the tick arrays that hold at least one
  initialized tick (as Uniswap v3 and Raydium CLMM do), and a swap passes over ranges with no initialized tick without their accounts:
  liquidity is constant there, only the price moves. Repairing a squatted pool costs the input that moves the price, not rent.
  - *Layout.* `Pool.tick_array_bitmap`, 158 bytes appended after `position_liquidity` (bytes 220..378), so `POOL_LEN` is 378 and
    every earlier offset stays. Bit `i` (byte `i / 8`, least significant bit first) stands for the array starting at
    `first_start + i * span`, with `span = 88 * tick_spacing` and `first_start = floor(MIN_TICK / span) * span`. 158 bytes cover
    1,262 arrays, every start in `[MIN_TICK, MAX_TICK]` at spacing 8, the smallest tier; spacings 64 and 128 use the first 158 and
    80 bits, so one layout fits all tiers. A test checks every `POOL_TIERS` spacing fits; a spacing below 8 cannot set a bit
    (`TickOutOfBounds`). `Pool::unpack` still needs the exact length, so a 204 or 220-byte pool is refused: a new program id, as above.
  - *When a bit changes.* In `engine::modify_position`, only when a boundary tick flips between initialized and empty (the flip
    `Tick::update` reports). The bit is then set from the array's own bytes (`array_has_initialized_tick`, an 88-slot scan), so
    two positions sharing a tick or an array, and a flip that is the array's first or last initialized tick, all end right. A bit
    is never set when an array account is created, so an empty array that exists costs a swap nothing. A zero-delta poke or a
    partial decrease flips nothing and changes no bit. A proptest checks the bitmap equals "this array holds an initialized tick"
    after random position changes.
  - *The swap walk.* `next_target` finds the next initialized tick going down (inclusive of the price's tick) or up (exclusive): the
    array under the price is read only if its bit is set; every later array comes from the bitmap (`next_initialized_array`, a
    byte-wise bit search) and is read from its near edge. With no initialized tick left the target is the band edge. The caller
    passes the arrays the walk reads, in any order, and no array of the empty stretch. An array the walk needs (its bit is set) and
    the caller did not pass is `InvalidTickArraySequence`, so no initialized tick is skipped, whatever the order or the amount.
    Extra arrays that are not needed are ignored. A swap may carry no array at all when no set-bit array lies ahead.
    An array that lies wholly past the swap's price limit is not needed either: the price stops at the limit before reaching it, and a tick exactly at the limit is still crossed, so its array is.
  - *One cost of that rule.* The next array with its bit set is needed even when the input would run out before reaching its
    first tick, because the program takes the step target from the array it reads. This is a design choice: a step that stops
    short of its target has the same result whatever the target, so a program change could stop requiring an array the input
    cannot reach (considered, not taken). The quote mirrors return
    the arrays a swap reads (`arraysUsed`), so the caller passes exactly those; a swap that reads a 4th array is refused (the
    3-array cap is the transaction's account budget, unchanged). *Griefing (accepted, Low).* Dust that sets a new bit
    between the price and the swap's next set-bit array, after the quote was read, makes a prepared swap fail with
    `InvalidTickArraySequence`. The array costs the attacker about 0.04 SOL the first time (there is no close instruction, so
    it stays); after that a dust position that adds and removes liquidity flips the bit for a transaction fee and 1 to 2 units
    of dust. The user loses at most a transaction fee, never funds. The app re-reads the pool, the bitmap and the arrays,
    re-quotes and rebuilds once, keeping the person's minimum out (`app/lib/clmmRetry.mjs`); a new quote below it stops with the
    slippage text. Dust inside the range the swap moves through forces its array under any design, so the retry is needed
    either way.
  - *Each passed array is verified* as the PDA of its own header (`create_program_address` with the header's pool, start and bump,
    about 1.5K CU), in every instruction that takes one. The old contiguity rule is gone with the window, so the duplicate check is
    now over all pairs, not neighbours (a repeated account would be written back twice from separate copies).
  - *Crossing cap.* `MAX_CROSSINGS_PER_SWAP` counts initialized-tick crossings only, as before; empty arrays crossed cost no crossing.
  - *Repair of a squatted pool.* A pool at `MIN_SQRT_PRICE` with a dust position at the floor: one swap up with the price limit at the
    market price, passing only the dust position's array (1 account), costs the 1 to 2 units of input the dust range takes, and
    the price lands on the market (a test and `cu-delta --bitmap`). A squatter can still spread dust positions over many arrays;
    each array costs them about 0.04 SOL that is never returned, while the repair costs a transaction fee and a few units of
    input per swap of up to 16 initialized ticks and 3 arrays.
  - *Compute* (mollusk, one instruction in isolation; the `cu-delta` tool, `--bitmap`). Worst swap the cap allows: 15 crossings and a
    last partial step over 3 arrays, 533,359 CU (the build before the bitmap: 586,194 on the same rows); 16 crossings, 316,209
    (369,162 before); no crossing, 211,671 (235,896). Swaps with no tick to read: 16,770 CU with no array, 54,846 for one crossing
    after 70 empty arrays, 185,093 for the squatted floor pool repaired. A first deposit with bounds in two arrays 38,057
    (34,399 before), a full withdrawal 45,271 (32,556 before). All far inside the 1.4M of an atomic EVM-lane leg.
- **Fee order.** `Tick::update` never clears `fee_growth_outside`. `modify_position` checkpoints the position's fees first and
  clears a flipped-empty tick afterwards, the Uniswap V3 order. Clearing first would credit a removing position fees from
  nothing (fixed after an audit).
- **Account creation.** `create_pda_account` tops up and allocates when the address already holds lamports, so a donation to a
  canonical address cannot block creating the account.
- **SetPrice.** `Pool.position_liquidity` is the sum of every position's liquidity (in range or not), updated in `modify_position`;
  the field sits at bytes 204..220, the bitmap follows it (the pool is 378 bytes), and a pool from before either field is refused by
  `Pool::unpack` (no migration instruction: nothing on chain could verify that a migrating pool holds no liquidity; a deploy of this
  version uses a new program id). With no position liquidity no tick is initialized, so the price can move with no tick array. `fee_growth_outside` left on empty ticks by a zero-delta poke only offsets a tick's side by a
  constant that cancels in a position's `fee_growth_inside` delta (a test asserts equal fees with and without it).
- **Pool tiers.** Tick spacing is not in the pool seed, so `POOL_TIERS` is what fixes it for a (pair, fee). The app mirrors the
  table in `app/lib/clmm-create.ts`. The 10% fee ceiling needs no separate check: every tier is far below it.

## How the app uses it

Quote mirror: `sdk/clmm-quote.mjs` (canonical) and `app/lib/clmm-quote.ts`. The app calls the program directly on both
lanes (the `RomeClmmRouter` contract is no longer called). Open pools (anyone's concentrated pools) are discovered by the
indexer, listed under the same rule as simple pools and shown on `/pools`, `/clmm?pool=...` and `/positions`.
