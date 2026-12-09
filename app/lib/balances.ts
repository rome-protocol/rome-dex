"use client";

// Client-side SPL balance read via the Solana RPC (same path SwapPanel uses).

import { PublicKey } from "@solana/web3.js";
import { parseTokenBalance } from "./rpcRead.mjs";

/** For senders that need a real number: a failed read stops the send. */
export async function ataBalanceOrStop(solanaRpc: string, ata: PublicKey): Promise<bigint> {
  const b = await ataBalance(solanaRpc, ata);
  if (b === null) throw new Error("GUIDE: Your balance could not be read, so nothing was sent. Try again in a moment.");
  return b;
}

/** Token balance (raw smallest unit) of an associated-token account.
 *  0n when the account does not exist (a real zero); null when the read FAILED,
 *  so a screen never shows a failed read as an empty balance. */
export async function ataBalance(solanaRpc: string, ata: PublicKey): Promise<bigint | null> {
  try {
    const res = await fetch(solanaRpc, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getTokenAccountBalance",
        params: [ata.toBase58()],
      }),
    });
    const body = await res.json().catch(() => null);
    const r = parseTokenBalance(res.ok, body);
    return r.ok ? (r.amount as bigint) : null;
  } catch {
    return null;
  }
}

/** Plain SOL of a Solana wallet, in lamports. null when the read FAILED (never shown as 0). */
export async function solBalance(solanaRpc: string, owner: PublicKey): Promise<bigint | null> {
  try {
    const res = await fetch(solanaRpc, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [owner.toBase58(), { commitment: "confirmed" }] }),
    });
    const body = await res.json().catch(() => null);
    const v = body?.result?.value;
    return res.ok && !body?.error && Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : null;
  } catch {
    return null;
  }
}

/** Gas-token balance of an EVM wallet on the chain's own RPC (what Rome reserves gasLimit x maxFee from), in wei.
 *  null when the read FAILED. */
export async function evmGasBalance(evmRpc: string, address: string): Promise<bigint | null> {
  try {
    const res = await fetch(evmRpc, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [address, "latest"] }),
    });
    const body = await res.json().catch(() => null);
    const v = body?.result;
    return res.ok && !body?.error && typeof v === "string" && /^0x[0-9a-fA-F]+$/.test(v) ? BigInt(v) : null;
  } catch {
    return null;
  }
}
