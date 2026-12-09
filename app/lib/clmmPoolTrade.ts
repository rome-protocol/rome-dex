// clmmPoolTrade.ts — trade a CLMM pool YOU created, from the /pools list. Mirrors
// myPoolTrade.ts (constant-product) for the concentrated case: quote client-side
// via the byte-faithful engine mirror (quoteClmmExactInSync) over the live pool +
// the tick arrays its bitmap says hold an initialized tick, and execute by explicit
// accounts — Solana direct Swap (tag 7), or EVM DIRECT-CPI. The pool, its bitmap and
// the arrays are read on-chain at trade time (nothing extra to store); only the
// arrays the quote says the swap reads go into the instruction.

import { ethers } from "ethers";
import { Connection, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { swapPrepIxs, isNativeMint } from "./solPrep";
import { ataBalanceOrStop } from "./balances";
import { CPI_PRECOMPILE, evmPdaFor, evmSigner, buildEvmCalldata, type AccMeta } from "./walletActions";
import { resolveGas } from "./gas";
import { sendAndConfirm, markSetup } from "./txWait.mjs";
import { getActiveSolWallet } from "./solWallet";
import { signAndSendSolana } from "./solTx";
import { decodePool, decodeTickArray, quoteClmmExactInSync, swapArrayStarts, type TickArrayView } from "./clmm-quote";
import { tickArrayPdaFor } from "./clmm-create";
import { type MyPool } from "./myPools";
import { type TradeQuote } from "./myPoolTrade";
import { sendWithTickArrayRetry } from "./clmmRetry.mjs";
import type { ChainConfig } from "./chains/types";

const TOKEN = TOKEN_PROGRAM_ID;
const HELPER = "0xff00000000000000000000000000000000000009";
const HELPER_IFACE = new ethers.Interface(["function create_ata(address user, bytes32 mint)"]);
const u64 = (v: bigint): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };
const u128 = (v: bigint): Buffer => { const b = Buffer.alloc(16); b.writeBigUInt64LE(v & 0xffffffffffffffffn, 0); b.writeBigUInt64LE(v >> 64n, 8); return b; };
const b32 = (pk: PublicKey): string => "0x" + Buffer.from(pk.toBuffer()).toString("hex");
// CLMM Swap tag 7: [7, zeroForOne u8, amountIn u64, minOut u64, sqrtPriceLimit u128]
const swapDataClmm = (zeroForOne: boolean, amountIn: bigint, minOut: bigint, limit = 0n): Buffer =>
  Buffer.concat([Buffer.from([7]), Buffer.from([zeroForOne ? 1 : 0]), u64(amountIn), u64(minOut), u128(limit)]);

const rpc = (solanaRpc: string, method: string, params: unknown[]) =>
  fetch(solanaRpc, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json());

// Read the created CLMM pool and the tick arrays a swap in `dir` may read: the ones its bitmap
// marks as holding an initialized tick, from the price outward, at most what one swap carries.
// `zeroForOne` = selling token0 (mint0 = registry mintA). An array with its bit set whose
// account is missing cannot happen (the program sets a bit only for an array it holds).
async function readPoolAndArrays(solanaRpc: string, entry: MyPool, zeroForOne: boolean) {
  const conn = new Connection(solanaRpc, "confirmed");
  const program = new PublicKey(entry.program);
  const poolPk = new PublicKey(entry.pool);
  const info = await conn.getAccountInfo(poolPk);
  if (!info) throw new Error("pool not found");
  const pool = decodePool(info.data);
  const starts = swapArrayStarts(pool, zeroForOne);
  const pdas = starts.map((s) => tickArrayPdaFor(program, poolPk, s)[0]);
  const infos = pdas.length ? ((await rpc(solanaRpc, "getMultipleAccounts", [pdas.map((p) => p.toBase58()), { encoding: "base64" }])).result?.value ?? []) : [];
  const arrays: TickArrayView[] = [];
  const pdaByStart = new Map<number, PublicKey>();
  infos.forEach((acct: { data?: [string, string] } | null, i: number) => {
    if (acct?.data?.[0]) { arrays.push(decodeTickArray(Buffer.from(acct.data[0], "base64"))); pdaByStart.set(starts[i], pdas[i]); }
  });
  return { conn, program, poolPk, pool, arrays, pdaByStart };
}

/** Quote a CLMM swap on a created pool. dir "AtoB" sells token0 (mintA).
 *  A swap that would read more tick arrays than one transaction carries throws (the quote says so).
 *  A path holding more than MAX_CROSSINGS_PER_SWAP initialized ticks partial-
 *  fills on-chain — q.amountOut already reflects that cap (quoteClmmExactInSync
 *  mirrors it), so minOut sizes correctly off the CAPPED output, never the
 *  full requested amountIn. */
export async function quoteClmmMyPool(chain: ChainConfig, entry: MyPool, dir: "AtoB" | "BtoA", amountIn: bigint, slippageBps = 50): Promise<TradeQuote> {
  const zeroForOne = dir === "AtoB";
  const { pool, arrays } = await readPoolAndArrays(chain.solanaRpc, entry, zeroForOne);
  const q = quoteClmmExactInSync(pool, arrays, zeroForOne, amountIn);
  const minOut = (q.amountOut * BigInt(10_000 - slippageBps)) / 10_000n;
  return {
    amountOut: q.amountOut, minOut, price: amountIn === 0n ? 0 : Number(q.amountOut) / Number(amountIn), spot: 0,
    partial: q.partial, amountInRemaining: q.amountInRemaining,
  };
}

