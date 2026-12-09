import { test } from "node:test";
import assert from "node:assert/strict";
import { poolSetRaw, FIX } from "../fixtures/poolSetChain.mjs";
import { normalizeChains, getChainConfig, pickInitialChainId, servedChains, solanaClusterRomeEvmIds, publicChains, browserChain } from "./core.mjs";

// Real-looking 32-byte keys: a CLMM pool or farm with any other address is dropped by normalizeChains.
const PK = ["So11111111111111111111111111111111111111112", "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", "Bi3veaLpRmVwtkDE7ERWsPkfZEPydZcr3x7dTRDmuUHw", "2krxPtrJCAghMFFn8roLm7cUxXHG242k7bgVHZBwPSvK"];

const RAW = {
  chains: [
    {
      chainId: "200010", name: "Hadrian",
      evmRpc: "https://evm/", solanaRpc: "https://sol/", solanaCluster: "devnet",
      explorerBase: "https://x/tx", romeEvmProgramId: "RPT…",
      oracle: { feeds: { "SOL/USD": "0x63" } },
      dex: { dexProgram: "6uGAEN…", tiers: [{ pairId: "USDC-SOL", tier: "0.05%", bps: 5, swapState: "7B" }] },
      clmm: {
        program: "cLM…",
        pools: [{ pool: PK[0], mint0: "m0", mint1: "m1", vault0: PK[1], vault1: PK[2], feePips: 3000, tickSpacing: 64, symbol0: "A", symbol1: "B", decimals0: 6, decimals1: 6, tickArrays: { "0": PK[3] } }],
      },
    },
    { chainId: "210000", name: "Nerva", evmRpc: "https://e2/", solanaRpc: "https://s2/", solanaCluster: "devnet",
      explorerBase: "https://x2/tx", romeEvmProgramId: "RomeT…",
      oracle: { feeds: {} }, dex: { dexProgram: "P2", tiers: [] } },
  ],
};

test("normalizeChains returns entries in order with dex + oracle", () => {
  const cs = normalizeChains(RAW);
  assert.equal(cs.length, 2);
  assert.equal(cs[0].chainId, "200010");
  assert.equal(cs[0].dex.tiers[0].swapState, "7B");
  assert.equal(cs[0].oracle.feeds["SOL/USD"], "0x63");
  assert.equal(cs[1].dex.farm, undefined); // optional omitted
});

test("normalizeChains rejects a chain missing chainId or dex", () => {
  assert.throws(() => normalizeChains({ chains: [{ name: "x" }] }), /chainId/);
  assert.throws(() => normalizeChains({ chains: [{ chainId: "1", name: "x" }] }), /dex/);
});

test("getChainConfig finds by id, undefined when absent", () => {
  const cs = normalizeChains(RAW);
  assert.equal(getChainConfig(cs, "210000").name, "Nerva");
  assert.equal(getChainConfig(cs, "999"), undefined);
});

test("pickInitialChainId prefers a valid persisted id, else first", () => {
  const cs = normalizeChains(RAW);
  assert.equal(pickInitialChainId(cs, "210000"), "210000");
  assert.equal(pickInitialChainId(cs, "nope"), "200010");
  assert.equal(pickInitialChainId(cs, null), "200010");
});

test("a clmm entry needs only its program: no router", () => {
  const cs = normalizeChains(RAW);
  assert.equal(cs[0].clmm.router, undefined);
  assert.throws(() => normalizeChains({ chains: [{ ...RAW.chains[0], clmm: { pools: [] } }] }), /clmm.*program/);
});

