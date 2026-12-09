/**
 * evm-network.spec.ts — every EVM send first checks the wallet's network. evmSigner(chain) is the one way the send code gets
 * its signer: a wallet on another network is switched before anything is signed, a declined switch stops the send, and a wallet that is
 * already on the network is not asked. No browser: a fake wallet stands in for window.ethereum.
 */
import { test, expect } from "./fixtures";
import { evmSigner } from "../lib/walletActions";
import type { ChainConfig } from "../lib/chains/types";

const chain = {
  chainId: "200010", name: "Hadrian", evmRpc: "http://127.0.0.1:1", explorerBase: "https://explorer.invalid/tx",
  nativeCurrency: { name: "SOL", symbol: "SOL", decimals: 18 },
} as unknown as ChainConfig;
const EOA = "0x1111222233334444555566667777888899990000";

function fakeWallet(opts: { chainHex: string; switchError?: { code: number } | null; addError?: { code: number } | null; addSwitches?: boolean }) {
  const calls: string[] = [];
  let chainHex = opts.chainHex;
  const request = async ({ method }: { method: string }) => {
    calls.push(method);
    if (method === "eth_chainId") return chainHex;
    if (method === "eth_accounts" || method === "eth_requestAccounts") return [EOA];
    if (method === "wallet_switchEthereumChain" && opts.switchError) throw Object.assign(new Error("switch"), opts.switchError);
    if (method === "wallet_addEthereumChain" && opts.addError) throw Object.assign(new Error("add"), opts.addError);
    if (method === "wallet_addEthereumChain" && opts.addSwitches) chainHex = "0x30D4A"; // some wallets switch on add, some do not
    return null;
  };
  (globalThis as { window?: unknown }).window = { ethereum: { request, on() {}, removeListener() {} } };
  return calls;
}

test.afterEach(() => { delete (globalThis as { window?: unknown }).window; });

test("a wallet on another network is switched before the signer is handed out", async () => {
  const calls = fakeWallet({ chainHex: "0x1" });
  await evmSigner(chain);
  expect(calls.slice(0, 2)).toEqual(["eth_chainId", "wallet_switchEthereumChain"]);
  expect(calls.indexOf("wallet_switchEthereumChain")).toBeLessThan(calls.indexOf("eth_accounts"));
});

test("a wallet already on the network is not asked to switch", async () => {
  const calls = fakeWallet({ chainHex: "0x30D4A" });
  await evmSigner(chain);
  expect(calls).not.toContain("wallet_switchEthereumChain");
});

test("a declined switch stops the send: no signer, no prompt after it", async () => {
  const calls = fakeWallet({ chainHex: "0x1", switchError: { code: 4001 } });
  await expect(evmSigner(chain)).rejects.toMatchObject({ code: 4001 });
  expect(calls).not.toContain("eth_accounts");
});

test("a network the wallet does not know yet is added, and used once the wallet is on it", async () => {
  const calls = fakeWallet({ chainHex: "0x1", switchError: { code: 4902 }, addSwitches: true });
  await evmSigner(chain);
  expect(calls).toContain("wallet_addEthereumChain");
});

test("a wallet that adds the network but stays on the old one stops the send: no signer, no prompt after it", async () => {
  const calls = fakeWallet({ chainHex: "0x1", switchError: { code: 4902 } });
  await expect(evmSigner(chain)).rejects.toMatchObject({ code: "WRONG_NETWORK" });
  expect(calls).toContain("wallet_addEthereumChain");
  expect(calls).not.toContain("eth_accounts");
});
