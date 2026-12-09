"use client";

// TradeMyPool — a focused swap for a SIMPLE pool you created, shown inline on its
// /pools row. The main swap card is static (can't see a device-local pool), so we
// trade this one directly: client-side quote (lib/quote.ts) + direct execution
// (Solana ix / EVM direct-CPI) via lib/myPoolTrade.ts. Dual-lane.
// CLMM created pools aren't tradable here (tick-array swap path is separate).

import { useCallback, useEffect, useState } from "react";
import { useWallet } from "./WalletContext";
import { useActiveChain } from "@/lib/chains/store";
import { cleanAmountInput } from "@/lib/swapView.mjs";
import { fmtSig } from "@/lib/amounts.mjs";
import { quoteKey, boundQuote } from "@/lib/quoteBinding.mjs";
import { explorerUrl } from "@/lib/explorer";
import { toTxStatus } from "@/lib/txerror";
import { quoteMyPool, tradeMyPool, type TradeQuote } from "@/lib/myPoolTrade";
import { quoteClmmMyPool, tradeClmmMyPool } from "@/lib/clmmPoolTrade";
import type { MyPool } from "@/lib/myPools";
import { TokenIcon } from "@/components/TokenIcon";
import { ReviewToken } from "@/components/ReviewToken";
import { ArrowRight, OutIcon, SwapIcon } from "@/components/Icons";
import { reviewTokenBlocks } from "@/lib/tokenLabel.mjs";
import type { TokenFacts } from "@/lib/poolBookStore";

type Status = { kind: "ok" | "err" | "cancelled" | "pending" | "confirming"; msg: string; tx?: string } | null;

const toRaw = (human: string, dec: number): bigint => {
  const [w, f = ""] = human.trim().split(".");
  if (!/^\d*$/.test(w) || !/^\d*$/.test(f)) return 0n;
  return BigInt((w || "0") + (f + "0".repeat(dec)).slice(0, dec) || "0");
};
// Significant digits, not a fixed number of decimals: a small output (71,931 raw of a 9-decimal token) never reads "0". Same rule as the pool and liquidity screens.
const fmtRaw = (raw: bigint, dec: number): string => fmtSig(raw, dec);

/** A pool anyone created that is not listed, or has a tagged token: its swap goes through a review that shows each token's facts and asks for "Swap anyway". */
export interface OpenReview { tokenA: TokenFacts | null; tokenB: TokenFacts | null; unlisted: boolean }
/** The book never answered (a failed lookup): the review says the listing could not be checked, never "Not listed". */
export interface OpenReview { listingUnknown?: boolean }