test("orders: dcaFloorBps (the DCA's default floor below the market, bps) is optional and must be a whole number from 0 to 9999", () => {
  const withBps = (dcaFloorBps) => normalizeChains({ chains: [{ ...RAW.chains[0], orders: { program: "ORD", dexProgram: "6uGAEN…", dcaFloorBps } }] });
  assert.equal(withBps(50)[0].orders.dcaFloorBps, 50);
  assert.equal(withBps(0)[0].orders.dcaFloorBps, 0);
  assert.equal(normalizeChains({ chains: [{ ...RAW.chains[0], orders: { program: "ORD", dexProgram: "6uGAEN…" } }] })[0].orders.dcaFloorBps, undefined);
  for (const bad of [-1, 10_000, 1.5, "100", null]) assert.throws(() => withBps(bad), /dcaFloorBps/);
});

test("orders: the program and the dex it pins are passed through, undefined when absent, both required when present", () => {
  const withOrders = { chains: [{ ...RAW.chains[0], orders: { program: "ORD", dexProgram: "6uGAEN…" } }, RAW.chains[1]] };
  const cs = normalizeChains(withOrders);
  assert.deepEqual(cs[0].orders, { program: "ORD", dexProgram: "6uGAEN…" });
  assert.equal(cs[1].orders, undefined); // omitted: the orders UI is hidden
  assert.throws(() => normalizeChains({ chains: [{ ...RAW.chains[0], orders: { program: "ORD" } }] }), /orders.*dexProgram/);
  assert.throws(() => normalizeChains({ chains: [{ ...RAW.chains[0], orders: { dexProgram: "6uGAEN…" } }] }), /orders.*program/);
});

