"use client";

// solTx.ts — THE Solana-lane transport: every wallet-signed Solana transaction
// in the app goes through signAndSendSolana, as a SIMD-0385 **v1** transaction. The wallet SIGNS only (Wallet Standard
// `solana:signTransaction` on raw bytes); the app submits to the active chain's
// Rome substrate RPC and polls — a wallet's own broadcast would go to the
// wallet-default public cluster, where rome-dex does not exist.

import type { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { buildUnsignedV1Wire, assertSignedV1, bytesToBase64, blockhashExpired, signatureFromSignedV1, cuLimitFromSimulation, CU_HARD_CAP, SLOW_WALLET_MESSAGE } from "./solTxV1.mjs";
import { signV1WithActiveWallet } from "./solWallet";
import { fetchPriorityPrice, totalPriorityFee, writableAccounts } from "./solPriorityFee.mjs";
import { waitForLandingOrTellAt20s, sendMayHaveLanded } from "./solConfirm.mjs";

/** A slow fee read is treated as no fee after this long, so it cannot hold back the wallet prompt. */
const FEE_READ_BUDGET_MS = 1_500;

const rpc = async <T,>(solanaRpc: string, method: string, params: unknown[]): Promise<T> => {
  const res = await fetch(solanaRpc, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }).then((r) => r.json());
  // A send the node refused after its own simulation carries the logs in `data`: keep them for the plain-text mapping.
  if (res.error) throw Object.assign(new Error(res.error.message || JSON.stringify(res.error)), res.error.data?.logs ? { simulation: { err: res.error.data.err, logs: res.error.data.logs } } : {});
  return res.result as T;
};

export interface SignAndSendParams {
  solanaRpc: string;
  /** `solanaCluster` from the active ChainConfig — the Wallet Standard chain id is `solana:<cluster>`. */
  cluster: string;
  feePayer: PublicKey;
  ixs: TransactionInstruction[];
  /** Explicit CU limit. Default (and preferred): none — the exact wire is
   *  simulated first and the limit is set to the measured need + 20%
   *  (`cuLimitFromSimulation`). Pass a number only to pin a value. */
  computeUnitLimit?: number;
  /** Called right before the wallet prompt opens. */
  onSign?: () => void;
  /** Called when the first approval outlived the blockhash and a fresh prompt is about to open. */
  onSlowWallet?: () => void;
  /** Called once, 20 s after the send, when the transaction has not landed yet: the screen shows
   *  "still confirming" with the link, and this function keeps waiting until it lands, fails or
   *  its blockhash expires. Without it this function throws a still-confirming error at 20 s, and the
   *  wait still goes on in the background (same bytes re-sent every 2 s) until the transaction lands,
   *  fails or its blockhash expires, so a send is never left un-resent. */
  onStillConfirming?: (signature: string) => void;
}

/** Simulate the exact v1 wire (unsigned, signature check off, hard cap as the
 *  provisional limit) and return the limit to request: measured need + 20%.
 *  A transaction the chain would refuse is refused HERE, with the program's
 *  last log line, before the wallet prompt. An RPC transport failure (not a
 *  program error) falls back to the hard cap so a flaky node cannot block
 *  the lane — the cap is then what the user pays for, once. */
async function measureComputeUnits(p: SignAndSendParams, bh: { blockhash: string; lastValidBlockHeight: number }): Promise<number> {
  const probe = buildUnsignedV1Wire({ ixs: p.ixs, feePayer: p.feePayer, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight, computeUnitLimit: CU_HARD_CAP });
  let sim: { err: unknown; unitsConsumed?: number; logs?: string[] };
  try {
    sim = (await rpc<{ value: { err: unknown; unitsConsumed?: number; logs?: string[] } }>(
      p.solanaRpc, "simulateTransaction", [bytesToBase64(probe), { encoding: "base64", commitment: "confirmed", sigVerify: false, replaceRecentBlockhash: true }],
    )).value;
  } catch (e) {
    console.warn("[rome-dex] simulateTransaction unavailable, requesting the hard CU cap:", (e as Error).message);
    return CU_HARD_CAP;
  }
  if (sim.err) {
    const last = (sim.logs ?? []).filter((l) => /Error|failed/i.test(l)).pop() ?? JSON.stringify(sim.err);
    // The raw text stays in the console; the screen shows a sentence made from the logs (txerror.ts -> solErrors.mjs).
    console.warn("[rome-dex] simulation failed:", JSON.stringify(sim.err), sim.logs);
    throw Object.assign(new Error(`Transaction simulation failed: ${last}`), { simulation: { err: sim.err, logs: sim.logs ?? [] } });
  }
  const limit = cuLimitFromSimulation(sim.unitsConsumed ?? 0);
  console.info(`[rome-dex] v1 compute-unit limit ${limit} (simulated ${sim.unitsConsumed} + 20%)`);
  return limit;
}

