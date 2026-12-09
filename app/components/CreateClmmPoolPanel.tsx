"use client";

// CreateClmmPoolPanel — create a NEW concentrated (CLMM) pool over two tokens.
// DUAL-LANE: works from either the connected EVM or Solana wallet (CLMM pool
// creation needs no ephemeral signers — permissionless PDA InitPool + ATA vaults
// — proven on-chain on both lanes). Pick two tokens
// (dropdown of known tokens or paste any mint — decimals read on-chain), set the
// initial price and fee tier, choose a range, and create. Step 2 (adding your
// liquidity) is the existing position flow on the pool this produces.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useWallet } from "./WalletContext";
import TokenPick, { EMPTY_TOKEN, type Picked } from "./TokenPick";
import { useMarketPrice } from "./useMarketPrice";
import { useActiveChain } from "@/lib/chains/store";
import { explorerUrl } from "@/lib/explorer";
import { toTxStatus } from "@/lib/txerror";
import { priceToTick, TICK_ARRAY_SIZE } from "@/lib/clmm-quote";
import { CLMM_CREATE_TIERS, orderMints, priceToSqrtPrice, vaultAtaFor, tickArrayStartsForRange } from "@/lib/clmm-create";
import { createClmmPoolSolana, createClmmPoolEvm, findExistingClmm, readClmmCreateCosts, type ClmmHooks, type ExistingClmm } from "@/lib/clmm-create-actions";
import { clmmCreateMode } from "@/lib/clmmReprice.mjs";
import { findPool, listedPoolHref } from "@/lib/findPool";
import { addMyPool } from "@/lib/myPools";
import { knownTokens } from "@/lib/knownTokens";
import { solBalance } from "@/lib/balances";
import { fmtShort } from "@/lib/amounts.mjs";
import { clmmButtonState, clmmSolCost, clmmRentEstimate } from "@/lib/createCheck.mjs";
import { cleanAmountInput } from "@/lib/swapView.mjs";
import { priceInput, priceLine, OPENING_BY_PRICE } from "@/lib/startPrice.mjs";
import { PublicKey } from "@solana/web3.js";
import { ArrowLeft, CheckIcon, OutIcon } from "@/components/Icons";
import { useFeature } from "@/components/Features";
import { clmmCreateReview, clmmRentWhat, clmmNetworkFeeText, CREATED_CLMM_TEXT, createdClmmHref } from "@/lib/createReview.mjs";

type Step = { label: string; state: "todo" | "active" | "done" };
type Status = { kind: "err" | "cancelled" | "done" | "confirming"; msg: string; txHash?: string } | null;
type Range = "full" | "custom";


/** A failed read of the rent is tried again after this long (a rate-limited or slow RPC). */
const COSTS_RETRY_MS = 15_000;

