"use client";
// The facts the review of a swap shows for a token that is not verified: its symbol and tag, its full address (with copy and explorer buttons) and short lines
// (lib/tokenLabel.mjs reviewFacts). Facts only. Shown only for a token that carries a tag.
import { useState } from "react";
import { CopyIcon, CheckIcon, OutIcon } from "@/components/Icons";
import { TokenTag } from "@/components/TokenTag";
import { usePrice } from "@/components/UsdValue";
import { useActiveChain } from "@/lib/chains/store";
import { addressUrl } from "@/lib/explorerLinks.mjs";
import { configuredMintSymbols } from "@/lib/priceByMint.mjs";
import { labelSymbol, reviewFacts } from "@/lib/tokenLabel.mjs";

/** A mint address in a review: the symbol, the short address (the full one on hover) and a copy button. Shown for BOTH tokens of a pool, tagged or not. */
export function MintCopy({ symbol, mint, short, testid }: { symbol: string; mint: string; short: string; testid: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(mint); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* the address is in the title to select */ }
  };
  return (
    <div className="rv-mint" data-testid={testid}>
      <span>{symbol}</span>
      <span className="mono" title={mint} data-testid={`${testid}-short`}>{short}</span>
      <button type="button" aria-label={`Copy ${symbol} address`} data-testid={`${testid}-copy`} onClick={copy}>{copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}</button>
    </div>
  );
}

export function ReviewToken({ symbol, mint, facts, testid }: { symbol: string; mint: string; facts: { verified?: boolean; lookalikeOf?: string | null }; testid: string }) {
  const { chain } = useActiveChain();
  const price = usePrice(mint);
  const [copied, setCopied] = useState(false);
  const listedSymbol = facts.lookalikeOf && chain ? configuredMintSymbols(chain).get(facts.lookalikeOf) : undefined;
  const f = reviewFacts({ symbol, mint, verified: facts.verified, lookalikeOf: facts.lookalikeOf }, { priced: price?.price != null && price.price > 0, listedSymbol });
  const link = chain ? addressUrl(mint, "solana", chain) : null;
  const copy = async () => {
    try { await navigator.clipboard.writeText(mint); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* the address is on screen to select */ }
  };
  return (
    <div className="rv-token" data-testid={testid}>
      <div className="rv-token-head">
        <span>{labelSymbol(f.symbol, mint, facts.lookalikeOf)}</span>
        <TokenTag facts={facts} testid={`${testid}-tag`} />
      </div>
      <div className="rv-addr">
        <span className="mono" data-testid={`${testid}-address`}>{f.address}</span>
        <button type="button" aria-label={`Copy ${symbol} address`} data-testid={`${testid}-copy`} onClick={copy}>{copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}</button>
        {link && <a href={link} target="_blank" rel="noopener noreferrer" aria-label={`View ${symbol} on the explorer`} data-testid={`${testid}-explorer`}><OutIcon size={14} /></a>}
      </div>
      {f.lines.map((l) => <div key={l} className="rv-line" data-testid={`${testid}-fact`}>{l}</div>)}
    </div>
  );
}
