// CLMM pools API — pure read, no signing, no Solana call: each configured pool's state, vault amounts and tick arrays come from the pool
// snapshot (the site database, filled by the indexer). 503 before the first snapshot or when it is stale.
import { NextResponse } from "next/server";
import { readSnapshot } from "@/lib/chain";
import { resolveChain } from "@/lib/chains/server.mjs";
import { decodePool, decodeTickArray } from "@/lib/clmm-quote";
import { clmmPoolsView } from "@/lib/server/clmmView.mjs";
import { errorResponse } from "@/lib/server/apiError";
import { instrumentRoute } from "@/lib/server/appMetrics.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function get(req: Request) {
  try {
    const cfg = resolveChain(new URL(req.url).searchParams.get("chain"));
    if (!cfg.clmm) return NextResponse.json({ ok: true, pools: [] });
    const snap = readSnapshot(cfg);
    return NextResponse.json({ ok: true, pools: clmmPoolsView(cfg.clmm.pools, snap.accounts, decodePool, decodeTickArray), snapshotAgeMs: snap.ageMs });
  } catch (e: unknown) {
    return errorResponse(e, { ok: false });
  }
}

export const GET = instrumentRoute("/api/clmm", get);
