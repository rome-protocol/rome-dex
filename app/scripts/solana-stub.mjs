// A local stand-in for Solana JSON-RPC, so `next dev`, Playwright and agent test servers read Solana without Helius or the in-house node.
// Every pool in chains.yaml gets a valid pool, two vaults and an LP mint plus both token mints; any other account is null.
// Every send (and simulateTransaction) is refused. Binds 127.0.0.1 only. Run: node scripts/solana-stub.mjs (STUB_PORT, default 8998).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { load, dump } from "js-yaml";
import { PublicKey } from "@solana/web3.js";
import { getSqrtPriceAtTick, getAmount0Delta, getAmount1Delta, tickArrayBit, tickArrayStartIndex } from "../../sdk/clmm-quote.mjs";
import { b58decode } from "../lib/base58.mjs";
import { normalizeChains } from "../lib/chains/core.mjs";
import { clmmPoolAddress, clmmVaults } from "../lib/clmmOpen.mjs";
import { PYTH_FEED_IDS, PYTH_RECEIVER_PROGRAM, pythFeedAccount } from "../lib/pyth.mjs";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STUB_DATA = path.join(APP, "scripts", "stub-data");
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const DEFAULT_PORT = 8998;
const SLOT = 1_000_000;
const SEND_METHODS = new Set(["sendTransaction", "sendRawTransaction", "requestAirdrop", "simulateTransaction"]);
const EMPTY_LIST = new Set(["getProgramAccounts", "getSignaturesForAddress", "getRecentPrioritizationFees"]);

const key = (s) => b58decode(s) ?? new Uint8Array(32);
const u64 = (buf, off, v) => buf.writeBigUInt64LE(BigInt(v), off);
const u128 = (buf, off, v) => { u64(buf, off, v & 0xffff_ffff_ffff_ffffn); u64(buf, off + 8, v >> 64n); };

/** A SwapV2 pool account (lib/swapState.mjs layout), 0.30%-style fees taken from the tier. */
function swapStateBytes(t) {
  const b = Buffer.alloc(308);
  b[0] = 2; b[1] = 1; b[2] = 255;
  Buffer.from(key(TOKEN_PROGRAM)).copy(b, 3);
  [t.vaultA, t.vaultB, t.poolMint, t.mintA, t.mintB].forEach((a, i) => Buffer.from(key(a)).copy(b, 35 + 32 * i));
  [t.feeTradeNum ?? 30, t.feeTradeDen ?? 10000, t.feeOwnerNum ?? 0, t.feeOwnerDen ?? 10000].forEach((v, i) => u64(b, 195 + 8 * i, v));
  return b;
}
const tokenAccountBytes = (mint, owner, amount) => {
  const b = Buffer.alloc(165);
  Buffer.from(key(mint)).copy(b, 0); Buffer.from(key(owner)).copy(b, 32); u64(b, 64, amount); b[108] = 1;
  return b;
};
const mintBytes = (supply, decimals) => {
  const b = Buffer.alloc(82);
  u64(b, 36, supply); b[44] = decimals; b[45] = 1;
  return b;
};

const POOL_LIQUIDITY = 10n ** 12n; // a pool with no seed record
const Q64 = 1n << 64n;
// The pool has earned, per token, a hundredth of one whole token (decimals) for the liquidity it holds: fee growth is per unit of liquidity (Q64.64),
// so the seed position (and any other holder of the pool's liquidity) is owed about that much of each token, as `earnedFees` reads it.
const feeGrowthFor = (liquidity, decimals) => (10n ** BigInt(Math.max(decimals - 2, 0)) * Q64) / liquidity;
// The seed position, sized like the real seed (the real setup puts in about 25 of each token over its band): the most liquidity
// that 25 whole tokens of each side buy at the pool's price, and what that liquidity holds (the vaults hold that plus the fees owed).
function seedPosition(p, seed, tick) {
  const sqrt = getSqrtPriceAtTick(tick), lo = getSqrtPriceAtTick(seed.lower), hi = getSqrtPriceAtTick(seed.upper);
  const a0 = 25n * 10n ** BigInt(p.decimals0), a1 = 25n * 10n ** BigInt(p.decimals1);
  const l0 = (a0 * sqrt * hi) / ((hi - sqrt) * Q64), l1 = (a1 * Q64) / (sqrt - lo);
  const liquidity = l0 < l1 ? l0 : l1;
  return { liquidity, amount0: getAmount0Delta(sqrt, hi, liquidity, true), amount1: getAmount1Delta(lo, sqrt, liquidity, true) };
}

