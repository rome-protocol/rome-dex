// findPool.ts — discover a pool NOT created on this device, by DERIVATION. This
// RPC throttles getProgramAccounts, so a global "list all pools" scan isn't
// possible — but CreatePool + CLMM pools are deterministic PDAs of (mint0, mint1,
// fee). So given two tokens + a fee tier + a type, derive the canonical pool
// address, read it, and VERIFY the account is the pool it claims to be: decode
// the state and check its stored mints, vaults, LP mint, authority bump and fee
// tier against the canonical derivation (owner + data length is
// not proof; an account at that address that fails any check is reported, not
// presented as the requested pair). Classic keypair pools aren't derivable
// (random address) — but those already live in the static list / main swap card.

import { Connection, PublicKey } from "@solana/web3.js";
import { resolveCreatePool, sortMints, CREATE_FEE_TIERS } from "./createPool";
import { poolPdaFor as clmmPoolPdaFor, orderMints as clmmOrderMints, vaultAtaFor as clmmVaultAtaFor } from "./clmm-create";
import { decodePool } from "./clmm-quote";
import { decodeSwapV2, poolMatchesDerivation } from "./swapState.mjs";
import type { MyPool } from "./myPools";
import type { ChainConfig } from "./chains/types";

export interface FindToken { mint: string; symbol: string; decimals: number; }
/** `listed` = the page of this pool when it is one of the pools the app already lists (it is then opened from the
 *  Pools list, not filed under "Pools you created"). */
export type FindResult = { found: true; entry: MyPool; listed?: string } | { found: false; reason?: string };

/** The page of `pool` when the chain's config already lists it, else undefined. */
export function listedPoolHref(chain: ChainConfig, kind: "simple" | "clmm", pool: string): string | undefined {
  if (kind === "clmm") return chain.clmm?.pools.some((c) => c.pool === pool) ? `/clmm?pool=${pool}` : undefined;
  const t = (chain.dex.tiers as unknown as { swapState?: string; poolId?: number }[]).find((x) => x.swapState === pool);
  return t?.poolId != null ? `/pools/${t.poolId}` : undefined;
}

/** Derive the canonical pool for (tokenA, tokenB, feeBps, type) on `chain`,
 *  check it exists on-chain AND that it is the pool the address names. A simple pool is seeded with the lower mint
 *  first (CreatePool refuses any other order), so the sorted order is the canonical address, whichever order the
 *  tokens are passed in. Both orders are read: a pool created before that rule may sit at the reverse address, and on
 *  a chain whose listed pools predate the rule (Hadrian's USDC/SOL) that listed legacy pool must win over any pool
 *  that has since appeared at the sorted address. So: a pool the app already lists wins; else the sorted pool; else the
 *  legacy one. feeBps is the DEX bps (5/30/100); CLMM uses feePips = bps×100. Programs come from the active chain's
 *  dex/clmm config. */
export async function findPool(chain: ChainConfig, type: "simple" | "clmm", a: FindToken, b: FindToken, feeBps: number): Promise<FindResult> {
  if (new PublicKey(a.mint).equals(new PublicKey(b.mint))) throw new Error("Pick two different tokens.");
  let r: FindResult;
  if (type === "simple") {
    const [lo, hi] = sortedTokens(a, b);
    const [s, l] = await Promise.all([findSimple(chain, lo, hi, feeBps), findSimple(chain, hi, lo, feeBps)]);
    const isListed = (x: FindResult) => x.found && listedPoolHref(chain, "simple", x.entry.pool) !== undefined;
    const reason = (!s.found && s.reason) || (!l.found && l.reason) || undefined;
    r = [s, l].find(isListed) ?? (s.found ? s : l.found ? l : reason ? { found: false, reason } : { found: false });
  } else {
    r = await findClmm(chain, a, b, feeBps);
  }
  return r.found ? { ...r, listed: listedPoolHref(chain, r.entry.kind, r.entry.pool) } : r;
}

/** The two tokens with the lower mint (bytewise) first: the order a new pool is seeded in. */
export function sortedTokens(a: FindToken, b: FindToken): [FindToken, FindToken] {
  return sortMints(new PublicKey(a.mint), new PublicKey(b.mint)).swapped ? [b, a] : [a, b];
}

const tierLabelOf = (feeBps: number) => (feeBps === 5 ? "0.05%" : feeBps === 100 ? "1.00%" : "0.30%");

