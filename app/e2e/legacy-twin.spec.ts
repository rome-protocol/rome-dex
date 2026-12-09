/**
 * legacy-twin.spec.ts: a configured pool made before the sorted-mints rule (USDC first, mint A above mint B) and the SORTED twin someone creates for the same pair and fee tier
 * once anyone may create pools. Hadrian's three USDC / SOL pools are legacy order.
 *   - the swap card's book: the configured market keeps its three configured pools and stays the default; the twin is a market of its own (keyed by its mints), reached only by that
 *     key; choosing the two tokens lands on the configured market from either side; a trade pinned to the twin is refused at the configured (pair, tier)
 *   - findPool: both orders are read and the pool the app lists wins, whichever token is first; a twin alone is found as itself, a legacy pool alone as the listed pool
 * The server, the table and the tiles are pinned in lib/server/legacyTwin.test.mjs. Nothing here touches a chain: the account reads of findPool are answered in this file.
 */
import { test, expect } from "./fixtures";
import { Connection, PublicKey } from "@solana/web3.js";
import { findPool, sortedTokens } from "../lib/findPool";
import { resolveCreatePool, CREATE_FEE_TIERS } from "../lib/createPool";
import { pairsOf, defaultPairId, findPoolForTier, poolForTier, POOL_NOT_FOUND_TEXT } from "../lib/walletActions";
import { marketAfterPick } from "../lib/swapPick.mjs";
import { setBook, resetBook } from "../lib/poolBookStore";
import type { ChainConfig } from "../lib/chains/types";

const CLASSIC = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
interface CfgTier { pairId: string; tier: string; bps: number; poolId: number; swapState: string; mintA: string; mintB: string; program: string; authority: string; vaultA: string; vaultB: string; poolMint: string }
let chain: ChainConfig, chainId = "", dexProgram = "", usdc = "", sol = "";
let cfgTiers: CfgTier[] = [];