/**
 * Where a CLMM pool sits and who holds a position in it, from the setup records kept in scripts/stub-data (written by the
 * setup scripts that seeded the real pools): the setup puts the price at the centre of the seed band, so the stub does too, and the
 * seed position belongs to the deployer (scripts/stub-data/deployer.json). A pool with no record sits in the
 * middle of its middle tick array and has no position.
 */
function seedOf(p) {
  try {
    const files = fs.readdirSync(STUB_DATA).filter((n) => /^clmm.*\.json$/.test(n)).sort();
    for (const f of files) {
      const r = JSON.parse(fs.readFileSync(path.join(STUB_DATA, f), "utf8"));
      if (r.pool !== p.pool || !Number.isInteger(r.positionLower) || !Number.isInteger(r.positionUpper)) continue;
      const owner = JSON.parse(fs.readFileSync(path.join(STUB_DATA, "deployer.json"), "utf8")).upgradeAuthority;
      return { lower: r.positionLower, upper: r.positionUpper, owner };
    }
  } catch { /* no records here: the pool gets the default place and no position */ }
  return null;
}

/** A CLMM pool account (lib/clmm-quote.ts decodePool): the price set at `tick` (its exact sqrt price), its liquidity and a little fee earned on it.
 *  `edgeTicks` are the initialized ticks (a position's two bounds): the tick-array bitmap has a bit for the array holding each. */
function clmmPoolBytes(p, tick, liquidity, edgeTicks = []) {
  const b = Buffer.alloc(378);
  b[0] = 1; b[1] = 255;
  [p.mint0, p.mint1, p.vault0, p.vault1].forEach((a, i) => Buffer.from(key(a)).copy(b, 2 + 32 * i));
  b.writeUInt32LE(p.feePips, 130); b.writeUInt16LE(p.tickSpacing, 134); b.writeInt32LE(tick, 136);
  u128(b, 140, getSqrtPriceAtTick(tick)); // sqrt price, Q64.64
  u128(b, 156, liquidity);
  u128(b, 172, feeGrowthFor(liquidity, p.decimals0)); u128(b, 188, feeGrowthFor(liquidity, p.decimals1));
  u128(b, 204, liquidity); // position_liquidity: the sum of the positions
  for (const t of edgeTicks) {
    const bit = tickArrayBit(p.tickSpacing, tickArrayStartIndex(t, p.tickSpacing));
    b[220 + (bit >> 3)] |= 1 << (bit & 7);
  }
  return b;
}
/**
 * The open concentrated pools the e2e specs name (e2e/open-clmm.spec.ts): pools anyone created, at addresses that are not in the chains file. The app never checks that a pool address is
 * the pool PDA (the indexer does), so the stub serves each as a clone of the chain's first CLMM pool (same mints, price and spacing, its own five tick arrays around the price).
 */
