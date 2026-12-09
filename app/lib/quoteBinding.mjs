// A quote is only good for the exact (pool, direction, raw amount) it was read for. The inline trade holds the quote together with its key and
// uses it only while the key of the screen is the same, so during the debounce after a change, or when a late answer arrives for an older input,
// no send can pair the new amount with an old minimum out.

/** The key of what a quote is for. `raw` is the typed amount in the input token's base units. */
export function quoteKey(pool, dir, raw) {
  return `${pool}|${dir}|${raw}`;
}

/** The held `{ key, quote }` when its key is the key of the screen now, else null. */
export function boundQuote(held, key) {
  return held && held.key === key ? held.quote : null;
}
