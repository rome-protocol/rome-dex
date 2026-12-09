"use client";

// TokenPick — the token chooser of the create and find forms: a button that opens the token picker window, which lists the
// chain's configured tokens and takes any pasted mint. A configured token keeps its symbol and decimals; any other mint is read from
// the chain (lib/tokenMeta.mjs: decimals from the mint, name and symbol from its Metaplex or Token-2022 metadata), and only a mint
// with no metadata is called by its shortened address. A read that failed ("the network could not be read") is told apart from an
// address that is not a token mint.

import { useCallback, useState } from "react";
import { readTokenMeta, displaySymbol, shortMint } from "@/lib/tokenMeta.mjs";
import { useActiveChain } from "@/lib/chains/store";
import { TokenButton, TokenPickerModal, type PasteResult, type PickerToken } from "@/components/TokenPicker";
import { Tip } from "@/components/Tooltip";
import { useFeature } from "@/components/Features";
import { readIdentity, lookupIdentity } from "@/lib/tokenIdentity";
import { TokenTag } from "@/components/TokenTag";
import { lookalikeOf } from "@/lib/priceByMint.mjs";
import type { KnownToken } from "@/lib/knownTokens";

export interface Picked { mint: string; symbol: string; decimals: number | null; name?: string; verified?: boolean; lookalikeOf?: string | null; }
export const EMPTY_TOKEN: Picked = { mint: "", symbol: "", decimals: null };

export const NETWORK_READ_TEXT = "The network could not be read just now, so this token could not be checked. Try again in a moment.";
const NOT_A_MINT: Record<string, string> = {
  address: "That is not a valid token address.",
  missing: "No token exists at this address on this chain.",
  owner: "That address is not a token mint.",
  data: "That address is not a token mint.",
};
const TOKEN_2022_TEXT = "Token-2022 tokens can't be used in this form yet.";

export default function TokenPick({ label, testid, picked, onPick, disabledMint, tokens, solanaRpc }: {
  label: string; testid: string; picked: Picked; onPick: (p: Picked) => void; disabledMint: string;
  tokens: KnownToken[]; solanaRpc: string;
}) {
  const { chainId } = useActiveChain();
  const openPools = useFeature("open-pools"); // the labels are read from /api/token only for a wallet the switch is on for (in team mode the server answers for everyone)
  const [open, setOpen] = useState(false);

  // A pasted address, read once: a configured token needs no read; any other mint is read from the chain, its name from the registry by
  // mint when it has the token, else from the mint's own metadata. A refusal comes back as words, never a half-filled token.
  const readAddress = useCallback(async (raw: string): Promise<PasteResult> => {
    const a = raw.trim();
    const known = tokens.find((t) => t.mint === a);
    if (known) {
      // A configured token keeps its own symbol and decimals; its full name comes from the same identity read as every other screen.
      const ident = await readIdentity(chainId, known.mint);
      return { ok: true, token: { mint: known.mint, symbol: known.symbol, decimals: known.decimals, name: ident?.name || undefined } };
    }
    const r = solanaRpc ? await readTokenMeta({ rpcUrl: solanaRpc, mint: a }) : { kind: "unreadable" as const };
    if (r.kind === "unreadable") return { ok: false, text: NETWORK_READ_TEXT, retry: true };
    if (r.kind === "not-a-mint") return { ok: false, text: NOT_A_MINT[r.why] ?? NOT_A_MINT.owner, retry: false };
    if (r.program === "token-2022") return { ok: false, text: TOKEN_2022_TEXT, retry: false };
    let symbol = displaySymbol(r, tokens), name = r.name;
    let facts: { verified?: boolean; lookalikeOf?: string | null } = {};
    try {
      const q = await fetch(`/api/token?chain=${encodeURIComponent(chainId)}&mint=${encodeURIComponent(a)}`);
      const reg = q.ok ? await q.json() : null;
      if ((reg?.source === "registry" || reg?.source === "jupiter") && reg.symbol) { symbol = displaySymbol({ symbol: reg.symbol, name: reg.name, mint: a }, tokens); name = reg.name || name; }
      // The answer says `verified` while the open-pools switch is not off: a token that is not verified, or that copies a configured symbol, is tagged only when it is on for this wallet.
      if (openPools && typeof reg?.verified === "boolean") facts = { verified: reg.verified, lookalikeOf: lookalikeOf(reg.symbol || r.symbol, a, new Map(tokens.map((k) => [k.mint, k.symbol]))) };
    } catch { /* the registry is an extra: the chain's own answer stands */ }
    return { ok: true, token: { mint: a, symbol, name, decimals: r.decimals, ...facts } };
  }, [solanaRpc, tokens, chainId, openPools]);

  const choose = (t: PickerToken) => {
    setOpen(false);
    const cfg = tokens.find((k) => k.mint === t.mint);
    if (!cfg) { onPick({ mint: t.mint, symbol: t.symbol, decimals: t.decimals ?? null, name: t.name, verified: t.verified, lookalikeOf: t.lookalikeOf }); return; }
    // A configured token keeps its own symbol and decimals; one call is enough, a late second call would repeat the parent's side effects.
    onPick({ mint: cfg.mint, symbol: cfg.symbol, decimals: cfg.decimals, name: t.name || lookupIdentity(chainId, { mint: cfg.mint })?.name });
  };

  return (
    <div style={{ marginBottom: 10 }}>
      <div className="rowhead" style={{ marginBottom: 6 }}>
        <span className="side">{label}</span>
      </div>
      <TokenButton token={picked.mint ? picked : null} testid={testid} ariaLabel={label} onClick={() => setOpen(true)} block />
      {picked.mint && (
        // The chip above already carries the mark: this line only adds the full name and the short address.
        <div className="sub" style={{ marginTop: 6, minWidth: 0 }}>
          <span data-testid={`${testid}-name`}><b style={{ color: "var(--ink)" }}>{picked.symbol}</b>{picked.name && picked.name !== picked.symbol ? ` · ${picked.name}` : ""}<TokenTag facts={picked} testid={`${testid}-tag`} /></span>
          <Tip text={picked.mint} align="start" block><span className="mono" data-testid={`${testid}-short`} style={{ display: "block", color: "var(--faint)", fontSize: 12 }}>{shortMint(picked.mint)}</span></Tip>
        </div>
      )}
      {open && (
        <TokenPickerModal title={`Select ${label.toLowerCase()}`} testid={`${testid}-picker`} tokens={tokens.filter((t) => t.mint !== disabledMint)} selectedMint={picked.mint}
          onClose={() => setOpen(false)} onPick={choose} onPasteAddress={readAddress} />
      )}
    </div>
  );
}