export const OPEN_CLMM_COUNT = 4;
export const openClmmAddress = (k) => new PublicKey(Buffer.alloc(32, 190 + k)).toBase58();
const i32seed = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
function openClmmFixtures(c, put) {
  const base = c.clmm?.pools?.[0];
  if (!base) return;
  const starts = Object.keys(base.tickArrays ?? {}).map(Number).sort((x, y) => x - y);
  const tick = starts.length ? starts[Math.floor(starts.length / 2)] + 44 * base.tickSpacing : 0;
  const span = 88 * base.tickSpacing;
  const centre = Math.floor(tick / span) * span;
  for (let k = 1; k <= OPEN_CLMM_COUNT; k++) {
    const pool = openClmmAddress(k);
    put(pool, c.clmm.program, clmmPoolBytes({ ...base, pool }, tick, POOL_LIQUIDITY));
    for (const s of [centre - 2 * span, centre - span, centre, centre + span, centre + 2 * span]) {
      const [pda] = PublicKey.findProgramAddressSync([Buffer.from("tick_array"), new PublicKey(pool).toBuffer(), i32seed(s)], new PublicKey(c.clmm.program));
      put(pda.toBase58(), c.clmm.program, tickArrayBytes(s, base.tickSpacing, []));
    }
  }
  // One pool at its REAL address (the PDA of its mints and fee, vaults = its ATAs) on the chain's first pair at the 0.05% tier (spacing 8), which the chains file does not name: the site's
  // own chain read accepts it (lib/clmmOpen.mjs onChainClmmPool), as it does a pool the operator hid or one the indexer has not recorded yet.
  const real = clmmPoolAddress(c.clmm.program, base.mint0, base.mint1, 500);
  const spacing = 8, rspan = 88 * spacing, rcentre = Math.floor(tick / rspan) * rspan;
  const v = clmmVaults(real, base.mint0, base.mint1);
  put(real, c.clmm.program, clmmPoolBytes({ ...base, pool: real, feePips: 500, tickSpacing: spacing, vault0: v.vault0, vault1: v.vault1 }, tick - (tick % spacing), POOL_LIQUIDITY));
  put(v.vault0, TOKEN_PROGRAM, tokenAccountBytes(base.mint0, real, 10n ** BigInt(base.decimals0 + 3)), base.decimals0);
  put(v.vault1, TOKEN_PROGRAM, tokenAccountBytes(base.mint1, real, 10n ** BigInt(base.decimals1 + 3)), base.decimals1);
  for (const st of [rcentre - 2 * rspan, rcentre - rspan, rcentre, rcentre + rspan, rcentre + 2 * rspan]) {
    const [pda] = PublicKey.findProgramAddressSync([Buffer.from("tick_array"), new PublicKey(real).toBuffer(), i32seed(st)], new PublicKey(c.clmm.program));
    put(pda.toBase58(), c.clmm.program, tickArrayBytes(st, spacing, []));
  }
}

/** A Position account (lib/clmm-quote.ts decodePosition, 138 bytes) holding `liquidity` over [lower, upper], nothing collected yet. */
export function positionBytes(pool, owner, lower, upper, liquidity) {
  const b = Buffer.alloc(138);
  b[0] = 1; b[1] = 255;
  Buffer.from(key(pool)).copy(b, 2); Buffer.from(key(owner)).copy(b, 34);
  b.writeInt32LE(lower, 66); b.writeInt32LE(upper, 70);
  u128(b, 74, liquidity);
  return b;
}
const i32le = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
/** A tick array (header 38 bytes with the start index at 34, then 88 ticks of 64 bytes): empty except the `edges` ({ tick, net }) that fall inside it,
 *  each an initialized tick (liquidityGross at 0, liquidityNet at 16, fee growth outside at 32 and 48 left at 0). */
function tickArrayBytes(start, spacing, edges = []) {
  const b = Buffer.alloc(38 + 88 * 64);
  b[0] = 1; b.writeInt32LE(start, 34);
  for (const { tick, net } of edges) {
    const i = (tick - start) / spacing;
    if (!Number.isInteger(i) || i < 0 || i >= 88) continue;
    const o = 38 + i * 64;
    u128(b, o, net < 0n ? -net : net);
    u128(b, o + 16, BigInt.asUintN(128, net));
  }
  return b;
}

/** The stub's USD prices, from its own pools (its vaults hold a hundred times more USDC than SOL or ETH): USDC one dollar, SOL and ETH a hundred. */
const PYTH_PRICES = { "USDC/USD": 1, "SOL/USD": 100, "ETH/USD": 100 };
/** A PriceUpdateV2 account (lib/pyth.mjs layout, verification Full, exponent -8) published now, so the price is never stale. */
function priceUpdateBytes(feedIdHex, usd) {
  const b = Buffer.alloc(8 + 32 + 1 + 92);
  Buffer.from("22f123639d7ef4cd", "hex").copy(b, 0);
  b[40] = 1;
  const o = 41, now = BigInt(Math.floor(Date.now() / 1000));
  Buffer.from(feedIdHex, "hex").copy(b, o);
  b.writeBigInt64LE(BigInt(usd) * 100_000_000n, o + 32); b.writeBigUInt64LE(0n, o + 40); b.writeInt32LE(-8, o + 48);
  b.writeBigInt64LE(now, o + 52); b.writeBigInt64LE(now, o + 60); b.writeBigUInt64LE(BigInt(SLOT), o + 84);
  return b;
}

