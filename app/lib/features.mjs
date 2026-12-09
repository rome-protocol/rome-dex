// Feature switches. One server-side setting, ROME_DEX_FEATURES, maps a feature name to "on", "off", or a list of wallets
// (on only for those wallets). A feature that is not in the setting is off, and so is every feature when the setting is
// missing or broken. This gates what the app SHOWS. It is not access control: anyone can call the contracts or the API
// directly, so a switch never protects anything that must stay private.
// A wallet is an EVM address (0x + 40 hex, compared lower-cased) or a Solana public key (base58, compared exactly).

/** Every feature the code knows. Add a line here, use the name with useFeature(), and delete both when the feature is fully launched. */
export const FEATURES = /** @type {const} */ ([
  { name: "swap", description: "The swap card on the home page, and trading through a created or found pool's inline panel. Off: the swap card is replaced by one plain line and the pool lists have no trade control." },
  { name: "liquidity", description: "Adding and removing liquidity on constant-product pools: the panel on the pool pages (a pool anyone creates too, with open-pools on: on its page, its Pools you created row and its Show all row) and the Positions actions. Off: the pool pages are read-only." },
  { name: "create-pool", description: "The Create pool flow, for both pool types. Off: the Create pool button is gone." },
  { name: "create-clmm", description: "Creating a concentrated pool: the Concentrated choice in Create pool, and \"Create one\" after a find of a concentrated pool that does not exist. Off (the default): only simple pools can be created, and no concentrated create path is shown. Creating a simple pool stays under create-pool." },
  { name: "clmm", description: "The /clmm route, its menu link and the concentrated-liquidity section of Positions. Off: /clmm is the not-found page." },
  { name: "farm", description: "The /farms route and its menu link. Off: /farms is the not-found page." },
  { name: "orders", description: "The Limit and DCA tabs on the swap card and the open-orders table on Positions. Off: the card has Market only." },
  { name: "theme", description: "The Rome app's look: its light (Cream: the Rome app's cream page and white cards) and dark (Aurora: glass cards on a violet field) palettes, serif page titles, one primary button, and the Light, System and Dark choice in the account menu. Off: the one dark look the DEX has today, no choice shown." },
  { name: "trade-polish", description: "Small trading touches: +1%, +5%, +10% chips under the limit price, a 1d, 7d or 30d expiry for Limit and DCA, the remembered Market, Limit or DCA tab and slippage (per chain, in this browser), a Slippage and Change fact on a swap stopped by the price, and screen-reader announcements of the result. Off: the swap card and the order form are as before." },
  { name: "open-pools", description: "Pools anyone creates: the indexer finds them on chain (every 30 s, through Helius only) and stores each one after a derivation check, then resolves its tokens (verified = Rome registry or Jupiter's verified list) and decides every minute whether it is listed by default (both tokens verified and oracle-priced, priced value never the doubled estimate, at or above the chain's floor; an operator hidden flag wins). The site serves them from the database only: /api/pools and /api/tiers add the listed pools when the request asks (?open=1), and /api/pools?all=1 adds the unlisted ones, a page at a time; unlisted pools are in no headline total. The pool pages, Pools you created rows and Show all rows of a simple open pool have Add and Remove liquidity (an Add of a pool that is not listed, or has a tagged token, asks for confirmation), and Positions lists the wallet's LP in open pools (/api/pools?open=1&lp=<mint>,... asks which mints are an open pool's LP, 20 at most). The same holds for concentrated pools anyone creates (the CLMM program): found and checked by the same loop (the address is the pool PDA, the vaults are the pool's ATAs, and (fee, spacing) is in the program's tier table, else it is stored as refused and never listed; the creator is the payer of its InitPool), listed by the same rule on the two vault balances, served from /api/clmm-pools, shown in the Pools table and Show all with the same tags, traded and provided from the range screen (/clmm?pool=...) pointed at that pool (with Swap anyway / Add anyway reviews for an unlisted or tagged one; Withdraw never asks), and Positions lists the wallet's positions in any pool. Off: the indexer does not look and makes no extra call; the server answers exactly as before; the app shows only the configured pools." },
  { name: "analytics-pools", description: "Analytics for every pool, not only the configured simple ones: the indexer follows the concentrated pools (the chains file's and, with open-pools on, the listed open ones) and the listed open simple pools into their own table (every pool from its first transaction), and /api/analytics adds them to the totals, the daily volume, fees and TVL, the lane split, the pool list and the recent activity (a pool that is not listed, or has an unverified or look-alike token, stays out), and each activity row names its wallet type, EVM or Solana. On for everyone only (a wallet list counts as off: the figures are the same for every viewer). Off: the indexer follows no extra pool and makes no extra call, and Analytics answers exactly as before." },
]);