/** Build → wallet-sign → submit → re-send and confirm. Resolves to the signature. Throws with
 *  the chain's own error on failure, TxExpiredError when the blockhash passed without the
 *  transaction landing, or the wallet's refusal verbatim. */
export async function signAndSendSolana(p: SignAndSendParams): Promise<string> {
  let signature: string | null = null;
  let lastValidBlockHeight = 0;
  let sentBase64 = "";
  // A wallet can take longer to approve than a blockhash stays valid (a
  // wallet simulating against a foreign RPC needs ~55 s; the window is
  // ~45–60 s). A signed-but-expired wire is doomed, so it is never sent:
  // one fresh prompt is offered, with the reason. Two slow approvals fail.
  for (let attempt = 0; attempt < 2 && signature === null; attempt++) {
    const bh = (await rpc<{ value: { blockhash: string; lastValidBlockHeight: number } }>(
      p.solanaRpc, "getLatestBlockhash", [{ commitment: "confirmed" }],
    )).value;
    lastValidBlockHeight = bh.lastValidBlockHeight;
    // Size the CU limit from the simulated need of THIS exact wire (v1 prices
    // the requested limit). The simulation also surfaces a failing
    // transaction — with the program's own log line — before the wallet is
    // ever asked to sign it.
    // The going price for this transaction's writable accounts is read beside the simulation; a failed
    // read is a price of 0, so it never blocks the send.
    const [computeUnitLimit, microLamports] = await Promise.all([
      p.computeUnitLimit ?? measureComputeUnits(p, bh),
      Promise.race([
        fetchPriorityPrice((method: string, params: unknown[]) => rpc(p.solanaRpc, method, params), writableAccounts(p.ixs, p.feePayer)),
        new Promise<number>((r) => setTimeout(() => r(0), FEE_READ_BUDGET_MS)),
      ]),
    ]);
    const priorityFeeLamports = totalPriorityFee(microLamports, computeUnitLimit);
    console.info(`[rome-dex] priority fee ${priorityFeeLamports} lamports (${microLamports} micro-lamports per CU x ${computeUnitLimit} CU, capped)`);
    const wire = buildUnsignedV1Wire({ ixs: p.ixs, feePayer: p.feePayer, blockhash: bh.blockhash, lastValidBlockHeight, computeUnitLimit, priorityFeeLamports });
    p.onSign?.();
    const signed = assertSignedV1(await signV1WithActiveWallet(wire, `solana:${p.cluster}`));
    const heightNow = await rpc<number>(p.solanaRpc, "getBlockHeight", [{ commitment: "confirmed" }]);
    if (blockhashExpired(heightNow, lastValidBlockHeight)) {
      if (attempt === 0) { p.onSlowWallet?.(); continue; }
      throw new Error(SLOW_WALLET_MESSAGE);
    }
    try {
      sentBase64 = bytesToBase64(signed);
      signature = await rpc<string>(p.solanaRpc, "sendTransaction", [sentBase64, { encoding: "base64", preflightCommitment: "confirmed" }]);
    } catch (e) {
      if (attempt === 0 && /Blockhash not found/i.test((e as Error).message)) { p.onSlowWallet?.(); continue; }
      // Not a refusal by the network: the bytes may have been forwarded, or may have landed already. Follow the
      // transaction by its signature (taken from the signed bytes) instead of saying nothing moved.
      if (!sendMayHaveLanded(e)) throw e;
      console.warn("[rome-dex] send answer unclear, following the transaction by its signature:", (e as Error).message);
      signature = signatureFromSignedV1(signed);
    }
  }
  if (signature === null) throw new Error(SLOW_WALLET_MESSAGE);
  // Sent. Send the same bytes again every 2 s and read the status every 400 ms until it
  // lands, fails, or its blockhash expires ("did not go through", nothing moved).
  // No listener: the caller still hears "still confirming" at 20 s, and the loop keeps re-sending behind it
  // until the transaction lands, fails or expires. A later result does nothing.
  return waitForLandingOrTellAt20s({
    rpc: (method, params) => rpc(p.solanaRpc, method, params), signature, wireBase64: sentBase64, lastValidBlockHeight,
    now: Date.now, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  }, p.onStillConfirming);
}
