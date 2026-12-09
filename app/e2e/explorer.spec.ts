// Unit tests for lib/explorer.explorerUrl — the ONE lane-aware tx-link helper
// every panel (swap / liquidity / farms) must share. EVM tx hash (0x…) → Rome
// Via explorer; Solana signature (base58) → Solana explorer on the chain's
// cluster, named by cluster and never by an RPC address. Pure logic, no browser needed.

import { test, expect } from "./fixtures";
import { explorerUrl } from "../lib/explorer";

const EVM_HASH = "0x9a1fc4e2b3d05876a1b2c3d4e5f60718293a4b5c6d7e8f9012345678abcdef01";
const SOL_SIG = "5VERYrealLookingBase58SignatureXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX";

// A stub chain stands in for what the store would resolve at runtime. Its solanaRpc is the site's own /rpc.
const CHAIN = {
  explorerBase: "https://via-hadrian.testnet.romeprotocol.xyz/tx",
  solanaRpc: "https://dex.example/rpc?chain=200010",
  solanaCluster: "devnet",
};

test.describe("explorerUrl — lane-aware tx links", () => {
  test("EVM tx hash (0x…) → Rome Via explorer", () => {
    const url = explorerUrl(EVM_HASH, CHAIN);
    expect(url).toBe(`${CHAIN.explorerBase}/${EVM_HASH}`);
  });

  test("Solana signature (base58) off mainnet → Solana explorer on the devnet cluster, no RPC address", () => {
    const url = explorerUrl(SOL_SIG, CHAIN);
    expect(url).toBe(`https://explorer.solana.com/tx/${SOL_SIG}?cluster=devnet`);
    expect(url).not.toContain("customUrl");
    expect(url).not.toContain("rpc");
  });

  // Rome mainnet chains run on Solana mainnet-beta: the public explorer link
  // has no cluster parameter and never carries the internal RPC URL.
  test("Solana signature on a mainnet chain → plain explorer link, no cluster, no RPC URL", () => {
    const url = explorerUrl(SOL_SIG, { ...CHAIN, solanaCluster: "mainnet" });
    expect(url).toBe(`https://explorer.solana.com/tx/${SOL_SIG}`);
  });

  test("a testnet chain names the testnet cluster", () => {
    expect(explorerUrl(SOL_SIG, { ...CHAIN, solanaCluster: "testnet" })).toBe(`https://explorer.solana.com/tx/${SOL_SIG}?cluster=testnet`);
  });

  test("a local cluster is a custom cluster", () => {
    expect(explorerUrl(SOL_SIG, { ...CHAIN, solanaCluster: "localnet" })).toBe(`https://explorer.solana.com/tx/${SOL_SIG}?cluster=custom`);
  });
});