const NAMES = FEATURES.map((f) => f.name);
const EVM = /^0x[0-9a-fA-F]{40}$/;
const SOLANA = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
// 40 hex chars with no 0 also pass SOLANA: almost surely an EVM address pasted without its 0x.
const BARE_HEX40 = /^[0-9a-fA-F]{40}$/;

/** The form a wallet is compared in: an EVM address lower-cased, a Solana key as it is. Null when it is neither. */
export function canonicalWallet(address) {
  if (typeof address !== "string") return null;
  if (EVM.test(address)) return address.toLowerCase();
  return SOLANA.test(address) ? address : null;
}

/**
 * Reads the ROME_DEX_FEATURES text. It never throws: what it cannot use is off, and `warnings` says why.
 * @param {string | undefined} raw
 * @param {readonly string[]} [known]
 * @returns {{ states: Record<string, "on" | "off" | string[]>, warnings: string[] }}
 */
export function parseFeatures(raw, known = NAMES) {
  /** @type {Record<string, "on" | "off" | string[]>} */
  const states = Object.fromEntries(known.map((n) => [n, "off"]));
  /** @type {string[]} */
  const warnings = [];
  if (!raw?.trim()) return { states, warnings: ["ROME_DEX_FEATURES is not set: every feature is off"] };
  let value;
  try { value = JSON.parse(raw); } catch { return { states, warnings: ["ROME_DEX_FEATURES is not valid JSON: every feature is off"] }; }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { states, warnings: ["ROME_DEX_FEATURES must be a JSON object: every feature is off"] };
  for (const [name, v] of Object.entries(value)) {
    if (!known.includes(name)) { warnings.push(`ROME_DEX_FEATURES names "${name}", which this build does not define: ignored`); continue; }
    if (v === "on" || v === "off") states[name] = v;
    else if (Array.isArray(v) && v.every((a) => canonicalWallet(a) !== null)) {
      states[name] = v.map((a) => canonicalWallet(a));
      for (const a of v) if (BARE_HEX40.test(a)) warnings.push(`ROME_DEX_FEATURES: "${name}" lists "${a}", 40 hex characters without 0x: kept as a Solana key, but it looks like an EVM address missing its 0x`);
    }
    else warnings.push(`ROME_DEX_FEATURES: "${name}" must be "on", "off" or a list of wallets (EVM addresses or Solana public keys): it is off`);
  }
  return { states, warnings };
}

/** SHA-256 hex of the canonical wallet (Web Crypto: the same call in the browser and in Node). */
export async function hashWallet(address) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalWallet(address) ?? address));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The state the page is served: wallets hashed, so the page does not list them. */
export async function serveFeatures(states) {
  const out = {};
  for (const f of FEATURES) {
    const s = states[f.name] ?? "off";
    out[f.name] = typeof s === "string" ? s : { wallets: await Promise.all(s.map(hashWallet)) };
  }
  return out;
}

/** Reads what /api/env served. Anything missing or malformed is off, so a bad answer never breaks the page. */
export function readServed(value) {
  const o = typeof value === "object" && value !== null ? value : {};
  const out = {};
  for (const f of FEATURES) {
    const v = o[f.name];
    const wallets = typeof v === "object" && v !== null ? v.wallets : undefined;
    out[f.name] = v === "on" ? "on" : Array.isArray(wallets) && wallets.every((h) => typeof h === "string") ? { wallets } : "off";
  }
  return out;
}

/** Whether a served state is on for a wallet, given the hash of its address (undefined: no wallet, or the hash is not ready yet). */
export const isOn = (state, walletHash) =>
  state === "on" || (typeof state === "object" && state !== null && walletHash !== undefined && state.wallets.includes(walletHash));

/** Whether a feature is plainly "on" in a server environment (a wallet list is not: it is a team rollout of something the server cannot tie to a viewer). Never throws. */
export const featureOn = (env, name) => parseFeatures(env?.ROME_DEX_FEATURES).states[name] === "on";

/** Whether a server serves a feature's routes: "on" or a wallet list (the server cannot tie a request to a viewer, so a team rollout still serves). Off, unset, an empty list or bad JSON: no. Never throws. */
export const featureServed = (env, name) => {
  const s = parseFeatures(env?.ROME_DEX_FEATURES).states[name];
  return s === "on" || (Array.isArray(s) && s.length > 0);
};
