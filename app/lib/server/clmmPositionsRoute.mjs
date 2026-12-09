// clmmPositionsRoute.mjs — GET /api/clmm-positions?chain=<id>&owner=<base58>: the concentrated-pool positions a wallet owns,
// read from the chain on the server, so Positions and the range screen list them on any browser or device (not only the one
// that opened them). The browser's own RPC refuses getProgramAccounts, so the account-index read lives here, behind the routed
// Solana RPC, like /api/orders. No Next.js imports, so node --test can pin it.

import { isAddress } from "@solana/kit";
import { PublicKey } from "@solana/web3.js";
import { kindOf, routedCall, RpcRouteError } from "./solanaRpc.mjs";

/** Position account (clmm state.rs): byte 0 initialised, 1 bump, 2..34 pool, 34..66 owner, 66 tickLower (i32), 70 tickUpper (i32); 138 bytes. */
export const POSITION_LEN = 138;
const OWNER_OFFSET = 34;
const HEAD_LEN = 74;

export class ClmmPositionsRequestError extends Error {
  constructor(message) { super(message); this.name = "ClmmPositionsRequestError"; }
}

/**
 * The bands (pool address and tick pair) of the positions `owner` holds in the program `program`.
 * Throws ClmmPositionsRequestError for a bad owner or program, RpcRouteError when no upstream could answer.
 * @param {{ inHouseUrl: string, program: unknown, owner: unknown, call?: typeof routedCall, signal?: AbortSignal }} p
 * @returns {Promise<{ pool: string, lower: number, upper: number }[]>}
 */
export async function findClmmBands({ inHouseUrl, program, owner, call = routedCall, signal }) {
  if (typeof owner !== "string" || !isAddress(owner)) throw new ClmmPositionsRequestError("owner must be a Solana address");
  if (typeof program !== "string" || !isAddress(program)) throw new ClmmPositionsRequestError("this chain has no concentrated pools");
  const body = JSON.stringify({
    jsonrpc: "2.0", id: 1, method: "getProgramAccounts",
    params: [program, { encoding: "base64", dataSlice: { offset: 0, length: HEAD_LEN }, filters: [{ dataSize: POSITION_LEN }, { memcmp: { offset: OWNER_OFFSET, bytes: owner } }] }],
  });
  const { text } = await call(inHouseUrl, body, { signal, kind: kindOf(["getProgramAccounts"]) });
  let parsed;
  try { parsed = JSON.parse(text); } catch { throw new RpcRouteError("unavailable", "the Solana RPC answered something unreadable"); }
  if (parsed?.error) throw new RpcRouteError("unavailable", "the Solana RPC could not list the accounts");
  if (!Array.isArray(parsed?.result)) throw new RpcRouteError("unavailable", "the Solana RPC answered something unreadable");
  const out = [];
  for (const r of parsed.result) {
    const b64 = r?.account?.data?.[0];
    if (typeof b64 !== "string") continue;
    const b = Buffer.from(b64, "base64");
    if (b.length < HEAD_LEN || b[0] !== 1) continue; // not an initialised position
    out.push({ pool: new PublicKey(b.subarray(2, 34)).toBase58(), lower: b.readInt32LE(66), upper: b.readInt32LE(70) });
  }
  return out;
}
