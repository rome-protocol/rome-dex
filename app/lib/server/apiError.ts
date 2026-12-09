// How an API route answers when something failed. Every error text goes through the URL scrub, so an upstream address
// (and the key inside it) never reaches a browser. The status says whether to retry: 503 when the pool snapshot is not
// ready or no Solana node could answer, 429 when the server is at its own call limit, 500 for anything else.
import { NextResponse } from "next/server";
import { RpcRouteError, safeErrorMessage } from "./solanaRpc.mjs";
import { SnapshotUnavailableError } from "./poolSnapshot.mjs";

export function errorStatus(e: unknown, fallback = 500): number {
  if (e instanceof SnapshotUnavailableError) return 503;
  if (e instanceof RpcRouteError) return e.code === "busy" ? 429 : 503;
  return fallback;
}

/** `shape` holds the fields the route's error answer has always carried, such as { ok: false }. */
export function errorResponse(e: unknown, shape: Record<string, unknown> = {}, fallbackStatus = 500) {
  return NextResponse.json({ ...shape, error: safeErrorMessage(e) }, { status: errorStatus(e, fallbackStatus), headers: { "cache-control": "no-store" } });
}
