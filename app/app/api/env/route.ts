// The per-environment settings that differ at runtime, served when the page is opened. Everything here is public: it goes to
// the browser. ROME_DEX_FEATURES is read when the request arrives (not at build time), so one image serves every environment.
import { parseFeatures, serveFeatures } from "@/lib/features.mjs";
import { instrumentRoute } from "@/lib/server/appMetrics.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let warned: string | null = null; // null: nothing read yet, so a missing setting still logs once
// The answer as text for the setting it was made from. The setting is still read on every request, so a changed value is served at once;
// only the parsing and the wallet hashing are skipped while it is the same.
let kept: { raw: string | undefined; body: string } | null = null;

async function get() {
  const raw = process.env.ROME_DEX_FEATURES;
  if (!kept || kept.raw !== raw) {
    const { states, warnings } = parseFeatures(raw);
    if (warned !== (raw ?? "")) { warned = raw ?? ""; for (const w of warnings) console.warn(w); } // once per value, not once per page view
    kept = { raw, body: JSON.stringify({ features: await serveFeatures(states) }) }; // wallets are hashed: the page does not list them
  }
  return new Response(kept.body, { headers: { "cache-control": "no-store", "content-type": "application/json" } });
}

export const GET = instrumentRoute("/api/env", get);
