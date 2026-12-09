// GET /api/tokens?chain=<chainId> -> { tokens: [{ mint, symbol, name, logo }] }: who each token of the chain's pools is, read from the
// registry by mint (on-chain metadata when the registry has no entry). `logo` says whether /api/token/logo has an image for it.
import { NextResponse } from "next/server";
import { resolveChain } from "@/lib/chains/server.mjs";
import { knownTokens } from "@/lib/knownTokens";
import { instrumentRoute } from "@/lib/server/appMetrics.mjs";
import { configuredIdentities, requestClient, tokenApi } from "@/lib/server/tokenApi.mjs";
import { openServing } from "@/lib/server/openPools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function get(req: Request) {
  const api = tokenApi();
  if (!api.identityLimit(requestClient(req))) return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "cache-control": "no-store" } });
  try {
    const chain = resolveChain(new URL(req.url).searchParams.get("chain"));
    const tokens = await configuredIdentities(chain, knownTokens(chain), api.service, openServing() !== "off");
    return NextResponse.json({ tokens }, { headers: { "cache-control": "public, max-age=60" } });
  } catch {
    return NextResponse.json({ error: "Could not read the tokens" }, { status: 500, headers: { "cache-control": "no-store" } });
  }
}

export const GET = instrumentRoute("/api/tokens", get);
