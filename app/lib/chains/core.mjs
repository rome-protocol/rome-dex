// Pure, runtime-agnostic chain-config logic. Imported by the /api/chains route
// (server) and the client store. Types live in types.ts (compile-time only).
import { b58decode } from "../base58.mjs";
import { configuredMintSymbols } from "../priceByMint.mjs";
import { SYMBOL_TO_PAIR, feedFor } from "../oracleGateway.mjs";

function req(obj, key, ctx) {
  const v = obj?.[key];
  if (v === undefined || v === null || v === "") throw new Error(`chains.yaml: ${ctx} missing '${key}'`);
  return v;
}

const STATUSES = ["live", "preparing"];
// Mainnet-only behaviours (explorer links, analytics grouping) key on this exact value.
const CLUSTERS = ["mainnet", "devnet", "testnet", "localnet"];
const DEFAULT_NATIVE_CURRENCY = { name: "USDC", symbol: "USDC", decimals: 18 };

const validKey = (k) => typeof k === "string" && b58decode(k)?.length === 32;

// Each problem is logged once per process (the server re-reads the file every minute).
const logged = new Set();

/**
 * A CLMM pool or farm whose address (or any account read with it) is not a 32-byte base58 key would make every read of the
 * chain's pool accounts fail, so the entry is dropped: one log line, and `onDrop({ chainId, message })` for a count.
 * The simple tiers stay strict: a broken tier is a real config error.
 */
function dropBadKeys(chainId, entry, onDrop) {
  // The message names the field, never the value: a value pasted by mistake could be a URL with a key in it.
  const drop = (what, field, value) => {
    const message = `chains.yaml: chain ${chainId} ${what}: ${field} ${value === undefined || value === null || value === "" ? "is missing" : "is not a valid public key"}, so it is dropped`;
    if (!logged.has(message)) { logged.add(message); console.warn(message); }
    onDrop?.({ chainId, message });
  };
  if (entry.clmm) {
    entry.clmm.pools = entry.clmm.pools.filter((p, i) => {
      const fields = [["pool", p?.pool], ["vault0", p?.vault0], ["vault1", p?.vault1],
        ...Object.entries(p?.tickArrays ?? {}).map(([start, k]) => [`tickArrays.${/^-?\d+$/.test(start) ? start : "(a key that is not a number)"}`, k])];
      const bad = fields.find(([, k]) => !validKey(k));
      if (bad) drop(`clmm pool ${i + 1}`, bad[0], bad[1]);
      return !bad;
    });
  }
  // A farm entry is only usable with its address (the farms screen reads it): an empty or missing one is dropped too.
  const farm = entry.dex.farm;
  if (farm != null && !validKey(farm.farm)) {
    drop("farm", "the farm address", farm.farm);
    entry.dex.farm = undefined;
  }
}

const POOL_PRICE_KEYS = ["mint", "pool", "minDepthUsd", "twapSeconds"];

/**
 * `pricing.poolPrices`: the one pool that prices a token with no oracle feed (lib/poolPrice.mjs). Each rule names a configured simple tier that holds
 * the mint and an oracle-priced token, the USD depth of that priced side below which the pool price is not used, and the TWAP window (0 = spot).
 */
function normalizePricing(pricing, entry, ctx) {
  const where = `${ctx}.pricing`;
  if (typeof pricing !== "object" || pricing === null || Array.isArray(pricing)) throw new Error(`chains.yaml: ${where} must be a mapping`);
  for (const k of Object.keys(pricing)) if (k !== "poolPrices") throw new Error(`chains.yaml: ${where} has an unknown key '${k}'`);
  if (!Array.isArray(pricing.poolPrices)) throw new Error(`chains.yaml: ${where}.poolPrices must be a list`);
  const symbols = configuredMintSymbols(entry);
  const seen = new Set();
  const poolPrices = pricing.poolPrices.map((r, i) => {
    const at = `${where}.poolPrices[${i}]`;
    for (const k of Object.keys(r ?? {})) if (!POOL_PRICE_KEYS.includes(k)) throw new Error(`chains.yaml: ${at} has an unknown key '${k}'`);
    const { mint, pool, minDepthUsd, twapSeconds } = r ?? {};
    for (const k of ["mint", "pool", "twapSeconds"]) req(r, k, at);
    const tier = entry.dex.tiers.find((t) => t.swapState === pool);
    if (!tier) throw new Error(`chains.yaml: ${at} pool must be the swapState of a tier in dex.tiers`);
    const partner = mint === tier.mintA ? tier.mintB : mint === tier.mintB ? tier.mintA : null;
    if (!partner) throw new Error(`chains.yaml: ${at} mint is not a token of that pool`);
    const partnerSymbol = symbols.get(partner);
    if (!partnerSymbol || (!SYMBOL_TO_PAIR[partnerSymbol.toUpperCase()] && !feedFor(partnerSymbol, entry.oracle.feeds))) {
      throw new Error(`chains.yaml: ${at} the other token of the pool (${partnerSymbol ?? partner}) has no oracle price`);
    }
    if (typeof minDepthUsd !== "number" || !Number.isFinite(minDepthUsd) || !(minDepthUsd > 0)) throw new Error(`chains.yaml: ${at} minDepthUsd must be a number above 0`);
    if (twapSeconds !== 0) throw new Error(`chains.yaml: ${at} twapSeconds must be 0: the pool price is spot only, a time-weighted price is not supported`);
    if (seen.has(mint)) throw new Error(`chains.yaml: ${at} more than one pool for mint ${mint}`);
    seen.add(mint);
    return { mint, pool, minDepthUsd, twapSeconds };
  });
  return { poolPrices };
}

