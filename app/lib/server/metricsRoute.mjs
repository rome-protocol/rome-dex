// The answer behind GET /api/metrics. Not public: it answers a plain 404 unless the
// request carries "Authorization: Bearer <token>" matching ROME_DEX_METRICS_TOKEN. With that setting unset or empty it
// always answers 404. The token is compared in constant time. No Next.js imports, so node --test can pin it.
import { createHash, timingSafeEqual } from "node:crypto";
import { renderMetrics, setIndexerLag, setSnapshotAges, setUnresolved } from "./appMetrics.mjs";

const NO_STORE = { "cache-control": "no-store" };
const sha = (s) => createHash("sha256").update(s).digest();

/** True when the Authorization header is exactly "Bearer <token>". Both sides are hashed so the compare takes the same time for any input. */
export function bearerMatches(header, token) {
  if (!token || typeof header !== "string") return false;
  const m = /^Bearer (.+)$/.exec(header);
  const given = m ? m[1] : "";
  const equal = timingSafeEqual(sha(given), sha(token));
  return Boolean(m) && equal;
}

/**
 * @param {{ authorization: string | null, token: string | undefined, getAges: () => Record<string, number | null>, getLag?: () => number | null | undefined, getUnresolved?: () => Record<string, number> | null | undefined }} a
 *   getAges, getLag and getUnresolved are only called once the token matched. getLag is the last known indexer lag in seconds,
 *   getUnresolved the last known count of unresolved actions by reason.
 * @returns {{ status: number, body: string, headers: Record<string, string> }}
 */
export function serveMetrics({ authorization, token, getAges, getLag, getUnresolved }) {
  // A token read from a secret file often ends in a newline; header values never do, so trim it.
  if (!bearerMatches(authorization, token?.trim())) return { status: 404, body: "Not found", headers: { ...NO_STORE, "content-type": "text/plain; charset=utf-8" } };
  try { setSnapshotAges(getAges()); } catch { setSnapshotAges({}); } // no snapshot numbers rather than old ones; the rest is still served
  try { setIndexerLag(getLag?.()); } catch { setIndexerLag(null); }
  try { setUnresolved(getUnresolved?.()); } catch { /* left out */ }
  return { status: 200, body: renderMetrics(), headers: { ...NO_STORE, "content-type": "text/plain; version=0.0.4; charset=utf-8" } };
}
