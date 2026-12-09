"use client";

// FindPoolPanel — find a pool NOT created on this device and add it to your list
// (then it's tradable via the inline trade panel). Pools are deterministic PDAs,
// so we derive + check on-chain (findPool) rather than scan. Works for Simple +
// Concentrated pools of any two tokens (dropdown or custom mint).

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useActiveChain } from "@/lib/chains/store";
import { addMyPool } from "@/lib/myPools";
import { findPool, type FindToken } from "@/lib/findPool";
import { knownTokens } from "@/lib/knownTokens";
import TokenPick, { EMPTY_TOKEN, NETWORK_READ_TEXT, type Picked } from "./TokenPick";

// href: the page of a pool the app already lists. create: offer "Create one" (the pool does not exist yet).
type Status = { kind: "ok" | "err" | "none" | "pending"; msg: string; href?: string; create?: boolean } | null;
const TIERS = [{ label: "0.05%", bps: 5 }, { label: "0.30%", bps: 30 }, { label: "1.00%", bps: 100 }];

export default function FindPoolPanel({ onFound, createOn = true, createClmmOn = false, onCreate }: { onFound?: () => void; createOn?: boolean; /** Concentrated creation is on (the create-clmm switch): "Create one" is offered for a concentrated pool only then. */ createClmmOn?: boolean; onCreate?: (type: "simple" | "concentrated") => void }) {
  const { chain } = useActiveChain();
  const tokens = useMemo(() => (chain ? knownTokens(chain) : []), [chain]);
  const [tokenA, setTokenA] = useState<Picked>(EMPTY_TOKEN);
  const [tokenB, setTokenB] = useState<Picked>(EMPTY_TOKEN);
  const [type, setType] = useState<"simple" | "clmm">("simple");
  const [bps, setBps] = useState(30);
  const [status, setStatus] = useState<Status>(null);

  const ready = !!chain && !!tokenA.mint && !!tokenB.mint && tokenA.mint !== tokenB.mint && tokenA.decimals != null && tokenB.decimals != null && status?.kind !== "pending";

  // The button says why it is grey (its label is the reason).
  const findLabel = status?.kind === "pending" ? "Looking…"
    : tokenA.mint && tokenA.mint === tokenB.mint ? "Pick two different tokens"
    : !tokenA.mint || tokenA.decimals == null ? "Pick the first token"
    : !tokenB.mint || tokenB.decimals == null ? "Pick the second token"
    : "Find pool";

  const onFind = useCallback(async () => {
    if (!ready || !chain || tokenA.decimals == null || tokenB.decimals == null) return;
    setStatus({ kind: "pending", msg: "Looking…" });
    try {
      const a: FindToken = { mint: tokenA.mint, symbol: tokenA.symbol, decimals: tokenA.decimals };
      const b: FindToken = { mint: tokenB.mint, symbol: tokenB.symbol, decimals: tokenB.decimals };
      const res = await findPool(chain, type, a, b, bps);
      if (res.found && res.listed) {
        // A pool the app already lists: open it from the Pools list, not filed under "Pools you created".
        setStatus({ kind: "ok", msg: "Found. This pool is already in the Pools list.", href: res.listed });
      } else if (res.found) {
        addMyPool(res.entry);
        setStatus({ kind: "ok", msg: "Found. Added to your pools below." });
        onFound?.();
      } else if (res.reason) {
        setStatus({ kind: "err", msg: res.reason });
      } else {
        setStatus({ kind: "none", msg: `No ${type === "clmm" ? "concentrated" : "simple"} ${TIERS.find((t) => t.bps === bps)?.label} pool for this pair yet.`, create: createOn && (type !== "clmm" || createClmmOn) });
      }
    } catch {
      // The read failed: that says nothing about whether the pool exists.
      setStatus({ kind: "err", msg: NETWORK_READ_TEXT.replace("this token could not be checked", "the pool could not be checked") });
    }
  }, [ready, chain, tokenA, tokenB, type, bps, onFound, createOn, createClmmOn]);

  return (
    <div className="card" data-testid="find-pool-panel" style={{ width: "100%", maxWidth: 520 }}>
      <div className="rowhead" style={{ marginBottom: 16, flexWrap: "wrap", columnGap: 16 }}>
        <span className="side">Find a pool</span>
        <span className="side mono" style={{ color: "var(--faint)" }}>by tokens + tier</span>
      </div>

      <div className="seg" style={{ width: "100%", marginBottom: 12 }} data-testid="find-type">
        <button style={{ flex: 1 }} aria-selected={type === "simple"} data-testid="find-type-simple" onClick={() => { setType("simple"); setStatus(null); }}>Simple</button>
        <button style={{ flex: 1 }} aria-selected={type === "clmm"} data-testid="find-type-clmm" onClick={() => { setType("clmm"); setStatus(null); }}>Concentrated</button>
      </div>

      <TokenPick label="First token" testid="find-token-a" picked={tokenA} onPick={(p) => { setTokenA(p); setStatus(null); }} disabledMint={tokenB.mint} tokens={tokens} solanaRpc={chain?.solanaRpc ?? ""} />
      <TokenPick label="Second token" testid="find-token-b" picked={tokenB} onPick={(p) => { setTokenB(p); setStatus(null); }} disabledMint={tokenA.mint} tokens={tokens} solanaRpc={chain?.solanaRpc ?? ""} />

      <div className="rowhead" style={{ marginTop: 14, marginBottom: 6 }}><span className="side">Fee tier</span></div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {TIERS.map((t) => (
          <button key={t.bps} data-testid={`find-tier-${t.label}`} className={`tier-chip${bps === t.bps ? " active" : ""}`} aria-pressed={bps === t.bps} onClick={() => { setBps(t.bps); setStatus(null); }}>{t.label}</button>
        ))}
      </div>

      <button className="btn block" data-testid="find-pool-btn" style={{ marginTop: 16 }} onClick={onFind} disabled={!ready}>
        {findLabel}
      </button>

      {status && status.kind !== "pending" && (
        <div className={`note ${status.kind === "ok" ? "ok" : status.kind === "err" ? "err" : ""}`} data-testid="find-pool-status" style={{ marginTop: 14 }}>
          {status.msg}
          {status.href && <> <Link href={status.href} data-testid="find-open-link">Open it</Link></>}
          {status.create && (onCreate
            ? <> <button type="button" className="chip" data-testid="find-create-link" onClick={() => onCreate(type === "clmm" ? "concentrated" : "simple")}>Create one</button></>
            : <> Create one?</>)}
        </div>
      )}
    </div>
  );
}
