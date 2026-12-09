// Pools API — pure read, no signing. Returns the pool snapshot (lib/server/poolSnapshot.mjs, about a second old) of the on-chain state for EVERY fee
// tier of the active chain's pairs (reserves, LP supply, accrued fees) so the
// Pools / Pool detail / Positions / Analytics screens can compute REAL TVL
// (reserves × oracle USD, done client-side). Realized volume / fees / APR /
// history come from the DEX indexer's database, served at /api/analytics (lib/analytics.ts).
import { NextResponse } from "next/server";
import { poolState, readSnapshot, tiersFor } from "@/lib/chain";
import { resolveChain } from "@/lib/chains/server.mjs";
import { readableTiers } from "@/lib/server/poolSnapshot.mjs";
import { openRequest, openPoolKey, LP_LOOKUP_MAX } from "@/lib/server/openBook.mjs";
import { openBook, openServing, openPoolsLimit } from "@/lib/server/openPools";
import { requestClient } from "@/lib/server/tokenApi.mjs";
import { poolRow, poolsBody, unlistedRow, lpRow } from "@/lib/server/poolsApi.mjs";
import { errorResponse } from "@/lib/server/apiError";
import { instrumentRoute } from "@/lib/server/appMetrics.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// With the open-pools switch on and ?open=1 (or ?all=1), listed open pools are in the list (read from the site database, never from the chain) and every row says where it
// came from and what its tokens are. ?pool=<address> (with open=1) adds the one unlisted pool at that address. ?all=1 adds the unlisted, non-hidden pools after them, a page at a time (?limit=, ?offset=), with no numbers.
// With the switch off, or without a flag, every flag is ignored and the answer is what it always was (lib/server/poolsApi.mjs).
async function get(req: Request) {
  try {
    const url = new URL(req.url);
    const cfg = resolveChain(url.searchParams.get("chain"));
    const want = openRequest(openServing(), url.searchParams);
    // The open-pools reads (open=1, all=1, pool=) count per client, as /api/token does; a request without them, or with the switch off, is not counted.
    if (want.include && !openPoolsLimit()(requestClient(req))) return NextResponse.json({ error: "Too many requests" }, { status: 429, headers: { "cache-control": "no-store" } });
    if (want.lp) {
      // The Positions page's lookup of a wallet's LP in open pools: which of these mints are the LP mint of an open pool (at most 20), answered from the database
      // with no numbers (the page reads each pool itself). It counted against the limiter above like every open-pools read.
      if (want.lp.tooMany) return NextResponse.json({ error: `At most ${LP_LOOKUP_MAX} mints` }, { status: 400, headers: { "cache-control": "no-store" } });
      const found = await openBook().byLp(cfg, want.lp.mints);
      return NextResponse.json({ ok: true, pools: found.map(lpRow), snapshotAgeMs: null, lp: { asked: want.lp.mints.length, found: found.length } }, { headers: { "cache-control": "no-store" } });
    }
    if (want.creator) {
      // The My pools view: every open pool one creator made, listed or not, from the database with no numbers (the page has the listed ones' numbers already). The creator
      // on each row is the one the indexer stored; the page checks it against the wallet itself.
      const made = await openBook().byCreator(cfg, want.creator);
      return NextResponse.json({ ok: true, pools: made.map(lpRow), snapshotAgeMs: null, creator: { address: want.creator, found: made.length } }, { headers: { "cache-control": "no-store" } });
    }
    const snap = readSnapshot(cfg); // 503 before the first good snapshot; the numbers are never zeros
    if (want.include) await openBook().refresh(cfg);
    // A pool that cannot be read is left out; the rest keep their numbers. Pools configured but none readable: 503. None configured: an empty list.
    const readable = readableTiers(tiersFor(cfg, want.include), snap);
    const rows = await Promise.all(readable.map(async (t) => poolRow(await poolState(cfg, t, snap), t, want.include)));
    let unlisted = null;
    const one = want.include && !want.all ? openPoolKey(url.searchParams) : null;
    if (one) {
      // The pool page's lookup of one unlisted pool by its address: one indexed read, in the same shape as a page.
      const rows1 = await openBook().unlistedOne(cfg, one);
      unlisted = { rows: rows1.map(unlistedRow), total: rows1.length, limit: 1, offset: 0 };
    } else if (want.all) {
      const page = await openBook().unlisted(cfg, want);
      unlisted = { rows: page.rows.map(unlistedRow), total: page.total, limit: want.limit, offset: want.offset };
    }
    return NextResponse.json(poolsBody({ rows, snapshotAgeMs: snap.ageMs, unlisted }));
  } catch (e: unknown) {
    return errorResponse(e, { ok: false });
  }
}

export const GET = instrumentRoute("/api/pools", get);
