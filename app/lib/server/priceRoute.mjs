// What GET /api/price answers, apart from Next.js so node --test pins it: only the chain's configured symbols are priced, at most `maxSymbols`
// distinct names per request, and an unconfigured name is null without any read.
import { configuredPriceSymbols, selectPriceSymbols } from "./priceSymbols.mjs";

const EMPTY = { price: null, decimals: null, updatedAt: null, stale: null, source: null };

/**
 * @param {{ params: URLSearchParams, cfg: any, resolve: (list: string[]) => Promise<Record<string, any>>, maxSymbols: number }} a
 * @returns {Promise<{ status: number, body: object }>}
 */
export async function answerPrice({ params, cfg, resolve, maxSymbols }) {
  const configured = configuredPriceSymbols(cfg);
  const symbols = params.get("symbols");
  if (symbols) {
    const sel = selectPriceSymbols(symbols.split(","), configured, maxSymbols);
    if (sel.tooMany) return { status: 400, body: { error: `At most ${maxSymbols} symbols` } };
    const got = sel.served.length ? await resolve(sel.served) : {};
    return { status: 200, body: { prices: Object.fromEntries(sel.asked.map((s) => [s, got[s] ?? null])) } };
  }
  const sym = params.get("symbol") ?? "SOL";
  const p = configured.has(sym) ? (await resolve([sym]))[sym] : null;
  return { status: 200, body: { symbol: sym, ...(p ?? EMPTY) } };
}