test("orders: a dexProgram that is not the chain's own dex program is refused (the orders program pins the dex it calls)", () => {
  assert.throws(() => normalizeChains({ chains: [{ ...RAW.chains[0], orders: { program: "ORD", dexProgram: "DEX" } }] }), /orders\.dexProgram DEX is not the chain's dex program 6uGAEN…/);
});

test("clmm: emptyPoolTolBps (how far an empty pool may sit from the market, bps) is optional and must be a whole number from 0 to 9999", () => {
  const withTol = (emptyPoolTolBps) => normalizeChains({ chains: [{ ...RAW.chains[0], clmm: { ...RAW.chains[0].clmm, emptyPoolTolBps } }] });
  assert.equal(withTol(50)[0].clmm.emptyPoolTolBps, 50);
  assert.equal(normalizeChains(RAW)[0].clmm.emptyPoolTolBps, undefined);
  for (const bad of [-1, 10_000, 1.5, "200", null]) assert.throws(() => withTol(bad), /emptyPoolTolBps/);
});

test("clmm is passed through when present and undefined when absent", () => {
  const cs = normalizeChains(RAW);
  assert.equal(cs[0].clmm.program, "cLM…");
  assert.equal(cs[0].clmm.pools[0].tickArrays["0"], PK[3]);
  assert.equal(cs[1].clmm, undefined); // omitted → feature hidden
});

// Per-chain links (the nav's Bridge tab). Optional: a chain without one shows
// no Bridge tab, and the app never invents a URL.
test("normalizeChains carries links.bridge when present and omits links otherwise", () => {
  const withLink = normalizeChains({ chains: [{ ...RAW.chains[0], links: { bridge: "https://app.devnet.romeprotocol.xyz/bridge" } }] });
  assert.equal(withLink[0].links.bridge, "https://app.devnet.romeprotocol.xyz/bridge");
  const without = normalizeChains(RAW);
  assert.equal(without[0].links, undefined);
});

// Per-chain status: the switch used when a new Rome chain is added.
test("status defaults to live; a preparing chain is not served and is unknown to getChainConfig", () => {
  const cs = normalizeChains({ chains: [RAW.chains[0], { ...RAW.chains[1], status: "preparing" }] });
  assert.equal(cs[0].status, "live");
  assert.equal(cs[1].status, "preparing");
  const served = servedChains(cs);
  assert.deepEqual(served.map((c) => c.chainId), ["200010"]);
});

test("an unknown status value is rejected", () => {
  assert.throws(() => normalizeChains({ chains: [{ ...RAW.chains[0], status: "soon" }] }), /status/);
  assert.throws(() => normalizeChains({ chains: [{ ...RAW.chains[0], solanaCluster: "mainnet-beta" }] }), /solanaCluster/);
});

test("servedChains throws when no chain is live", () => {
  const cs = normalizeChains({ chains: [{ ...RAW.chains[0], status: "preparing" }] });
  assert.throws(() => servedChains(cs), /no live chains/);
});

// Gas token shown to the wallet: optional per chain, USDC/18 when absent.
test("nativeCurrency defaults to USDC/18 and a configured one is carried", () => {
  const cs = normalizeChains({ chains: [RAW.chains[0], { ...RAW.chains[1], nativeCurrency: { name: "Rome", symbol: "ROME", decimals: 18 } }] });
  assert.deepEqual(cs[0].nativeCurrency, { name: "USDC", symbol: "USDC", decimals: 18 });
  assert.deepEqual(cs[1].nativeCurrency, { name: "Rome", symbol: "ROME", decimals: 18 });
});

test("nativeCurrency.decimals other than 18 is rejected", () => {
  assert.throws(() => normalizeChains({ chains: [{ ...RAW.chains[0], nativeCurrency: { name: "Rome", symbol: "ROME", decimals: 9 } }] }), /decimals must be 18/);
});

test("a partial nativeCurrency is rejected", () => {
  assert.throws(() => normalizeChains({ chains: [{ ...RAW.chains[0], nativeCurrency: { symbol: "ROME" } }] }), /nativeCurrency/);
});

// Every Rome chain on one Solana cluster shares the pools: the indexer accepts
// each of their rome-evm program ids.
test("solanaClusterRomeEvmIds lists the ids of the chains on the same cluster, active first", () => {
  const cs = normalizeChains({ chains: [
    RAW.chains[0],
    { ...RAW.chains[1], romeEvmProgramId: "RomeB" },
    { ...RAW.chains[1], chainId: "3", romeEvmProgramId: "RomeMain", solanaCluster: "mainnet" },
  ] });
  assert.deepEqual(solanaClusterRomeEvmIds(cs, cs[0]), ["RPT…", "RomeB"]);
  assert.deepEqual(solanaClusterRomeEvmIds(cs, cs[2]), ["RomeMain"]);
});

test("publicChains serves solanaRpc as /rpc and leaves the server's own entries alone", () => {
  const cs = normalizeChains(RAW);
  const pub = publicChains(cs);
  assert.deepEqual(pub.map((c) => c.solanaRpc), ["/rpc", "/rpc"]);
  assert.equal(cs[0].solanaRpc, "https://sol/", "the server keeps the direct URL");
  assert.equal(pub[0].dex.dexProgram, cs[0].dex.dexProgram, "nothing else changes");
  assert.ok(!JSON.stringify(pub).includes("https://sol/"));
});

test("browserChain turns /rpc into an absolute URL on the page's origin, with the chain id; other values pass through", () => {
  const c = browserChain({ chainId: "200010", solanaRpc: "/rpc" }, "https://dex.example");
  assert.equal(c.solanaRpc, "https://dex.example/rpc?chain=200010");
  assert.doesNotThrow(() => new URL(c.solanaRpc), "an absolute URL, which web3.js Connection accepts");
  const direct = { chainId: "1", solanaRpc: "https://s1/" };
  assert.equal(browserChain(direct, "https://dex.example"), direct);
});

// A bad CLMM pool or farm address is dropped (one log line, reported to onDrop); the simple tiers and the other entries stay.
const cfg = (clmmPools, farm) => ({ chains: [{ ...RAW.chains[0], dex: { ...RAW.chains[0].dex, farm }, clmm: { program: "cLM", pools: clmmPools } }] });
const good = { pool: PK[0], vault0: PK[1], vault1: PK[2], tickArrays: { "0": PK[3] } };

test("a CLMM pool or farm with an address that is not a 32-byte base58 key is dropped, logged once and reported; the rest stays", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const dropped = [];
  const bad = [
    { ...good, pool: "CD9" }, // too short
    { ...good, vault0: "0OIl" + PK[1].slice(4) }, // characters outside base58
    { ...good, tickArrays: { "0": PK[3], "64": "T64" } }, // one bad tick array
    { ...good, vault1: undefined }, // missing
  ];
  const [c] = normalizeChains(cfg([...bad, good], { farm: "nope", lpMint: PK[0] }), { onDrop: (d) => dropped.push(d) });
  assert.deepEqual(c.clmm.pools, [good]);
  assert.equal(c.dex.farm, undefined);
  assert.equal(c.dex.tiers.length, 1); // simple tiers untouched
  assert.equal(dropped.length, 5);
  assert.ok(dropped.every((d) => d.chainId === "200010" && /dropped/.test(d.message)));
  assert.match(dropped[0].message, /chains\.yaml: chain 200010 clmm pool 1: pool is not a valid public key, so it is dropped/);
  assert.match(dropped[3].message, /clmm pool 4: vault1 is missing/);
  assert.equal(warn.mock.callCount(), 5);
  normalizeChains(cfg([bad[0]]), { onDrop: () => {} }); // the same problem again is not logged again
  assert.equal(warn.mock.callCount(), 5);
});

