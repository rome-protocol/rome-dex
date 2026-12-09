// chainLabel.mjs: the header names the network and says when it is a test network.

/** True for every chain that runs on a Solana test cluster (anything but mainnet). */
export function isTestnet(chain) {
  const c = String(chain?.solanaCluster ?? "").toLowerCase();
  return c !== "mainnet" && c !== "mainnet-beta";
}

/** "Hadrian testnet", or just "Hadrian" on mainnet. */
export function chainTitle(chain) {
  return chain ? `${chain.name}${isTestnet(chain) ? " testnet" : ""}` : "";
}
