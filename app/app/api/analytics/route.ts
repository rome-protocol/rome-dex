// Analytics API: pure read, no signing. The numbers come from the DEX indexer's database: totals and
// per-pool volume and fees for 24 h, 7 d and 30 d, 30 UTC daily buckets of volume, fees and TVL, the lane split and the
// 50 most recent actions. Nothing here scans the chain. Cached 60 s per chain in this process (lib/analytics.ts).
// Without ROME_DEX_DATABASE_URL (local dev) it answers 503 with a plain message.
import { NextResponse } from "next/server";
import { AnalyticsNoDatabaseError, AnalyticsUnavailableError, getAnalytics } from "@/lib/analytics";
import { resolveChain } from "@/lib/chains/server.mjs";
import { safeErrorMessage } from "@/lib/server/solanaRpc.mjs";
import { instrumentRoute } from "@/lib/server/appMetrics.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function get(req: Request) {
  try {
    const cfg = resolveChain(new URL(req.url).searchParams.get("chain"));
    return NextResponse.json(await getAnalytics(cfg));
  } catch (e: unknown) {
    if (e instanceof AnalyticsUnavailableError) return NextResponse.json({ ok: false, error: e.message, noDatabase: e instanceof AnalyticsNoDatabaseError }, { status: 503 });
    return NextResponse.json({ ok: false, error: safeErrorMessage(e) }, { status: 500 });
  }
}

export const GET = instrumentRoute("/api/analytics", get);
