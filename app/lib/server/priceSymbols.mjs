// Which symbols /api/price serves: the ones the chain's config names, so a caller cannot make the server price (and cache) arbitrary text.
// No Next.js imports, so node --test pins it.
import { configuredMintSymbols } from "../priceByMint.mjs";

/** The symbols of the chain's pool tokens (simple and concentrated) and the base of each oracle feed pair ("SOL/USD" gives SOL). @returns {Set<string>} */
export function configuredPriceSymbols(cfg) {
  const out = new Set(configuredMintSymbols(cfg).values());
  for (const pair of Object.keys(cfg?.oracle?.feeds ?? {})) {
    const base = pair.split("/")[0];
    if (base) out.add(base);
  }
  return out;
}

/**
 * The asked symbols (`asked`: once each, in the order asked) and the served ones among them (configured). `tooMany` when more than `max`
 * distinct symbols were asked, whatever they are.
 * @param {string[]} list @param {Set<string>} configured @param {number} max
 * @returns {{ asked: string[], served: string[], tooMany: boolean }}
 */
export function selectPriceSymbols(list, configured, max) {
  const asked = [...new Set(list.map((s) => s.trim()).filter(Boolean))];
  return {
    asked,
    served: asked.filter((s) => configured.has(s)),
    tooMany: asked.length > max,
  };
}
