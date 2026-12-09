// explorer.ts — the ONE lane-aware tx-link helper, shared by every panel
// (swap / liquidity / farms). EVM-lane tx hash (0x…) → the active chain's Via
// explorer; Solana-lane signature (base58) → Solana explorer pinned to the
// chain's cluster, except mainnet, which is the explorer's default cluster.
// Links name a cluster ("devnet", "testnet"), never an RPC address: the browser's
// solanaRpc is the site's own /rpc, which the explorer cannot reach.

const EXPLORER_BASE = "https://explorer.solana.com/tx";

export function explorerUrl(id: string, chain: { explorerBase: string; solanaCluster: string }): string {
  if (id.startsWith("0x")) return `${chain.explorerBase}/${id}`;
  // Mainnet-beta is the explorer's own default cluster: no parameter.
  if (chain.solanaCluster === "mainnet") return `${EXPLORER_BASE}/${id}`;
  // Off mainnet the link names the cluster. Rome's test chains run on Solana devnet.
  // A local cluster is a custom one: the explorer then defaults to http://localhost:8899.
  const cluster = chain.solanaCluster === "testnet" ? "testnet" : chain.solanaCluster === "localnet" ? "custom" : "devnet";
  return `${EXPLORER_BASE}/${id}?cluster=${cluster}`;
}
