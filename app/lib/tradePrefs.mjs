// The swap card's remembered tab (Market, Limit or DCA) and slippage. Kept in the browser's own storage, one versioned key per Rome chain,
// never a server and never tied to a wallet. Same rules as pickerPrefs.mjs: every storage access is guarded, a missing or throwing storage
// gives today's defaults, and each value is checked on read (the tab is one of the three, the slippage is inside what the settings accept).
import { DEFAULT_SLIPPAGE_BPS, MAX_SLIPPAGE_BPS, slippagePct } from "./quoteGuard.mjs";

export const TABS = ["market", "limit", "dca"];
export const DEFAULT_TAB = "market";

/** The storage key of a Rome chain. */
export const storageKey = (chainId) => `rome-dex:trade:v1:${chainId}`;

export const defaultPrefs = () => ({ tab: DEFAULT_TAB, slipBps: DEFAULT_SLIPPAGE_BPS });

const validTab = (t) => (TABS.includes(t) ? t : null);
const validBps = (n) => (Number.isInteger(n) && n >= 1 && n <= MAX_SLIPPAGE_BPS ? n : null);

/** The browser's localStorage, or null when there is none or the browser refuses it (private window, blocked site data). */
export function browserStorage() {
  try { return typeof window !== "undefined" ? window.localStorage : null; } catch { return null; }
}

/** What is saved for a chain and valid: the tab and the slippage, null for each that is missing or not valid (both when the storage is missing or throws). */
export function savedTradePrefs(storage, chainId) {
  const none = { tab: null, slipBps: null };
  if (!storage || !chainId) return none;
  try {
    const raw = storage.getItem(storageKey(chainId));
    if (!raw) return none;
    const p = JSON.parse(raw);
    if (!p || typeof p !== "object" || Array.isArray(p)) return none;
    return { tab: validTab(p.tab), slipBps: validBps(p.slipBps) };
  } catch {
    return none;
  }
}

/** The tab and slippage to use for a chain: what is saved, and today's default for each value that is not. */
export function loadTradePrefs(storage, chainId) {
  const saved = savedTradePrefs(storage, chainId), out = defaultPrefs();
  return { tab: saved.tab ?? out.tab, slipBps: saved.slipBps ?? out.slipBps };
}

/** Saves the given values over what is saved, writing only values that are valid. Returns false when nothing could be saved. */
export function saveTradePrefs(storage, chainId, patch) {
  if (!storage || !chainId) return false;
  try {
    const next = {};
    const old = savedTradePrefs(storage, chainId);
    const tab = validTab(patch?.tab) ?? old.tab, bps = validBps(patch?.slipBps) ?? old.slipBps;
    if (tab) next.tab = tab;
    if (bps) next.slipBps = bps;
    storage.setItem(storageKey(chainId), JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

const PRESET_BPS = { "0.1": 10, "0.5": 50, "1": 100 };

/** A slippage in basis points as the settings chip holds it: one of its presets, or Custom with the percentage as text. */
export function slipStateFromBps(bps) {
  const preset = Object.entries(PRESET_BPS).find(([, v]) => v === bps)?.[0];
  return preset ? { preset, custom: "" } : { preset: "custom", custom: slippagePct(bps) };
}
