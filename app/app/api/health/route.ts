// Health check: is the process up, and is every served chain's pool data fresh (the indexer's read in the site database)? Used by the container
// health check and the probes. 200 when every snapshot is at most 10 s old, 503 with a plain reason
// otherwise. It also reports the indexer's lag, which never turns it into a 503. It never holds an upstream address and is never cached.
import { snapshotAges } from "@/lib/chain";
import { buildHealth } from "@/lib/server/health.mjs";
import { poolSource } from "@/lib/server/poolSnapshot.mjs";
import { indexerLagForHealth } from "@/lib/server/indexerLag.mjs";
import { safeErrorMessage } from "@/lib/server/solanaRpc.mjs";
import { instrumentRoute } from "@/lib/server/appMetrics.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

function get() {
  try {
    const { status, body } = buildHealth(snapshotAges(), undefined, indexerLagForHealth(), poolSource());
    return Response.json(body, { status, headers: NO_STORE });
  } catch (e: unknown) {
    return Response.json(
      { ok: false, reason: `health check failed: ${safeErrorMessage(e)}`, poolSource: poolSource(), chains: {}, indexer: null },
      { status: 503, headers: NO_STORE },
    );
  }
}

export const GET = instrumentRoute("/api/health", get);