/** Map of address to { owner, data } for every pool of every chain in the config. First entry wins on a shared address. */
export function buildAccounts(chains) {
  const out = new Map();
  // Each chain's own push-oracle shard (chains.yaml oracle.pythShard) holds the prices the price route reads.
  for (const shard of new Set(chains.map((c) => c.oracle.pythShard))) {
    for (const [pair, usd] of Object.entries(PYTH_PRICES)) {
      out.set(pythFeedAccount(PYTH_FEED_IDS[pair], shard).toBase58(), { owner: PYTH_RECEIVER_PROGRAM.toBase58(), lamports: 2_039_280, live: () => priceUpdateBytes(PYTH_FEED_IDS[pair], usd) });
    }
  }
  const put = (addr, owner, data, decimals) => { if (addr && !out.has(addr)) out.set(addr, { owner, data, decimals, lamports: 2_039_280 }); };
  for (const c of chains) {
    for (const t of c.dex.tiers) {
      const decA = t.decimalsA ?? 6, decB = t.decimalsB ?? 9;
      put(t.swapState, t.program ?? c.dex.dexProgram, swapStateBytes(t));
      put(t.vaultA, TOKEN_PROGRAM, tokenAccountBytes(t.mintA, t.authority ?? t.swapState, 1_000_000n * 10n ** BigInt(decA)), decA);
      put(t.vaultB, TOKEN_PROGRAM, tokenAccountBytes(t.mintB, t.authority ?? t.swapState, 10_000n * 10n ** BigInt(decB)), decB);
      put(t.poolMint, TOKEN_PROGRAM, mintBytes(1_000_000_000n, 9));
      put(t.mintA, TOKEN_PROGRAM, mintBytes(10n ** 15n, decA));
      put(t.mintB, TOKEN_PROGRAM, mintBytes(10n ** 15n, decB));
    }
    for (const p of c.clmm?.pools ?? []) {
      const starts = Object.keys(p.tickArrays ?? {}).map(Number).sort((x, y) => x - y);
      const mid = starts[Math.floor(starts.length / 2)] ?? 0;
      const seed = seedOf(p);
      const tick = seed ? Math.round((seed.lower + seed.upper) / 2 / p.tickSpacing) * p.tickSpacing : mid + 44 * p.tickSpacing;
      const held = seed?.owner ? seedPosition(p, seed, tick) : null;
      const liquidity = held?.liquidity ?? POOL_LIQUIDITY;
      // The seed position's two edge ticks are initialized, as on the chain: the screens read what a position has earned from them.
      const edges = seed?.owner ? [{ tick: seed.lower, net: liquidity }, { tick: seed.upper, net: -liquidity }] : [];
      put(p.pool, c.clmm.program, clmmPoolBytes(p, tick, liquidity, edges.map((e) => e.tick)));
      if (held) {
        const [pda] = PublicKey.findProgramAddressSync([Buffer.from("position"), new PublicKey(p.pool).toBuffer(), new PublicKey(seed.owner).toBuffer(), i32le(seed.lower), i32le(seed.upper)], new PublicKey(c.clmm.program));
        put(pda.toBase58(), c.clmm.program, positionBytes(p.pool, seed.owner, seed.lower, seed.upper, liquidity));
      }
      // The vaults hold the seed position's principal plus the fees it is owed (a hundredth of a token of each, as feeGrowthFor sets).
      const owed = (decimals) => 10n ** BigInt(Math.max(decimals - 2, 0));
      put(p.vault0, TOKEN_PROGRAM, tokenAccountBytes(p.mint0, p.pool, held ? held.amount0 + owed(p.decimals0) : 10n ** BigInt(p.decimals0 + 3)), p.decimals0);
      put(p.vault1, TOKEN_PROGRAM, tokenAccountBytes(p.mint1, p.pool, held ? held.amount1 + owed(p.decimals1) : 10n ** BigInt(p.decimals1 + 3)), p.decimals1);
      put(p.mint0, TOKEN_PROGRAM, mintBytes(10n ** 15n, p.decimals0));
      put(p.mint1, TOKEN_PROGRAM, mintBytes(10n ** 15n, p.decimals1));
      for (const [st, addr] of Object.entries(p.tickArrays ?? {})) put(addr, c.clmm.program, tickArrayBytes(Number(st), p.tickSpacing, edges));
    }
    openClmmFixtures(c, put);
  }
  return out;
}

