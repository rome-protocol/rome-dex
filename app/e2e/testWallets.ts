/**
 * testWallets.ts — wallets for the real on-chain specs (@onchain).
 *
 * Two wallets are injected into the page BEFORE the app loads, and both sign in
 * Node with a throwaway key, so a swap goes through the real screens with no
 * browser extension and no popup:
 *   • EVM    — an EIP-1193 provider on window.ethereum, backed by an ethers Wallet
 *              on the chain's EVM RPC. Reads are forwarded; sends are signed here.
 *   • Solana — a Wallet Standard wallet (named Phantom, because the app matches
 *              the Wallet Standard entry to the connected provider by name) whose
 *              `solana:signTransaction` signs the raw v1 wire with a Keypair.
 *
 * The keys come from files outside the repo.
 * Nothing here prints a key or an address.
 */
import fs from "node:fs";
import crypto from "node:crypto";
import { type Page } from "@playwright/test";
import { ethers } from "ethers";
import { Keypair } from "@solana/web3.js";
import { getBase58Decoder } from "@solana/kit";

/** Read an EVM key file. A bad file gets an error that names the file and never shows what is in it. */
export function readEvmKey(file: string): string {
  const k = fs.readFileSync(file, "utf8").trim();
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(k)) throw new Error(`${file}: not a 32-byte hex private key`);
  return k.startsWith("0x") ? k : `0x${k}`;
}

/** Read a Solana keypair file (JSON array of 64 bytes). Errors name the file and never quote its content. */
export function readSolKeypair(file: string): Keypair {
  let bytes: unknown;
  try { bytes = JSON.parse(fs.readFileSync(file, "utf8")); } catch { throw new Error(`${file}: not a JSON keypair array`); }
  if (!Array.isArray(bytes) || bytes.length !== 64 || !bytes.every((b) => Number.isInteger(b) && b >= 0 && b < 256)) throw new Error(`${file}: not a 64-byte keypair array`);
  return Keypair.fromSecretKey(Uint8Array.from(bytes as number[]));
}

/** A wallet the spec can ask what it sent. */
export interface InjectedEvm { address: string; sentHashes: string[] }
/** `signatures` are the base58 signatures of the transactions this wallet signed, in order. */
export interface InjectedSol { address: string; signed: number; signatures: string[] }

interface RpcReply { ok: true; result: unknown }
interface RpcFail { ok: false; code: number; message: string }

/**
 * Inject an EVM wallet. `evmRpc` and `chainId` come from the chain registry
 * (app/chains.yaml); the wallet answers like a real one: accounts, chain id,
 * the network-switch calls (no-ops, it is already on the chain), and
 * eth_sendTransaction signed with the key. Everything else is a read, forwarded.
 */
export async function injectEvmWallet(page: Page, opts: { key: string; evmRpc: string; chainId: number }): Promise<InjectedEvm> {
  const provider = new ethers.JsonRpcProvider(opts.evmRpc, opts.chainId, { staticNetwork: true, batchMaxCount: 1 });
  const wallet = new ethers.Wallet(opts.key, provider);
  const out: InjectedEvm = { address: wallet.address, sentHashes: [] };
  const chainHex = "0x" + opts.chainId.toString(16);

  const handle = async (method: string, params: unknown[]): Promise<unknown> => {
    switch (method) {
      case "eth_requestAccounts":
      case "eth_accounts": return [wallet.address];
      case "eth_chainId": return chainHex;
      case "net_version": return String(opts.chainId);
      case "wallet_switchEthereumChain":
      case "wallet_addEthereumChain": return null;
      case "personal_sign": {
        const [data] = params as [string];
        return wallet.signMessage(ethers.getBytes(data));
      }
      case "eth_sendTransaction": {
        const t = (params as Record<string, string | undefined>[])[0];
        const q = (v?: string) => (v === undefined ? undefined : BigInt(v));
        const to = t.to, data = t.data ?? t.input ?? "0x", value = q(t.value) ?? 0n;
        const nonce = await provider.getTransactionCount(wallet.address, "pending");
        const gasLimit = q(t.gas) ?? q(t.gasLimit)
          ?? await provider.estimateGas({ from: wallet.address, to, data, value });
        let tx: ethers.TransactionRequest;
        if (t.gasPrice !== undefined && t.maxFeePerGas === undefined) {
          tx = { type: 0, chainId: opts.chainId, nonce, to, data, value, gasLimit, gasPrice: q(t.gasPrice) };
        } else {
          const fee = await provider.getFeeData();
          tx = {
            type: 2, chainId: opts.chainId, nonce, to, data, value, gasLimit,
            maxFeePerGas: q(t.maxFeePerGas) ?? fee.maxFeePerGas ?? 1_000_000_000n,
            maxPriorityFeePerGas: q(t.maxPriorityFeePerGas) ?? fee.maxPriorityFeePerGas ?? 0n,
          };
        }
        const raw = await wallet.signTransaction(tx);
        const hash = (await provider.send("eth_sendRawTransaction", [raw])) as string;
        out.sentHashes.push(hash);
        return hash;
      }
      default: return provider.send(method, params);
    }
  };

  await page.exposeFunction("__e2eEvm", async (method: string, params: unknown[]): Promise<RpcReply | RpcFail> => {
    try { return { ok: true, result: await handle(method, params ?? []) }; }
    catch (e) {
      const err = e as { code?: number | string; message?: string; info?: { error?: { code?: number; message?: string } } };
      const inner = err.info?.error;
      return { ok: false, code: typeof inner?.code === "number" ? inner.code : typeof err.code === "number" ? err.code : -32603, message: inner?.message ?? err.message ?? "wallet error" };
    }
  });
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown> & { __e2eEvm: (m: string, p: unknown[]) => Promise<{ ok: boolean; result?: unknown; code?: number; message?: string }> };
    w.ethereum = {
      isMetaMask: true,
      request: async ({ method, params }: { method: string; params?: unknown[] }) => {
        const r = await w.__e2eEvm(method, params ?? []);
        if (r.ok) return r.result;
        throw Object.assign(new Error(r.message), { code: r.code });
      },
      on: () => {},
      removeListener: () => {},
    };
  });
  return out;
}

