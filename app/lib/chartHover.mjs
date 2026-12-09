// chartHover.mjs — which point of a canvas chart the pointer is over.

/** Index of the point under `x` (pixels from the chart's left edge), or -1 when none.
 *  "bars": n equal slots between the padding. "area": n points spread from edge to edge (one point sits in the middle). */
export function hoverIndex(x, width, n, pad, kind) {
  if (!(n > 0) || !(width > 0) || x < 0 || x > width) return -1;
  const inner = Math.max(1, width - pad * 2);
  const i = kind === "bars" ? Math.floor(((x - pad) / inner) * n) : n === 1 ? 0 : Math.round(((x - pad) / inner) * (n - 1));
  return Math.min(n - 1, Math.max(0, i));
}

/** Left edge for a tooltip `tipWidth` wide centred on `centre`, kept inside a chart `width` wide. */
export function tipLeft(centre, tipWidth, width) {
  return Math.max(0, Math.min(width - tipWidth, centre - tipWidth / 2));
}