export default function TradeMyPool({ entry, review }: { entry: MyPool; review?: OpenReview }) {
  const wallet = useWallet();
  const { chain } = useActiveChain();
  const lane: "evm" | "solana" | null = wallet.evm ? "evm" : wallet.solana ? "solana" : null;
  const [dir, setDir] = useState<"AtoB" | "BtoA">("AtoB");
  const [amount, setAmount] = useState("");
  // The quote is held with the (pool, direction, raw amount) it was read for, and counts only while those are what is on screen: during the
  // debounce, or when a late answer lands for an older input, there is no quote, so no send pairs a new amount with an old minimum out.
  const [held, setHeld] = useState<{ key: string; quote: TradeQuote | null } | null>(null);
  const [status, setStatus] = useState<Status>(null);
  // The review of an unlisted open pool: any change of pool, direction or amount closes it, so what is confirmed is what was reviewed.
  const [reviewing, setReviewing] = useState(false);

  const [symIn, symOut] = dir === "AtoB" ? [entry.symbolA, entry.symbolB] : [entry.symbolB, entry.symbolA];
  const [decIn, decOut] = dir === "AtoB" ? [entry.decimalsA, entry.decimalsB] : [entry.decimalsB, entry.decimalsA];
  const raw = toRaw(amount, decIn);
  const key = quoteKey(entry.pool, dir, raw);
  const quote: TradeQuote | null = boundQuote(held, key);
  const quoting = raw > 0n && held?.key !== key; // the read for what is on screen has not come back yet

  const quoteFn = entry.kind === "clmm" ? quoteClmmMyPool : quoteMyPool;
  const tradeFn = entry.kind === "clmm" ? tradeClmmMyPool : tradeMyPool;

  useEffect(() => { setReviewing(false); }, [entry.pool, dir, raw]);
  useEffect(() => { if (!quote) setReviewing(false); }, [quote]); // a quote that clears (a re-quote fails) closes the review, so the button is there again

  // Live quote (debounced) whenever the amount or direction changes.
  useEffect(() => {
    if (raw <= 0n || !chain) { setHeld(null); return; }
    let live = true;
    const t = setTimeout(() => {
      quoteFn(chain, entry, dir, raw).then((q) => { if (live) setHeld({ key, quote: q }); }).catch(() => { if (live) setHeld({ key, quote: null }); });
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [chain, entry, dir, raw, quoteFn, key]);

  const busy = status?.kind === "pending";
  const canTrade = !!chain && !!lane && raw > 0n && !!quote && quote.amountOut > 0n && !busy;

  const onTrade = useCallback(async () => {
    if (!canTrade || !chain || !lane || !quote) return;
    setReviewing(false);
    setStatus({ kind: "pending", msg: "Confirm in your wallet…" });
    let setupLanded = 0; // account-setup transactions that went through before the swap (the failure text says so)
    try {
      const addr = lane === "solana" ? wallet.solana! : wallet.evm!;
      const tx = await tradeFn(chain, entry, lane, addr, dir, raw, quote.minOut, { onSetupLanded: () => { setupLanded += 1; } });
      setStatus({ kind: "ok", msg: `Swapped ${amount} ${symIn} → ~${fmtRaw(quote.amountOut, decOut)} ${symOut}`, tx });
      setAmount(""); setHeld(null);
    } catch (e: unknown) {
      const t = toTxStatus(e, { setupLanded });
      if (t.confirming) { setStatus({ kind: "confirming", msg: t.message, tx: t.confirming.txHash }); return; }
      setStatus({ kind: t.cancelled ? "cancelled" : "err", msg: t.message });
    }
  }, [canTrade, chain, lane, quote, wallet, entry, dir, raw, amount, symIn, symOut, decOut, tradeFn]);

  return (
    <div data-testid="trade-my-pool" style={{ padding: "6px 2px" }}>
      <div className="rowhead" style={{ marginBottom: 6 }}>
        <span className="side">Trade this pool</span>
        <button className="chip" data-testid="trade-flip" onClick={() => { setDir((d) => (d === "AtoB" ? "BtoA" : "AtoB")); setHeld(null); }}>
          {symIn}<ArrowRight size={13} className="lnk-arrow" /><span className="sr-only"> to </span>{symOut}<SwapIcon size={14} className="lnk-arrow" />
        </button>
      </div>
      <div className="tokenrow">
        <div className="mid">
          <input className="amt" data-testid="trade-amount" inputMode="decimal" placeholder="0.0" value={amount}
            onChange={(e) => { setAmount((prev) => cleanAmountInput(prev, e.target.value, decIn)); setStatus(null); }} style={{ fontSize: 20 }} />
          <span className="tselect"><TokenIcon symbol={symIn} mint={dir === "AtoB" ? entry.mintA : entry.mintB} />{symIn}</span>
        </div>
      </div>
      {quote && raw > 0n && (
        <div className="sub" data-testid="trade-quote" style={{ marginTop: 6 }}>
          ≈ {fmtRaw(quote.amountOut, decOut)} {symOut} · min {fmtRaw(quote.minOut, decOut)} (0.5% slippage)
        </div>
      )}
      {quote?.partial && quote.amountInRemaining !== undefined && quote.amountOut > 0n && (
        <div className="note" data-testid="trade-partial-fill" style={{ marginTop: 8 }}>
          This amount is too large for the pool's current liquidity band. It will only fill
          {" "}{fmtRaw(raw - quote.amountInRemaining, decIn)} {symIn} of it, leaving{" "}
          {fmtRaw(quote.amountInRemaining, decIn)} {symIn} unswapped. Trade a smaller amount, or
          run this swap again afterward for the rest.
        </div>
      )}
      {reviewing && review && quote && (
        <div className="note trade-review" data-testid="trade-review" style={{ marginTop: 10 }}>
          <div data-testid="trade-review-pay">Pay {amount} {symIn}</div>
          <div data-testid="trade-review-receive">Receive ≈ {fmtRaw(quote.amountOut, decOut)} {symOut} · min {fmtRaw(quote.minOut, decOut)}</div>
          <div data-testid="trade-review-pool">Open pool · {entry.tier} · {entry.pool.slice(0, 4)}…{entry.pool.slice(-4)}</div>
          {(() => {
            const [a, b] = dir === "AtoB" ? [review.tokenA, review.tokenB] : [review.tokenB, review.tokenA];
            const [blockIn, blockOut] = reviewTokenBlocks([a, b], review.unlisted);
            const [mIn, mOut] = dir === "AtoB" ? [entry.mintA, entry.mintB] : [entry.mintB, entry.mintA];
            return <>
              {a && blockIn && <ReviewToken symbol={a.symbol} mint={mIn} facts={a} testid="review-token-in" />}
              {b && blockOut && <ReviewToken symbol={b.symbol} mint={mOut} facts={b} testid="review-token-out" />}
            </>;
          })()}
          <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
            <button className="btn ghost" data-testid="trade-review-cancel" onClick={() => setReviewing(false)}>Back</button>
            <button className="btn btn-swap-anyway" data-testid="trade-confirm" onClick={onTrade} disabled={!canTrade}>Swap anyway</button>
          </div>
        </div>
      )}
      {!(reviewing && review && quote) && <button className="btn block" data-testid="trade-btn" style={{ marginTop: 10 }} onClick={review ? () => setReviewing(true) : onTrade} disabled={!canTrade}>
        {!lane ? "Connect wallet" : busy ? "Swapping…" : !raw ? "Enter an amount" : quoting ? "Getting price…" : !quote?.amountOut ? "No liquidity" : `Swap ${symIn} → ${symOut}`}
      </button>}
      {status && status.kind !== "pending" && (
        <div className={`note ${status.kind}`} data-testid="trade-status" style={{ marginTop: 10 }}>
          {status.msg}
          {(status.kind === "ok" || status.kind === "confirming") && status.tx && chain && <> · <a href={explorerUrl(status.tx, chain)} target="_blank" rel="noopener noreferrer">view tx<OutIcon size={12} className="lnk-ico" /></a></>}
        </div>
      )}
    </div>
  );
}
