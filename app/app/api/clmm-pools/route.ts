// Open concentrated pools API: the concentrated pools anyone created, from the site database only (the indexer is the one reader of the chain). Off with the open-pools switch off:
// then the answer is an empty list and nothing is read. Counted per client on its own limiter (the same size as /api/pools has), so these reads never use up the budget of /api/pools.
//   GET /api/clmm-pools?chain=<id>&open=1                 the listed pools
//   GET /api/clmm-pools?chain=<id>&all=1&limit&offset      a page of the unlisted pools, { unlisted: { total, limit, offset, returned } }
//   GET /api/clmm-pools?chain=<id>&pool=<address>          the pool at that address (listed or not)     &pools=<a>,<b>  up to 20 of them
//   GET /api/clmm-pools?chain=<id>&creator=<address>       every pool one creator made, listed or not
import { NextResponse } from "next/server";
import { resolveChain } from "@/lib/chains/server.mjs";
import { openClmmRequest, CLMM_ADDRESSES_MAX } from "@/lib/server/openClmmBook.mjs";
import { openClmmBook, openServing, openClmmLimit } from "@/lib/server/openPools";
import { requestClient } from "@/lib/server/tokenApi.mjs";
import { errorResponse } from "@/lib/server/apiError";
import { instrumentRoute } from "@/lib/server/appMetrics.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

async function get(req: Request) {
  try {
    const url = new URL(req.url);
    const cfg = resolveChain(url.searchParams.get("chain"));
    const want = openClmmRequest(openServing(), url.searchParams);
    if (!want.include) return NextResponse.json({ ok: true, pools: [] }, { headers: NO_STORE });
    if (!openClmmLimit()(requestClient(req))) return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: NO_STORE });
    if (want.tooMany) return NextResponse.json({ error: `At most ${CLMM_ADDRESSES_MAX} pools` }, { status: 400, headers: NO_STORE });
    const book = openClmmBook();
    if (want.creator) return NextResponse.json({ ok: true, pools: await book.byCreator(cfg, want.creator) }, { headers: NO_STORE });
    if (want.addresses) return NextResponse.json({ ok: true, pools: await book.byAddresses(cfg, want.addresses) }, { headers: NO_STORE });
    await book.refresh(cfg);
    const listed = book.listed(cfg);
    if (!want.all) return NextResponse.json({ ok: true, pools: listed }, { headers: NO_STORE });
    const page = await book.unlisted(cfg, { limit: want.limit, offset: want.offset });
    return NextResponse.json({ ok: true, pools: [...listed, ...page.rows], unlisted: { total: page.total, limit: want.limit, offset: want.offset, returned: page.rows.length } }, { headers: NO_STORE });
  } catch (e: unknown) {
    return errorResponse(e, { ok: false });
  }
}

export const GET = instrumentRoute("/api/clmm-pools", get);
