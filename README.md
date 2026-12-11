# rome-dex

> **Built on [Rome Protocol](https://docs.rome.builders)** — EVM chains that run natively inside the Solana runtime, where Solidity apps call Solana programs atomically (CPI) and Solana users drive EVM apps: two VMs, one chain, one block.


- **Single state** — EVM contracts and Solana programs share one state; no bridging or sync delay.
- **Atomic CPI access** — Solidity calls any Solana program directly (SPL Token, Meteora, …) inside one atomic transaction.
- **App Sovereignty** — each app runs its own EVM chain with a custom gas token and captures its own fee revenue.

A **dual-lane, unified-liquidity AMM**: one liquidity pool, traded and LP'd by **both Solana wallets (Solflare) and EVM wallets (MetaMask)** at full functional + near-CU parity — no bridge, no wrapped-asset fragmentation, one set of reserves. It is the first Rome-native protocol built on the **Rome Parity Pattern**.

This is a **product**, not a demo: self-sustaining on both lanes (LP fees accrue to both-lane LPs identically; the EVM lane's cross-VM cost is user-borne gas, never a Rome subsidy).

**Live:** [`dex.devnet.romeprotocol.xyz`](https://dex.devnet.romeprotocol.xyz) — serving **Hadrian** (`200010`), Rome's public testnet.

---

## What it does

| Product | What | Route |
|---|---|---|
| **Swap** | Constant-product (x·y=k) swaps, exact-in and exact-out, multi-hop routing across pools | `/` |
| **Pools** | Browse pools, provide/withdraw liquidity, **create a pool** (simple or concentrated), trade any pool inline, **find a pool** by token pair | `/pools` |
| **CLMM** | Concentrated liquidity — pick a price range, full position lifecycle (open / increase / decrease / collect / close) | `/clmm` |
| **Farms** | Stake an LP token, earn emissions (MasterChef-style) | `/farms` |
| **Positions / Orders** | Your open positions; limit + DCA orders (keeper-filled) | `/positions` |

Every one of these works from **both** a MetaMask (EVM) wallet and a Solana wallet that signs Solana v1 transactions (Solflare 2.37 or later is the tested one), against the same on-chain pool.

---

## Architecture

### Dual lanes, one pool

The AMM core is a **native Solana program** (a fork of Solana Labs' [`spl-token-swap`](https://github.com/solana-labs/solana-program-library/tree/master/token-swap), Apache-2.0 — we keep the audited x·y=k math and add the parity layer on top). It is reached two ways:

```
  Solana wallet ──────────────────────► native dex program ◄─────────── MetaMask (EVM wallet)
      signs the Solana tx directly            (one pool, one         Rome CPI precompile 0xFF..08:
                                               set of reserves)       the EVM tx calls the program,
                                                                      Rome auto-signs the user's PDA
```

The one enabling trick is **authority-agnostic instructions**: every instruction takes an `authority` signer and operates on that authority's token accounts — it doesn't care whether the authority is a Solana wallet pubkey or an EVM user's Rome `external_auth` PDA. On the EVM lane, MetaMask sends a normal transaction; Rome's CPI precompile (`0xFF..08`) invokes the Solana program and auto-signs the caller's PDA. Same pool, same reserves, same fee accrual — both lanes.

Because the LP token is a normal SPL mint, it is automatically an ERC-20 on Rome, so an LP position minted on one lane is spendable on the other.

For how EVM execution and CPI work on Solana, see the [Rome Protocol Documentation](https://docs.rome.builders).

### Deployment shape — what's shared vs per-chain

This is the key mental model (and the source of one gotcha, below). rome-dex has three deploy surfaces with **different cardinalities**:

```
              ┌──────────────── ONE per Solana cluster (shared) ────────────────┐
Solana        │  4 native programs:  dex · clmm · farm · orders                  │
cluster       │  + all pool / position / farm STATE (created once per cluster)   │
(devnet)      └─────────────────────────────────────────────────────────────────┘
                                     ▲ shared by every Rome chain on the cluster
                        ┌────────────┴────────────┐            MANY per cluster
                  Rome chain: Hadrian       Rome chain: <next>      (one set per chain)
                  its own rome-evm program  its own rome-evm program
                  + ERC-20 wrappers         + ERC-20 wrappers
                  + your gas / PDA          + your gas / PDA
                                     │
                        ┌────────────┴────────────┐            ONE (or more) per env
                        │  Frontend (Next.js)      │  points at a chain (EVM) + cluster
                        │  dex.devnet…xyz          │  (Solana), switchable at runtime
                        └──────────────────────────┘
```

- **Native programs + pools are cluster-level.** Deploy once per Solana cluster; **every Rome chain on that cluster shares the same programs and the same pools** (pool addresses are Solana pubkeys). Every Rome chain on the Solana Devnet cluster, Hadrian included, uses that cluster's programs, so **they share one liquidity layer** — swaps on any of them hit the same reserves.
- **The EVM half is per Rome chain.** Each Rome chain is its own EVM address space with its **own** rome-evm program, so it gets its own ERC-20 token wrappers, and your gas balance + `external_auth` PDA are per-chain.
- **The frontend is chain-config-driven.** One image reads a mounted `chains.yaml` (env `CHAINS_CONFIG_FILE`); the header chain switcher and every server route resolve the active chain per request (`?chain=<chainId>`). Adding a chain is a config edit, not a rebuild.

> **Pools are shared per Solana cluster.** A pool's address is a deterministic PDA of `(tokenA, tokenB, feeBps)`, so a given pair + fee is one pool across every Rome chain on the cluster. An existing pair is already tradeable from any chain — reach it via the main swap card or **"Find a pool"** on `/pools`; re-creating it is a no-op. Only a *genuinely new* token pair creates a new pool. (See "Creating a pool" below.)

### Direct CPI

Every swap and liquidity operation on the EVM lane is a **direct CPI** from the user's own account: the Rome precompile signs the caller's `external_auth` PDA, so no router contract sits between the user and the program. A new chain lights up both lanes on day zero (shared pools). `contracts/` keeps the historical `RomeClmmRouter` source and the golden instruction vectors that the Rust tests and the app tests share.

### Repository layout

```
program/   Solana AMM core (forked spl-token-swap → authority-agnostic + exact-out + CreatePool)
clmm/      purpose-built concentrated-liquidity program (positions are PDAs, not NFTs)
farm/      MasterChef-style liquidity-mining program
orders/    limit + DCA orders (keeper-filled)
contracts/ golden instruction vectors + the historical CLMM router (Foundry)
sdk/       dual-lane SDK + exact off-chain quote mirrors (quote.mjs / clmm-quote.mjs)
app/       the Next.js dApp (:3200) — multi-chain, dual-wallet, with its indexer and keeper
```

---

## Using the app

Open [`dex.devnet.romeprotocol.xyz`](https://dex.devnet.romeprotocol.xyz) (or run locally, below).

1. **Pick a chain.** The header shows a chain switcher when more than one chain is configured. Your selection persists locally; server-side quotes and on-chain calls follow it.
2. **Connect a wallet.** Two independent pills — **EVM** (MetaMask / Coinbase / any EIP-6963 wallet; you pick which if several are installed) and **SOL** (Solflare, or any wallet that signs Solana v1 transactions). Connect either or both. Click a connected pill (or its **✕**) to disconnect. You need gas on the active chain for the lane you use.
3. **Swap** (`/`): pick tokens + amount, review the live quote + price impact (exact-in or exact-out), execute on whichever lane your wallet is.
4. **Provide liquidity** (`/pools`): open a pool row → add/withdraw. LP tokens are dual-lane (SPL = ERC-20).
5. **Create a pool** (`/pools` → *+ Create pool*): choose **Simple** (constant-product) or **Concentrated** (CLMM), pick the two tokens (or paste any mint — decimals are read on-chain), set the initial price/seed + fee tier, and submit on either lane. It appears under *"Pools you created"* (a device-local list — created pools aren't globally scannable). Pools are cluster-shared, so if the pair+fee already exists, use *"Find a pool"* instead of creating.
6. **Find a pool** (`/pools`): a pool is a deterministic PDA, so entering a token pair + fee + type derives its address and checks it exists on-chain — surfacing pools created elsewhere (or on another chain) so you can trade them.
7. **CLMM** (`/clmm`): pick a price range and manage a concentrated position (open / increase / decrease / collect / close), dual-lane.
8. **Farms** (`/farms`): stake an LP mint, accrue + claim emissions.

> **No oracle on some chains:** a chain without Oracle Gateway feeds shows blank USD prices — swaps and quotes are unaffected (they use pool reserves).

---

## Build & test

```bash
# Solana programs (native)
cd program && cargo build-sbf && cargo test --lib     # AMM core (+ clmm/ farm/ orders/ likewise)

# The dApp
cd app && npm i && npm run dev                          # :3200  (reads app/chains.yaml)
```

**Quote source of truth:** `sdk/quote.mjs` / `sdk/clmm-quote.mjs` are byte-faithful mirrors of the on-chain math, kept in step with the on-chain math; the `app/lib/*quote*.ts` TS mirrors must track them.

## Formal verification (Lean 4)

Three parts of the pool code are proven in Lean 4: each theorem holds for every input that meets the hypotheses its row in [`formal/README.md`](./formal/README.md) lists, and says nothing about any other input. Each part is a hand-written Lean model of the Rust, one Lean function for each Rust function, with the same rounding and order of operations. Where a theorem is about a call, it speaks about a call that returned a value, except the ones that state a refusal.

**The simple AMM** (`program/`, 23 pinned theorems and 11 pinned witnesses): the fee schedule, exact-in and exact-out swaps (including the fee gross-up), the pool's own reserves, and the arithmetic of LP mint and burn (deposit and withdraw of both tokens). The exact-in swap, LP and vault theorems need no condition on the fees. Five exact-out theorems (`gross_up_funds_fees`, `gross_up_exceeds_post`, `exact_out_funds_curve_input`, `exact_out_keeps_k` and `exact_out_matches_exact_in`) need the combined trade and owner fee to be below 100% of the input: the program's fee validation checks each fraction on its own and not their sum, and no curated tier (0.05%, 0.30%, 1.00%) comes near it. A further theorem shows that with a combined fee of 100% or more, a gross-up of a positive amount that returns, returns 0, so a configuration like that is outside what those five theorems say.

**The concentrated-liquidity pool's pure math** (`clmm/src/curve/`, 47 pinned theorems and 10 pinned witnesses): the tick to price map is strictly increasing over the band; the price to tick map returns the largest tick whose price is at or below the given price, and the tick found for the price of a tick is that tick; the price table is a chain of rounded-down squarings and no entry is above its exact value; the token amounts for a price move are the exact values rounded as the pool needs, and the rounded-up and rounded-down amounts differ by at most 1; a swap step that returned never takes more than it was given, never overshoots its target price, and rounds in the pool's favour in both directions; and fee growth rounds down, so the fees credited never exceed the fee paid.

**The concentrated-liquidity pool as a state machine** (`clmm/src/engine.rs`, `state.rs` and `processor.rs`, 27 pinned theorems and 23 pinned witnesses): for every state reachable in the model (created by `init_pool`, then any sequence of calls to any handler with arguments of their Rust types, a refused call changing nothing; the model has no wallet-to-wallet token transfer, mint or burn, so tokens that moved outside the pool enter it only through the starting balances), each tick's gross and net liquidity are exactly the sums over the positions bounded at that tick; every tick with liquidity is a multiple of the spacing, strictly inside the band and in an array that exists; an array's bit in the bitmap is set exactly when the array holds a tick with liquidity; the liquidity in range is exactly the sum over the positions whose range holds the current tick; and the current tick and the price are inside the band, the price at or above the price of the current tick and at or below the price of the tick above it. For a swap that returned: it took at most what it was offered (the input and its fee together), paid at least the minimum asked, moved the price toward its limit and not past it, and moved the vaults by exactly what it took and paid; and it crossed exactly the initialized ticks between its start tick and its end tick, in the order it met them, each once, at most 16. Every array that exists starts at a multiple of the span, overlaps the band and is listed once, and a tick outside every array that exists is the default tick. A call that lists at most three distinct arrays, all of which exist, has the same outcome (the same refusal, or the same state and output) as the call that lists only the arrays the walk can reach within the limit, whatever the amount (those with their bit set, from the first candidate tick on, whose nearest slot is at or before the limit, up to the array of the 16th initialized tick within the limit); and a call that lists at most three distinct arrays that include every one of those arrays is never refused for a missing array (this statement is silent for a swap whose walk can reach more than three arrays, including a swap that the program accepts because its amount runs out first; the next swap statement settles it for every valid swap with a minimum of 0). The fees follow the swap's own steps: a swap that returned adds to the growth inside the range of each position with liquidity, for its input token, exactly the growth of the steps it took while the loop's tick was inside the range (modulo 2^128, as the counters wrap), and leaves the other token's alone; no call but a swap changes it, for a position with liquidity whose record the call leaves unchanged; one swap credits the positions, before rounding down, at most the fee it took, with no slack; the fees of the steps of a swap that returned add up to the fee it took, and each step took its growth as the program computes it (the step's fee times 2^64 over the step's liquidity, rounded down) at a liquidity that is exactly the sum of the liquidity of the positions whose range holds the step's tick, so a step's fee is credited whole to the liquidity in range, up to the rounding down of that one division (no single inequality on the total credit, with the wrapping of the counters, is stated); a liquidity change that returned pays in at most the maximums it was given (an increase) or pays out at least the minimums (a decrease of more than 0), moves the position, the pool's totals and the liquidity in range by exactly the change, moves each vault by exactly the engine's rounded amounts, moves exactly the position's pending fees into what it is owed, leaves nothing pending on it and changes no other position's pending fees; a position that holds nothing, funded and emptied at once, pays out no more than it paid in and is owed what it was owed before; and over any run from a created pool, what the positions are owed or have pending, with what has been collected, never exceeds the fees swaps paid. A collect that returned pays exactly what the position was owed (the program's collect has no amount argument), each vault falls by that and the owner's balance rises by that, and nothing is left owed. No call that returned creates or destroys a token. For the user whose accounts the call moves tokens of, and who has an account, the balance plus the vault of each token is what it was, every other user's balance is unchanged, and a call that moves no tokens leaves both vaults as they were (a payout to a user number that holds no account is lost in the model, and the statement is for users that have one). A call that returned leaves every position it does not name as it was. The vaults are solvent: in every reachable state and for each token, the computation of every position's withdrawal (all its liquidity at the current price, rounded down as the program pays it) returns, and the withdrawals of all the positions together with what they are owed and have accrued since their checkpoints (rounded down) are at most what the vault of the token holds; and, with nothing rounded, the exact principal of every position and the exact fees it is owed and has accrued, added up over the positions as fractions of whole numbers, are at most what the vault holds. No call of an exit is refused: in every reachable state whose position liquidity is below 2^127 (the program's `i128` net liquidity of a tick has no cap of its own, and 2^127 of liquidity needs on the order of 10^25 base units by an estimate, more than a `u64` vault holds), any list of distinct positions that exist can be exited one after another in any order (a decrease of all of a position's liquidity with minimums 0 when it has any, then collect, then close) and no call is refused. A valid swap is refused only for an array: in every reachable state whose position liquidity is below 2^127, a swap of an amount that is not zero and a `u64`, with a minimum of 0, a limit that is on the swap's side of the price (the default one when none is given), arrays that all exist and an owner who holds the amount, either returns or is refused with `InvalidTickArraySequence` (a missing array, a repeated one, or more than three); no step of the walk overflows, the walk never runs out of its loop's fuel, and no transfer is refused. For a swap of a given amount, let `k` be the least number of the first arrays the walk can reach within the limit (in the order of the walk) over which the model's engine, run for that amount, is not refused for an array; a call over at most three distinct arrays that exist returns exactly when it holds those `k` arrays, and `k` is at most the number of those arrays up to the one that holds the first initialized tick a run of the engine over all of them did not cross, so an engine that differs from the model's only in that its walk demands every array whatever the amount is false for the statement (an upper bound only: the count is the engine's own and is not justified from the curve); when `k` is more than 3 no list within the program's cap of three arrays holds the prefix. A call over at most three arrays that include every array the walk can reach within the limit, whatever the amount, returns as well; that cover is proven without reference to the call's result. The proofs run the real swap loop of the model, including a step that moves nothing and a swap that stops exactly on a tick's price. The model bounds its two loops (the swap loop at 40 iterations, the walk for the next tick at the number of bits of the bitmap plus two rounds) where the Rust has no bound; the result is the same for every larger bound (from 18 iterations, whatever the reachable state, the list of arrays, the limit and the amount of a `u64`; from the number of bits plus two rounds, for a tick in [MIN_TICK - 1, MAX_TICK]), so the model returns the Rust's result on every run in which the Rust loop ends. Six copies of the model, three with one past bug put back (the loop reset the tick after a step that moved nothing; the walk demanded an array wholly past the price limit; a tick that emptied had its outside growth zeroed before the position's fees were taken, which credited fees out of nothing) and three with bugs put in that the program never had (a deposit that never reached the vault; in the fifth copy, thirteen small bugs in the model (ten of them one line of the Rust; three with no one-line counterpart in the Rust): a bitmap bit not set, a tick seeded again at every update, bounds ignored, a swap that credits no growth, ignores its limit, does not flip a crossed tick or credits twice, an array initialized twice, a price change that leaves the tick, and a collect that pays nothing, pays without debiting the vault or empties what others are owed, and a walk for the next tick that demands every array on its side whatever the amount; and, in the sixth, a swap handler that demands every array it could reach before it calls the engine, whatever the amount), make each of 25 of the 27 statements false for at least one copy, with counterexamples the kernel checks (the two about the fuel of the loops have none).

Each theorem that has a hypothesis has a witness: a pinned, kernel-checked statement on a concrete instance (for the simple AMM and the curve, the curated fee tiers, a pool of real size and ticks of a real SOL/USDC pair; for the state machine, one tier only, 0.30% with spacing 64, a pool at the price 1.0 and ticks between -11,712 and 640) in which every hypothesis holds at once and the calls the theorem calls "returned" do return, so no theorem is true only because its hypotheses can never hold.

How the proofs are tied to the shipped Rust: each model writes a file of test vectors (`contracts/test/vectors/lean-fees.json`, `contracts/test/vectors/lean-clmm.json` and `contracts/test/vectors/lean-clmm-state.json`), and the programs' own tests replay every row against the real functions and demand the same result (`cargo test --lib lean_vectors` in `program/` and in `clmm/`; they also run in the ordinary `cargo test --lib` of the Rust jobs). For LP mint and burn, the replay runs the real deposit and withdraw handlers (`process_deposit_all_token_types`, `process_withdraw_all_token_types`) in the program's test harness on the pool of each row and compares what the vaults take in and pay out and the pool tokens minted or burned; the one exception is a row that the model returns and the token program itself refuses (a vault or the supply above `u64::MAX`, a burn above the supply), which the handler must refuse and which is counted, not compared further. The state-machine file (`lean-clmm-state.json`) is replayed through the real instruction handlers and the real SPL token processor, and the full state is compared after every operation. The SHA-256 of each vector file is pinned in `formal/PINS`, and `formal/RomeDexFees/SOURCE`, `formal/RomeDexClmm/SOURCE` and `formal/RomeDexClmmState/SOURCE` hold the SHA-256 of each modelled Rust file, so a change to one of them fails the check until the model, the proofs and the vectors have been looked at again. The theorem statements are pinned and judged by `lake comparator`, which rejects a changed statement, an added axiom, `sorry`, `admit` and `native_decide`.

CI runs the four parts on every push to main and every pull request, each on its own fresh machine, and the Rust replay runs in the Rust jobs. To run it yourself you need Linux x86_64 with curl, zstd, git and bwrap (bubblewrap, with user namespaces allowed; see `formal/README.md`), and each part is meant to run on its own machine:

```bash
formal/check.sh proof-fees   # installs the pinned Lean release, judges the simple-AMM proofs, runs the checkers' tests
formal/check.sh proof-clmm   # installs the pinned Lean release, judges the concentrated-liquidity proofs
formal/check.sh proof-clmm-state   # installs the pinned Lean release, judges the proofs about the pool as a state machine
formal/check.sh vectors      # the three vector files are what the models make, and the mutants are built (every counterexample checked, on the three standard axioms)
(cd program && cargo test --lib lean_vectors)
(cd clmm && cargo test --lib lean_vectors)
```

What this does not cover:

- The concentrated-liquidity state machine beyond the statements above: that a swap's totals are the sums of its steps' curve amounts, and a single inequality on what the positions are credited by a swap with the counters' wrapping, are not pinned statements; token movement outside the pool (a wallet-to-wallet transfer, a mint, a burn, a payout to an account that is not the owner's, a deposit from a delegate) is outside the model; the Token program is the `spl-token` crate at version 7.0.0, which the replay runs; account validation (owner, signer, PDA and program-id checks), the compute budget (the model has no compute units), a token with a transfer fee or a hook, and the byte layer (below) are not covered. A swap whose walk reads more than three tick arrays is refused by the program's three-array cap, as the program is written; a valid swap (minimum 0, the owner holds the amount, position liquidity below 2^127) over at most three arrays returns exactly when it holds the first `arraysForAmount` arrays of `needed`, so one whose count is at most 3 returns; the count is the engine's own, not derived from the curve, and a minimum above 0 is not covered. The cap itself (a list of more than three arrays, or of an array twice, is refused) is not a pinned statement.
- The byte layer of the state machine: how the pool, tick-array and position accounts are packed and unpacked (the slots of an array, the header, the bitmap bytes) is tested and not proven; it is tied to the model only by the replay, which decodes the real accounts after every call and compares every field with the model's state.
- The handlers' account handling and slippage bounds (the replay runs the real LP handlers without a slippage bound and without a transfer fee), cross-program calls, the compute budget, Token-2022 transfer fees, single-sided deposit and withdraw, the Solana runtime and the compiler's output.
- The farm (emissions and claims) and orders programs, which are not modelled in Lean; they are covered by their own tests.
- How close the computed CLMM price is to the exact price: that the computed price is within a stated distance of the exact `1.0001^(t/2)` price is not a theorem. What is proven is that the price is never above the exact value for a tick of 0 or more, that the table's entries are rounded-down squarings, and that ticks and prices are consistent and monotone.

A Rust path that no vector reaches can still differ from a model, and a theorem is only as good as its statement. [`formal/README.md`](./formal/README.md) has the full theorem lists and every piece the proofs trust.

## Provenance

The AMM core forks **[`spl-token-swap`](https://github.com/solana-labs/solana-program-library/tree/master/token-swap)** (Solana Labs, Apache-2.0). We keep the curve/fee math and add the parity layer — authority-agnostic instructions, an account-lean + ALT-friendly layout for a cheap EVM lane, `CreatePool` (no ephemeral signers, so the EVM lane can create pools), exact-out, and the dual-lane SDK/UI. The x·y=k curve is not the novel part — the two-lane parity layer is. See `LICENSE` + `NOTICE`.

## Building on Rome with an agent
See [`AGENTS.md`](./AGENTS.md) — the Rome-specific rules a coding agent needs.
