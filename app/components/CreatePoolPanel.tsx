"use client";

// CreatePoolPanel — create a NEW simple (constant-product) pool over two tokens.
// DUAL-LANE: works from either the connected EVM or Solana wallet (CreatePool =
// tag 7 creates the pool/LP-mint/destination PDAs internally, no ephemeral
// signers, and moves your starting amounts into the pool inside the SAME
// instruction — so a pool that already exists, or a race you lose, leaves your
// tokens where they were; proven on-chain on both lanes). Pick two
// tokens (dropdown of known tokens or paste any mint — decimals and name read on-chain),
// enter a starting amount for each side (the ratio sets the opening price), pick a
// fee tier, create. Adding more liquidity later is the normal add-liquidity flow.
//
// The form says why a button is grey (the label is the reason), shows the wallet's balance of each token with
// Max, fills the second amount at the MARKET price (the app's /api/price) while the person has not set it —
// and shows how far the price they set is from the market — and refuses a pair that already has a pool in
// either mint order.

import { useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useWallet } from "./WalletContext";
import TokenPick, { EMPTY_TOKEN, type Picked } from "./TokenPick";
import { useMarketPrice } from "./useMarketPrice";
import { useActiveChain } from "@/lib/chains/store";
import { explorerUrl } from "@/lib/explorer";
import { toTxStatus } from "@/lib/txerror";
import { CREATE_FEE_TIERS } from "@/lib/createPool";
import { createSimplePoolSolana, createSimplePoolEvm, findExistingSimple, canonicalCreateParams, type CreateResult, type CreateHooks } from "@/lib/createPool-actions";
import { readCreateBalances, readCreateConfig, feeDueFor, createPayerFor, type CreateBalances, type CreateConfig } from "@/lib/createPrecheck";
import { findPool, listedPoolHref } from "@/lib/findPool";
import { addMyPool } from "@/lib/myPools";
import { knownTokens } from "@/lib/knownTokens";
import { isNativeMint } from "@/lib/solPrep";
import { parseHuman, fmtPlain, fmtShort } from "@/lib/amounts.mjs";
import { createButtonState, notEnoughSolForRentText, createFeeFact } from "@/lib/createCheck.mjs";
import { cleanAmountInput } from "@/lib/swapView.mjs";
import { createReview, CREATED_TEXT, createdPoolHref } from "@/lib/createReview.mjs";
import { useFeature } from "@/components/Features";
import { otherAmount, priceLine } from "@/lib/startPrice.mjs";
import { BALANCE_UNREADABLE_TEXT } from "@/lib/rpcRead.mjs";
import { PublicKey } from "@solana/web3.js";
import { TokenPill } from "@/components/TokenIcon";
import { ArrowLeft, CheckIcon, OutIcon } from "@/components/Icons";
import { Tip } from "@/components/Tooltip";

type Step = { label: string; state: "todo" | "active" | "done" };
type Status = { kind: "err" | "cancelled" | "done" | "confirming"; msg: string; txHash?: string } | null;
type Existing = { kind: "exists"; pool: string; mintA: string; mintB: string } | { kind: "foreign"; reason: string } | null;

