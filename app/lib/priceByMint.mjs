// priceByMint.mjs: a USD price follows the MINT, never a symbol. Only a token the chain configures (the simple pools' tiers and the
// concentrated pools in the chains file) has a price, through the symbol the chains file gives that exact mint. A token that merely calls
// itself "USDC" is not a configured mint and gets none. Shared by the indexer (TVL of open pools), the site's token service (the look-alike
// check) and the browser (UsdValue, pool TVL), so the three cannot drift. Plain .mjs: no Next.js and no web3 imports.

/** The tokens the chain's config names, mint -> symbol: the simple pools' tiers and the concentrated pools. The only mints with a USD price. */
export function configuredMintSymbols(chain) {
  const m = new Map();
  const add = (mint, symbol) => { if (mint && symbol && !m.has(mint)) m.set(mint, symbol); };
  for (const t of chain?.dex?.tiers ?? []) {
    const [pa, pb] = String(t.pairId ?? "").split("-");
    add(t.mintA, t.symbols?.A ?? t.symbolA ?? pa);
    add(t.mintB, t.symbols?.B ?? t.symbolB ?? pb);
  }
  for (const c of chain?.clmm?.pools ?? []) { add(c.mint0, c.symbol0); add(c.mint1, c.symbol1); }
  return m;
}

/** The same list as { mint, symbol } rows, the shape displaySymbol (lib/tokenMeta.mjs) takes. */
export const configuredTokenList = (chain) => [...configuredMintSymbols(chain)].map(([mint, symbol]) => ({ mint, symbol }));

/** A token is verified when the Rome registry or Jupiter's verified list names it (the token service's `source`); on-chain metadata alone verifies nothing. */
export const isVerifiedSource = (source) => source === "registry" || source === "jupiter";

const fold = (x) => String(x).normalize("NFKC").toLowerCase();

/** The configured mint whose symbol this token carries although its own mint differs (a look-alike), else null. Same fold as displaySymbol. */
export function lookalikeOf(symbol, mint, configured) {
  if (!symbol) return null;
  const s = fold(symbol);
  for (const [m, sym] of configured) if (m !== mint && fold(sym) === s) return m;
  return null;
}

/**
 * The price entry of one MINT out of the prices by symbol: the entry of the symbol the chain configures for that mint, else null.
 * @template T
 * @param {Record<string, T | null | undefined>} bySymbol
 * @param {Map<string, string>} mintSymbols configured mint -> symbol
 * @param {string | null | undefined} mint
 * @returns {T | null}
 */
export function priceEntryForMint(bySymbol, mintSymbols, mint) {
  const symbol = mint ? mintSymbols.get(mint) : undefined;
  return symbol ? bySymbol[symbol] ?? null : null;
}

/** The prices by symbol plus one key per configured mint (a mint is 32-44 base58 characters, so it never meets a symbol). */
export function withMintKeys(bySymbol, mintSymbols) {
  const out = { ...bySymbol };
  for (const [mint, symbol] of mintSymbols) if (symbol in bySymbol) out[mint] = bySymbol[symbol];
  return out;
}

/**
 * The price of one side of a pool row out of a map made by withMintKeys. A row that carries its mints (every row the pools list serves with
 * the open-pools switch on) is priced by mint; a row without them is a configured pool (the list with the switch off) and keeps its symbol.
 * @param {{ mintA?: string, mintB?: string, symbolA: string, symbolB: string }} pool
 * @param {"A" | "B"} side
 * @param {Record<string, any>} byKey
 */
export function sidePrice(pool, side, byKey) {
  const mint = side === "A" ? pool.mintA : pool.mintB;
  if (mint) return byKey[mint] ?? null;
  return byKey[side === "A" ? pool.symbolA : pool.symbolB] ?? null;
}
