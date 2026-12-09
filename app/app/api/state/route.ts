import { NextResponse } from "next/server";
import { poolState } from "@/lib/chain";
import { resolveChain } from "@/lib/chains/server.mjs";
import { errorResponse } from "@/lib/server/apiError";
import { instrumentRoute } from "@/lib/server/appMetrics.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function get(req: Request) {
  try {
    const cfg = resolveChain(new URL(req.url).searchParams.get("chain"));
    return NextResponse.json({ available: true, ...(await poolState(cfg)) });
  } catch (e: unknown) {
    // Not ready is a 503; any other failure keeps the 200 this route has always answered with.
    return errorResponse(e, { available: false }, 200);
  }
}

export const GET = instrumentRoute("/api/state", get);
