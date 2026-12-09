// POST /rpc: the browser's Solana RPC. The page calls its own origin; this handler applies the request
// rules in lib/server/rpcRoute.mjs and sends the call upstream through the routed Solana RPC (a point read or a send to our own node first, then Helius, then QuickNode;
// anything else to the hosted endpoints only). It never reveals an upstream address, and it is never cached.
// The chain comes from ?chain=<chainId> (the browser adds it); without it the first served chain answers.
import { readChains, resolveChain } from "@/lib/chains/server.mjs";
import { instrumentRoute } from "@/lib/server/appMetrics.mjs";
import { openServing } from "@/lib/server/openPools";
import { handleRpc, MAX_BODY_BYTES, sendablePrograms } from "@/lib/server/rpcRoute.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const HEADERS = { "content-type": "application/json", "cache-control": "no-store" };
const fail = (status: number, code: number, message: string, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code, message } }), { status, headers: { ...HEADERS, ...extra } });

/** Reads the body, stopping once it is over the limit so a large upload is never held in memory. Null: too large. */
async function readLimited(req: Request): Promise<string | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return null;
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function post(req: Request) {
  let inHouseUrl: string;
  let programs: ReadonlySet<string>;
  try {
    const chainId = new URL(req.url).searchParams.get("chain");
    inHouseUrl = resolveChain(chainId).solanaRpc;
    programs = sendablePrograms(readChains());
  } catch {
    return fail(400, -32600, "unknown chain");
  }
  const bodyText = await readLimited(req);
  if (bodyText === null) return fail(413, -32600, "request is too large");
  const out = await handleRpc({ bodyText, inHouseUrl, programs, signal: req.signal, holdingsOn: openServing() !== "off" });
  const body = typeof out.body === "string" ? out.body : JSON.stringify(out.body);
  return new Response(body, { status: out.status, headers: { ...HEADERS, ...out.headers } });
}

export const POST = instrumentRoute("/rpc", post);

export const OPTIONS = instrumentRoute("/rpc", () =>
  new Response(null, { status: 204, headers: { allow: "POST, OPTIONS", "cache-control": "no-store" } }));

export const GET = instrumentRoute("/rpc", () => fail(405, -32600, "use POST", { allow: "POST, OPTIONS" }));
