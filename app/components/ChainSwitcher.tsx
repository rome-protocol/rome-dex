"use client";

// Header chain selector, a Rome-style menu (never the browser's own list). Hidden when only one chain is configured (single-chain
// deployments look exactly as before). Switching updates the persisted store; TopNav's effect then re-points the EVM wallet's
// network to match.
import { useActiveChain } from "@/lib/chains/store";
import { MenuSelect } from "@/components/MenuSelect";
import { chainTitle, isTestnet } from "@/lib/chainLabel.mjs";

export default function ChainSwitcher() {
  const { chain, chains, chainId, setChainId } = useActiveChain();
  // One chain: no list to open, but the header still names the network (and says it is a test network).
  if (chains.length <= 1) return chain ? <span className="net-chip" data-testid="network-chip"><span className="net-name">{chain.name}</span>{isTestnet(chain) && <>{" "}<span className="net-tag">testnet</span></>}</span> : null;
  return (
    <MenuSelect
      className="msel-chain"
      ariaLabel="Chain"
      testid="chain-switcher"
      optionTestid={(v) => `chain-option-${v}`}
      align="right"
      value={chainId}
      onChange={setChainId}
      options={chains.map((c) => ({ value: c.chainId, label: <>{c.name}{isTestnet(c) && <span className="net-tag">testnet</span>}</>, text: chainTitle(c) }))}
    />
  );
}