test("valid CLMM pools and farm are kept as they are, and nothing is reported", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const farm = { farm: PK[0], lpMint: PK[1] };
  const [c] = normalizeChains(cfg([good], farm), { onDrop: () => assert.fail("nothing to drop") });
  assert.deepEqual(c.clmm.pools, [good]);
  assert.deepEqual(c.dex.farm, farm);
  assert.equal(warn.mock.callCount(), 0);
});

test("a farm entry with an empty or missing address is dropped too (the farms screen needs the address)", (t) => {
  t.mock.method(console, "warn", () => {});
  for (const farm of [{ farm: "", lpMint: PK[0] }, { lpMint: PK[0] }]) {
    const dropped = [];
    const [c] = normalizeChains(cfg([good], farm), { onDrop: (d) => dropped.push(d) });
    assert.equal(c.dex.farm, undefined);
    assert.equal(dropped.length, 1);
    assert.match(dropped[0].message, /farm: the farm address is missing, so it is dropped/);
  }
});

test("a rejected value is never written to the log (it could be a pasted URL with a key)", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const leak = "https://x.example/?api-key=SECRETKEY42";
  const dropped = [];
  normalizeChains(cfg([{ ...good, vault0: leak + "a" }, { ...good, tickArrays: { [leak]: "bad" } }], { farm: leak + "b", lpMint: PK[0] }), { onDrop: (d) => dropped.push(d) });
  assert.equal(dropped.length, 3);
  for (const d of dropped) assert.doesNotMatch(d.message, /SECRETKEY42|https?:/);
  for (const call of warn.mock.calls) assert.doesNotMatch(String(call.arguments[0]), /SECRETKEY42|https?:/);
});

// ---- pricing.poolPrices: price a token with no feed from one named pool ----

const withPricing = (pricing) => ({ chains: [poolSetRaw({ pricing })] });
const rule = (over = {}) => ({ mint: FIX.rome, pool: FIX.namedPool, minDepthUsd: 1000, twapSeconds: 0, ...over });

test("pricing.poolPrices: a good block is kept as written; a chain without one has no pricing", () => {
  const [c] = normalizeChains({ chains: [poolSetRaw()] });
  assert.deepEqual(c.pricing, { poolPrices: [rule()] });
  const { pricing: _, ...bare } = poolSetRaw();
  assert.equal(normalizeChains({ chains: [bare] })[0].pricing, undefined);
});

