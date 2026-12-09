import { NextResponse } from "next/server";
import { readChains } from "@/lib/chains/server.mjs";
import { publicChains } from "@/lib/chains/core.mjs";
import { instrumentRoute } from "@/lib/server/appMetrics.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// The answer as text, kept for the chains array readChains() last returned: that array is replaced when chains.yaml is reloaded
// (lib/chains/server.mjs), so a changed file is served from its next reload on, as before. The browser's answer is the same bytes.
let kept: { chains: unknown; body: string } | null = null;

async function get() {
  try {
    const chains = readChains();
    let answer = kept;
    if (!answer || answer.chains !== chains) answer = kept = { chains, body: JSON.stringify(publicChains(chains)) };
    return new NextResponse(answer.body, { headers: { "content-type": "application/json" } });
  } catch (e: unknown) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}

export const GET = instrumentRoute("/api/chains", get);
