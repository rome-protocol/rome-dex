// pairName.mjs: one order for a pair's name on the browse screens: the quote token last (USDC, else SOL), so the same market reads
// "SOL / USDC" in every table and "1 SOL = 93 USDC" follows from it. Equal ranks keep the order given.
const RANK = { USDC: 2, WUSDC: 2, SOL: 1, WSOL: 1 };
const rank = (s) => RANK[s] ?? 0;

/** [first, second]: the token that is priced in the other comes first. */
export function pairOrder(a, b) {
  return rank(b) < rank(a) ? [b, a] : [a, b];
}

/** "SOL / USDC". */
export function pairLabel(a, b) {
  const [x, y] = pairOrder(a, b);
  return `${x} / ${y}`;
}

/** The price line for a pair named by pairLabel: "1 SOL = 93.02 USDC". `priceOfB` is how many B one A is worth; the line is turned round when the name puts B first. */
export function priceLine(a, b, priceOfB, fmt) {
  if (!(priceOfB > 0) || !Number.isFinite(priceOfB)) return "";
  const [first] = pairOrder(a, b);
  return first === a ? `1 ${a} = ${fmt(priceOfB)} ${b}` : `1 ${b} = ${fmt(1 / priceOfB)} ${a}`;
}