test("pricing: unknown keys are refused, at the block and in a rule", () => {
  assert.throws(() => normalizeChains(withPricing({ poolPrices: [rule()], other: 1 })), /pricing.*unknown key 'other'/);
  assert.throws(() => normalizeChains(withPricing({ poolPrices: [rule({ twap: 5 })] })), /unknown key 'twap'/);
  assert.throws(() => normalizeChains(withPricing({ poolPrices: "x" })), /poolPrices must be a list/);
});

test("pricing.poolPrices: the pool must be a configured simple tier that holds the mint", () => {
  assert.throws(() => normalizeChains(withPricing({ poolPrices: [rule({ pool: FIX.sol })] })), /pool must be the swapState of a tier/);
  assert.throws(() => normalizeChains(withPricing({ poolPrices: [rule({ mint: FIX.sol })] })), /mint is not a token of that pool/);
  assert.throws(() => normalizeChains(withPricing({ poolPrices: [rule({ mint: undefined })] })), /missing 'mint'/);
});

test("pricing.poolPrices: the other side of the pool must be an oracle-priced token", () => {
  const raw = poolSetRaw();
  raw.dex.tiers[0] = { ...raw.dex.tiers[0], mintB: FIX.deepPool, symbols: { A: "ROME", B: "MSOL" } };
  assert.throws(() => normalizeChains({ chains: [raw] }), /\(MSOL\) has no oracle price/);
  // A later gateway feed "<SYM>/USD" makes it priced: config only.
  raw.oracle.feeds["MSOL/USD"] = "0x0000000000000000000000000000000000000002";
  assert.doesNotThrow(() => normalizeChains({ chains: [raw] }));
});

test("pricing.poolPrices: minDepthUsd is a number above 0; twapSeconds must be 0 (spot only), anything above is refused", () => {
  for (const bad of [0, -5, "1000", NaN, null]) assert.throws(() => normalizeChains(withPricing({ poolPrices: [rule({ minDepthUsd: bad })] })), /minDepthUsd/);
  assert.throws(() => normalizeChains(withPricing({ poolPrices: [rule({ twapSeconds: 300 })] })), /twapSeconds.*spot only/);
  assert.throws(() => normalizeChains(withPricing({ poolPrices: [rule({ twapSeconds: -1 })] })), /twapSeconds/);
  assert.throws(() => normalizeChains(withPricing({ poolPrices: [rule({ twapSeconds: undefined })] })), /missing 'twapSeconds'/);
});

test("pricing.poolPrices: one pool per mint", () => {
  assert.throws(() => normalizeChains(withPricing({ poolPrices: [rule(), rule({ pool: FIX.deepPool })] })), /more than one pool for mint/);
});

test("oracle.pythShard: defaults to 0, takes the chain's own integer, and refuses anything that is not a u16", () => {
  const withShard = (v) => ({ chains: [{ ...RAW.chains[1], oracle: { feeds: {}, ...(v === undefined ? {} : { pythShard: v }) } }] });
  assert.equal(normalizeChains(withShard(undefined))[0].oracle.pythShard, 0);
  assert.equal(normalizeChains(withShard(1))[0].oracle.pythShard, 1);
  assert.equal(normalizeChains(withShard(0))[0].oracle.pythShard, 0);
  assert.equal(normalizeChains(withShard(65535))[0].oracle.pythShard, 65535);
  for (const bad of [-1, 65536, 1.5, "1", null, true]) {
    assert.throws(() => normalizeChains(withShard(bad)), /oracle\.pythShard must be an integer from 0 to 65535/, String(bad));
  }
});

test("the chains.yaml in the repo sets pythShard 1 on every devnet-cluster chain it lists", async () => {
  const { load } = await import("js-yaml");
  const fs = await import("node:fs");
  const doc = load(fs.readFileSync(new URL("../../chains.yaml", import.meta.url), "utf8"));
  const chains = normalizeChains(doc);
  assert.ok(chains.length > 0);
  for (const c of chains) assert.equal(c.oracle.pythShard, c.solanaCluster === "devnet" ? 1 : 0, c.chainId);
});
