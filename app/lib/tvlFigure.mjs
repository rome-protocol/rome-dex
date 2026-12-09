// tvlFigure.mjs: how a TVL reads on every screen. It is PRICED VALUE (lib/poolTvl.mjs): a pool with an unpriced token shows its priced value with a "partial"
// marker and names that token ("$840 · mSOL unpriced"); the tooltip gives the token quantities. Pure, apart from React.
import { fmtSig } from "./amounts.mjs";

/**
 * @param {{ usd: number, partial: boolean, unpriced: string | null } | null} info the pool's priced value (null: no figure)
 * @param {(usd: number) => string} fmtUsd the screen's dollar format
 * @returns {{ text: string, partial: boolean, note: string | null, label: string }} `text` the figure, `note` the marker line ("partial · mSOL unpriced"), `label` both on one line
 */
export function tvlFigure(info, fmtUsd) {
  if (!info) return { text: "—", partial: false, note: null, label: "—" };
  const text = fmtUsd(info.usd);
  if (!info.partial) return { text, partial: false, note: null, label: text };
  return {
    text, partial: true,
    note: info.unpriced ? `partial · ${info.unpriced} unpriced` : "partial",
    label: `${text} · ${info.unpriced ? `${info.unpriced} unpriced` : "partial"}`,
  };
}

/**
 * The priced value of a row that carries the listing's figure and no reserves (an unlisted open pool): `listing.tvlUsd` is already the priced value; the unpriced side is
 * named from the prices the screen holds. Exactly one priced side: partial. Both, or neither held yet (prices still loading): shown as it is.
 * @param {any} row
 * @param {(row: any, side: "A" | "B") => number | null | undefined} sidePrice
 */
export function listingTvlInfo(row, sidePrice) {
  const usd = row?.listing?.tvlUsd;
  if (typeof usd !== "number") return null;
  const a = sidePrice(row, "A"), b = sidePrice(row, "B");
  const has = (p) => typeof p === "number" && p > 0;
  if (has(a) && !has(b)) return { usd, partial: true, unpriced: row.symbolB };
  if (has(b) && !has(a)) return { usd, partial: true, unpriced: row.symbolA };
  return { usd, partial: false, unpriced: null };
}

const grouped = (t) => { const [w, f] = t.split("."); return `${w.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${f ? `.${f}` : ""}`; };

/** "26.29 SOL + 8,236 mSOL": the tooltip of a TVL, or null when the reserves are not known. */
export function tvlQuantities({ reserveA, reserveB, decimalsA, decimalsB, symbolA, symbolB }) {
  if (reserveA == null || reserveB == null) return null;
  return `${grouped(fmtSig(BigInt(reserveA), decimalsA))} ${symbolA} + ${grouped(fmtSig(BigInt(reserveB), decimalsB))} ${symbolB}`;
}

/** A total is partial when any counted entry is. */
export const partialHeadline = (entries) => entries.some((e) => e.partial === true);
