// analyticsView.mjs: the small pure pieces of the Analytics screen (relative time, token amounts, the "what moved" line,
// the TVL series), kept apart from the page so node --test covers them.
const DAY = 86_400;

/** "just now", "3 min ago", "2 h ago", "5 d ago". */
export function relTime(thenSec, nowSec) {
  const s = Math.max(0, nowSec - thenSec);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < DAY) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / DAY)} d ago`;
}

/** A token amount with up to 4 significant digits and no trailing zeros: 10, 0.054, 1,235. */
export function fmtToken(n) {
  if (n == null || !Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { maximumSignificantDigits: 4 });
}

const amt = (n, sym) => `${fmtToken(n)} ${sym ?? ""}`.trim();

/** What an action moved, in words: "10 USDC → 0.054 SOL", "added 10 USDC + 0.05 SOL", "removed ...". Null for other kinds. */
export function describeAction(a) {
  if (a.kind === "swap") return `${amt(a.amountA, a.symbolA)} → ${amt(a.amountB, a.symbolB)}`;
  if (a.kind === "add_liquidity") return `added ${amt(a.amountA, a.symbolA)} + ${amt(a.amountB, a.symbolB)}`;
  if (a.kind === "remove_liquidity") return `removed ${amt(a.amountA, a.symbolA)} + ${amt(a.amountB, a.symbolB)}`;
  return null;
}

/** The same line as pieces, so the page can put a token mark beside each amount: { lead: "added ", sep: "→" | "+", legs: [{ text: "10", symbol: "USDC" }, ...] }. Null for other kinds. */
export function actionLegs(a) {
  const lead = a.kind === "add_liquidity" ? "added" : a.kind === "remove_liquidity" ? "removed" : "";
  if (a.kind !== "swap" && !lead) return null;
  return { lead, sep: a.kind === "swap" ? "→" : "+", legs: [{ text: fmtToken(a.amountA), symbol: a.symbolA ?? "" }, { text: fmtToken(a.amountB), symbol: a.symbolB ?? "" }] };
}

/** The pair text "USDC / SOL" as its two symbols; null when it is not two. */
export function pairSymbols(pair) {
  const parts = String(pair ?? "").split(" / ").map((s) => s.trim());
  return parts.length === 2 && parts[0] && parts[1] ? parts : null;
}

/** The swaps, adds and removes that went through, newest first as given. */
export function shownActions(recent) {
  return recent.filter((a) => a.status === "success" && describeAction(a) !== null);
}

/** The daily TVL series from its first known day: { start, values }, or null when fewer than two days have a value (one day is a dot, not a chart). */
export function tvlSeries(daily) {
  const first = daily.findIndex((v) => v != null);
  if (first < 0 || daily.length - first < 2) return null;
  return { start: first, values: daily.slice(first).map((v) => v ?? 0) };
}

/**
 * The TVL chart and headline. `live`: the figure the chart ends on; `headline`: the TVL tile (null when a simple pool's TVL is unknown). The tile is the simple pools plus the concentrated ones.
 * The chart's history counts the concentrated pools only when the answer says allPools, so then it ends on the full figure; before, on the simple pools' own.
 * A concentrated pool with an unpriced token has no TVL and counts nothing (the totals say partial); only an unreadable simple pool leaves the figure unknown.
 */
export function tvlChart(data) {
  const tvl = tvlSeries(data.dailyTvlUsd);
  const simpleKnown = data.pools.filter((p) => p.kind !== "clmm").every((p) => p.tvlUsd != null);
  const simple = simpleKnown ? data.totals.tvlUsd : null;
  const headline = simple == null ? null : simple + (data.totals.concentratedTvlUsd ?? 0);
  const live = data.allPools ? headline : simple;
  return { tvl, live, headline, values: tvl ? (live == null ? tvl.values : [...tvl.values.slice(0, -1), live]) : [] };
}

/** The wallet type of an action as a small mark: EVM or Solana, with the class that carries the lane's colour (--evm, --sol). Null for anything else. */
export function laneMark(lane) {
  if (lane === "evm") return { label: "EVM", cls: "evm" };
  if (lane === "solana") return { label: "Solana", cls: "sol" };
  return null;
}

/** Where an activity row's pool links: the page the answer names (a path of this site), else the pool page by id. */
export function actionHref(a) {
  return typeof a.href === "string" && /^\/[^/\\]/.test(a.href) ? a.href : `/pools/${a.poolId}`;
}

/** The UTC day, e.g. "Oct 1", of bucket `i` of a 30-day series that ends on the day of `generatedAt`. */
export function dayLabel(generatedAt, i, days = 30) {
  const t = (Math.floor(generatedAt / DAY) - (days - 1 - i)) * DAY * 1000;
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** True when there is nothing to show: no swap and no shown action. */
export function noTradesYet(data) {
  return !data || (data.totals.swapCount === 0 && shownActions(data.recent).length === 0);
}
