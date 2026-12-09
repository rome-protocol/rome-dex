// CLMM positions API — pure read, no signing. The concentrated-pool positions a wallet owns on the chain (the Solana wallet, or
// the EVM wallet's external_auth PDA), so Positions lists them on any browser, not only the one that opened them.
//   GET /api/clmm-positions?chain=<chainId>&owner=<base58>  →  { bands: { pool, lower, upper }[] }
// Off with the clmm switch off (404). Counted per client, and the answer per owner is kept for a few seconds and shared by callers that arrive meanwhile (settings: OWNER_READ_*).
import { NextResponse } from "next/server";
import { resolveChain } from "@/lib/chains/server.mjs";
import { errorResponse } from "@/lib/server/apiError";
import { instrumentRoute } from "@/lib/server/appMetrics.mjs";
import { routedCall } from "@/lib/server/solanaRpc.mjs";
import { findClmmBands, ClmmPositionsRequestError } from "@/lib/server/clmmPositionsRoute.mjs";
import { ownerRead } from "@/lib/server/ownerReads";
import { requestClient } from "@/lib/server/tokenApi.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

async function get(req: Request) {
  try {
    const guard = ownerRead("clmm");
    const refused = guard.gate(requestClient(req));
    if (refused) return NextResponse.json({ error: refused.error }, { status: refused.status, headers: NO_STORE });
    const url = new URL(req.url);
    const cfg = resolveChain(url.searchParams.get("chain"));
    const owner = url.searchParams.get("owner");
    const bands = await guard.read(`${cfg.chainId}:${owner}`, () => findClmmBands({ inHouseUrl: cfg.solanaRpc, program: cfg.clmm?.program, owner, call: routedCall }));
    return NextResponse.json({ bands }, { headers: NO_STORE });
  } catch (e: unknown) {
    if (e instanceof ClmmPositionsRequestError) return NextResponse.json({ error: e.message }, { status: 400, headers: NO_STORE });
    return errorResponse(e);
  }
}

export const GET = instrumentRoute("/api/clmm-positions", get);
