// poolBook.mjs: the swap card's pool book. The pools list (/api/pools with open=1) says which pools exist beyond the configured ones; this file turns its open rows into
// tiers the swap builders can use, merges them with the chain's configured tiers, groups them into markets and resolves (pair, tier) to one pool.
// Plain .mjs with plain objects (addresses are strings): no web3 imports, so node --test pins it. lib/walletActions.ts decodes the result.

export const CLASSIC_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

export const TOKEN_2022_TEXT = "Token-2022 mint";
export const NOT_READ_TEXT = "Tokens not read yet";
export const WRONG_PROGRAM_TEXT = "Not this chain's DEX program";

const isObj = (v) => typeof v === "object" && v !== null;

/**
 * Why a row of the book cannot be traded now (a terse sentence), or null when the builders can route it. `dexProgram` is the chain's DEX program: a row that
 * names another program is refused (the swap instruction goes to the row's program, so it must be the chain's own).
 */
export function whyNotTradeable(row, dexProgram) {
  const programs = [row.tokenA?.tokenProgram, row.tokenB?.tokenProgram];
  if (row.routable === false || programs.some((p) => p != null && p !== CLASSIC_TOKEN_PROGRAM)) return TOKEN_2022_TEXT;
  const need = ["vaultA", "vaultB", "poolMint", "authority", "mintA", "mintB", "swapState", "program"];
  if (need.some((k) => typeof row[k] !== "string" || !row[k]) || !Number.isInteger(row.decimalsA) || !Number.isInteger(row.decimalsB)) return NOT_READ_TEXT;
  if (dexProgram && row.program !== dexProgram) return WRONG_PROGRAM_TEXT;
  return null;
}

/** "listed" (both tokens verified and priced value at or above the floor) or "unlisted" (only under Show all). */
export const listedState = (row) => (row.listed === false ? "unlisted" : "listed");

/**
 * The open pools of a /api/pools answer as { tier, why } entries: `tier` has the fields of a configured tier plus source, listed and the two tokens' facts;
 * `why` is null when the pool can be traded. Only what routing and the labels read is kept (no TVL, no creator): the store compares answers, and an answer that
 * differs only in what the card never shows must change nothing. A row that does not say it is open (the switch is off, or a configured pool) gives nothing.
 */
export function bookEntries(rows, dexProgram) {
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const r of rows) {
    if (!isObj(r) || r.source !== "open" || typeof r.swapState !== "string" || typeof r.tier !== "string") continue;
    // The site quotes only listed pools (/api/tiers), so an unlisted pool stays out of a configured market and is read live as a market of its own.
    const pairId = r.listed === false && typeof r.mintA === "string" && typeof r.mintB === "string" ? `${r.mintA}-${r.mintB}` : r.pairId;
    out.push({
      why: whyNotTradeable(r, dexProgram),
      tier: {
        pairId, pairName: r.pairName, poolId: r.poolId, tier: r.tier, bps: r.bps, program: r.program, swapState: r.swapState,
        authority: r.authority, mintA: r.mintA, mintB: r.mintB, vaultA: r.vaultA, vaultB: r.vaultB, poolMint: r.poolMint,
        decimalsA: r.decimalsA, decimalsB: r.decimalsB, symbolA: r.symbolA, symbolB: r.symbolB,
        source: "open", listed: r.listed !== false, tokenA: r.tokenA ?? null, tokenB: r.tokenB ?? null,
      },
    });
  }
  return out;
}

/** The configured tiers, then the open ones that fit: an open pool never takes a configured (pair, tier) slot, and one pool is added once. */
export function mergeTiers(config, open) {
  const out = [...config];
  const states = new Set(); // the site never serves a configured pool as an open one, so open pools are checked against each other only
  const slots = new Set(out.map((t) => `${t.pairId}|${t.tier}`));
  for (const t of open) {
    const slot = `${t.pairId}|${t.tier}`;
    if (states.has(t.swapState) || slots.has(slot)) continue;
    states.add(t.swapState);
    slots.add(slot);
    out.push(t);
  }
  return out;
}

/**
 * The markets of a list of tiers: one per pairId, in first-seen order, each with its tiers. A market with an open tier lists its tiers by fee; a configured
 * market with no open tier keeps its configured order. `source` is "open" only when every tier of the market is an open pool, `listed` is false only when
 * every tier is unlisted; tokenA / tokenB are the token facts the open pool carries (undefined for a configured market).
 */
export function groupPairs(tiers) {
  const byId = new Map();
  for (const p of tiers) {
    let pair = byId.get(p.pairId);
    if (!pair) {
      pair = { pairId: p.pairId, pairName: p.pairName, symbolA: p.symbolA, symbolB: p.symbolB, decimalsA: p.decimalsA, decimalsB: p.decimalsB, mintA: p.mintA, mintB: p.mintB, tiers: [] };
      byId.set(p.pairId, pair);
    }
    pair.tiers.push(p);
  }
  return [...byId.values()].map((pair) => {
    const open = pair.tiers.filter((t) => t.source === "open");
    if (open.length > 0) pair.tiers = [...pair.tiers].sort((a, b) => a.bps - b.bps);
    const first = open[0];
    return {
      ...pair,
      source: open.length === pair.tiers.length ? "open" : "config",
      listed: open.length === 0 || open.some((t) => t.listed !== false),
      ...(first && open.length === pair.tiers.length ? { tokenA: first.tokenA ?? undefined, tokenB: first.tokenB ?? undefined } : {}),
    };
  });
}

/**
 * The tier a (pair, tier) names, or undefined. With no pair the default pair; with no tier the 0.30% tier, else the first of the pair.
 * A pair or a tier that is not in the list is NOT answered with another pool: a trade must go to the pool the person reviewed.
 * `expectSwapState` is the pool the person reviewed (the pin): a pool at that (pair, tier) with another swapState answers nothing, so a builder that looks the
 * pool up again after its awaits cannot trade through a pool that took the reviewed pool's place. Null or absent: no pin.
 */
export function pickTier(tiers, defaultPairId, tier, pairId, expectSwapState) {
  const inPair = tiers.filter((t) => t.pairId === (pairId ?? defaultPairId));
  const found = tier == null ? inPair.find((t) => t.tier === "0.30%") ?? inPair[0] : inPair.find((t) => t.tier === tier);
  if (found && expectSwapState != null && String(found.swapState) !== expectSwapState) return undefined;
  return found;
}

/** A read guard: `begin()` numbers a read, `current(n)` says no newer read has started since, so an older answer that lands late is dropped. */
export function readGuard() {
  let n = 0;
  return { begin: () => ++n, current: (t) => t === n };
}