export function loadChains(file = process.env.CHAINS_CONFIG_FILE || path.join(APP, "chains.yaml")) {
  return normalizeChains(load(fs.readFileSync(file, "utf8")));
}

/** chains.yaml text with every chain's solanaRpc replaced by the stub (a refused send must not fall back to the real node) and no oracle
 *  feeds (the price route would otherwise read the live gateway over the network and the dollar figures would move with the market). */
export function stubChainsYaml(stubUrl, file = path.join(APP, "chains.yaml")) {
  const doc = load(fs.readFileSync(process.env.CHAINS_CONFIG_FILE || file, "utf8"));
  for (const c of doc.chains) { c.solanaRpc = stubUrl; if (c.oracle) c.oracle.feeds = {}; }
  return dump(doc, { lineWidth: -1 });
}

const ctx = () => ({ slot: SLOT });
const acct = (a) => {
  if (!a) return null;
  const data = a.live ? a.live() : a.data;
  return { data: [data.toString("base64"), "base64"], executable: false, lamports: a.lamports, owner: a.owner, rentEpoch: 0, space: data.length };
};

/** Answers one JSON-RPC call. Returns { result } or { error }. */
export function answer(accounts, { method, params = [] }) {
  if (SEND_METHODS.has(method)) return { error: { code: -32002, message: "stub: sends are disabled" } };
  if (EMPTY_LIST.has(method)) return { result: [] };
  switch (method) {
    case "getAccountInfo": return { result: { context: ctx(), value: acct(accounts.get(params[0])) } };
    case "getMultipleAccounts": return { result: { context: ctx(), value: (params[0] ?? []).map((k) => acct(accounts.get(k))) } };
    case "getBalance": return { result: { context: ctx(), value: 0 } };
    case "getTokenAccountBalance": {
      const a = accounts.get(params[0]);
      if (!a?.data || a.data.length !== 165) return { error: { code: -32602, message: "Invalid param: could not find account" } };
      const amount = a.data.readBigUInt64LE(64);
      const decimals = a.decimals ?? 0;
      return { result: { context: ctx(), value: { amount: String(amount), decimals, uiAmount: Number(amount) / 10 ** decimals, uiAmountString: String(Number(amount) / 10 ** decimals) } } };
    }
    case "getTokenAccountsByOwner": return { result: { context: ctx(), value: [] } };
    case "getMinimumBalanceForRentExemption": return { result: (128 + Number(params[0] ?? 0)) * 6960 };
    case "getLatestBlockhash": return { result: { context: ctx(), value: { blockhash: "EkSnNWid2cvwEVnVx9aBqawnmiCNiDgp3gUdkDPTKN1N", lastValidBlockHeight: SLOT + 150 } } };
    case "getBlockHeight": case "getSlot": return { result: SLOT };
    case "getSignatureStatuses": return { result: { context: ctx(), value: (params[0] ?? []).map(() => null) } };
    case "getHealth": return { result: "ok" };
    case "getVersion": return { result: { "solana-core": "stub", "feature-set": 0 } };
    default: return { error: { code: -32601, message: `stub: method not found: ${method}` } };
  }
}

/** Starts the stub on 127.0.0.1. port 0 picks a free one. Resolves to the http server. */
export function startStub({ port = DEFAULT_PORT, chains = loadChains() } = {}) {
  const accounts = buildAccounts(chains);
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { body = null; }
      const one = (c) => ({ jsonrpc: "2.0", id: c?.id ?? null, ...(c && typeof c.method === "string" ? answer(accounts, c) : { error: { code: -32600, message: "invalid request" } }) });
      const out = Array.isArray(body) ? body.map(one) : one(body);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(out));
    });
  });
  return new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, "127.0.0.1", () => resolve(server)); });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const port = Number(process.env.STUB_PORT) || DEFAULT_PORT;
  const server = await startStub({ port });
  console.log(`solana stub on http://127.0.0.1:${server.address().port} (reads from fixtures, sends refused)`);
  for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => server.close(() => process.exit(0)));
}
