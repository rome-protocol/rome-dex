// unindexedPool.mjs: a pool that exists on chain but is not in the book yet (the indexer is up to a minute behind a create). The pool's page reads it on chain and shows it as an
// open pool that is "Indexing…": its reserves, tokens, fee and creator. The pool is checked with the indexer's own rule (lib/openPoolCheck.mjs), so what is shown here is what the
// indexer will record. Pure: the reads are in lib/useOnChainPool.ts.
import { inspectState, checkPool } from "./openPoolCheck.mjs";
import { resolvePoolAddresses, TOKEN_PROGRAM } from "./poolPda.mjs";
import { liveReserves } from "./openLiquidity.mjs";
import { decodeMint } from "./tokenMeta.mjs";

/**
 * The accounts to read for the pool at `address`, from its state account alone: the mints and fee the state names (and that the address is the canonical address of), and the
 * vaults, LP mint and destination derived from them. The vaults and LP mint depend on each mint's token program: pass `ownerA` / `ownerB` (the owners of the two mint accounts, read
 * first); without them the classic program is assumed. `ok: false`: nothing there, or not a constant-product pool of this program.
 * @param {{ address: string, program: string, state: { data: Uint8Array, owner: string } | null, ownerA?: string, ownerB?: string }} a
 */
export function onChainAddresses({ address, program, state, ownerA = TOKEN_PROGRAM, ownerB = TOKEN_PROGRAM }) {
  const s = inspectState(address, program, state);
  if (s.reject) return { ok: false, why: s.reject };
  const r = resolvePoolAddresses(program, s.mintA, s.mintB, s.feeBps, ownerA, ownerB);
  return { ok: true, mintA: s.mintA, mintB: s.mintB, feeBps: s.feeBps, vaultA: r.vaultA, vaultB: r.vaultB, lpMint: r.lpMint, destination: r.destination, authority: r.authority };
}

const tierLabel = (bps) => `${(bps / 100).toFixed(2)}%`;

/**
 * The pool as an open pool's row ("Indexing…"). `status`:
 *   "none"   the state account is absent, not this program's, or fails the state check: the ONLY case where there is no such pool;
 *   "failed" the state confirms a pool but something else could not be read (a mint, a vault, the LP mint) or does not match the derivation;
 *   "found"  the row. A Token-2022 pool is found too: shown as not supported, its reserves unread (the reader is classic SPL).
 * Every account is `{ data, owner }` as read from the chain, or null. `identityOf(mint)` gives the token's symbol, name, whether the token service verifies it and the configured mint it copies (`lookalikeOf`, from /api/token).
 * @param {{ address: string, program: string, state: any, destination: any, mintAccountA: any, mintAccountB: any, vaultA: any, vaultB: any, lpMint: any, identityOf: (mint: string) => { symbol: string, name?: string | null, verified?: boolean }, configured: Set<string> }} a
 */
export function unindexedPool({ address, program, state, destination, mintAccountA, mintAccountB, vaultA, vaultB, lpMint, identityOf, configured }) {
  const s = inspectState(address, program, state);
  if (s.reject) return { status: "none" };
  const v = checkPool({ address, program, state, dest: destination, mintAccountA, mintAccountB });
  if (!v.ok) return { status: "failed" };
  const ownerA = mintAccountA.owner, ownerB = mintAccountB.owner;
  const addr = resolvePoolAddresses(program, v.mint_a, v.mint_b, v.fee_bps, ownerA, ownerB);
  const decA = decodeMint(mintAccountA.data)?.decimals, decB = decodeMint(mintAccountB.data)?.decimals;
  if (decA == null || decB == null) return { status: "failed" };
  const classic = ownerA === TOKEN_PROGRAM && ownerB === TOKEN_PROGRAM;
  let live = null;
  if (classic) {
    try { live = liveReserves({ vaultA: vaultA?.data ?? null, vaultB: vaultB?.data ?? null, state: state.data, mint: lpMint?.data ?? null }); } catch { return { status: "failed" }; }
  }
  const idA = identityOf(v.mint_a), idB = identityOf(v.mint_b);
  const facts = (mint, id, decimals, tokenProgram) => ({ mint, symbol: id.symbol, name: id.name ?? null, decimals, tokenProgram, verified: configured.has(mint) || id.verified === true, lookalikeOf: configured.has(mint) ? null : id.lookalikeOf ?? null, configured: configured.has(mint) });
  const f = s.decoded.fees;
  return {
    status: "found",
    row: {
      pairId: `${v.mint_a}-${v.mint_b}`, pairName: `${idA.symbol} / ${idB.symbol}`, poolId: -1, tier: tierLabel(v.fee_bps), bps: v.fee_bps, program, swapState: address,
      reserveA: live ? live.rA.toString() : null, reserveB: live ? live.rB.toString() : null, lpSupply: live ? live.lpS.toString() : null, feesAccruedA: "0", feesAccruedB: "0",
      decimalsA: decA, decimalsB: decB, symbolA: idA.symbol, symbolB: idB.symbol,
      source: "open", listed: false, indexing: true, routable: v.routable,
      mintA: v.mint_a, mintB: v.mint_b, vaultA: addr.vaultA, vaultB: addr.vaultB, poolMint: addr.lpMint, authority: addr.authority,
      feeTradeNum: Number(f.tradeNum), feeTradeDen: Number(f.tradeDen), feeOwnerNum: Number(f.ownerNum), feeOwnerDen: Number(f.ownerDen),
      creator: v.creator, tokenA: facts(v.mint_a, idA, decA, ownerA), tokenB: facts(v.mint_b, idB, decB, ownerB),
      listing: { status: "unlisted", reason: null, tvlUsd: null },
    },
  };
}
