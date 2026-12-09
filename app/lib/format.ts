// Shared display formatters. Amounts are raw smallest-unit BigInt strings.

/** Raw smallest-unit → trimmed human string, `sigfigs` fractional digits max. */
export function fmtRaw(raw: string | bigint | undefined | null, dec: number, sigfigs = 4): string {
  if (raw == null || raw === "") return "—";
  try {
    const n = typeof raw === "bigint" ? raw : BigInt(raw);
    const base = 10n ** BigInt(dec);
    const whole = n / base;
    const frac = (n % base).toString().padStart(dec, "0").slice(0, sigfigs).replace(/0+$/, "");
    return frac ? `${grp(whole)}.${frac}` : grp(whole);
  } catch {
    return "—";
  }
}

/** Raw smallest-unit → Number of whole tokens. */
export function rawToNum(raw: string | bigint | undefined | null, dec: number): number {
  if (raw == null || raw === "") return 0;
  try {
    const n = typeof raw === "bigint" ? raw : BigInt(raw);
    return Number(n) / 10 ** dec;
  } catch {
    return 0;
  }
}

/** Thousands-grouped integer bigint. */
function grp(v: bigint): string {
  return v.toLocaleString("en-US");
}

/** Table USD, one rule for every figure of the browse screens: two decimals under $1,000, then compact with one decimal ($1.7K, $17.4K, $2.41M). */
export function fmtUsd(v: number): string {
  if (!Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  if (abs >= 999_950) return `$${(v / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `$${(v / 1_000).toFixed(1)}K`;
  if (abs > 0 && abs < 0.01) return "<$0.01";
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Compact count, e.g. 1.20M, 16,004. */
export function fmtCompact(v: number): string {
  if (!Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${(v / 1_000).toFixed(1)}K`;
  return v.toLocaleString("en-US", { maximumFractionDigits: abs < 10 ? 3 : 0 });
}

/** A token amount (a pool reserve): keeps its decimals below 1,000 (26.29 stays 26.29), compact from a million. */
export function fmtAmount(v: number): string {
  if (!Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  return v.toLocaleString("en-US", { maximumFractionDigits: abs >= 1000 ? 2 : abs >= 1 ? 4 : 6 });
}

/** A pool share in percent: a tiny stake reads "<0.01%", never "0.0000%". */
export function fmtShare(pct: number): string {
  if (!Number.isFinite(pct) || pct <= 0) return "0%";
  return pct < 0.01 ? "<0.01%" : `${pct.toFixed(2)}%`;
}

export function fmtPct(v: number, digits = 1): string {
  if (!Number.isFinite(v)) return "—";
  return `${v.toFixed(digits)}%`;
}

// The length of a headline figure, for the theme's big numerals: the font shrinks so a long figure fits its tile (theme.css, --n).
export const figStyle = (text: string): React.CSSProperties => ({ "--n": text.length } as React.CSSProperties);