export default function CreatePoolPanel({ onBack }: { onBack?: () => void }) {
  const wallet = useWallet();
  const { chain } = useActiveChain();
  const tokens = useMemo(() => (chain ? knownTokens(chain) : []), [chain]);
  const lane: "evm" | "solana" | null = wallet.evm ? "evm" : wallet.solana ? "solana" : null;

  const [tokenA, setTokenA] = useState<Picked>(EMPTY_TOKEN);
  const [tokenB, setTokenB] = useState<Picked>(EMPTY_TOKEN);
  const [seedA, setSeedA] = useState("");
  const [seedB, setSeedB] = useState("");
  // The box typed by hand leads and the other follows at the market ratio. Typing in the following box makes the price
  // the person's own (`own`); "Use market price" returns to following.
  const [lead, setLead] = useState<"a" | "b">("a");
  const [own, setOwn] = useState(false);
  const [tierIdx, setTierIdx] = useState(1); // 0.30%
  const [steps, setSteps] = useState<Step[]>([]);
  const [feeText, setFeeText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const [result, setResult] = useState<CreateResult | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  // The review before signing: pair, fee tier, opening price, seed amounts and the creation fee; any change of tokens, amounts or tier closes it.
  const [reviewing, setReviewing] = useState(false);
  const openOn = useFeature("open-pools");

  const tier = CREATE_FEE_TIERS[tierIdx];
  const decA = tokenA.decimals, decB = tokenB.decimals;
  const bothReady = !!tokenA.mint && !!tokenB.mint && tokenA.mint !== tokenB.mint && decA != null && decB != null;
  const market = useMarketPrice(tokenA, tokenB, tokens);

  // A new token is a new price: the amount the old pair filled is dropped (a price the person typed is kept only when
  // it is the leading token that changed).
  const onPick = (side: "a" | "b", p: Picked) => {
    (side === "a" ? setTokenA : setTokenB)(p);
    if (side !== lead) setOwn(false);
    if (!own || side !== lead) (lead === "a" ? setSeedB : setSeedA)("");
  };
  const onPickA = (p: Picked) => onPick("a", p);
  const onPickB = (p: Picked) => onPick("b", p);
  // An amount typed (or set by Max) in a box. When the other box is empty, this box leads and the other follows the
  // market (also after the person cleared an own price). Typing in the following box makes the price the person's own.
  const setSeed = (side: "a" | "b", value: string) => {
    setStatus(null);
    const other = side === "a" ? seedB : seedA;
    if (other === "") { setLead(side); setOwn(false); }
    else if (side !== lead && !own) setOwn(true);
    (side === "a" ? setSeedA : setSeedB)(value);
  };

  // ── Balances: what the wallet can put in, for both tokens ──
  const balKey = `${lane}|${wallet.evm}|${wallet.solana}|${chain?.chainId}|${tokenA.mint}|${tokenB.mint}`;
  const [balState, setBalState] = useState<{ key: string; bal: CreateBalances } | null>(null);
  const [balTick, setBalTick] = useState(0);
  const bal = balState && balState.key === balKey ? balState.bal : null;
  useEffect(() => {
    if (!chain || !lane || !bothReady) { setBalState(null); return; }
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      const b = await readCreateBalances({ chain, lane, evm: wallet.evm, solana: wallet.solana, mintA: tokenA.mint, mintB: tokenB.mint });
      if (cancelled) return;
      setBalState({ key: balKey, bal: b });
      // A failed read is read again; a good one only on the events above.
      if (b.spendA === null || b.spendB === null) retry = setTimeout(() => { if (!cancelled) setBalTick((n) => n + 1); }, 20_000);
    })();
    return () => { cancelled = true; if (retry) clearTimeout(retry); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, lane, wallet.evm, wallet.solana, tokenA.mint, tokenB.mint, bothReady, balTick]);

  // ── The pool creation fee, read once per chain: shown as a fact, hidden when it is 0 ──
  const [cfgState, setCfgState] = useState<{ chainId: string; cfg: CreateConfig | null } | null>(null);
  const cfg = cfgState && cfgState.chainId === chain?.chainId ? cfgState.cfg : undefined; // undefined: not read yet
  useEffect(() => {
    if (!chain) return;
    let cancelled = false;
    readCreateConfig(chain).then((c) => { if (!cancelled) setCfgState({ chainId: chain.chainId, cfg: c }); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain]);
  // What this wallet owes once it is known (the admin pays none); before that, the fee on the config.
  // When the balance read could not read the config, the panel's own read of it (once per chain) still answers.
  const payer = chain && lane ? createPayerFor({ chain, lane, evm: wallet.evm, solana: wallet.solana }) : null;
  const feeDue: bigint | null = bal ? (bal.feeDue ?? (cfg && payer ? feeDueFor(cfg, payer) : null)) : null;
  // The fee shown is what this wallet owes as soon as the config and the payer are known (the admin pays none), not only once the balances are read.
  const feeDueNow: bigint | null = cfg && payer ? feeDueFor(cfg, payer) : null;
  const feeShown = bal ? feeDue : feeDueNow ?? (cfg ? cfg.feeLamports : null);
  const feeFact = createFeeFact(feeShown);

  // ── A pool for this pair at this fee, in either order ──
  const existKey = `${chain?.chainId}|${tokenA.mint}|${tokenB.mint}|${tier.feeBps}`;
  const [existState, setExistState] = useState<{ key: string; v: Existing } | null>(null);
  const existing = existState && existState.key === existKey ? existState.v : null;
  useEffect(() => {
    if (!chain || !bothReady) return;
    let cancelled = false;
    findExistingSimple(chain, tokenA.mint, tokenB.mint, tier.feeBps)
      .then((r) => { if (!cancelled) setExistState({ key: existKey, v: r ? ("exists" in r ? { kind: "exists", ...r.exists } : { kind: "foreign", reason: r.foreign }) : null }); })
      .catch(() => { if (!cancelled) setExistState({ key: existKey, v: null }); }); // the send re-checks
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, bothReady, tokenA.mint, tokenB.mint, tier.feeBps]);

  // ── The opening price: the following box tracks the leading one at the market until the person sets their own ──
  useEffect(() => {
    if (own || market.ratio == null) return;
    if (lead === "a") { if (decB != null) setSeedB(otherAmount(seedA, market.ratio, decB)); }
    else if (decA != null) setSeedA(otherAmount(seedB, 1 / market.ratio, decA));
  }, [seedA, seedB, market.ratio, own, lead, decA, decB]);

  const rawA = decA != null ? parseHuman(seedA, decA) : null;
  const rawB = decB != null ? parseHuman(seedB, decB) : null;
  const opening = parseFloat(seedA) > 0 && parseFloat(seedB) > 0 ? parseFloat(seedB) / parseFloat(seedA) : null;
  const line = tokenA.mint && tokenB.mint && tokenA.mint !== tokenB.mint
    ? priceLine({ symA: tokenA.symbol, symB: tokenB.symbol, opening, market: market.ratio, unpriced: market.unpriced, stale: market.stale })
    : "The amounts you enter set the opening price.";

  useEffect(() => { setReviewing(false); }, [tokenA.mint, tokenB.mint, seedA, seedB, tierIdx]);

  const btn = createButtonState({
    lane, busy, same: !!tokenA.mint && tokenA.mint === tokenB.mint,
    a: { ready: !!tokenA.mint && decA != null, symbol: tokenA.symbol }, b: { ready: !!tokenB.mint && decB != null, symbol: tokenB.symbol },
    exists: existing?.kind === "exists" ? true : existing?.kind === "foreign" ? "This pool address can't be used" : false,
    amountA: rawA, amountB: rawB, balA: bal?.spendA ?? null, balB: bal?.spendB ?? null, shortSol: !!bal?.rentShort,
    feeUnread: bal ? feeDue === null : false,
  });

  const review = createReview({ symA: tokenA.symbol, symB: tokenB.symbol, tier: tier.tier, seedA, seedB, feeLamports: feeShown, market: market.oracle });

  async function onCreate() {
    if (btn.connect) { void wallet.connect(); return; }
    if (btn.disabled || !chain || !lane || decA == null || decB == null) return;
    setReviewing(false);
    setStatus(null); setResult(null); setOpened(null); setFeeText(null); setBusy(true);
    let setupLanded = 0;
    // Until the lane has checked the balances and fees (before the first prompt) there is one step: the check.
    setSteps([{ label: "Checking your balances and network fees", state: "active" }]);
    try {
      const params = {
        mintA: tokenA.mint, mintB: tokenB.mint, decimalsA: decA, decimalsB: decB,
        feeBps: tier.feeBps, seedAHuman: seedA, seedBHuman: seedB, symbolA: tokenA.symbol, symbolB: tokenB.symbol, shownFeeLamports: feeShown,
      };
      const hooks: CreateHooks = {
        onPlan: (labels, fee) => { setFeeText(fee ?? null); setSteps(labels.map((label) => ({ label, state: "todo" as const }))); },
        onStep: (i) => setSteps((prev) => prev.map((s, k) => ({ ...s, state: k < i ? "done" : k === i ? "active" : "todo" }))),
        onSetupLanded: () => { setupLanded++; setBalTick((n) => n + 1); },
      };
      const res = lane === "solana"
        ? await createSimplePoolSolana(chain, wallet.solana!, params, hooks)
        : await createSimplePoolEvm(chain, wallet.evm!, params, hooks);
      setSteps((prev) => prev.map((s) => ({ ...s, state: "done" })));
      setResult(res);
      // Record it so it shows on /pools immediately (created pools aren't in the
      // static list / can't be RPC-scanned — see lib/myPools.ts).
      // The pool is seeded with the lower mint first whatever order the form showed, so the entry (and its
      // vaults) follows that order.
      const made = canonicalCreateParams(params);
      addMyPool({
        kind: "simple", pool: res.pool, program: chain.dex.dexProgram,
        mintA: made.mintA, mintB: made.mintB,
        symbolA: made.symbolA ?? tokenA.symbol, symbolB: made.symbolB ?? tokenB.symbol,
        decimalsA: made.decimalsA, decimalsB: made.decimalsB,
        vaultA: res.vaultA, vaultB: res.vaultB, feeBps: tier.feeBps, tier: tier.tier,
        createdSig: res.signatures[res.signatures.length - 1] ?? "", createdAt: Date.now(),
      });
      setStatus({ kind: "done", msg: openOn ? CREATED_TEXT : "Your pool is live." });
      setBalTick((n) => n + 1);
      setTimeout(() => setBalTick((n) => n + 1), 4_000);
    } catch (e: unknown) {
      const t = toTxStatus(e, { setupLanded, action: "creation" });
      if (t.confirming) {
        // Sent, not confirmed yet: leave the steps as they are and link it.
        setStatus({ kind: "confirming", msg: t.message, txHash: t.confirming.txHash });
        return;
      }
      setStatus({ kind: t.cancelled ? "cancelled" : "err", msg: t.message });
      setBalTick((n) => n + 1); // re-read, so a changed fee shows before the next click
      // Nothing was sent before the lane's own checks passed: no step strip, only the reason.
      setSteps((prev) => (prev.length === 1 && prev[0].label.startsWith("Checking") ? [] : prev.map((s) => (s.state === "active" ? { ...s, state: "todo" } : s))));
    } finally {
      setBusy(false);
    }
  }

  // "Open it": a pool the app already lists opens on its own page; another one is added to Pools you created.
  async function openExisting() {
    if (!chain || existing?.kind !== "exists") return;
    const a = tokenA.mint === existing.mintA ? tokenA : tokenB, b = tokenA.mint === existing.mintA ? tokenB : tokenA;
    try {
      const r = await findPool(chain, "simple", { mint: a.mint, symbol: a.symbol, decimals: a.decimals! }, { mint: b.mint, symbol: b.symbol, decimals: b.decimals! }, tier.feeBps);
      if (r.found) { if (!r.listed) addMyPool(r.entry); setOpened(r.listed ?? "mine"); }
    } catch { setStatus({ kind: "err", msg: "The network could not be read just now. Try again in a moment." }); }
  }

  // The balance line of a seed side, with Max.
  const balanceRow = (side: "a" | "b", spend: bigint | null | undefined, tok: Picked): ReactNode => {
    if (!lane || bal === null || tok.decimals == null) return null;
    if (spend == null) return <div className="balance-row"><span data-testid={`create-balance-unreadable-${side}`}>{BALANCE_UNREADABLE_TEXT}</span></div>;
    const native = lane === "solana" && isNativeMint(new PublicKey(tok.mint));
    return (
      <div className="balance-row" style={{ marginTop: 4 }}>
        <Tip text={native ? "Your SOL, minus what this create itself costs (account rent and fees)" : undefined} focusable>
          <span data-testid={`create-balance-${side}`}>
            Balance {fmtShort(spend, tok.decimals)} {tok.symbol}
          </span>
        </Tip>
        <button type="button" data-testid={`create-max-${side}`} onClick={() => {
          setStatus(null);
          setSeed(side, fmtPlain(spend, tok.decimals!));
        }}>Max</button>
      </div>
    );
  };

  const existingHref = existing?.kind === "exists" && chain ? listedPoolHref(chain, "simple", existing.pool) : undefined;

  return (
    <div className="card" data-testid="create-pool-panel" style={{ width: "100%", maxWidth: 520 }}>
      <div className="rowhead" style={{ marginBottom: 16 }}>
        <span className="side">{onBack ? <button className="chip" data-testid="simple-create-back" onClick={onBack}><ArrowLeft size={13} />Back</button> : "Simple pool"}</span>
        <span className="side mono" style={{ color: "var(--faint)" }}>two tokens · one price</span>
      </div>

      {!lane && (
        <div className="note" data-testid="create-pool-connect" style={{ marginTop: 0, marginBottom: 16 }}>Connect a wallet to create a pool.</div>
      )}

      <TokenPick label="First token" testid="pool-token-a" picked={tokenA} onPick={onPickA} disabledMint={tokenB.mint} tokens={tokens} solanaRpc={chain?.solanaRpc ?? ""} />
      <TokenPick label="Second token" testid="pool-token-b" picked={tokenB} onPick={onPickB} disabledMint={tokenA.mint} tokens={tokens} solanaRpc={chain?.solanaRpc ?? ""} />

      <div className="rowhead" style={{ marginTop: 16, marginBottom: 6 }}><span className="side">Starting liquidity</span></div>
      <div className="tokenrow">
        <div className="mid">
          <input className="amt" data-testid="seed-a" inputMode="decimal" placeholder="0.0" value={seedA} onChange={(e) => setSeed("a", cleanAmountInput(seedA, e.target.value, decA ?? 18))} />
          <TokenPill token={tokenA} />
        </div>
        {balanceRow("a", bal?.spendA, tokenA)}
      </div>
      <div className="tokenrow" style={{ marginTop: 6 }}>
        <div className="mid">
          <input className="amt" data-testid="seed-b" inputMode="decimal" placeholder="0.0" value={seedB} onChange={(e) => setSeed("b", cleanAmountInput(seedB, e.target.value, decB ?? 18))} />
          <TokenPill token={tokenB} />
        </div>
        {balanceRow("b", bal?.spendB, tokenB)}
      </div>
      <div className="sub" style={{ marginTop: 8 }} data-testid="create-pool-price-line">
        {line}
        {own && market.ratio != null && <> <button type="button" className="chip" data-testid="create-pool-use-market" onClick={() => setOwn(false)}>Use market price</button></>}
      </div>

      <div className="rowhead" style={{ marginTop: 16, marginBottom: 6 }}><span className="side">Fee tier</span></div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {CREATE_FEE_TIERS.map((t, i) => (
          <button key={t.tier} data-testid={`pool-tier-${t.tier}`} className={`tier-chip${tierIdx === i ? " active" : ""}`} aria-pressed={tierIdx === i} onClick={() => setTierIdx(i)}>{t.tier}</button>
        ))}
      </div>

      {bal?.rentShort && (
        <div className="sub" style={{ marginTop: 8, color: "var(--down)" }} data-testid="create-pool-sol-short">{notEnoughSolForRentText(bal.rentShort, feeDue ?? 0n)}</div>
      )}

      {existing && (
        <div className="note err" data-testid="create-pool-exists" style={{ marginTop: 12 }}>
          {existing.kind === "exists" ? (
            <>
              This pool already exists ({tokenA.symbol} / {tokenB.symbol} {tier.tier}). Add liquidity to it instead.{" "}
              {opened === "mine" ? <span data-testid="create-pool-opened">It is now listed under Pools you created, below.</span>
                : existingHref ? <Link href={existingHref} data-testid="create-pool-open-link">Open this pool</Link>
                : <button type="button" className="chip" data-testid="create-pool-open" onClick={openExisting}>Open this pool</button>}
            </>
          ) : `This pool address can't be used: ${existing.reason}.`}
        </div>
      )}

      {feeFact && <div className="sub" style={{ marginTop: 12 }} data-testid="create-pool-creation-fee">{feeFact}</div>}

      {reviewing && !btn.disabled && !btn.connect && (
        <div className="note trade-review create-review" data-testid="create-review">
          <div data-testid="create-review-pair">{review.pair} · {review.tier}</div>
          {review.price && <div data-testid="create-review-price">Initial price {review.price}</div>}
          <div data-testid="create-review-seeds">Seed {review.seeds.join(" + ")}</div>
          {review.fee && <div data-testid="create-review-fee">Creation fee {review.fee}</div>}
          {review.warning && <div className="rv-warn" data-testid="create-review-warning">{review.warning}</div>}
          <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
            <button className="btn ghost" data-testid="create-review-back" onClick={() => setReviewing(false)}>Back</button>
            <button className="btn" data-testid="create-confirm" onClick={onCreate}>Create pool</button>
          </div>
        </div>
      )}
      {!(reviewing && !btn.disabled && !btn.connect) && <button className="btn block" data-testid="create-pool-btn" style={{ marginTop: 16 }} onClick={btn.connect ? onCreate : () => setReviewing(true)} disabled={btn.disabled}>
        {btn.label}
      </button>}

      {feeText && <div className="sub" style={{ marginTop: 12 }} data-testid="create-pool-fee-line">{feeText}</div>}
      {steps.length > 0 && (
        <div className="flow-strip-inline" data-testid="create-pool-steps">
          <div className="legs">
            {steps.map((s, i) => (
              <div className="leg" data-flow-state={s.state} key={i}>
                <div className="rail"><div className={`dot ${lane === "evm" ? "evm" : "sol"}`}>{s.state === "done" ? <CheckIcon size={13} /> : <span className="stepnum">{i + 1}</span>}</div>{i < steps.length - 1 && <div className="spine" />}</div>
                <div className="body"><div className="t">{s.label || "…"}</div></div>
              </div>
            ))}
          </div>
        </div>
      )}

      {status && (
        <div className={`note ${status.kind === "done" ? "ok" : status.kind}`} data-testid="create-pool-status" style={{ marginTop: 14 }}>
          {status.msg}
          {status.kind === "confirming" && status.txHash && chain && <> · <a data-testid="create-pool-confirming-tx" href={explorerUrl(status.txHash, chain)} target="_blank" rel="noopener noreferrer">view tx<OutIcon size={12} className="lnk-ico" /></a></>}
          {result && openOn && <> <Link href={createdPoolHref(result.pool)} data-testid="create-pool-open-new">Open pool</Link> ·</>}
          {result && (
            <> Pool <span className="mono">{result.pool.slice(0, 8)}…</span>{result.signatures.length > 0 && chain && <> · <a data-testid="create-pool-tx" href={explorerUrl(result.signatures[result.signatures.length - 1], chain)} target="_blank" rel="noopener noreferrer">view tx<OutIcon size={12} className="lnk-ico" /></a></>}</>
          )}
        </div>
      )}
    </div>
  );
}