/** Execute a CLMM swap on a created pool. Returns the tx signature/hash.
 *  A swap refused with InvalidTickArraySequence (a tick array it now needs was created after the quote) is re-read, re-quoted and rebuilt once, keeping minOut. */
export async function tradeClmmMyPool(chain: ChainConfig, entry: MyPool, lane: "solana" | "evm", walletAddr: string, dir: "AtoB" | "BtoA", amountIn: bigint, minOut: bigint, _opts?: { onSetupLanded?: () => void }): Promise<string> {
  const zeroForOne = dir === "AtoB";
  const prepare = async () => {
    const read = await readPoolAndArrays(chain.solanaRpc, entry, zeroForOne);
    // The accounts the program reads for this amount, from the quote over the same pool and arrays.
    const q = quoteClmmExactInSync(read.pool, read.arrays, zeroForOne, amountIn);
    return { ...read, arraysUsed: q.arraysUsed, amountOut: q.amountOut };
  };
  return sendWithTickArrayRetry({
    clmmProgram: entry.program, minOut, prepare,
    send: (p: Prepared) => sendSwap(chain, entry, lane, walletAddr, zeroForOne, amountIn, minOut, p),
  });
}

type Prepared = Awaited<ReturnType<typeof readPoolAndArrays>> & { arraysUsed: number[] };

async function sendSwap(chain: ChainConfig, entry: MyPool, lane: "solana" | "evm", walletAddr: string, zeroForOne: boolean, amountIn: bigint, minOut: bigint, { conn, program, poolPk, arraysUsed, pdaByStart }: Prepared): Promise<string> {
  const arrayPdas = arraysUsed.map((s) => pdaByStart.get(s)!);
  const mint0 = new PublicKey(entry.mintA), mint1 = new PublicKey(entry.mintB);
  const vault0 = new PublicKey(entry.vaultA), vault1 = new PublicKey(entry.vaultB);
  const [srcMint, dstMint] = zeroForOne ? [mint0, mint1] : [mint1, mint0];
  const data = swapDataClmm(zeroForOne, amountIn, minOut);

  const acct = (pk: PublicKey, s: boolean, w: boolean): AccMeta => ({ pubkey: pk, isSigner: s, isWritable: w });
  const buildAccounts = (authority: PublicKey, src: PublicKey, dst: PublicKey): AccMeta[] => [
    acct(poolPk, false, true), acct(authority, true, false), acct(src, false, true), acct(dst, false, true),
    acct(vault0, false, true), acct(vault1, false, true), acct(TOKEN, false, false),
    ...arrayPdas.map((a) => acct(a, false, true)),
  ];

  if (lane === "solana") {
    const sol = getActiveSolWallet();
    if (!sol) throw new Error("Connect a Solana wallet.");
    const user = new PublicKey(walletAddr);
    const src = getAssociatedTokenAddressSync(srcMint, user, true, TOKEN);
    const dst = getAssociatedTokenAddressSync(dstMint, user, true, TOKEN);
    // As the swap card and the constant-product inline trade: ensure the destination account (and the source one when it is wSOL), wrap plain SOL for a
    // native input sized to the amount in, and close the wSOL account last after a native input or output.
    const { pre, post } = swapPrepIxs({
      owner: user, srcMint, dstMint, spend: amountIn,
      srcBalance: isNativeMint(srcMint) ? await ataBalanceOrStop(chain.solanaRpc, src) : null,
    });
    const swap = new TransactionInstruction({ programId: program, keys: buildAccounts(user, src, dst), data });
    // CLMM swaps run well past 200K CU at real-price ticks — the v1 transport
    // simulates the exact swap and requests the measured need + 20%.
    return signAndSendSolana({ solanaRpc: chain.solanaRpc, cluster: chain.solanaCluster, feePayer: user, ixs: [...pre, swap, ...post] });
  }

  // EVM: direct-CPI (owner = external_auth PDA, auto-signed).
  if (!window.ethereum) throw new Error("EVM wallet not available");
  const owner = evmPdaFor(walletAddr, chain.romeEvmProgramId);
  const src = getAssociatedTokenAddressSync(srcMint, owner, true, TOKEN);
  const dst = getAssociatedTokenAddressSync(dstMint, owner, true, TOKEN);
  const signer = await evmSigner(chain);
  const send = async (to: string, d: string) => {
    const g = await resolveGas({ from: walletAddr, to, data: d }, chain.evmRpc);
    return sendAndConfirm(signer, { to, data: d, type: 2, value: 0n, ...g }, chain.evmRpc);
  };
  if (!(await conn.getAccountInfo(dst))) await send(HELPER, HELPER_IFACE.encodeFunctionData("create_ata", [walletAddr, b32(dstMint)])).catch((e) => { throw markSetup(e); });
  return send(CPI_PRECOMPILE, buildEvmCalldata(buildAccounts(owner, src, dst), data, program));
}