test.beforeAll(async ({ request }) => {
  const chains = (await (await request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; dex: { dexProgram: string; tiers: CfgTier[] } }[];
  const c = chains.find((x) => x.chainId === "200010")!;
  chain = { ...c, solanaRpc: "http://127.0.0.1:9/unused" } as unknown as ChainConfig; // the account reads of findPool are answered in this file (withAccounts); /api/chains gives a relative /rpc
  chainId = c.chainId; dexProgram = c.dex.dexProgram;
  cfgTiers = c.dex.tiers.filter((t) => t.pairId === "USDC-SOL");
  usdc = cfgTiers[0].mintA; sol = cfgTiers[0].mintB;
});

const lower = () => (Buffer.compare(new PublicKey(sol).toBuffer(), new PublicKey(usdc).toBuffer()) < 0 ? [sol, usdc] : [usdc, sol]);
const facts = (mint: string, symbol: string, decimals: number) => ({ mint, symbol, name: null, decimals, tokenProgram: CLASSIC, verified: true, lookalikeOf: null, configured: true });

/** The /api/pools row of the sorted twin of one configured tier (a listed open pool: mint A is the lower mint). */
function twinRow(t: CfgTier) {
  const [lo, hi] = lower();
  const r = resolveCreatePool(new PublicKey(dexProgram), new PublicKey(lo), new PublicKey(hi), t.bps, { exactOrder: true });
  const symOf = (m: string) => (m === usdc ? "USDC" : "SOL");
  const decOf = (m: string) => (m === usdc ? 6 : 9);
  return {
    pairId: `${lo}-${hi}`, pairName: `${symOf(lo)} / ${symOf(hi)}`, poolId: -123456, tier: t.tier, bps: t.bps, program: dexProgram, swapState: r.pool.toBase58(),
    reserveA: "1000", reserveB: "1000", lpSupply: "1", feesAccruedA: "0", feesAccruedB: "0", decimalsA: decOf(lo), decimalsB: decOf(hi), symbolA: symOf(lo), symbolB: symOf(hi),
    source: "open", listed: true, routable: true, mintA: lo, mintB: hi, vaultA: r.vaultA.toBase58(), vaultB: r.vaultB.toBase58(), poolMint: r.lpMint.toBase58(), authority: r.authority.toBase58(),
    feeTradeNum: 25, feeTradeDen: 10000, feeOwnerNum: 5, feeOwnerDen: 10000, creator: "Creator1111111111111111111111111111111111111",
    tokenA: facts(lo, symOf(lo), decOf(lo)), tokenB: facts(hi, symOf(hi), decOf(hi)), listing: { status: "listed", reason: null, tvlUsd: 5000 },
  };
}

test.describe("a sorted twin of a legacy configured pool: the swap card's book", () => {
  test.afterEach(() => { resetBook(); });

  test("the configured market keeps its pools and stays the default; the twin is its own market, reached only by its own key and address", () => {
    const twins = cfgTiers.map(twinRow);
    setBook(chainId, twins, null, dexProgram);
    const before = defaultPairId(chain);
    const markets = pairsOf(chain);
    expect(before).toBe("USDC-SOL");
    expect(markets[0].pairId).toBe("USDC-SOL");
    const configured = markets.find((m) => m.pairId === "USDC-SOL")!;
    expect(configured.source).toBe("config");
    expect(configured.tiers.map((t) => t.swapState.toBase58())).toEqual(cfgTiers.map((t) => t.swapState)); // the configured pools, none replaced, none added
    const twinMarket = markets.find((m) => m.pairId === twins[0].pairId)!;
    expect(twinMarket.source).toBe("open");
    expect(twinMarket.tiers.map((t) => t.swapState.toBase58()).sort()).toEqual(twins.map((t) => t.swapState).sort());
    for (const t of cfgTiers) {
      const twin = twins.find((w) => w.tier === t.tier)!;
      expect(twin.swapState).not.toBe(t.swapState);
      // the configured (pair, tier) is the configured pool, also with the reviewed pool pinned
      expect(findPoolForTier(chain, t.tier, "USDC-SOL")?.swapState.toBase58()).toBe(t.swapState);
      expect(poolForTier(chain, t.tier, "USDC-SOL", undefined, t.swapState).swapState.toBase58()).toBe(t.swapState);
      // a trade pinned to the twin is refused at the configured slot; the twin is reached by its own market
      expect(findPoolForTier(chain, t.tier, "USDC-SOL", undefined, twin.swapState)).toBeUndefined();
      expect(() => poolForTier(chain, t.tier, "USDC-SOL", undefined, twin.swapState)).toThrow(POOL_NOT_FOUND_TEXT);
      expect(findPoolForTier(chain, t.tier, twin.pairId, undefined, twin.swapState)?.swapState.toBase58()).toBe(twin.swapState);
    }
    // the card's token pills: the two tokens, from either side, name the configured market
    const plain = markets.map((m) => ({ pairId: m.pairId, mintA: m.mintA.toBase58(), mintB: m.mintB.toBase58() }));
    expect(marketAfterPick(plain, { side: "in", pickedMint: usdc, otherMint: sol })!.pairId).toBe("USDC-SOL");
    expect(marketAfterPick(plain, { side: "in", pickedMint: sol, otherMint: usdc })!.pairId).toBe("USDC-SOL");
    expect(marketAfterPick(plain, { side: "out", pickedMint: usdc, otherMint: sol })!.pairId).toBe("USDC-SOL");
  });

  test("an unlisted twin (Show all) is a market of its own too, and changes nothing of the configured one", () => {
    const twins = cfgTiers.map((t) => ({ ...twinRow(t), listed: false, reserveA: null, reserveB: null, lpSupply: null, listing: { status: "unlisted", reason: "priced value below the floor", tvlUsd: 10 } }));
    setBook(chainId, twins, { total: twins.length, returned: twins.length }, dexProgram);
    const markets = pairsOf(chain);
    expect(markets[0].pairId).toBe("USDC-SOL");
    expect(markets[0].tiers.map((t) => t.swapState.toBase58())).toEqual(cfgTiers.map((t) => t.swapState));
    for (const t of cfgTiers) expect(findPoolForTier(chain, t.tier, "USDC-SOL")?.swapState.toBase58()).toBe(t.swapState);
  });
});

// ---- findPool: the account reads are answered here --------------------------------------------------------------------------------------------------------------------
function poolBytes(program: PublicKey, a: PublicKey, b: PublicKey, feeBps: number) {
  const r = resolveCreatePool(program, a, b, feeBps, { exactOrder: true });
  const tier = CREATE_FEE_TIERS.find((t) => t.feeBps === feeBps)!;
  const d = Buffer.alloc(308);
  d[0] = 2; d[1] = 1; d[2] = PublicKey.findProgramAddressSync([r.pool.toBuffer()], program)[1];
  r.vaultA.toBuffer().copy(d, 35); r.vaultB.toBuffer().copy(d, 67); r.lpMint.toBuffer().copy(d, 99);
  a.toBuffer().copy(d, 131); b.toBuffer().copy(d, 163);
  d.writeBigUInt64LE(tier.fees.tradeNum, 195); d.writeBigUInt64LE(tier.fees.tradeDen, 203); d.writeBigUInt64LE(tier.fees.ownerNum, 211); d.writeBigUInt64LE(tier.fees.ownerDen, 219);
  return { addr: r.pool.toBase58(), data: d };
}

async function withAccounts<T>(accounts: Record<string, Buffer>, run: () => Promise<T>): Promise<T> {
  const proto = Connection.prototype as unknown as { getAccountInfo: (k: PublicKey) => Promise<unknown> };
  const original = proto.getAccountInfo;
  proto.getAccountInfo = async (k: PublicKey) => {
    const data = accounts[k.toBase58()];
    return data ? { data, owner: new PublicKey(dexProgram), executable: false, lamports: 3_000_000, rentEpoch: 0 } : null;
  };
  try { return await run(); } finally { proto.getAccountInfo = original; }
}

test.describe("findPool with a legacy configured pool and its sorted twin", () => {
  const tok = (mint: string, symbol: string, decimals: number) => ({ mint, symbol, decimals });
  const U = () => tok(usdc, "USDC", 6), S = () => tok(sol, "SOL", 9);
  const program = () => new PublicKey(dexProgram);

  for (const t of ["0.05%", "0.30%", "1.00%"]) {
    test(`${t}: both exist: the pool the app lists wins, whichever token is picked first`, async () => {
      const cfg = cfgTiers.find((x) => x.tier === t)!;
      const legacyPool = poolBytes(program(), new PublicKey(usdc), new PublicKey(sol), cfg.bps);
      const [lo, hi] = sortedTokens(U(), S());
      const twinPool = poolBytes(program(), new PublicKey(lo.mint), new PublicKey(hi.mint), cfg.bps);
      expect(legacyPool.addr).toBe(cfg.swapState); // the configured pool is the USDC-first derivation
      expect(twinPool.addr).not.toBe(cfg.swapState);
      const accounts = { [legacyPool.addr]: legacyPool.data, [twinPool.addr]: twinPool.data };
      for (const [a, b] of [[U(), S()], [S(), U()]]) {
        const r = await withAccounts(accounts, () => findPool(chain, "simple", a, b, cfg.bps));
        expect(r.found).toBe(true);
        if (!r.found) continue;
        expect(r.entry.pool).toBe(cfg.swapState);
        expect(r.listed).toBe(`/pools/${cfg.poolId}`);
        expect([r.entry.mintA, r.entry.mintB]).toEqual([usdc, sol]); // the pool's own (legacy) order
      }
    });
  }

  test("a twin alone is found as itself (not listed); a legacy pool alone as the listed pool", async () => {
    const cfg = cfgTiers.find((x) => x.tier === "0.30%")!;
    const [lo, hi] = sortedTokens(U(), S());
    const twinPool = poolBytes(program(), new PublicKey(lo.mint), new PublicKey(hi.mint), cfg.bps);
    const legacyPool = poolBytes(program(), new PublicKey(usdc), new PublicKey(sol), cfg.bps);
    const t = await withAccounts({ [twinPool.addr]: twinPool.data }, () => findPool(chain, "simple", U(), S(), cfg.bps));
    expect(t.found && t.entry.pool).toBe(twinPool.addr);
    expect(t.found && t.listed).toBeUndefined();
    const l = await withAccounts({ [legacyPool.addr]: legacyPool.data }, () => findPool(chain, "simple", S(), U(), cfg.bps));
    expect(l.found && l.entry.pool).toBe(cfg.swapState);
    expect(l.found && l.listed).toBe(`/pools/${cfg.poolId}`);
  });
});
