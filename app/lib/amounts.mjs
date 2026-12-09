// amounts.mjs — pure amount parsing and formatting shared by the trade screens
// (swap now, liquidity next). Amounts are raw smallest-unit BigInt values.
// Two rules live here:
//   * a value PUT INTO an input is always plain: no thousands commas, every
//     decimal the token has (fmtPlain). Display text (fmtShort, lib/format.ts
//     fmtRaw) never goes back into an input.
//   * a value READ FROM an input accepts grouping commas (parseHuman), so a
//     pasted "1,234.5" is 1234.5 and a check is never skipped because the text
//     did not parse.
// (Not named amounts.ts alongside; see txWait.mjs.)

/** Human text -> raw BigInt. Accepts grouping commas and spaces. null when it is not a plain number. */
export function parseHuman(s, dec) {
  if (typeof s !== "string") return null;
  const t = s.replace(/[,\s]/g, "");
  if (t === "" || t === ".") return null;
  if (!/^\d*\.?\d*$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  try {
    const fracPadded = frac.slice(0, dec).padEnd(dec, "0");
    return BigInt(whole || "0") * 10n ** BigInt(dec) + BigInt(fracPadded || "0");
  } catch {
    return null;
  }
}

/** Raw -> plain decimal text: no grouping, every decimal the token has, trailing zeros trimmed. 0 -> "0". */
export function fmtPlain(raw, dec) {
  if (raw == null || raw === "") return "";
  let n;
  try { n = typeof raw === "bigint" ? raw : BigInt(raw); } catch { return ""; }
  const neg = n < 0n;
  if (neg) n = -n;
  const base = 10n ** BigInt(dec);
  const whole = n / base;
  const frac = dec > 0 ? (n % base).toString().padStart(dec, "0").replace(/0+$/, "") : "";
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

/** Raw -> short text for the screen, at most `maxFrac` decimals, ungrouped.
 *  round "down" (a balance you have) or "up" (an amount something may take), so
 *  the text never promises more than there is nor hides part of a cost. */
export function fmtShort(raw, dec, maxFrac = 6, round = "down") {
  if (raw == null || raw === "") return "—";
  let n;
  try { n = typeof raw === "bigint" ? raw : BigInt(raw); } catch { return "—"; }
  if (dec > maxFrac) {
    const step = 10n ** BigInt(dec - maxFrac);
    n = round === "up" ? ((n + step - 1n) / step) * step : (n / step) * step;
  }
  return fmtPlain(n, dec);
}

/** Raw -> plain text with at most `sig` significant digits, rounded down (a derived box and a preview stay readable:
 *  0.626578036 -> "0.626578"; whole numbers keep every integer digit). round "up": the same cut, stepped up when anything was cut
 *  (for an amount that will be taken). */
export function fmtSig(raw, dec, sig = 6, round = "down") {
  let t = fmtPlain(raw, dec);
  if (t === "") return "";
  if (round === "up") {
    // An amount that will be TAKEN never shows less than it is: cut at the same place, then step up when anything was cut.
    const cut = fmtSig(raw, dec, sig);
    if (cut === t) return cut;
    // The cut's place comes from the digits, not from the cut text: its trailing zeros are stripped (0.0500000 -> 0.05).
    const [w, fr = ""] = t.split(".");
    const keep = Math.min(fr.length, w !== "0" ? Math.max(0, sig - w.length) : fr.match(/^0*/)[0].length + sig);
    const step = 10n ** BigInt(dec - keep);
    const n = BigInt(raw);
    return fmtPlain(((n + step - 1n) / step) * step, dec);
  }
  const [whole, frac = ""] = t.split(".");
  if (!frac) return whole;
  if (whole !== "0") {
    const room = sig - whole.length;
    if (room <= 0) return whole;
    const f = frac.slice(0, room).replace(/0+$/, "");
    return f ? `${whole}.${f}` : whole;
  }
  const lead = frac.match(/^0*/)[0].length;
  const f = frac.slice(0, lead + sig).replace(/0+$/, "");
  return f ? `0.${f}` : "0";
}