/** @param {{ onDrop?: (d: { chainId: string, message: string }) => void }} [opts] */
export function normalizeChains(raw, { onDrop } = {}) {
  const list = Array.isArray(raw?.chains) ? raw.chains : [];
  if (list.length === 0) throw new Error("chains.yaml: no chains defined");
  return list.map((c, i) => {
    const ctx = `chains[${i}]`;
    const chainId = String(req(c, "chainId", ctx));
    const dex = req(c, "dex", ctx);
    // The router contract is gone: the EVM lane calls the dex program directly. A config that
    // still names one is stale, so refuse it here instead of ignoring it.
    if ("router" in dex) {
      throw new Error(`chains.yaml: ${ctx}.dex.router is no longer supported; the app calls the dex program directly, remove it from this chain`);
    }
    // Per-chain switch: absent → live. "preparing" chains are not served.
    const status = c.status ?? "live";
    if (!STATUSES.includes(status)) throw new Error(`chains.yaml: ${ctx} status must be one of ${STATUSES.join(", ")}`);
    // Gas token the wallet is told about; today's USDC/18 when absent.
    const nc = c.nativeCurrency;
    if (nc !== undefined && !(nc && nc.name && nc.symbol && Number.isInteger(nc.decimals))) {
      throw new Error(`chains.yaml: ${ctx} nativeCurrency needs name, symbol and integer decimals`);
    }
    // Rome EVM gas is always 18 decimals (MetaMask also refuses anything else).
    if (nc !== undefined && nc.decimals !== 18) throw new Error(`chains.yaml: ${ctx} nativeCurrency.decimals must be 18`);
    const cluster = c.solanaCluster ?? "devnet";
    if (!CLUSTERS.includes(cluster)) throw new Error(`chains.yaml: ${ctx} solanaCluster must be one of ${CLUSTERS.join(", ")}`);
    // The Pyth push-oracle shard that is live on the chain's Solana cluster (PDA seed): devnet 1, mainnet 0. Omitted → 0.
    const pythShard = c.oracle?.pythShard === undefined ? 0 : c.oracle.pythShard;
    if (!Number.isInteger(pythShard) || pythShard < 0 || pythShard > 0xffff) throw new Error(`chains.yaml: ${ctx} oracle.pythShard must be an integer from 0 to 65535`);
    const entry = {
      chainId,
      status,
      nativeCurrency: nc ? { name: String(nc.name), symbol: String(nc.symbol), decimals: nc.decimals } : { ...DEFAULT_NATIVE_CURRENCY },
      name: req(c, "name", ctx),
      evmRpc: req(c, "evmRpc", ctx),
      solanaRpc: req(c, "solanaRpc", ctx),
      solanaCluster: cluster,
      explorerBase: req(c, "explorerBase", ctx),
      romeEvmProgramId: req(c, "romeEvmProgramId", ctx),
      oracle: { feeds: c.oracle?.feeds ?? {}, pythShard },
      dex: {
        dexProgram: req(dex, "dexProgram", `${ctx}.dex`),
        tiers: Array.isArray(dex.tiers) ? dex.tiers : [],
        farm: dex.farm, // optional
      },
    };
    // Optional: the chain's folder in the chain registry (chains/<registryDir>), where the token marks are read from.
    // Omitted → "<chainId>-<name in lower case>" (200010-hadrian, 121214-martius, 7531-rubicon).
    if (typeof c.registryDir === "string" && c.registryDir) entry.registryDir = c.registryDir;
    // Optional: the TVL floor in USD an open pool needs to be listed by default (indexer/openListing.mjs). Omitted → the indexer's default ($1,000).
    if (c.openPoolFloorUsd !== undefined) {
      if (typeof c.openPoolFloorUsd !== "number" || !Number.isFinite(c.openPoolFloorUsd) || c.openPoolFloorUsd < 0) {
        throw new Error(`chains.yaml: ${ctx} openPoolFloorUsd must be a number of 0 or more`);
      }
      entry.openPoolFloorUsd = c.openPoolFloorUsd;
    }
    // Optional: price a token that has no oracle feed from one named pool (ROME at launch). Omitted → only oracle prices and the generic pool estimate.
    if (c.pricing !== undefined) entry.pricing = normalizePricing(c.pricing, entry, ctx);
    // Optional per-chain links (the nav's Bridge tab). Omitted → no tab; the
    // app never invents a URL.
    if (c.links && typeof c.links === "object" && typeof c.links.bridge === "string" && c.links.bridge) {
      entry.links = { bridge: c.links.bridge };
    }
    // Optional concentrated-liquidity product. Omitted → hidden.
    if (c.clmm) {
      entry.clmm = {
        program: req(c.clmm, "program", `${ctx}.clmm`),
        pools: Array.isArray(c.clmm.pools) ? c.clmm.pools : [],
      };
      // Optional: how far an empty pool's price may sit from the market before a deposit into it is blocked (bps). Unset: clmmReprice.mjs DEFAULT_EMPTY_POOL_TOL_BPS.
      if (c.clmm.emptyPoolTolBps !== undefined) {
        const bps = c.clmm.emptyPoolTolBps;
        if (!Number.isInteger(bps) || bps < 0 || bps >= 10_000) throw new Error(`chains.yaml: ${ctx}.clmm 'emptyPoolTolBps' must be a whole number from 0 to 9999`);
        entry.clmm.emptyPoolTolBps = bps;
      }
    }
    // Optional orders product (limit orders and DCA): the orders program and the dex program its build pins. Omitted → no orders UI, no keeper.
    if (c.orders) {
      entry.orders = {
        program: req(c.orders, "program", `${ctx}.orders`),
        dexProgram: req(c.orders, "dexProgram", `${ctx}.orders`),
      };
      // The orders program calls the dex it pins: a chain whose dex is another program cannot fill an order.
      if (entry.orders.dexProgram !== entry.dex.dexProgram) throw new Error(`chains.yaml: ${ctx}.orders.dexProgram ${entry.orders.dexProgram} is not the chain's dex program ${entry.dex.dexProgram}`);
      // Optional: how far below the market the DCA form's default floor sits (bps). Unset: ordersProgram.mjs DEFAULT_DCA_FLOOR_BPS.
      if (c.orders.dcaFloorBps !== undefined) {
        const bps = c.orders.dcaFloorBps;
        if (!Number.isInteger(bps) || bps < 0 || bps >= 10_000) throw new Error(`chains.yaml: ${ctx}.orders 'dcaFloorBps' must be a whole number from 0 to 9999`);
        entry.orders.dcaFloorBps = bps;
      }
    }
    dropBadKeys(chainId, entry, onDrop);
    return entry;
  });
}

