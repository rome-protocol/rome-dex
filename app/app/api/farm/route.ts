// Farm API — pure read, no signing, no Solana call: the farm's totals come from the pool snapshot (the site database, filled
// by the indexer). 503 before the first snapshot or when it is stale. A user's own stake is read by the browser.
import { NextResponse } from "next/server";
import { readSnapshot } from "@/lib/chain";
import { resolveChain } from "@/lib/chains/server.mjs";
import { decodeFarm } from "@/lib/farmState.mjs";
import { errorResponse } from "@/lib/server/apiError";
import { instrumentRoute } from "@/lib/server/appMetrics.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function get(req: Request) {
  try {
    const cfg = resolveChain(new URL(req.url).searchParams.get("chain"));
    const address = cfg.dex?.farm?.farm;
    if (typeof address !== "string" || address === "") return NextResponse.json({ ok: true, farm: null });
    const snap = readSnapshot(cfg);
    const f = decodeFarm(snap.accounts.get(address) ?? null);
    const farm = f && {
      rewardPerSecond: f.rewardPerSecond.toString(), lastUpdateTs: f.lastUpdateTs.toString(),
      accRewardPerShare: f.accRewardPerShare.toString(), totalStaked: f.totalStaked.toString(),
    };
    return NextResponse.json({ ok: true, farm, snapshotAgeMs: snap.ageMs });
  } catch (e: unknown) {
    return errorResponse(e, { ok: false });
  }
}

export const GET = instrumentRoute("/api/farm", get);
