// openClmmPositions.mjs: Positions lists the concentrated positions a wallet owns in ANY pool, not only the chain's configured ones. The server route finds the wallet's positions in
// the whole CLMM program (lib/server/clmmPositionsRoute.mjs); this decides which pools beyond the configured ones get a section and what each is read from. Apart from React.
import { clmmMyPoolOf, clmmWhy } from "./openClmm.mjs";

/**
 * @param {{ configured: string[], discovered: string[], device: { kind: string, pool: string }[], book: any[] }} a
 *   configured: the chain's configured pools; discovered: the pools the wallet holds a position in; device: this device's created or found pools; book: the open rows for the discovered pools
 * @returns {{ pools: any[], missing: string[] }} pools: one concentrated MyPool per extra pool (the book's row wins over the device's entry); missing: discovered pools nothing here can name yet
 */
export function extraPositionPools({ configured, discovered, device, book }) {
  const cfg = new Set(configured);
  const byPool = new Map();
  for (const e of device) if (e.kind === "clmm" && !cfg.has(e.pool)) byPool.set(e.pool, e);
  const missing = [];
  const rows = new Map(book.filter((r) => r && r.kind === "clmm").map((r) => [r.pool, r]));
  for (const pool of new Set(discovered)) {
    if (cfg.has(pool)) continue;
    const row = rows.get(pool);
    if (row && clmmWhy(row) === null) byPool.set(pool, clmmMyPoolOf(row));
    else if (!byPool.has(pool)) missing.push(pool);
  }
  // a device pool the book also holds takes the book's facts (its symbols and decimals are the indexer's)
  for (const [pool, row] of rows) if (byPool.has(pool) && clmmWhy(row) === null) byPool.set(pool, clmmMyPoolOf(row));
  return { pools: [...byPool.values()], missing };
}
