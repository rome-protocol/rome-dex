// The site's one book of open pools per server process, over the site database. The indexer writes the tables; this only reads them.
// With no database (local dev) the book is empty. The book lives on globalThis because Next.js can load this file twice (boot hook and routes).
import { analyticsDb } from "./analyticsDb.mjs";
import { createOpenBook, openPoolsServing, OPEN_POOLS_LIMIT } from "./openBook.mjs";
import { createOpenClmmBook } from "./openClmmBook.mjs";
import { createRateLimiter } from "./rateLimit.mjs";

const KEY = Symbol.for("rome-dex.open-book");
type Book = ReturnType<typeof createOpenBook>;

export function openBook(): Book {
  const g = globalThis as Record<symbol, unknown>;
  return (g[KEY] ??= createOpenBook({
    query: async (text: string, params: unknown[]) => {
      const db = analyticsDb();
      return db ? db.query(text, params) : { rows: [] };
    },
    log: (line: string) => console.warn(`[open-pools] ${line}`),
  })) as Book;
}

const CLMM_KEY = Symbol.for("rome-dex.open-clmm-book");
type ClmmBook = ReturnType<typeof createOpenClmmBook>;
/** The site's book of the concentrated pools anyone created (same database and tables; rows of the CLMM program). */
export function openClmmBook(): ClmmBook {
  const g = globalThis as Record<symbol, unknown>;
  return (g[CLMM_KEY] ??= createOpenClmmBook({
    query: async (text: string, params: unknown[]) => {
      const db = analyticsDb();
      return db ? db.query(text, params) : { rows: [] };
    },
    log: (line: string) => console.warn(`[open-pools] ${line}`),
  })) as ClmmBook;
}

const LIMIT_KEY = Symbol.for("rome-dex.open-pools-limit");
/** The per-client limit of the open-pools reads on /api/pools (?open=1, ?all=1, ?pool=), as /api/token has: allow(clientKey) is false once the client is over it. */
export function openPoolsLimit(): (key: string) => boolean {
  const g = globalThis as Record<symbol, unknown>;
  return (g[LIMIT_KEY] ??= createRateLimiter(OPEN_POOLS_LIMIT)) as (key: string) => boolean;
}

const CLMM_LIMIT_KEY = Symbol.for("rome-dex.open-clmm-limit");
/** The per-client limit of the reads of /api/clmm-pools: its own count, so the concentrated reads never use up the budget of /api/pools. */
export function openClmmLimit(): (key: string) => boolean {
  const g = globalThis as Record<symbol, unknown>;
  return (g[CLMM_LIMIT_KEY] ??= createRateLimiter(OPEN_POOLS_LIMIT)) as (key: string) => boolean;
}

let lastRaw: string | undefined;
let lastMode: "off" | "team" | "on" = "off";
/** The open-pools switch as the server sees it: "on", "team" (wallet list) or "off". Read from ROME_DEX_FEATURES; parsed again only when the text changes. */
export function openServing(): "off" | "team" | "on" {
  const raw = process.env.ROME_DEX_FEATURES;
  if (raw !== lastRaw) { lastRaw = raw; lastMode = openPoolsServing(process.env) as "off" | "team" | "on"; }
  return lastMode;
}
