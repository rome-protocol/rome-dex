// pools.mjs: what the indexer reads, taken from the instance's chains file.
import { solanaClusterRomeEvmIds } from "../lib/chains/core.mjs";
import { poolSetRules } from "../lib/poolPrice.mjs";

/**
 * Every pool of every served chain, once. Chains on one Solana cluster share pools (and Rome EVM programs): the first chain
 * that lists a pool decides its settings. `romeEvm` is every Rome EVM program id on the pool's cluster, so an EVM-lane
 * action sent through any of those chains counts.
 * @param {any[]} chains the served chains (readChains())
 */
export function buildPools(chains) {
  const seen = new Set();
  const pools = [];
  for (const chain of chains) {
    for (const t of chain.dex?.tiers ?? []) {
      if (seen.has(t.swapState)) continue;
      seen.add(t.swapState);
      // A missing decimals or symbol would price every row of the pool wrongly, so stop at start instead of guessing.
      const symbolA = t.symbols?.A ?? t.symbolA;
      const symbolB = t.symbols?.B ?? t.symbolB;
      if (!Number.isInteger(t.decimalsA) || !Number.isInteger(t.decimalsB) || !symbolA || !symbolB) {
        throw new Error(`pool ${t.swapState} (chain ${chain.chainId}): the chains file needs integer decimalsA and decimalsB and symbols A and B on the tier`);
      }
      pools.push({
        swapState: t.swapState,
        vaultA: t.vaultA,
        vaultB: t.vaultB,
        mintA: t.mintA,
        mintB: t.mintB,
        poolMint: t.poolMint,
        symbolA,
        symbolB,
        decimalsA: t.decimalsA,
        decimalsB: t.decimalsB,
        program: t.program ?? chain.dex.dexProgram,
        romeEvm: solanaClusterRomeEvmIds(chains, chain),
        orders: chain.orders?.program,
        chainId: chain.chainId,
        solanaRpc: chain.solanaRpc,
        evmRpc: chain.evmRpc,
        feeds: chain.oracle?.feeds ?? {},
        pythShard: chain.oracle?.pythShard,
        poolSet: poolSetRules(chain),
      });
    }
  }
  return pools;
}

/**
 * The EVM RPCs of the served chains, by Rome EVM program id. Chains can share one program, so a program can have several.
 * @param {any[]} chains
 * @returns {Map<string, { chainId: string, url: string }[]>}
 */
export function evmRpcsByProgram(chains) {
  const m = new Map();
  for (const c of chains) m.set(c.romeEvmProgramId, [...(m.get(c.romeEvmProgramId) ?? []), { chainId: String(c.chainId), url: c.evmRpc }]);
  return m;
}

/**
 * Whether this instance serves the chain an EVM-lane instruction ran on. Anyone can register a chain on a shared Rome EVM program and
 * call the DEX from it; Civitas counts the chains of this instance only. Unknown (no chain id, or a program no served chain uses)
 * counts as served: the row is kept and the lookups decide.
 * @param {Map<string, { chainId: string, url: string }[]>} rpcs from evmRpcsByProgram
 * @returns {(evmProgram: string, chainId: number | null) => boolean}
 */
export function createChainFilter(rpcs) {
  return (evmProgram, chainId) => {
    const all = rpcs.get(evmProgram) ?? [];
    return chainId == null || all.length === 0 || all.some((r) => r.chainId === String(chainId));
  };
}

/** What the sender lookup answers for a chain this instance does not serve: nobody here can say who the sender was. */
export const NOT_SERVED = Symbol("not served");

/** What it answers when no RPC failed in transport and none gave a usable sender (no such transaction, a JSON-RPC error answer, another hash, a zero from), or there is no RPC to ask: the chain's EVM indexer may be behind (sync.mjs gives it a grace period). */
export const UNKNOWN_HASH = Symbol("unknown hash");

const ZERO_ADDRESS = "0x" + "0".repeat(40);

/**
 * Looks up the EVM sender of a transaction the instruction carries only the hash of (a holder form, a wallet-authorized
 * transaction), from the EVM RPC of the chain it ran on (eth_getTransactionByHash). The answer counts only when its own hash is
 * the one asked and its `from` is an address other than zero.
 *  - the sender (lower case 0x) when an RPC gives it.
 *  - UNKNOWN_HASH when the RPCs answered and none has the transaction, or answered something that cannot be taken (or there is no RPC to ask).
 *  - null when one could not be asked (transport error, timeout, a body that is not JSON): transient, the caller asks again.
 *  - NOT_SERVED when the transaction ran on a chain of the same Rome EVM program that this instance has no RPC for (anyone can
 *    register a chain on the program and call the DEX from it).
 * @param {Map<string, { chainId: string, url: string }[]>} rpcs from evmRpcsByProgram
 * @param {typeof fetch} [doFetch]
 */
export function createSenderLookup(rpcs, doFetch = fetch) {
  return async (evmProgram, hash, chainId = null) => {
    const all = rpcs.get(evmProgram) ?? [];
    const mine = chainId === null ? all : all.filter((r) => r.chainId === String(chainId));
    if (mine.length === 0 && chainId !== null && all.length > 0) return NOT_SERVED;
    let failed = false;
    for (const { url } of mine) {
      try {
        const res = await doFetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionByHash", params: [hash] }),
          signal: AbortSignal.timeout(10_000),
        });
        const body = await res.json();
        if (body?.error !== undefined || body?.result === undefined) continue; // an error answer is a reply about this hash: it counts as not known (grace, then unresolved), never a wait without end
        const r = body.result;
        if (r && typeof r.hash === "string" && r.hash.toLowerCase() === String(hash).toLowerCase() && typeof r.from === "string" && /^0x[0-9a-fA-F]{40}$/.test(r.from) && r.from.toLowerCase() !== ZERO_ADDRESS) return r.from.toLowerCase();
      } catch { failed = true; /* try the next chain's RPC */ }
    }
    return failed ? null : UNKNOWN_HASH; // no RPC to ask at all is UNKNOWN_HASH too: nobody can say, and the pool must not wait for it for ever
  };
}