/** One simple-pool derivation: the pool seeded with (a, b) in exactly this order. */
async function findSimple(chain: ChainConfig, a: FindToken, b: FindToken, feeBps: number): Promise<FindResult> {
  const conn = new Connection(chain.solanaRpc, "confirmed");
  const mintA = new PublicKey(a.mint), mintB = new PublicKey(b.mint);
  const tierLabel = tierLabelOf(feeBps);
  const dexProgram = new PublicKey(chain.dex.dexProgram);
  const r = resolveCreatePool(dexProgram, mintA, mintB, feeBps, { exactOrder: true });
  const info = await conn.getAccountInfo(r.pool);
  if (!info) return { found: false };
  if (!info.owner.equals(dexProgram)) return { found: false, reason: "An account exists at this pool's address, but it is not a pool." };
  const decoded = decodeSwapV2(info.data);
  if (!decoded) return { found: false, reason: "An account exists at this pool's address, but it is not a readable pool." };
  const tier = CREATE_FEE_TIERS.find((t) => t.feeBps === feeBps);
  const [, authorityBump] = PublicKey.findProgramAddressSync([r.pool.toBuffer()], dexProgram);
  const verdict = poolMatchesDerivation(decoded, {
    mintA: mintA.toBytes(), mintB: mintB.toBytes(), vaultA: r.vaultA.toBytes(), vaultB: r.vaultB.toBytes(),
    lpMint: r.lpMint.toBytes(), authorityBump, feeBps, tierFees: tier?.fees,
  });
  if (!verdict.ok) return { found: false, reason: `An account exists at this pool's address, but it is not the ${a.symbol}/${b.symbol} ${tierLabel} pool: ${verdict.reason}.` };
  // exactOrder seeds the PDA with the order given, so the entry keeps (a, b) as derived (the pool's own order).
  return {
    found: true,
    entry: {
      kind: "simple", pool: r.pool.toBase58(), program: dexProgram.toBase58(),
      mintA: a.mint, mintB: b.mint, symbolA: a.symbol, symbolB: b.symbol,
      decimalsA: a.decimals, decimalsB: b.decimals,
      vaultA: r.vaultA.toBase58(), vaultB: r.vaultB.toBase58(),
      feeBps, tier: tierLabel, createdSig: "", createdAt: Date.now(),
    },
  };
}

/** The concentrated pool of (a, b): canonical mint order (InitPool enforces mint0 < mint1), fee = pips, so one address. */
async function findClmm(chain: ChainConfig, a: FindToken, b: FindToken, feeBps: number): Promise<FindResult> {
  const conn = new Connection(chain.solanaRpc, "confirmed");
  const mintA = new PublicKey(a.mint), mintB = new PublicKey(b.mint);
  const tierLabel = tierLabelOf(feeBps);
  if (!chain.clmm) return { found: false }; // chain has no CLMM product
  const clmmProgram = new PublicKey(chain.clmm.program);
  const feePips = feeBps * 100;
  const { mint0, mint1, flipped } = clmmOrderMints(mintA, mintB);
  const [pool] = clmmPoolPdaFor(clmmProgram, mint0, mint1, feePips);
  const info = await conn.getAccountInfo(pool);
  if (!info || !info.owner.equals(clmmProgram)) return { found: false };
  const clmm = decodePool(info.data);
  if (!clmm.isInitialized) return { found: false };
  // Same rule for CLMM: the stored mints, vaults and fee must be the ones the
  // canonical address names.
  const wantVault0 = clmmVaultAtaFor(pool, mint0), wantVault1 = clmmVaultAtaFor(pool, mint1);
  // Pool layout prefix (clmm/src/state.rs, mirrored by decodePool): [is_initialized 1][bump 1][mint0 32][mint1 32][vault0 32][vault1 32][fee_pips u32]…
  const raw = Buffer.from(info.data);
  const stored = {
    mint0: new PublicKey(raw.subarray(2, 34)), mint1: new PublicKey(raw.subarray(34, 66)),
    vault0: new PublicKey(raw.subarray(66, 98)), vault1: new PublicKey(raw.subarray(98, 130)),
  };
  const mismatch =
    !stored.mint0.equals(mint0) || !stored.mint1.equals(mint1) ||
    !stored.vault0.equals(wantVault0) || !stored.vault1.equals(wantVault1) ||
    clmm.feePips !== feePips;
  if (mismatch) return { found: false, reason: "An account exists at this pool's address, but its stored mints, vaults or fee do not match the requested pair." };
  const t0 = flipped ? b : a, t1 = flipped ? a : b;
  return {
    found: true,
    entry: {
      kind: "clmm", pool: pool.toBase58(), program: clmmProgram.toBase58(),
      mintA: mint0.toBase58(), mintB: mint1.toBase58(), symbolA: t0.symbol, symbolB: t1.symbol,
      decimalsA: t0.decimals, decimalsB: t1.decimals,
      vaultA: wantVault0.toBase58(), vaultB: wantVault1.toBase58(),
      feeBps, tier: tierLabel, createdSig: "", createdAt: Date.now(),
    },
  };
}
