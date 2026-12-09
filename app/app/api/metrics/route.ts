// GET /api/metrics: the app's own metrics in the Prometheus text format, for the scraper. Not public: it
// answers 404 unless the request carries "Authorization: Bearer <ROME_DEX_METRICS_TOKEN>", and always 404 while that
// setting is unset. Never cached. The rules and the metric list are in lib/server/metricsRoute.mjs and appMetrics.mjs.
import { snapshotAges } from "@/lib/chain";
import { lastIndexerLag, lastUnresolved } from "@/lib/server/indexerLag.mjs";
import { serveMetrics } from "@/lib/server/metricsRoute.mjs";
import { instrumentRoute } from "@/lib/server/appMetrics.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function get(req: Request) {
  const out = serveMetrics({ authorization: req.headers.get("authorization"), token: process.env.ROME_DEX_METRICS_TOKEN, getAges: snapshotAges, getLag: lastIndexerLag, getUnresolved: lastUnresolved });
  return new Response(out.body, { status: out.status, headers: out.headers });
}

export const GET = instrumentRoute("/api/metrics", get);