export default function CreateClmmPoolPanel({ onBack }: { onBack?: () => void }) {
  const wallet = useWallet();
  const { chain } = useActiveChain();
  const tokens = useMemo(() => (chain ? knownTokens(chain) : []), [chain]);
  // Dual-lane: EVM takes priority when both connected (matches the swap card).
  const lane: "evm" | "solana" | null = wallet.evm ? "evm" : wallet.solana ? "solana" : null;

  const [tokenA, setTokenA] = useState<Picked>(EMPTY_TOKEN);
  const [tokenB, setTokenB] = useState<Picked>(EMPTY_TOKEN);
  const [price, setPrice] = useState("");
  // The opening price follows the market until the person types in it (then it is their price).
  const [manualPrice, setManualPrice] = useState(false);
  const [tierIdx, setTierIdx] = useState(1); // default 0.30%
  const [range, setRange] = useState<Range>("full");
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [steps, setSteps] = useState<Step[]>([]);
  const [feeText, setFeeText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>(null);
  const [poolAddr, setPoolAddr] = useState<string | null>(null);
  const [lastTx, setLastTx] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  // The create goes through a review (create-clmm gates the panel itself) (pair, tier, opening price, rent, the oracle warning) and the pool's own page opens from the result.
  const openOn = useFeature("open-pools");
  const clmmOn = useFeature("clmm");
  const [reviewing, setReviewing] = useState(false);

  const tier = CLMM_CREATE_TIERS[tierIdx];

  const onPickA = useCallback((p: Picked) => { setTokenA(p); setManualPrice(false); }, []);
  const onPickB = useCallback((p: Picked) => { setTokenB(p); setManualPrice(false); }, []);

  // Canonical order (mint0 < mint1) — the price is quoted token1 per token0, so
  // the label follows the canonical direction to match how the program reads it.
  const canonical = useMemo(() => {
    if (!tokenA.mint || !tokenB.mint || tokenA.decimals == null || tokenB.decimals == null) return null;
    try {
      const { mint0, mint1, flipped } = orderMints(new PublicKey(tokenA.mint), new PublicKey(tokenB.mint));
      const t0 = flipped ? tokenB : tokenA, t1 = flipped ? tokenA : tokenB;
      return { mint0: mint0.toBase58(), mint1: mint1.toBase58(), sym0: t0.symbol || "token0", sym1: t1.symbol || "token1", dec0: t0.decimals!, dec1: t1.decimals!, t0, t1 };
    } catch { return null; }
  }, [tokenA, tokenB]);

  // Market price of token1 per token0 (the unit the price box is in), from the app's /api/price.
  const market = useMarketPrice(canonical?.t0 ?? EMPTY_TOKEN, canonical?.t1 ?? EMPTY_TOKEN, tokens);
  useEffect(() => {
    // Follows the market while the person has not typed; with no market price for this pair the box is left empty.
    if (!manualPrice) setPrice(market.ratio != null ? priceInput(market.ratio) : "");
  }, [market.ratio, manualPrice]);

  const priceNum = parseFloat(price);
  const line = canonical
    ? priceLine({ symA: canonical.sym0, symB: canonical.sym1, opening: priceNum > 0 ? priceNum : null, market: market.ratio, unpriced: market.unpriced, stale: market.stale, emptyHint: "Enter a price.", openingBy: OPENING_BY_PRICE })
    : "You set the opening price.";
  const rangeOk = range === "full" || (parseFloat(minPrice) > 0 && parseFloat(maxPrice) > parseFloat(minPrice));

  // Map initial price + range → the tick bounds whose arrays we initialize.
  function tickBounds(): { lower: number; upper: number } {
    const { dec0, dec1 } = canonical!;
    const span = TICK_ARRAY_SIZE * tier.tickSpacing;
    const at = priceToTick(priceNum, 1, dec0, dec1);
    if (range === "custom") {
      return { lower: priceToTick(parseFloat(minPrice), 1, dec0, dec1), upper: priceToTick(parseFloat(maxPrice), 1, dec0, dec1) };
    }
    return { lower: at - span, upper: at + span }; // Full = a wide band around the price
  }

  // A pool for this pair at this fee (one canonical order here, so one address).
  const existKey = `${chain?.chainId}|${tokenA.mint}|${tokenB.mint}|${tier.feePips}`;
  const [existState, setExistState] = useState<{ key: string; pool: ExistingClmm | null } | null>(null);
  const found = existState && existState.key === existKey ? existState.pool : null;
  // An empty pool at another price is not "existing" for a create: it is repriced to the price entered (SetPrice).
  const openingSqrt = useMemo(() => {
    if (!canonical || !(priceNum > 0)) return null;
    try { return priceToSqrtPrice(priceNum, canonical.dec0, canonical.dec1); } catch { return null; }
  }, [canonical, priceNum]);
  const repricing = !!found && openingSqrt != null && clmmCreateMode(found, openingSqrt) === "reprice";
  const existing = found && !repricing ? found.pool : null;
  useEffect(() => {
    if (!chain || !canonical || tokenA.mint === tokenB.mint) return;
    let cancelled = false;
    findExistingClmm(chain, tokenA.mint, tokenB.mint, tier.feePips)
      .then((pool) => { if (!cancelled) setExistState({ key: existKey, pool }); })
      .catch(() => { if (!cancelled) setExistState({ key: existKey, pool: null }); }); // the send re-checks
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, canonical, tokenA.mint, tokenB.mint, tier.feePips]);

  // The rent of the pool, its vaults and its price-range accounts is real SOL (the chain's own rent of each account that will be created); say so before signing.
  const starts = useMemo(() => {
    if (!canonical || !(priceNum > 0) || !rangeOk) return [] as number[];
    try { const { lower, upper } = tickBounds(); return tickArrayStartsForRange(lower, upper, tier.tickSpacing); } catch { return [] as number[]; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canonical, priceNum, rangeOk, range, minPrice, maxPrice, tier.tickSpacing]);
  const startsCount = starts.length;
  const startsKey = starts.join(",");
  // The chain's rents (read once) and which of the vaults and price-range accounts are not there yet; only those cost rent.
  const [costs, setCosts] = useState<{ key: string; v: Awaited<ReturnType<typeof readClmmCreateCosts>> } | null>(null);
  const costsKey = `${chain?.chainId}|${canonical?.mint0}|${canonical?.mint1}|${tier.feePips}|${startsKey}`;
  const [costsTry, setCostsTry] = useState(0);
  useEffect(() => {
    if (!chain || !canonical || startsCount === 0) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    readClmmCreateCosts(chain, canonical.mint0, canonical.mint1, tier.feePips, starts)
      .then((v) => { if (!cancelled) setCosts({ key: costsKey, v }); })
      .catch(() => { if (!cancelled) { setCosts(null); retry = setTimeout(() => setCostsTry((n) => n + 1), COSTS_RETRY_MS); } }); // a failed read is read again (the send reads it too)
    return () => { cancelled = true; if (retry) clearTimeout(retry); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [costsKey, startsCount, costsTry]);
  const got = costs && costs.key === costsKey ? costs.v : null;
  const rates = got ? (repricing ? { ...got.rates, pool: 0n } : got.rates) : null; // a repriced pool is already paid for
  const estimate = got && rates ? clmmRentEstimate({ rates, tickArrays: got.tickArraysToCreate, vaultsToCreate: got.vaultsToCreate }) : null;
  const rentNeed = got && rates ? clmmSolCost({ rates, tickArrays: got.tickArraysToCreate, vaultsToCreate: got.vaultsToCreate }) : null;
  const [solHave, setSolHave] = useState<bigint | null | undefined>(undefined);
  useEffect(() => {
    if (!chain || lane !== "solana" || !wallet.solana) { setSolHave(undefined); return; }
    let cancelled = false;
    solBalance(chain.solanaRpc, new PublicKey(wallet.solana)).then((b) => { if (!cancelled) setSolHave(b); });
    return () => { cancelled = true; };
  }, [chain, lane, wallet.solana, busy]);
  const short = lane === "solana" && rentNeed != null && solHave != null && rentNeed > solHave ? "SOL" : null;

  const btn = clmmButtonState({
    lane, busy, same: !!tokenA.mint && tokenA.mint === tokenB.mint,
    a: { ready: !!tokenA.mint && tokenA.decimals != null, symbol: tokenA.symbol }, b: { ready: !!tokenB.mint && tokenB.decimals != null, symbol: tokenB.symbol },
    exists: !!existing, price: priceNum, rangeOk, short,
  });

  // Any change of what is being created closes the review, so what is confirmed is what was reviewed.
  useEffect(() => { setReviewing(false); }, [tokenA.mint, tokenB.mint, price, tierIdx, range, minPrice, maxPrice]);
  const review = canonical ? clmmCreateReview({ sym0: canonical.sym0, sym1: canonical.sym1, tier: tier.tier, price: priceNum, estimate, lane, market: market.oracle }) : null;

  async function onCreate() {
    if (btn.connect) { void wallet.connect(); return; }
    if (btn.disabled || !canonical || !lane || !chain) return;
    setReviewing(false);
    setStatus(null); setPoolAddr(null); setLastTx(null); setOpened(null); setFeeText(null); setBusy(true);
    let setupLanded = 0;
    let poolLanded: string | null = null;
    // Until the lane has checked the balance and fees (before the first prompt) there is one step: the check.
    setSteps([{ label: "Checking your balance and network fees", state: "active" }]);
    try {
      const { lower, upper } = tickBounds();
      const params = {
        mintA: canonical.mint0, mintB: canonical.mint1,
        feePips: tier.feePips, tickSpacing: tier.tickSpacing,
        sqrtPrice: priceToSqrtPrice(priceNum, canonical.dec0, canonical.dec1),
        tickLower: lower, tickUpper: upper, symbol0: canonical.sym0, symbol1: canonical.sym1,
      };
      const hooks: ClmmHooks = {
        onPlan: (labels, fee) => { setFeeText(fee ?? null); setSteps(labels.map((label) => ({ label, state: "todo" as const }))); },
        onStep: (i) => setSteps((prev) => prev.map((s, k) => ({ ...s, state: k < i ? "done" : k === i ? "active" : "todo" }))),
        onSetupLanded: () => { setupLanded++; },
        onPoolCreated: (pool) => { poolLanded = pool; },
      };
      const res = lane === "solana"
        ? await createClmmPoolSolana(chain, wallet.solana!, params, hooks)
        : await createClmmPoolEvm(chain, wallet.evm!, params, hooks);
      const sigs = "signatures" in res ? res.signatures : res.txHashes;
      setSteps((prev) => prev.map((s) => ({ ...s, state: "done" })));
      setPoolAddr(res.poolPda);
      setLastTx(sigs[sigs.length - 1] ?? null);
      registerPool(res.poolPda, sigs[sigs.length - 1] ?? "");
      setStatus({ kind: "done", msg: openOn ? CREATED_CLMM_TEXT : "Your pool is live." });
    } catch (e: unknown) {
      const t = toTxStatus(e, { setupLanded: poolLanded ? 0 : setupLanded, action: "creation" });
      if (t.confirming) {
        // Sent, not confirmed yet: leave the steps as they are and link it.
        setStatus({ kind: "confirming", msg: t.message, txHash: t.confirming.txHash });
        return;
      }
      if (poolLanded) {
        // The pool itself exists; only its price range was not prepared. List it and say so.
        registerPool(poolLanded, "");
        setStatus({ kind: t.cancelled ? "cancelled" : "err", msg: `Your pool was created, but its price range was not prepared. ${t.cancelled ? "" : `${t.message} `}It is listed under Pools you created below.` });
      } else {
        setStatus({ kind: t.cancelled ? "cancelled" : "err", msg: t.message });
      }
      // Nothing was sent before the lane's own checks passed: no step strip, only the reason.
      setSteps((prev) => (prev.length === 1 && prev[0].label.startsWith("Checking") ? [] : prev.map((s) => (s.state === "active" ? { ...s, state: "todo" } : s))));
    } finally {
      setBusy(false);
    }
  }

  // Record it so it shows on /pools immediately. Vaults are the pool PDA's ATAs of the two mints (deterministic).
  function registerPool(pool: string, sig: string) {
    if (!canonical || !chain?.clmm) return;
    const poolPk = new PublicKey(pool);
    addMyPool({
      kind: "clmm", pool, program: chain.clmm.program,
      mintA: canonical.mint0, mintB: canonical.mint1,
      symbolA: canonical.sym0, symbolB: canonical.sym1,
      decimalsA: canonical.dec0, decimalsB: canonical.dec1,
      vaultA: vaultAtaFor(poolPk, new PublicKey(canonical.mint0)).toBase58(),
      vaultB: vaultAtaFor(poolPk, new PublicKey(canonical.mint1)).toBase58(),
      feeBps: tier.feePips / 100, tier: tier.tier,
      createdSig: sig, createdAt: Date.now(),
    });
  }

  // "Open it": a pool the app already lists opens on its own page; another one is added to Pools you created.
  async function openExisting() {
    if (!chain || !existing) return;
    const asFind = (t: Picked) => ({ mint: t.mint, symbol: t.symbol, decimals: t.decimals! });
    try {
      const r = await findPool(chain, "clmm", asFind(tokenA), asFind(tokenB), tier.feePips / 100);
      if (r.found) { if (!r.listed) addMyPool(r.entry); setOpened(r.listed ?? "mine"); }
    } catch { setStatus({ kind: "err", msg: "The network could not be read just now. Try again in a moment." }); }
  }
  const existingHref = existing && chain ? listedPoolHref(chain, "clmm", existing) : undefined;

  return (
    <div className="card" data-testid="create-clmm-panel" style={{ width: "100%", maxWidth: 520 }}>
      <div className="rowhead" style={{ marginBottom: 16 }}>
        <span className="side">{onBack ? <button className="chip" data-testid="clmm-create-back" onClick={onBack}><ArrowLeft size={13} />Back</button> : "Concentrated pool"}</span>
        <span className="side mono" style={{ color: "var(--faint)" }}>two tokens · price band</span>
      </div>

      {!lane && (
        <div className="note" data-testid="create-clmm-connect">Connect a wallet to create a pool.</div>
      )}

      <TokenPick label="First token" testid="clmm-token-a" picked={tokenA} onPick={onPickA} disabledMint={tokenB.mint} tokens={tokens} solanaRpc={chain?.solanaRpc ?? ""} />
      <TokenPick label="Second token" testid="clmm-token-b" picked={tokenB} onPick={onPickB} disabledMint={tokenA.mint} tokens={tokens} solanaRpc={chain?.solanaRpc ?? ""} />

      <div className="rowhead" style={{ marginTop: 14, marginBottom: 6 }}>
        <span className="side">Initial price</span>
        {canonical && <span className="side mono" style={{ color: "var(--faint)", textTransform: "none" }}>{canonical.sym1} per {canonical.sym0}</span>}
      </div>
      <div className="tokenrow">
        <div className="mid">
          <input className="amt" data-testid="clmm-price" inputMode="decimal" placeholder="0.0" value={price} onChange={(e) => { setStatus(null); setManualPrice(true); setPrice(cleanAmountInput(price, e.target.value, 18)); }} />
        </div>
      </div>
      <div className="sub" style={{ marginTop: 8 }} data-testid="create-clmm-price-line">
        {line}
        {manualPrice && market.ratio != null && <> <button type="button" className="chip" data-testid="create-clmm-use-market" onClick={() => setManualPrice(false)}>Use market price</button></>}
      </div>

      <div className="rowhead" style={{ marginTop: 16, marginBottom: 6 }}><span className="side">Liquidity range</span></div>
      <div className="seg" style={{ width: "100%" }} data-testid="clmm-range">
        <button style={{ flex: 1 }} aria-selected={range === "full"} data-testid="clmm-range-full" onClick={() => setRange("full")}>Full range</button>
        <button style={{ flex: 1 }} aria-selected={range === "custom"} data-testid="clmm-range-custom" onClick={() => setRange("custom")}>Custom range</button>
      </div>
      {range === "custom" && (
        <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
          <label style={{ flex: 1, minWidth: 0 }}>
            <div className="side" style={{ marginBottom: 6 }}>Min price</div>
            <div className="tokenrow"><div className="mid"><input className="amt" style={{ fontSize: 20 }} data-testid="clmm-min" inputMode="decimal" placeholder="0.0" value={minPrice} onChange={(e) => setMinPrice(cleanAmountInput(minPrice, e.target.value, 18))} /></div></div>
          </label>
          <label style={{ flex: 1, minWidth: 0 }}>
            <div className="side" style={{ marginBottom: 6 }}>Max price</div>
            <div className="tokenrow"><div className="mid"><input className="amt" style={{ fontSize: 20 }} data-testid="clmm-max" inputMode="decimal" placeholder="0.0" value={maxPrice} onChange={(e) => setMaxPrice(cleanAmountInput(maxPrice, e.target.value, 18))} /></div></div>
          </label>
        </div>
      )}

      <div className="rowhead" style={{ marginTop: 16, marginBottom: 6 }}><span className="side">Fee tier</span></div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {CLMM_CREATE_TIERS.map((t, i) => (
          <button key={t.tier} data-testid={`clmm-tier-${t.tier}`} className={`tier-chip${tierIdx === i ? " active" : ""}`} aria-pressed={tierIdx === i} onClick={() => setTierIdx(i)}>{t.tier}</button>
        ))}
      </div>

      <div className="sub" style={{ marginTop: 12 }}>
        You set the opening price. Add liquidity next.
      </div>

      {lane === "solana" && estimate && (
        <>
          <div className="sub" style={{ marginTop: 8 }} data-testid="create-clmm-rent">
            Needs about {fmtShort(estimate.rent, 9, 4, "up")} SOL for account rent: {clmmRentWhat(estimate)}{solHave != null ? `; you have ${fmtShort(solHave, 9, 4, "down")} SOL` : ""}.
          </div>
          <div className="sub" style={{ marginTop: 4 }} data-testid="create-clmm-network">{clmmNetworkFeeText(estimate)}.</div>
        </>
      )}

      {repricing && (
        <div className="note" data-testid="create-clmm-reprice" style={{ marginTop: 12 }}>
          This pool exists but holds no liquidity, at a different price. Creating it sets the price you entered.
        </div>
      )}

      {existing && (
        <div className="note err" data-testid="create-clmm-exists" style={{ marginTop: 12 }}>
          This pool already exists ({canonical?.sym0} / {canonical?.sym1} {tier.tier}). Add liquidity to it instead.{" "}
          {opened === "mine" ? <span data-testid="create-clmm-opened">It is now listed under Pools you created, below.</span>
            : existingHref ? <Link href={existingHref} data-testid="create-clmm-open-link">Open this pool</Link>
            : <button type="button" className="chip" data-testid="create-clmm-open" onClick={openExisting}>Open this pool</button>}
        </div>
      )}

      {reviewing && review && !btn.disabled && !btn.connect && (
        <div className="note trade-review create-review" data-testid="create-review">
          <div data-testid="create-review-pair">{review.pair} · {review.tier} · concentrated</div>
          {review.price && <div data-testid="create-review-price">Initial price {review.price}</div>}
          <div data-testid="create-review-rent">{review.rent}</div>
          {review.network && <div data-testid="create-review-network">{review.network}</div>}
          <div data-testid="create-review-fee">{review.fee}</div>
          {review.warning && <div className="rv-warn" data-testid="create-review-warning">{review.warning}</div>}
          <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
            <button className="btn ghost" data-testid="create-review-back" onClick={() => setReviewing(false)}>Back</button>
            <button className="btn" data-testid="create-confirm" onClick={onCreate}>Create pool</button>
          </div>
        </div>
      )}
      {!(reviewing && !btn.disabled && !btn.connect) && <button className="btn block" data-testid="create-clmm-btn" style={{ marginTop: 16 }} onClick={!btn.connect ? () => setReviewing(true) : onCreate} disabled={btn.disabled}>
        {btn.label}
      </button>}

      {feeText && <div className="sub" style={{ marginTop: 12 }} data-testid="create-clmm-fee-line">{feeText}</div>}
      {steps.length > 0 && (
        <div className="flow-strip-inline" data-testid="create-clmm-steps">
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
        <div className={`note ${status.kind === "done" ? "ok" : status.kind}`} data-testid="create-clmm-status" style={{ marginTop: 14 }}>
          {status.msg}
          {status.kind === "confirming" && status.txHash && chain && <> · <a data-testid="create-clmm-confirming-tx" href={explorerUrl(status.txHash, chain)} target="_blank" rel="noopener noreferrer">view tx<OutIcon size={12} className="lnk-ico" /></a></>}
          {poolAddr && openOn && clmmOn && <> <Link href={createdClmmHref(poolAddr)} data-testid="create-clmm-open-new">Open pool</Link> ·</>}
          {poolAddr && (
            <> Pool <span className="mono">{poolAddr.slice(0, 8)}…</span>{lastTx && chain && <> · <a data-testid="create-clmm-tx" href={explorerUrl(lastTx, chain)} target="_blank" rel="noopener noreferrer">view tx<OutIcon size={12} className="lnk-ico" /></a></>}</>
          )}
        </div>
      )}
    </div>
  );
}