// The 16-byte PKCS8 prefix that turns a 32-byte ed25519 seed into a key Node's crypto accepts.
const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

/** Sign a SIMD-0385 v1 wire: message first, then the signature slots. This wallet is the only signer. */
export function signV1Wire(wire: Uint8Array, kp: Keypair): Uint8Array {
  const slots = wire[1];
  if (wire[0] !== 0x81 || slots !== 1) throw new Error(`test wallet signs one-signer v1 wires only (version byte 0x${wire[0].toString(16)}, ${slots} signers)`);
  const message = wire.subarray(0, wire.length - 64 * slots);
  const key = crypto.createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(kp.secretKey.subarray(0, 32))]), format: "der", type: "pkcs8" });
  const signature = crypto.sign(null, message, key);
  const signed = Uint8Array.from(wire);
  signed.set(signature, wire.length - 64 * slots);
  return signed;
}

/** Inject a Solana wallet: the provider object the app detects, plus the Wallet Standard wallet that signs. */
/** `standard: false` leaves out the Wallet Standard registration: a wallet extension too old to sign v1 wires. */
export async function injectSolWallet(page: Page, kp: Keypair, opts: { standard?: boolean } = {}): Promise<InjectedSol> {
  const address = kp.publicKey.toBase58();
  const out: InjectedSol = { address, signed: 0, signatures: [] };
  await page.exposeFunction("__e2eSolSign", async (wireB64: string): Promise<string> => {
    const signed = signV1Wire(Uint8Array.from(Buffer.from(wireB64, "base64")), kp);
    out.signed += 1;
    out.signatures.push(getBase58Decoder().decode(signed.subarray(signed.length - 64)));
    return Buffer.from(signed).toString("base64");
  });
  await page.addInitScript(({ address, pubkeyBytes, standard }) => {
    const w = window as unknown as Record<string, unknown> & { __e2eSolSign: (b64: string) => Promise<string> };
    const pk = { toString: () => address, toBase58: () => address, toBytes: () => Uint8Array.from(pubkeyBytes) };
    const provider = {
      isPhantom: true,
      publicKey: null as typeof pk | null,
      connect: async () => { provider.publicKey = pk; return { publicKey: pk }; },
      disconnect: async () => { provider.publicKey = null; },
      // The app signs v1 wires over Wallet Standard; the legacy entry point is not used.
      signTransaction: async () => { throw new Error("use Wallet Standard"); },
    };
    w.phantom = { solana: provider };
    w.solana = provider;

    if (!standard) return;
    const toB64 = (b: Uint8Array) => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
    const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const account = {
      address, publicKey: Uint8Array.from(pubkeyBytes), chains: ["solana:devnet"],
      features: ["solana:signTransaction"], label: "Test wallet",
    };
    const wallet = {
      version: "1.0.0", name: "Phantom", icon: "data:image/svg+xml;base64,PHN2Zy8+",
      chains: ["solana:devnet"], accounts: [account],
      features: {
        "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
        "standard:events": { version: "1.0.0", on: () => () => {} },
        "solana:signTransaction": {
          version: "1.0.0", supportedTransactionVersions: ["legacy", 0],
          signTransaction: async (...inputs: { transaction: Uint8Array }[]) =>
            Promise.all(inputs.map(async (i) => ({ signedTransaction: fromB64(await w.__e2eSolSign(toB64(i.transaction))) }))),
        },
      },
    };
    // Wallet Standard registration: answer app-ready, and announce for apps already listening.
    const register = (api: { register: (...ws: unknown[]) => unknown }) => { try { api.register(wallet); } catch { /* an app that rejects us just won't see the wallet */ } };
    window.addEventListener("wallet-standard:app-ready", ((e: CustomEvent<{ register: (...ws: unknown[]) => unknown }>) => register(e.detail)) as EventListener);
    window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }));
  }, { address, pubkeyBytes: Array.from(kp.publicKey.toBytes()), standard: opts.standard !== false });
  return out;
}
