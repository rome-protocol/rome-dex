// The market of the swap card in the address bar: ?pair=tROME-SOL&dir=BtoA. A reload or a shared link opens the same market and
// direction; the default market and direction leave the address clean. Pure (the card reads and writes window.location itself).

/** { pairId, dir } from a query string, or null when it names no market of this chain. */
export function marketFromSearch(search, pairs) {
  const q = new URLSearchParams(search);
  const pairId = q.get("pair");
  if (!pairId || !pairs.some((p) => p.pairId === pairId)) return null;
  return { pairId, dir: q.get("dir") === "BtoA" ? "BtoA" : "AtoB" };
}

/** The query string (no "?") for a market, keeping the other parameters of `search`; "" when it is the default market and direction. */
export function searchForMarket(search, { pairId, dir }, defaultPairId) {
  const q = new URLSearchParams(search);
  if (pairId === defaultPairId && dir === "AtoB") { q.delete("pair"); q.delete("dir"); }
  else { q.set("pair", pairId); if (dir === "BtoA") q.set("dir", "BtoA"); else q.delete("dir"); }
  return q.toString();
}
