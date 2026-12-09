// GET /api/token?chain=<chainId>&mint=<mint> -> { mint, symbol, name, source, logo }: who one token is (and `verified` when the open-pools switch is on). Order: the registry by mint, then Jupiter's
// verified list by mint, then the mint's own on-chain metadata; `logo` says whether /api/token/logo has an image. 404 when the address is not a token, 503 when nothing answered.
import { NextResponse } from "next/server";
import { resolveChain } from "@/lib/chains/server.mjs";
import { instrumentRoute } from "@/lib/server/appMetrics.mjs";
import { failureStatus, identityBody, requestClient, tokenApi } from "@/lib/server/tokenApi.mjs";
import { openServing } from "@/lib/server/openPools";
import { configuredMintSymbols } from "@/lib/priceByMint.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function get(req: Request) {
  const api = tokenApi();
  if (!api.identityLimit(requestClient(req))) return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "cache-control": "no-store" } });
  const params = new URL(req.url).searchParams;
  try {
    const chain = resolveChain(params.get("chain"));
    const id = await api.service.identity(chain, params.get("mint") ?? "");
    return NextResponse.json(identityBody(id, openServing() !== "off", configuredMintSymbols(chain)), { headers: { "cache-control": "public, max-age=60" } });
  } catch (e) {
    const status = failureStatus(e);
    return NextResponse.json({ error: status === 404 ? "Not a token" : "Could not read the token" }, { status, headers: { "cache-control": "no-store" } });
  }
}

export const GET = instrumentRoute("/api/token", get);
