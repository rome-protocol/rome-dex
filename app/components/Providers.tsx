"use client";

// App-wide client shell: chain registry + wallet + USD-price context, the sticky
// top nav, and a footer. Kept in one client boundary so wallet + chain selection
// survive route changes.

import { WalletProvider } from "@/components/WalletContext";
import { PriceProvider } from "@/components/UsdValue";
import TopNav from "@/components/TopNav";
import { OutIcon } from "@/components/Icons";
import { FeaturesProvider } from "@/components/Features";
import { ThemeProvider } from "@/components/Theme";
import { ChainProvider, useActiveChain } from "@/lib/chains/store";

// Symbols the app prices in USD (oracle-backed via /api/price). USDC/SOL are the
// live pool pair; ETH is here for the wETH glyphs used in illustrative rows.
const PRICED_SYMBOLS = ["USDC", "SOL", "ETH"];

// One thin bar on every screen: a few links on the left, where you are on
// the right. At the end of every page (one thin bar, like Orca).
function Footer() {
  const { chain } = useActiveChain();
  const explorer = chain ? new URL(chain.explorerBase).origin : null;
  return (
    <footer className="foot" data-testid="footer">
      <div className="wrap">
        <nav className="foot-links">
          <a href="https://docs.rome.builders/" target="_blank" rel="noopener noreferrer" className="ext-link">Docs<OutIcon size={12} /></a>
          {chain?.links?.bridge && <a href={chain.links.bridge} target="_blank" rel="noopener noreferrer" className="ext-link">Bridge<OutIcon size={12} /></a>}
          {explorer && <a href={explorer} target="_blank" rel="noopener noreferrer" className="ext-link">Explorer<OutIcon size={12} /></a>}
        </nav>
        <span className="foot-where">Rome DEX{chain ? ` · ${chain.name}` : ""}</span>
      </div>
    </footer>
  );
}

export default function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ChainProvider>
      <WalletProvider>
        <FeaturesProvider>
          <ThemeProvider>
            <PriceProvider symbols={PRICED_SYMBOLS}>
              <TopNav />
              <main>{children}</main>
              <Footer />
            </PriceProvider>
          </ThemeProvider>
        </FeaturesProvider>
      </WalletProvider>
    </ChainProvider>
  );
}
