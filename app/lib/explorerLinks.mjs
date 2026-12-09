// Where an address is looked at: an EVM address on the chain's own explorer, a Solana address on the Solana explorer pinned to the
// chain's cluster (mainnet is the explorer's default cluster, so no parameter there). Same cluster rule as explorer.ts for transactions.

const SOLANA_EXPLORER = "https://explorer.solana.com/address";

export function addressUrl(address, kind, chain) {
  if (!address || !chain) return null;
  if (kind === "evm") return chain.explorerBase ? `${chain.explorerBase.replace(/\/tx\/?$/, "").replace(/\/+$/, "")}/address/${address}` : null;
  if (chain.solanaCluster === "mainnet") return `${SOLANA_EXPLORER}/${address}`;
  const cluster = chain.solanaCluster === "testnet" ? "testnet" : chain.solanaCluster === "localnet" ? "custom" : "devnet";
  return `${SOLANA_EXPLORER}/${address}?cluster=${cluster}`;
}