// The chains the app serves: everything not "preparing".
export function servedChains(chains) {
  const live = chains.filter((c) => c.status !== "preparing");
  if (live.length === 0) throw new Error("chains.yaml: no live chains");
  return live;
}

// Every romeEvmProgramId on the active chain's Solana cluster (active first).
// Rome chains on one cluster share the pools, so swaps sent from any of them
// belong in the analytics.
export function solanaClusterRomeEvmIds(chains, active) {
  const ids = chains.filter((c) => c.solanaCluster === active.solanaCluster).map((c) => c.romeEvmProgramId);
  return [active.romeEvmProgramId, ...ids.filter((id) => id !== active.romeEvmProgramId)];
}

export function getChainConfig(chains, chainId) {
  return chains.find((c) => c.chainId === String(chainId));
}

export function pickInitialChainId(chains, persisted) {
  if (persisted && chains.some((c) => c.chainId === persisted)) return persisted;
  return chains[0]?.chainId ?? "";
}

// The browser calls the site's own /rpc instead of a Solana node. /api/chains serves every chain's solanaRpc as this
// path; the server keeps the direct URLs (readChains), and the app server picks the upstreams itself.
export const BROWSER_SOLANA_RPC = "/rpc";

// The chain list as the browser sees it: same entries, solanaRpc replaced by the /rpc path.
export function publicChains(chains) {
  return chains.map((c) => ({ ...c, solanaRpc: BROWSER_SOLANA_RPC }));
}

// web3.js Connection refuses a relative URL, so the browser turns "/rpc" into an absolute URL on the page's own origin.
// The chain id rides along so the server answers from that chain's node. Any other solanaRpc value is left as it is.
export function browserChain(chain, origin) {
  if (chain.solanaRpc !== BROWSER_SOLANA_RPC) return chain;
  return { ...chain, solanaRpc: `${origin}${BROWSER_SOLANA_RPC}?chain=${encodeURIComponent(chain.chainId)}` };
}
