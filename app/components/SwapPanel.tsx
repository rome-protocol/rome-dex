"use client";

// SwapPanel — best-in-class DEX swap UI wired to live reserves.
// Quotes come from /api/tiers (per-fee-tier, server-side sdk/quote.mjs mirror);
// the UI shows a fee-tier selector (Auto = best-price tier) and routes the swap
// to the SELECTED tier's pool on whichever lane signs.
// Execution routes:
//   • the EVM wallet connected → EVM lane: the dex program called directly through
//     the CPI precompile (lib/directPath.ts), after one small account-setup
//     transaction for each token account the wallet does not have yet
//   • the Solana wallet connected  → Solana lane client-side (direct ix via window.solana)
//   • Neither connected  → the CTA reads "Connect wallet" and is disabled. There
//     is NO backend/demo signer — a swap only ever signs with the user's wallet.
// the EVM wallet takes priority when both are connected.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWallet } from "./WalletContext";
import { useFeature } from "./Features";
import LegStrip from "./LegStrip";
import { useActiveChain } from "@/lib/chains/store";
import { useSwapFlow, type FlowStep } from "./SwapFlow";
import {
  solanaSwap,
  pairsOf,
  pairById,
} from "@/lib/walletActions";
import type { MarketProps } from "./SwapCard";
import { directSwap, missingAtas, type DirectStage } from "@/lib/directPath";
import UsdValue, { usePrice, fmtUsd } from "./UsdValue";
import { TokenIcon, PairIcon } from "./TokenIcon";
import { TokenButton, TokenPickerModal, type PickerToken } from "./TokenPicker";
import { Dialog } from "./Dialog";
import { Tip } from "./Tooltip";
import { SwapSettings, slipBpsOf, type TipPreset, type SlipPreset } from "./SwapSettings";
import { ChevronDown, OutIcon, SwapIcon } from "./Icons";
import { useOpenBook, refreshOpenBook } from "@/lib/useOpenBook";
import { liveTiers } from "@/lib/liveTiers";
import { TokenTag } from "./TokenTag";
import { ReviewToken } from "./ReviewToken";
import { needsSwapAnyway, reviewTokenBlocks, tokenTag, labelSymbol } from "@/lib/tokenLabel.mjs";
import { routeKey, routeMayBeSent, routeLeftText } from "@/lib/reviewRoute.mjs";
import { allTokens, marketAfterPick, typedTokenKept } from "@/lib/swapPick.mjs";
import { networkPriorityFeeGwei } from "@/lib/gas";
import { toTxStatus } from "@/lib/txerror";
import { CONFIRMING_TEXT } from "@/lib/txWait.mjs";
import { isTxExpired } from "@/lib/solConfirm.mjs";
import { BALANCE_UNREADABLE_TEXT } from "@/lib/rpcRead.mjs";
import { parseHuman, fmtPlain, fmtShort } from "@/lib/amounts.mjs";
import { priceImpactPct, fmtImpact, fmtFee, cleanAmountInput, quoteView, tradeLoss, fmtLossPct, lossSentence, fmtRate, activeTierPool, pickedTierGone, TIER_LEFT_TEXT } from "@/lib/swapView.mjs";
import { useFitAmount } from "./useFitAmount";
import { slippagePct, slippageBpsFromText, isSlippageStop } from "@/lib/quoteGuard.mjs";
import { browserStorage, savedTradePrefs, saveTradePrefs, slipStateFromBps } from "@/lib/tradePrefs.mjs";
import { shortMint } from "@/lib/tokenMeta.mjs";
import { readSwapBalances } from "@/lib/swapBalances";
import { precheckEvmSwap } from "@/lib/swapPrecheck";
import { decideFreshQuote, minReceivedOf, maxSoldOf, PRICE_MOVED_TEXT, QUOTE_NOT_REFRESHED_TEXT } from "@/lib/quoteGuard.mjs";
import { flowFailText } from "@/lib/swapErrors.mjs";
import { explorerUrl } from "@/lib/explorer";

// Token descriptors for the live pool. A = 6 dec, B = 9 dec.
type Dir = "AtoB" | "BtoA";
type SwapMode = "exactIn" | "exactOut";

interface QuoteResult {
  amountIn: string;
  amountOut: string;
  feePaid: string;
  price: number;
  priceImpactPct: number;
  minReceived?: string; // exact-in
  maxSold?: string;     // exact-out
}

// Per-tier quote row from /api/tiers.
interface TierRow {
  tier: string;
  bps: number;
  spotPrice: number;
  amountIn: string | null;
  amountOut: string | null;
  feePaid: string | null;
  isBest: boolean;
}

interface ApiTiersResponse {
  dir: Dir;
  mode: SwapMode;
  bestTier: string | null;
  tiers: TierRow[];
  decimalsA: number;
  decimalsB: number;
  error?: string;
}

// "Auto" = follow the best tier the server picks; otherwise a fixed tier label.
type TierChoice = "auto" | string;

// Priority-fee (EVM tip) preset.

type SwapStatus = {
  kind: "ok" | "err" | "pending" | "cancelled" | "confirming";
  msg: string;
  txHash?: string;
  explorerUrl?: string;
} | null;

// A token descriptor derived from a pair side. Labels stay generic ("Token X")
// for bare single/double-letter symbols (test pools); a real symbol is the label.
// The test pool is A/B (no feed → no USD); a real pool like USDC/SOL lights USD up.
interface TokenDesc { sym: string; label: string; dec: number }
const isBare = (s: string) => s.length <= 2;
function tokenDesc(sym: string, dec: number): TokenDesc {
  return { sym, label: isBare(sym) ? `Token ${sym}` : sym, dec };
}

// Format a raw BigInt string (smallest unit) to human-readable given decimals.
function fmtRaw(raw: string | bigint | undefined, dec: number, sigfigs = 6): string {
  if (raw == null || raw === "") return "—";
  try {
    const n = BigInt(raw);
    const base = 10n ** BigInt(dec);
    const whole = n / base;
    const frac = (n % base).toString().padStart(dec, "0");
    const trimmed = frac.slice(0, sigfigs).replace(/0+$/, "");
    return trimmed ? `${whole}.${trimmed}` : `${whole}`;
  } catch { return "—"; }
}

function impactClass(pct: number): string {
  if (pct < 0.5) return "";
  if (pct < 2) return "impact-mid";
  return "impact-high";
}
// The breakdown's own rule for a value's colour (.meta .r .v) is stronger than the impact classes, so the
// colour is set on the element itself: a big loss must read red, not the normal ink.
function impactColor(pct: number): string | undefined {
  if (pct < 0.5) return undefined;
  return pct < 2 ? "var(--warn)" : "var(--down)";
}

type ActiveLane = "evm" | "solana";

const QUOTE_TIMEOUT_MS = 12_000;
const QUOTE_REFRESH_MS = 15_000;

// The market (pair) and the direction belong to the swap card, so Limit and DCA open on the same two tokens (SwapCard.tsx).
/** A wallet address for the review: its first `head` characters (the 0x of an EVM address counts as 2 of them, so 6), then its last 4. */
const shortAddr = (a: string, head: number) => (a.length > head + 5 ? `${a.slice(0, head)}…${a.slice(-4)}` : a);

export default function SwapPanel({ pairId, dir, onMarket }: MarketProps) {
  const wallet = useWallet();
  const { chain, chainId } = useActiveChain();
  // Open pools (the pool book, while the open-pools switch is on for this wallet) are markets beside the configured ones.
  const ob = useOpenBook();
  const pairs = useMemo(() => (chain ? pairsOf(chain, ob.tradeable) : []), [chain, ob.tradeable]);
  const [showPairModal, setShowPairModal] = useState(false);
  const [mode, setMode] = useState<SwapMode>("exactIn");

  // Active pair + its two token descriptors. Selecting a pair re-points the swap.
  const bookedPair = useMemo(() => (chain ? pairById(chain, pairId, ob.tradeable) : undefined), [chain, pairId, ob.tradeable]);
  // The market keeps its identity while the book changes in ways that are not its own (another pool appeared): a new object would quote and read balances again.
  const pairSig = bookedPair ? JSON.stringify([bookedPair.pairId, bookedPair.tiers.map((t) => [t.swapState.toBase58(), t.tier, t.listed, t.tokenA, t.tokenB])]) : "";
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const pair = useMemo(() => bookedPair, [chain, pairSig]);
  const tokenA = useMemo(() => tokenDesc(pair?.symbolA ?? "A", pair?.decimalsA ?? 6), [pair]);
  const tokenB = useMemo(() => tokenDesc(pair?.symbolB ?? "B", pair?.decimalsB ?? 9), [pair]);
  const tokenOf = useCallback(
    (d: Dir, side: "in" | "out"): TokenDesc =>
      d === "AtoB" ? (side === "in" ? tokenA : tokenB) : (side === "in" ? tokenB : tokenA),
    [tokenA, tokenB],
  );
  // The pools of a market that has an unlisted pool: the site has no numbers for it, so they are read live.
  const liveMarket = useMemo(() => (pair?.tiers.some((t) => t.listed === false) ? pair.tiers : null), [pair]);
  const [inputVal, setInputVal] = useState("");   // top field (You pay)
  const [outputVal, setOutputVal] = useState(""); // bottom field (You receive)
  const [tiersData, setTiersData] = useState<ApiTiersResponse | null>(null);
  const [tierChoice, setTierChoice] = useState<TierChoice>("auto"); // "auto" or a tier label
  const [quoting, setQuoting] = useState(false);
  // How the last price read ended (the label and note say it): idle | loading | ok | failed | timeout.
  const [fetchState, setFetchState] = useState<"idle" | "loading" | "ok" | "failed" | "timeout">("idle");
  const quoteSeq = useRef(0); // only the latest read may change the screen
  const [status, setStatus] = useState<SwapStatus>(null);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const showConfirmRef = useRef(false);
  showConfirmRef.current = showConfirm;
  // What the wallet can put into this swap (for SOL on the Solana lane: plain SOL + wSOL minus the swap's own costs), and the output token's balance.
  const [walletBalance, setWalletBalance] = useState<bigint | null>(null);
  const [outBalance, setOutBalance] = useState<bigint | null>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [balanceUnreadable, setBalanceUnreadable] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  // Priority fee (EVM tip): "normal" = congestion-aware network default,
  // "fast" = default + 1 gwei, "custom" = user-entered gwei.
  const [tipPreset, setTipPreset] = useState<TipPreset>("normal");
  const [customTipGwei, setCustomTipGwei] = useState("");
  const [pickSide, setPickSide] = useState<"in" | "out" | null>(null);
  const [networkTipGwei, setNetworkTipGwei] = useState<number | null>(null);
  // Slippage (settings chip): the same value bounds the card, the review and the check right before the send.
  const [slipPreset, setSlipPreset] = useState<SlipPreset>("0.5");
  const [slipCustom, setSlipCustom] = useState("");
  const slipBps = slipBpsOf(slipPreset, slipCustom);
  const slipText = slippagePct(slipBps);
  // trade-polish switch: the slippage is remembered per Rome chain, a stopped swap names it with a link to the settings, and the card announces its result.
  const polish = useFeature("trade-polish");
  const [slipOpenTick, setSlipOpenTick] = useState(0);
  const chainKey = chain?.chainId;
  // A slippage the person set before the switch and the chain were known stays, and is saved for the chain once it is known; later chain changes load that chain's slippage.
  const slipLooked = useRef(false), slipEarly = useRef(false);
  const slipNow = useRef({ preset: slipPreset, custom: slipCustom });
  slipNow.current = { preset: slipPreset, custom: slipCustom };
  useEffect(() => {
    if (!polish || !chainKey) return;
    const skip = !slipLooked.current && slipEarly.current;
    slipLooked.current = true;
    if (skip) {
      const { preset, custom } = slipNow.current;
      const early = preset === "custom" ? slippageBpsFromText(custom) : slipBpsOf(preset, "");
      if (early != null) saveTradePrefs(browserStorage(), chainKey, { slipBps: early });
    }
    const saved = skip ? null : savedTradePrefs(browserStorage(), chainKey).slipBps;
    if (!saved) return; // a chain with no saved slippage keeps the one that is set
    const s = slipStateFromBps(saved);
    setSlipPreset(s.preset as SlipPreset);
    setSlipCustom(s.custom);
  }, [polish, chainKey]);
  // Saved when the person sets it (a Custom value that is not a valid percentage is not saved).
  const rememberSlip = (preset: SlipPreset, custom: string) => {
    if (!slipLooked.current) slipEarly.current = true;
    if (!polish || !chainKey) return;
    const bps = preset === "custom" ? slippageBpsFromText(custom) : slipBpsOf(preset, "");
    if (bps != null) saveTradePrefs(browserStorage(), chainKey, { slipBps: bps });
  };
  const payInput = useRef<HTMLInputElement>(null), outInput = useRef<HTMLInputElement>(null);
  useFitAmount(payInput, inputVal);
  useFitAmount(outInput, outputVal);
  // Desktop only: the pay box takes focus at load so the first keystroke goes in (a phone keyboard must not pop up on load).
  useEffect(() => {
    if (typeof window !== "undefined" && window.matchMedia("(min-width: 700px)").matches) payInput.current?.focus();
  }, []);
  const [rateInverted, setRateInverted] = useState(false);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Suppress debounce when the non-active field is updated programmatically by quote response
  const suppressDebounce = useRef(false);
  // Put a quote-derived value into the field the person is NOT typing in, without re-quoting.
  // Inputs only ever receive plain text (fmtPlain): no commas, every decimal.
  const inputValRef = useRef(""), outputValRef = useRef("");
  const fillField = useCallback((side: "in" | "out", text: string) => {
    const current = side === "in" ? inputValRef.current : outputValRef.current;
    if (current === text) return; // no state change, so no effect run to clear the suppression
    suppressDebounce.current = true;
    if (side === "in") setInputVal(text); else setOutputVal(text);
  }, []);

  inputValRef.current = inputVal; outputValRef.current = outputVal;

  // Determine which lane is active. the EVM wallet takes priority. null = no wallet.
  const activeLane: ActiveLane | null = wallet.evm
    ? "evm"
    : wallet.solana
    ? "solana"
    : null;

  // Surface the congestion-aware network default tip (EVM lane only).
  useEffect(() => {
    if (activeLane !== "evm" || !chain) return;
    let cancelled = false;
    networkPriorityFeeGwei(chain.evmRpc)
      .then((g) => { if (!cancelled) setNetworkTipGwei(g); })
      .catch(() => { if (!cancelled) setNetworkTipGwei(0); });
    return () => { cancelled = true; };
  }, [activeLane, chain]);

  // Resolve the effective tip (gwei) to pass to the swap. undefined → let the
  // resolver use the live network default at send time.
  const effectiveTipGwei: number | undefined = (() => {
    if (tipPreset === "custom") {
      const v = parseFloat(customTipGwei);
      return Number.isFinite(v) && v >= 0 ? v : undefined;
    }
    if (tipPreset === "fast") return (networkTipGwei ?? 0) + 1;
    return undefined; // "normal" → network default
  })();

  const tokenIn = tokenOf(dir, "in");
  const tokenOut = tokenOf(dir, "out");
  const decIn = tokenIn.dec, decOut = tokenOut.dec;
  // The token pills open the picker: every token of the chain. Choosing the token on the other side flips the swap; choosing one that
  // has no pool with the other side moves to the first market that has it (lib/swapPick.mjs).
  const plainPairs = useMemo(() => pairs.map((p) => ({ pairId: p.pairId, mintA: p.mintA.toBase58(), mintB: p.mintB.toBase58(), symbolA: p.symbolA, symbolB: p.symbolB, decimalsA: p.decimalsA, decimalsB: p.decimalsB })), [pairs]);
  const mintIn = pair ? (dir === "AtoB" ? pair.mintA : pair.mintB).toBase58() : "";
  const mintOut = pair ? (dir === "AtoB" ? pair.mintB : pair.mintA).toBase58() : "";
  // What the pools list says about each token of an open pool (verified, look-alike): the picker tags the ones that are not verified.
  const factsByMint = useMemo(() => {
    const m = new Map<string, { verified: boolean; lookalikeOf: string | null }>();
    for (const e of ob.entries) for (const t of [e.tier.tokenA, e.tier.tokenB]) if (t) m.set(t.mint, { verified: t.verified, lookalikeOf: t.lookalikeOf });
    return m;
  }, [ob.entries]);
  const pickerTokens: PickerToken[] = pickSide
    ? allTokens(plainPairs).map((t: { mint: string; symbol: string; decimals: number }) => ({ mint: t.mint, symbol: t.symbol, decimals: t.decimals, ...(factsByMint.get(t.mint) ?? {}) }))
    : [];
  function onPickToken(t: PickerToken) {
    const side = pickSide;
    setPickSide(null);
    if (!side) return;
    if (t.mint === (side === "in" ? mintIn : mintOut)) return; // the token already chosen: nothing changes
    if (t.mint === (side === "in" ? mintOut : mintIn)) { flip(); return; } // the token on the other side: the two sides swap
    const m = marketAfterPick(plainPairs, { side, pickedMint: t.mint, otherMint: side === "in" ? mintOut : mintIn });
    if (m) selectPair(m.pairId, m.dir as Dir);
  }

  // Which tier's quote is active: the server's best when "auto", else the picked tier.
  const bestTier = tiersData?.bestTier ?? null;
  const activeTier: string | null =
    tierChoice === "auto" ? bestTier : tierChoice;
  const activeRow: TierRow | undefined =
    tiersData?.tiers.find((t) => t.tier === activeTier) ??
    tiersData?.tiers.find((t) => t.isBest);

  // Build a QuoteResult (with derived price-impact + slippage bound) from the
  // active tier's row. Mirrors the math /api/quote used to do server-side.
  const q: QuoteResult | null = (() => {
    if (!activeRow || activeRow.amountIn == null || activeRow.amountOut == null) return null;
    const amountIn = BigInt(activeRow.amountIn);
    const amountOut = BigInt(activeRow.amountOut);
    const spot = activeRow.spotPrice;
    if (mode === "exactIn") {
      const price = amountIn === 0n ? 0 : Number(amountOut) / Number(amountIn);
      return {
        amountIn: activeRow.amountIn, amountOut: activeRow.amountOut,
        feePaid: activeRow.feePaid ?? "0", price, priceImpactPct: priceImpactPct(amountIn, amountOut, spot),
        minReceived: minReceivedOf(amountOut, slipBps).toString(),
      };
    }
    // Exact-out: the shown price is in per out, but the spot is out per in, so the impact compares out/in with the spot.
    const execRate = amountOut === 0n ? 0 : Number(amountIn) / Number(amountOut);
    return {
      amountIn: activeRow.amountIn, amountOut: activeRow.amountOut,
      feePaid: activeRow.feePaid ?? "0", price: execRate, priceImpactPct: priceImpactPct(amountIn, amountOut, spot),
      maxSold: maxSoldOf(amountIn, slipBps).toString(),
    };
  })();

  const swapFlow = useSwapFlow();

  // ── Journey look-ahead ────────────────────────────────────────────────────
  // Publish a TRUTHFUL per-user plan to the journey strip whenever a quote is
  // live: the account-setup step appears only when a real read says that
  // prompt will actually happen for THIS wallet.
  const planKey = q ? `${activeLane}|${pairId}|${dir}|${mode}|${q.amountIn}|${activeTier}|${slipBps}` : null;
  const plannedKey = useRef<string | null>(null);
  useEffect(() => {
    if (!swapFlow) return;
    const phase = swapFlow.flow.phase;
    if (phase === "running" || sendingRef.current) return; // never touch a live run
    if (!q || !activeLane) {
      plannedKey.current = null;
      // Keep a success/error receipt on screen; only clear a stale plan.
      if (phase === "idle") swapFlow.reset();
      return;
    }
    // A terminal receipt stays until the user actually re-quotes.
    if (phase !== "idle" && planKey === plannedKey.current) return;
    let cancelled = false;
    const inSym = tokenIn.sym, outSym = tokenOut.sym;
    const receiveSub =
      mode === "exactIn" && q.minReceived
        ? `at least ${fmtRaw(q.minReceived, decOut)} ${outSym}`
        : `exactly ${fmtRaw(q.amountOut, decOut)} ${outSym}, or the trade doesn't happen`;
    const tail: FlowStep[] = [
      { id: "confirm", title: "Confirm in your wallet", state: "todo" },
      {
        id: "swap",
        title: `${inSym} → ${outSym} on the shared pool`,
        sub: `${activeTier ?? ""} fee tier · settles entirely or not at all`,
        state: "todo",
      },
      { id: "receive", title: `${outSym} lands in your wallet`, sub: receiveSub, state: "todo" },
    ];
    if (activeLane === "solana") {
      plannedKey.current = planKey;
      swapFlow.plan("sol", tail, false);
      return;
    }
    // EVM lane: read the chain to see whether the account-setup prompt will happen
    // (the output token account, if the wallet has none yet).
    (async () => {
      let needsSetup = false;
      try {
        if (!chain || !pair) throw new Error("chain not ready");
        needsSetup = (await missingAtas(chain, wallet.evm!, "swap", dir, activeTier ?? undefined, pairId)).length > 0;
      } catch {
        // Unknown → don't promise either way; show the setup as possible.
        needsSetup = true;
      }
      if (cancelled || !swapFlow) return;
      plannedKey.current = planKey;
      const prep: FlowStep = { id: "prepare", title: "Prepare your account", sub: "a quick extra confirmation, only the first time", state: "todo" };
      const steps: FlowStep[] = needsSetup ? [prep, ...tail] : tail;
      swapFlow.plan("evm", steps, needsSetup);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey, swapFlow?.flow.phase, sending]);


  // One read of the per-tier quotes for a raw amount (the typed side is exact).
  const requestTiers = useCallback(async (raw: bigint, d: Dir, m: SwapMode, timeoutMs?: number): Promise<ApiTiersResponse> => {
    const param = m === "exactIn" ? `amountIn=${raw}` : `amountOut=${raw}`;
    // A market with an unlisted pool has no numbers on the site: its pools are read from the chain (lib/liveTiers.ts), in the same shape.
    if (liveMarket && chain) {
      const read = liveTiers(chain, liveMarket, d, m, raw) as Promise<ApiTiersResponse>;
      if (!timeoutMs) return read;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const stop = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("tiers timeout")), timeoutMs); });
      try { return await Promise.race([read, stop]); } finally { if (timer) clearTimeout(timer); }
    }
    // With a limit (the typed-amount read), a read that does not answer in time is a timeout, said as such.
    const ctl = new AbortController();
    const timer = timeoutMs ? setTimeout(() => ctl.abort(), timeoutMs) : undefined;
    try {
      const res = await fetch(`/api/tiers?chain=${encodeURIComponent(chainId)}&${param}&dir=${d}&pairId=${encodeURIComponent(pairId)}${ob.enabled ? "&open=1" : ""}`, { cache: "no-store", signal: ctl.signal });
      // An error answer ({ error }, no tiers) is a failed read, not data.
      if (!res.ok) throw new Error(`tiers ${res.status}`);
      return await res.json();
    } catch (e) {
      if (ctl.signal.aborted) throw new Error("tiers timeout");
      throw e;
    } finally { if (timer) clearTimeout(timer); }
  }, [pairId, chainId, chain, liveMarket, ob.enabled]);

  // Fetch per-tier quotes from the server
  // `silent`: the read that keeps a quote on screen fresh. It shows no "quoting…" and a failed read leaves the quote as it was.
  const fetchQuote = useCallback(async (val: string, d: Dir, m: SwapMode, silent = false) => {
    const dec = m === "exactIn" ? tokenOf(d, "in").dec : tokenOf(d, "out").dec;
    const raw = parseHuman(val, dec);
    const seq = ++quoteSeq.current;
    if (!raw || raw <= 0n) { setTiersData(null); setQuoting(false); setFetchState("idle"); return; }

    if (!silent) { setQuoting(true); setFetchState("loading"); }
    try {
      const data = await requestTiers(raw, d, m, QUOTE_TIMEOUT_MS);
      if (seq !== quoteSeq.current) return; // a newer read has taken over
      setTiersData(data);
      setFetchState("ok");
      // Populate the OTHER field from the active tier's quote (best when auto).
      const rowSel: TierChoice = data.bestTier ?? "auto";
      const row =
        (tierChoice === "auto" ? data.tiers.find((t) => t.isBest) : data.tiers.find((t) => t.tier === tierChoice)) ??
        data.tiers.find((t) => t.tier === rowSel);
      if (row && row.amountIn != null && row.amountOut != null) {
        if (m === "exactIn") fillField("out", fmtPlain(row.amountOut, tokenOf(d, "out").dec));
        else fillField("in", fmtPlain(row.amountIn, tokenOf(d, "in").dec));
      } else fillField(m === "exactIn" ? "out" : "in", ""); // no usable figure for the active tier: never leave the old tier's number
    } catch (e) {
      if (seq !== quoteSeq.current) return;
      if (silent) return; // the quote on screen stays; Confirm still takes a fresh one
      fillField(m === "exactIn" ? "out" : "in", "");
      setTiersData(null);
      setFetchState(e instanceof Error && e.message === "tiers timeout" ? "timeout" : "failed");
    }
    setQuoting(false);
  }, [tierChoice, tokenOf, requestTiers, fillField]);

  // Debounce quote fetch on input changes
  useEffect(() => {
    // Skip if this state update was caused by a quote response populating the other field
    if (suppressDebounce.current) { suppressDebounce.current = false; return; }
    // The review is open: nothing re-quotes under the person (a change of the book is read by the 15 s refresh after the review closes).
    if (showConfirmRef.current) return;
    if (debounce.current) clearTimeout(debounce.current);
    const activeVal = mode === "exactIn" ? inputVal : outputVal;
    // A new amount drops any read still in flight for the old one (it must not fill the other box or cancel this timer),
    // and ends the last answer's message: the next read starts in 350 ms.
    quoteSeq.current += 1;
    setFetchState("idle");
    if (!activeVal) { setTiersData(null); setQuoting(false); return; }
    debounce.current = setTimeout(() => fetchQuote(activeVal, dir, mode), 350);
    return () => { if (debounce.current) clearTimeout(debounce.current); };
  }, [inputVal, outputVal, dir, mode, tierChoice, fetchQuote]);

  // Read both balances of the pair for this wallet (what it can put in, and what it holds of the output).
  // null = the read FAILED (never shown as a zero balance); 0n = really empty.
  // Re-read on wallet, lane, pair, direction or tier change, and after every successful swap (refreshBalances).
  useEffect(() => {
    if (!activeLane || !chain || !pair) { setWalletBalance(null); setOutBalance(null); setBalanceUnreadable(false); return; }
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      const b = await readSwapBalances({ chain, lane: activeLane, evm: wallet.evm, solana: wallet.solana, pair, dir });
      if (cancelled) return;
      // A failed read says so (no "Insufficient"); the next good read clears it.
      setBalanceUnreadable(b.spendable === null);
      setWalletBalance(b.spendable);
      setOutBalance(b.output);
      // A failed read is read again; a good read is only re-read on the events above.
      if (b.spendable === null) retry = setTimeout(() => { if (!cancelled) setRetryTick((n) => n + 1); }, 20_000);
    })();
    return () => { cancelled = true; if (retry) clearTimeout(retry); };
  }, [dir, activeLane, chain, wallet.evm, wallet.solana, pair, tierChoice, retryTick]);

  // After a swap lands: read the balances now and again 4 s later (the chain may not have settled on the first read).
  const refreshBalances = useCallback(() => {
    setRetryTick((n) => n + 1);
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => setRetryTick((n) => n + 1), 4_000);
  }, []);
  useEffect(() => () => { if (refreshTimer.current) clearTimeout(refreshTimer.current); }, []);

  // Flip keeps the numbers with their tokens: each box takes the other's text and the typed side follows its number (typed 10 USDC to
  // SOL becomes "receive exactly 10 USDC" from SOL), then the quote is read again for the new direction (the old one is for the other way).
  function flip() {
    setMode(mode === "exactIn" ? "exactOut" : "exactIn");
    setInputVal(outputVal);
    setOutputVal(inputVal);
    onMarket(pairId, dir === "AtoB" ? "BtoA" : "AtoB");
    setTiersData(null);
    setFetchState("idle");
    setStatus(null);
  }

  // Switch the active market. The tier choice always resets. The typed amount stays when the token of the side it was typed in
  // is still there (it is quoted again); otherwise the boxes are cleared.
  function selectPair(id: string, nextDir: Dir = "AtoB") {
    setShowPairModal(false);
    setPickSide(null);
    const kept = typedTokenKept(plainPairs, { pairId, dir }, { pairId: id, dir: nextDir }, mode === "exactIn" ? "in" : "out");
    onMarket(id, nextDir);
    if (kept) {
      if (mode === "exactIn") setOutputVal(""); else setInputVal("");
    } else {
      setMode("exactIn");
      setInputVal("");
      setOutputVal("");
    }
    setTiersData(null);
    setTierChoice("auto");
    setFetchState("idle");
    setStatus(null);
  }

  // Check insufficient balance against what the swap may TAKE: the typed amount (exact-in) or the maximum
  // sold, amountIn + 0.5% (exact-out), not the amount shown in the field.
  const parsedInput = parseHuman(inputVal, decIn);
  const mayTake: bigint | null = mode === "exactIn" ? parsedInput : q?.maxSold ? BigInt(q.maxSold) : null;
  const isInsufficientBalance =
    walletBalance !== null &&
    mayTake !== null &&
    mayTake > walletBalance &&
    activeLane !== null;

  // The pool of the shown fee tier. A best tier from the server that the browser's book does not have yet (a pool listed in the last 20 s) is not the first tier's pool:
  // the quote is not ready, and the book is read again (below).
  const tierPick = activeTierPool(pair?.tiers, activeTier, ob.enabled);
  const activePool = tierPick.pool;
  const hasQuote = Boolean(q) && !tierPick.unknown;
  // A tier picked by hand whose pool left the book cannot come back: back to Auto (the best pool), with a line saying so. Not while a review is open or a send runs (the review's own route check speaks then).
  const tierGone = pickedTierGone(tierChoice, pair?.tiers, ob.enabled);
  useEffect(() => {
    if (!tierGone) return;
    setTierChoice("auto");
    if (!showConfirmRef.current && !sendingRef.current) setStatus({ kind: "cancelled", msg: TIER_LEFT_TEXT });
  }, [tierGone]);
  useEffect(() => { if (tierPick.unknown && !tierGone && chainId) refreshOpenBook(chainId); }, [tierPick.unknown, tierGone, chainId, tiersData]);
  // What the trade loses: the larger of the dollar gap between the two sides and the price impact against the pool.
  const priceIn = usePrice(mintIn), priceOut = usePrice(mintOut); // by mint: a token that only calls itself USDC has no price
  // What the pool of the shown fee tier says about its tokens (open pools only: a configured token is verified by the config). A token that is not verified, or
  // that copies a configured token's symbol, is tagged, and the review of a swap through it asks for "Swap anyway".
  const factsIn = (dir === "AtoB" ? activePool?.tokenA : activePool?.tokenB) ?? undefined;
  const factsOut = (dir === "AtoB" ? activePool?.tokenB : activePool?.tokenA) ?? undefined;
  // What a screen reader hears for the market button: an open market says so, with the tag of a token that is not verified (the visible marker and tag are text beside the name).
  const marketTag = pair?.source === "open" ? tokenTag({ verified: pair.tokenA?.verified !== false && pair.tokenB?.verified !== false, lookalikeOf: pair.tokenA?.lookalikeOf ?? pair.tokenB?.lookalikeOf }) : null;
  const marketSpoken = pair?.source === "open" ? `, open pool${marketTag ? `, ${marketTag}` : ""}` : "";
  // A pool shown only under "Show all" (not listed) is reviewed the same way, even when both its tokens are verified.
  const unlistedPool = activePool?.listed === false;
  const swapAnyway = needsSwapAnyway([factsIn, factsOut]) || unlistedPool;
  const [blockIn, blockOut] = reviewTokenBlocks([factsIn, factsOut], unlistedPool);
  // The route of the screen now: market, direction, fee tier and pool. The review pins it when it opens (onSwapClick).
  const routeNow = routeKey({ pairId, dir, tier: activeTier, swapState: activePool?.swapState.toBase58() });
  const routeNowRef = useRef(routeNow);
  routeNowRef.current = routeNow;
  const reviewPin = useRef<{ key: string; label: string } | null>(null);
  // The reviewed route is gone while the review is open (its market left the book, was hidden, or the switch went off, and the card fell back to the
  // chain's default market): the review closes, the quote and the typed amount go, and nothing is sent.
  useEffect(() => {
    const pin = reviewPin.current;
    if (!showConfirm || !pin || pin.key === routeNow) return;
    quoteSeq.current += 1;
    setShowConfirm(false);
    setTiersData(null); setInputVal(""); setOutputVal(""); setQuoting(false); setFetchState("idle");
    setStatus({ kind: "err", msg: routeLeftText(pin.label) });
  }, [showConfirm, routeNow]);
  // The dollar gap uses every price, a pool estimate too: on the deepest pool it is just fee plus impact; on another pool the gap shows.
  const usdOf = (raw: string | undefined, dec: number, p: { price: number | null; source?: string | null } | null): number | null =>
    raw != null && p?.price != null && p.price > 0 ? (Number(BigInt(raw)) / 10 ** dec) * p.price : null;
  const loss = q
    ? tradeLoss({ payUsd: usdOf(q.amountIn, decIn, priceIn) ?? NaN, receiveUsd: usdOf(q.amountOut, decOut, priceOut) ?? NaN, impactPct: q.priceImpactPct })
    : null;
  const lossLevel = loss?.level ?? "none";
  const lossColor = lossLevel === "none" ? undefined : "var(--down)";
  // The big-loss review needs a tick before Confirm; it starts empty every time the review opens.
  const [lossAck, setLossAck] = useState(false);
  // What the quote is doing, in words: the button label and the note under it come from this.
  const typedVal = mode === "exactIn" ? inputVal : outputVal;
  const view = quoteView({
    typed: typedVal, dec: mode === "exactIn" ? decIn : decOut, fetchState: tierPick.unknown ? "loading" : fetchState, hasQuote,
    tiersLoaded: tiersData != null, tierChoice, symOut: tokenOut.sym, mode,
    zeroOut: q != null && BigInt(q.amountOut) <= 0n,
  });
  // `sending` is true for the whole send, however the screen reads: "still confirming" ends the wait on screen, not the send.
  // The quote must be the one for what is typed now (view.kind "ready"), and must pay out something.
  const canSwap = Boolean(activeLane) && hasQuote && view.kind === "ready" && !status?.kind.includes("pending") && !isInsufficientBalance && !sending;

  // Keep a quote on screen fresh: read it again every 15 s while an amount is typed and the page is visible. Paused while the review is
  // open or a send is running, so the review never changes under the person; the check right before the send stays as it was.
  const busyNow = useRef(false);
  busyNow.current = showConfirm || sending || status?.kind === "pending" || fetchState !== "ok";
  useEffect(() => {
    if (!typedVal) return;
    const id = setInterval(() => {
      if (busyNow.current || document.visibilityState !== "visible") return;
      void fetchQuote(typedVal, dir, mode, true);
    }, QUOTE_REFRESH_MS);
    return () => clearInterval(id);
  }, [typedVal, dir, mode, fetchQuote]);

  // Fee label follows the active tier (its label IS the total fee, e.g. "0.30%").
  const feeLabel = `Fee (${activeTier ?? "—"})`;

  // The rate of THIS trade (what the quote pays per token, not the pool's spot price), in human units: out per 1 in, from the quote's
  // own amounts. Click it on the card or in the review to read it the other way round; the dollar value of the token on the left of
  // the "=" comes from the shared USD rule (an estimate with "≈" for a token with no feed).
  const rateOutPerIn = q && BigInt(q.amountIn) > 0n && BigInt(q.amountOut) > 0n
    ? (Number(q.amountOut) / Number(q.amountIn)) * 10 ** (decIn - decOut)
    : null;
  const rateFrom = rateInverted ? tokenOut : tokenIn, rateTo = rateInverted ? tokenIn : tokenOut;
  const rateValue = rateOutPerIn != null ? (rateInverted ? 1 / rateOutPerIn : rateOutPerIn) : null;
  const rateUsd = (rateInverted ? priceOut : priceIn)?.price ?? null;
  const rateText = rateValue != null && fmtRate(rateValue) ? `1 ${rateFrom.sym} = ${fmtRate(rateValue)} ${rateTo.sym}` : null;
  const rateUsdText = rateUsd != null && rateUsd > 0 ? `≈ ${fmtUsd(rateUsd)}` : null;

  async function executeSwap() {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try { await executeSwapInner(); } finally { sendingRef.current = false; setSending(false); }
  }

  // Right before sending (after the click, before any wallet prompt): take a FRESH quote of the shown tier.
  // A price that broke the bound the person reviewed stops the swap and shows the new numbers; otherwise the
  // swap goes out with the tighter of the shown and the fresh limit (never looser than what the person reviewed).
  // Returns null when nothing may be sent (the status says why).
  async function takeFreshLimits(): Promise<{ minOut?: bigint; maxIn?: bigint } | null> {
    if (!q) return null;
    setStatus({ kind: "pending", msg: "Checking the latest price…" });
    let data: ApiTiersResponse | null = null;
    try {
      data = await requestTiers(BigInt(mode === "exactIn" ? q.amountIn : q.amountOut), dir, mode);
    } catch { /* decided below as "stale" */ }
    // The route stays the one the person reviewed: the same fee tier.
    const row = data?.tiers?.find((t) => t.tier === activeTier);
    const d = decideFreshQuote({
      mode, bps: slipBps, shown: { amountIn: q.amountIn, amountOut: q.amountOut },
      fresh: row && row.amountIn != null && row.amountOut != null ? { amountIn: row.amountIn, amountOut: row.amountOut } : null,
    });
    if (d.kind === "stale") { setStatus({ kind: "err", msg: QUOTE_NOT_REFRESHED_TEXT }); return null; }
    if (d.kind === "moved") {
      setTiersData(data);
      // The fields show the row the screen will use after this update (with Auto, the new best tier may differ
      // from the reviewed one), so the numbers and the breakdown agree.
      const shownRow = (tierChoice === "auto" ? data!.tiers.find((t) => t.isBest) : data!.tiers.find((t) => t.tier === tierChoice)) ?? row;
      const f = shownRow && shownRow.amountIn != null && shownRow.amountOut != null ? shownRow : d.fresh;
      if (mode === "exactIn") fillField("out", fmtPlain(f.amountOut as string, decOut));
      else fillField("in", fmtPlain(f.amountIn as string, decIn));
      setStatus({ kind: "err", msg: PRICE_MOVED_TEXT });
      return null;
    }
    return { minOut: d.minOut, maxIn: d.maxIn };
  }

  async function executeSwapInner() {
    if (!q || !chain) return;
    // The route this send is built for is the one the person reviewed, now and right before each lane signs: a pool that left the book is never swapped through.
    const builtRoute = routeNow;
    // The pool itself is pinned into every builder, so a builder that looks the pool up again after its awaits cannot find another one.
    const reviewedSwapState = activePool?.swapState.toBase58();
    const routeKept = () => routeMayBeSent(reviewPin.current, builtRoute, routeNowRef.current);
    const routeGone = () => { setStatus({ kind: "err", msg: routeLeftText(reviewPin.current?.label ?? "The market") }); };
    if (!routeKept()) { routeGone(); return; }

    // Setup transactions that already landed when a later step fails: the failure text must say so.
    let setupLanded = 0;
    const onSetupLanded = () => { setupLanded += 1; };
    // One honest failure path for the swap's own errors.
    const failWith = (e: unknown) => {
      const t = toTxStatus(e, { setupLanded });
      if (t.confirming) {
        setStatus({ kind: "confirming", msg: t.message, txHash: t.confirming.txHash, explorerUrl: explorerUrl(t.confirming.txHash, chain) });
        swapFlow?.confirming(t.confirming.txHash, explorerUrl(t.confirming.txHash, chain), t.message);
        // It may still land: read the balances now and again in 4 s.
        refreshBalances();
        return;
      }
      setStatus({ kind: t.cancelled ? "cancelled" : "err", msg: t.message });
      swapFlow?.fail(flowFailText({ message: t.message, cancelled: t.cancelled, setupLanded }));
    };

    // Before the first prompt: a fresh quote, and (EVM lane) a check that the wallet can pay for the whole sequence.
    const limits = await takeFreshLimits();
    if (!limits) return;
    if (!routeKept()) { routeGone(); return; }
    const minOut = limits.minOut ?? 0n;
    const maxIn = limits.maxIn ?? 0n;
    const amountIn = BigInt(q.amountIn), amountOut = BigInt(q.amountOut);
    // What the person is told after the send, from the quote (taken before the boxes are cleared); the side that was not fixed is "about".
    const paidText = `${fmtShort(amountIn, decIn)} ${tokenIn.sym}`, gotText = `${fmtShort(amountOut, decOut)} ${tokenOut.sym}`;
    const doneMsg = mode === "exactIn" ? `Swapped ${paidText} for about ${gotText}` : `Swapped about ${paidText} for ${gotText}`;

    if (activeLane === "evm") {
      try {
        setStatus({ kind: "pending", msg: "Checking your balances…" });
        const check = await precheckEvmSwap({
          chain, eoa: wallet.evm!, dir, mode, tier: activeTier ?? undefined, pairId, expectSwapState: reviewedSwapState,
          amountIn: mode === "exactIn" ? amountIn : undefined, minOut: mode === "exactIn" ? minOut : undefined,
          amountOut: mode === "exactOut" ? amountOut : undefined, maxIn: mode === "exactOut" ? maxIn : undefined,
          priorityFeeGwei: effectiveTipGwei, inputSymbol: tokenIn.sym, inputDecimals: decIn,
        });
        if (!check.ok) { setStatus({ kind: "err", msg: check.reason }); return; }
      } catch (e: unknown) {
        // The estimate or a read failed before anything was sent.
        const t = toTxStatus(e);
        setStatus({ kind: "err", msg: t.message });
        return;
      }

      if (!routeKept()) { routeGone(); return; }
      setStatus({ kind: "pending", msg: "Confirm the swap in your wallet…" });
      swapFlow?.start();
      try {
        // The EVM lane calls the dex program directly (lib/directPath.ts): account
        // setup when a token account is missing, then the swap. onStage
        // narrates the journey strip from what ACTUALLY happens on-chain.
        const onStage = (stage: DirectStage) => {
          if (stage === "prepare") {
            swapFlow?.step("prepare", "active");
            setStatus({ kind: "pending", msg: "Prepare your account…" });
          }
          if (stage === "prepared") swapFlow?.step("prepare", "done");
          if (stage === "sign") {
            swapFlow?.step("confirm", "active");
            setStatus({ kind: "pending", msg: "Confirm the swap in your wallet…" });
          }
        };
        const common = { chain, eoa: wallet.evm!, dir, tier: activeTier ?? undefined, pairId, expectSwapState: reviewedSwapState, priorityFeeGwei: effectiveTipGwei, onStage, onSetupLanded };
        const txHash = mode === "exactIn"
          ? await directSwap({ ...common, mode: "exactIn", amountIn, minOut })
          : await directSwap({ ...common, mode: "exactOut", amountOut, maxIn });
        setStatus({
          kind: "ok",
          msg: doneMsg,
          txHash,
          explorerUrl: explorerUrl(txHash, chain),
        });
        swapFlow?.succeed(txHash, explorerUrl(txHash, chain));
        setInputVal(""); setOutputVal(""); setTiersData(null);
        refreshBalances();
      } catch (e: unknown) {
        failWith(e);
        // Setup that landed changed the balances' facts (an account now exists): read them again.
        if (setupLanded > 0) refreshBalances();
      }
      return;
    }

    if (activeLane === "solana") {
      if (!routeKept()) { routeGone(); return; }
      setStatus({ kind: "pending", msg: "Confirm the swap in your wallet…" });
      swapFlow?.start();
      try {
        const onStage = () => swapFlow?.step("confirm", "active");
        // After 20 s without a result the screen says "still confirming" with the link; the wait goes on.
        const onConfirming = (s: string) => {
          setStatus({ kind: "confirming", msg: CONFIRMING_TEXT, txHash: s, explorerUrl: explorerUrl(s, chain) });
          swapFlow?.confirming(s, explorerUrl(s, chain), CONFIRMING_TEXT);
          refreshBalances(); // it may still land
        };
        const common = { chain, userPubkey: wallet.solana!, dir, tier: activeTier ?? undefined, pairId, expectSwapState: reviewedSwapState, onStage, onConfirming };
        const sig = mode === "exactIn"
          ? await solanaSwap({ ...common, mode: "exactIn", amountIn, minOut })
          : await solanaSwap({ ...common, mode: "exactOut", amountOut, maxIn });
        setStatus({
          kind: "ok",
          msg: doneMsg,
          txHash: sig,
          explorerUrl: explorerUrl(sig, chain),
        });
        swapFlow?.succeed(sig, explorerUrl(sig, chain));
        setInputVal(""); setOutputVal(""); setTiersData(null);
        refreshBalances();
      } catch (e: unknown) {
        // The blockhash ran out and the transaction never landed: said plainly, once.
        if (isTxExpired(e)) {
          const msg = "The swap did not go through. Nothing moved.";
          setStatus({ kind: "err", msg });
          swapFlow?.fail(msg);
          return;
        }
        // One transaction does the account setup and the swap together: nothing was sent before it.
        failWith(e);
      }
      return;
    }

    // No wallet connected → nothing to sign with. The CTA is disabled in this
    // state, so this is only a defensive guard.
  }

  function onSwapClick() {
    // No wallet yet: the CTA IS the connect control (one chooser, any wallet).
    if (!activeLane) { void wallet.connect(); return; }
    if (!canSwap) return;
    setLossAck(false);
    reviewPin.current = { key: routeNow, label: `${pair?.symbolA ?? ""} / ${pair?.symbolB ?? ""}` }; // the route the person reviews
    quoteSeq.current += 1; // a read still in flight must not change the review once it is open
    setShowConfirm(true);
  }

  async function onConfirmSwap() {
    setShowConfirm(false);
    await executeSwap();
  }

  function onCancelSwap() {
    setShowConfirm(false);
  }

  // Swap button label. No wallet → "Connect wallet" (disabled); a real DEX signs
  // only with the user's wallet.
  const swapBtnLabel = !activeLane
    ? "Connect wallet"
    : status?.kind === "pending" || sending
    ? "Swapping…"
    : isInsufficientBalance
    ? `Insufficient ${tokenIn.sym}`
    : view.cta
    ? view.cta
    : lossLevel !== "none"
    ? "Swap anyway"
    : `Swap ${tokenIn.sym} → ${tokenOut.sym}`;

  return (
    <div className="card" data-testid="swap-panel">
      {/* Hidden swap-mode indicator for tests */}
      <span data-testid="swap-mode" style={{ display: "none" }}>{mode}</span>
      {/* trade-polish: the one live region of this card, with the card's own strings: the result or stop reason, else the quote note */}
      {polish && <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="swap-live">{status && status.kind !== "pending" ? status.msg : (view.note ?? "")}</div>}

      {/* Market (pair) selector — the market you trade, kept distinct from the
          token chips on the pay / receive rows. The lane isn't shown here: like
          every other screen, the swap simply uses the connected wallet. */}
      <div className="rowhead" style={{ marginBottom: 8 }}>
        <span className="side">Market</span>
        <SwapSettings
          slipPreset={slipPreset} onSlipPreset={(p) => { setSlipPreset(p); rememberSlip(p, slipCustom); setStatus(null); }} slipCustom={slipCustom} onSlipCustom={(v) => { setSlipCustom(v); rememberSlip(slipPreset, v); setStatus(null); }}
          openTick={slipOpenTick}
          tip={activeLane === "evm" ? { preset: tipPreset, onPreset: (p) => { setTipPreset(p); setStatus(null); }, custom: customTipGwei, onCustom: (v) => { setCustomTipGwei(v); setStatus(null); }, networkGwei: networkTipGwei } : undefined}
        />
      </div>
      <button
        type="button"
        data-testid="market-select"
        className="market-select"
        onClick={() => setShowPairModal(true)}
        aria-label={`Choose the market, now ${pair?.symbolA ?? ""} / ${pair?.symbolB ?? ""}${marketSpoken}`}
        aria-haspopup="dialog"
      >
        <PairIcon a={{ symbol: pair?.symbolA ?? "A" }} b={{ symbol: pair?.symbolB ?? "B" }} />
        {pair?.source === "open" ? (
          // An open market: its name, and on a line of its own the "Open pool" marker and the tag of a token that is not verified (a twin of a configured market has the same name).
          <span className="market-main">
            <span className="market-name">{pair.symbolA} / {pair.symbolB}</span>
            <span className="market-tags">
              <span className="ttag ttag-open" data-testid="market-open">Open pool</span>
              <TokenTag facts={{ verified: pair.tokenA?.verified !== false && pair.tokenB?.verified !== false, lookalikeOf: pair.tokenA?.lookalikeOf ?? pair.tokenB?.lookalikeOf }} testid="market-tag" />
            </span>
          </span>
        ) : <span className="market-name">{pair?.symbolA ?? "—"} / {pair?.symbolB ?? "—"}</span>}
        <span className="market-right">
          {activeTier && <span className="badge tier">{activeTier}</span>}
          <ChevronDown size={16} className="market-caret" />
        </span>
      </button>


      <div style={{ marginTop: 16 }}>
        {/* Input leg — You pay */}
        <div className="rowhead">
          <span className="side" data-testid="input-label">
            {mode === "exactIn" ? "You pay" : "You pay (estimated)"}
          </span>
          {activeLane !== null && balanceUnreadable && (
            <div className="balance-row">
              <span data-testid="wallet-balance-unreadable">{BALANCE_UNREADABLE_TEXT}</span>
            </div>
          )}
          {activeLane !== null && walletBalance !== null && (
            <div className="balance-row">
              <Tip text={activeLane === "solana" && tokenIn.sym === "SOL" ? "Your SOL, minus what this swap itself costs (account rent and fees)" : undefined} align="end" focusable>
                <span data-testid="wallet-balance">
                  Balance {fmtShort(walletBalance, decIn)} {tokenIn.sym}
                </span>
              </Tip>
              {/* Nothing to put in with an empty balance: no Max or Half to press */}
              {walletBalance > 0n && (
                <>
                  <button
                    data-testid="max-btn"
                    onClick={() => {
                      setMode("exactIn");
                      setInputVal(fmtPlain(walletBalance, decIn));
                      setOutputVal("");
                      setStatus(null);
                    }}
                  >
                    Max
                  </button>
                  <button
                    data-testid="half-btn"
                    onClick={() => {
                      setMode("exactIn");
                      setInputVal(fmtPlain(walletBalance / 2n, decIn));
                      setOutputVal("");
                      setStatus(null);
                    }}
                  >
                    Half
                  </button>
                </>
              )}
            </div>
          )}
        </div>
        <div className="amount-row">
          <input
            data-testid="swap-input"
            ref={payInput}
            inputMode="decimal"
            placeholder="0.0"
            value={inputVal}
            onChange={(e) => {
              const v = cleanAmountInput(inputVal, e.target.value, decIn);
              if (v === inputVal) return; // refused (a second dot, more decimals than the token has): the box keeps its text
              setInputVal(v);
              setOutputVal("");
              setMode("exactIn");
              setStatus(null);
              setFetchState("idle"); // the quote on screen is for the old amount: Confirm waits at once, not after the next render
            }}
            data-fit="" style={{ flex: 1 }}
          />
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
              <TokenButton testid="token-in" ariaLabel="You pay token" token={{ symbol: tokenIn.sym, mint: mintIn }} label={tokenIn.label} onClick={() => setPickSide("in")} />
              {tokenTag(factsIn) && <div className="pill-tag"><TokenTag facts={factsIn} testid="pill-tag-in" /></div>}
            </div>
          </div>
        </div>
        <div style={{ marginTop: 5, paddingLeft: 2, fontSize: 13.5, color: "var(--fg3)", fontFamily: "var(--font-mono)", display: "flex", justifyContent: "space-between" }}>
          <span aria-hidden="true">&nbsp;</span>
          <UsdValue mint={mintIn} rawAmount={q?.amountIn} decimals={decIn} className="mono" />
        </div>

        {/* Flip button */}
        <div className="swap-flip">
          <Tip text="Flip direction">
            <button data-testid="flip-btn" className="enhanced" onClick={flip} aria-label="Flip direction">
              <SwapIcon size={16} />
            </button>
          </Tip>
        </div>

        {/* Output leg — You receive */}
        <div className="rowhead">
          <span className="side" data-testid="output-label">
            {mode === "exactIn" ? "You receive" : "You receive (exact)"}
          </span>
          {quoting && <span className="side" style={{ color: "var(--rome-purple)" }}>quoting…</span>}
          {activeLane !== null && outBalance !== null && (
            <div className="balance-row">
              <span data-testid="wallet-balance-out">Balance {fmtShort(outBalance, decOut)} {tokenOut.sym}</span>
            </div>
          )}
        </div>
        <div className="amount-row">
          <input
            data-testid="swap-output"
            inputMode="decimal"
            placeholder="0.0"
            value={outputVal}
            onChange={(e) => {
              const v = cleanAmountInput(outputVal, e.target.value, decOut);
              if (v === outputVal) return;
              setOutputVal(v);
              setInputVal("");
              setMode("exactOut");
              setStatus(null);
              setFetchState("idle"); // the quote on screen is for the old amount: Confirm waits at once, not after the next render
            }}
            ref={outInput} data-fit="" style={{ flex: 1 }}
          />
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end" }}>
              <TokenButton testid="token-out" ariaLabel="You receive token" token={{ symbol: tokenOut.sym, mint: mintOut }} label={tokenOut.label} onClick={() => setPickSide("out")} />
              {tokenTag(factsOut) && <div className="pill-tag"><TokenTag facts={factsOut} testid="pill-tag-out" /></div>}
            </div>
          </div>
        </div>
        <div style={{ marginTop: 5, paddingLeft: 2, fontSize: 13.5, color: "var(--fg3)", fontFamily: "var(--font-mono)", display: "flex", justifyContent: "flex-end" }}>
          <span style={{ display: "inline-flex", gap: 6, alignItems: "baseline" }}>
            <UsdValue mint={mintOut} rawAmount={q?.amountOut} decimals={decOut} className="mono" />
            {hasQuote && loss && loss.pct >= 0.01 && (
              <span data-testid="loss-pct" className="mono" style={{ color: lossColor }}>(-{fmtLossPct(loss.pct)}%)</span>
            )}
          </span>
        </div>
      </div>

      {/* The rate of this trade: the only rate on the card (price impact below shows the gap to the pool). Click to read it the other way. */}
      {hasQuote && rateText && (
        <button type="button" data-testid="rate" className="rate-line mono" onClick={() => setRateInverted((v) => !v)} aria-label="Show the rate the other way round">
          <span>{rateText}</span>
          {rateUsdText && <span data-testid="rate-usd" className="rate-usd">({rateUsdText})</span>}
          <span aria-hidden="true" className="rate-flip">⇄</span>
        </button>
      )}

      {/* A big loss is said in words before the button */}
      {hasQuote && loss && lossLevel !== "none" && (
        <div data-testid="loss-warning" role="alert" style={{ marginTop: 12, padding: "10px 12px", borderRadius: 10, border: "1px solid var(--down)", color: "var(--down)", fontSize: 14, lineHeight: 1.4 }}>
          {lossSentence(loss)}
        </div>
      )}

      {/* Swap CTA */}
      <button
        data-testid="swap-btn"
        className="btn block"
        onClick={onSwapClick}
        disabled={activeLane ? (!canSwap || status?.kind === "pending" || sending) : false}
        style={{ marginTop: 20 }}
      >
        {swapBtnLabel}
      </button>

      {/* Why there is no price yet, when there is a reason; a failed read can be tried again */}
      {view.note && (
        <div data-testid="quote-note" className="note err" style={{ marginTop: 14 }}>
          {view.note}
          {view.retry && (
            <>
              {" "}
              <button
                type="button"
                data-testid="quote-retry"
                className="btn ghost"
                style={{ marginLeft: 6 }}
                onClick={() => { void fetchQuote(typedVal, dir, mode); }}
              >
                Try again
              </button>
            </>
          )}
        </div>
      )}

      {/* Status message */}
      {status && status.kind !== "pending" && (
        <div data-testid="swap-status" className={`note ${status.kind}`} style={{ marginTop: 14 }}>
          {(status.kind === "ok" || status.kind === "confirming") && status.txHash ? (
            <>
              {status.msg} ·{" "}
              <a
                data-testid="tx-link"
                href={status.explorerUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                view tx<OutIcon size={12} className="lnk-ico" />
              </a>
            </>
          ) : (
            status.msg
          )}
        </div>
      )}
      {polish && status && status.kind === "err" && isSlippageStop(status.msg) && (
        <div data-testid="slippage-fact" style={{ marginTop: 8, fontSize: 13.5, color: "var(--muted)" }}>
          Slippage {slipText}% · <button type="button" data-testid="slippage-change" className="use-market tp-link" onClick={() => setSlipOpenTick((n) => n + 1)}>Change</button>
        </div>
      )}

      {/* What this trade will do, for THIS wallet — appears with a quote, tracks
          live, lands the receipt. Inline; nothing until there is something to say. */}
      <LegStrip />

      {/* Fee tier: only when the market has a choice of tiers (the market badge names the tier otherwise). Auto follows the best price. */}
      {(pair?.tiers.length ?? 0) > 1 && (
        <div data-testid="tier-selector" style={{ marginTop: 16 }}>
          <div className="rowhead" style={{ marginBottom: 6 }}>
            <span className="side">Fee tier</span>
            <span className="side mono" data-testid="selected-tier" style={{ color: "var(--rome-purple)" }}>
              {tierChoice === "auto"
                ? `Auto${activeTier ? ` · ${activeTier}` : ""}`
                : tierChoice}
            </span>
          </div>
          <div className="tier-row">
            <button
              data-testid="tier-auto"
              className={`tier-chip${tierChoice === "auto" ? " active" : ""}`}
              onClick={() => { setTierChoice("auto"); setStatus(null); }}
              aria-pressed={tierChoice === "auto"}
            >
              Auto
            </button>
            {(pair?.tiers ?? []).map((t) => {
              const row = tiersData?.tiers.find((r) => r.tier === t.tier);
              const isBest = Boolean(row?.isBest);
              const selected = tierChoice === t.tier;
              return (
                <Tip key={t.tier} text={row ? `${isBest ? "Best price. " : ""}You receive ${fmtRaw(row.amountOut ?? "", decOut)} ${tokenOut.sym}` : undefined} block>
                  <button
                    data-testid={`tier-option-${t.tier}`}
                    className={`tier-chip${selected ? " active" : ""}`}
                    onClick={() => { setTierChoice(t.tier); setStatus(null); }}
                    aria-pressed={selected}
                    style={{ fontFamily: "var(--font-mono)" }}
                  >
                    {t.tier}
                    {isBest && <span data-testid={`best-badge-${t.tier}`} className="best-badge">Best</span>}
                  </button>
                </Tip>
              );
            })}
          </div>
        </div>
      )}

      {/* Quote breakdown */}
      {hasQuote && q && (
        <div className="meta" data-testid="quote-breakdown" style={{ marginTop: 18 }}>
          <div className="r">
            <span className="k">Price impact</span>
            <span className={`v mono ${impactClass(q.priceImpactPct)}`} data-testid="price-impact" style={{ color: impactColor(q.priceImpactPct) }}>
              {fmtImpact(q.priceImpactPct)}
            </span>
          </div>
          <div className="r">
            <span className="k">{feeLabel}</span>
            <span className="v mono" data-testid="fee-paid">
              {fmtFee(q.feePaid, decIn)} {tokenIn.sym}
            </span>
          </div>
          {mode === "exactIn" && q.minReceived && (
            <div className="r">
              <span className="k">Min received ({slipText}% slip)</span>
              <span className="v mono" data-testid="min-received" style={{ color: "var(--rome-purple)" }}>
                {fmtRaw(q.minReceived, decOut)} {tokenOut.sym}
              </span>
            </div>
          )}
          {mode === "exactOut" && q.maxSold && (
            <div className="r">
              <span className="k">Max sold ({slipText}% slip)</span>
              <span className="v mono" data-testid="max-sold" style={{ color: "var(--rome-purple)" }}>
                {fmtRaw(q.maxSold, decIn)} {tokenIn.sym}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Pair selector modal — lists every pair that has a live pool. */}
      {showPairModal && (
        <Dialog title="Select a pair" onClose={() => setShowPairModal(false)} testid="pair-modal" closeTestid="pair-modal-close">
          {ob.enabled && (
            <div className="mkt-all">
              <span data-testid="show-all-note">
                {!ob.showAll ? "Listed pools" : ob.slot.unlisted && ob.slot.unlisted.total > ob.slot.unlisted.returned ? `All pools · first ${ob.slot.unlisted.returned} of ${ob.slot.unlisted.total} unlisted` : "All pools"}
              </span>
              <button type="button" className="chip" data-testid="show-all-toggle" aria-pressed={ob.showAll} onClick={() => ob.setShowAll(!ob.showAll)}>Show all</button>
            </div>
          )}
          <div className="tlist" role="list">
            {pairs.map((pr) => {
              const selected = pr.pairId === pairId;
              return (
                <button key={pr.pairId} type="button" className="trow" data-testid={`pair-option-${pr.pairId}`} aria-pressed={selected} onClick={() => selectPair(pr.pairId)}>
                  <PairIcon a={{ symbol: pr.symbolA, mint: pr.mintA.toBase58() }} b={{ symbol: pr.symbolB, mint: pr.mintB.toBase58() }} />
                  <span className="trow-id">
                    <span className="trow-sym">{pr.pairName}{pr.source === "open" && <><TokenTag facts={pr.tokenA} testid={`pair-tag-a-${pr.pairId}`} /><TokenTag facts={pr.tokenB} testid={`pair-tag-b-${pr.pairId}`} /></>}</span>
                    {pr.source === "open" && <span className="trow-name" style={{ whiteSpace: "normal" }} data-testid={`pair-source-${pr.pairId}`}>{pr.listed ? "Open pool" : "Open pool · Unlisted"} · <span style={{ whiteSpace: "nowrap" }}>{shortMint(pr.tiers[0].swapState.toBase58())}</span></span>}
                  </span>
                  <span className="trow-addr mono">{pr.tiers.length} fee tier{pr.tiers.length === 1 ? "" : "s"}</span>
                </button>
              );
            })}
            {ob.blocked.map((e) => (
              <button key={e.tier.swapState} type="button" className="trow" disabled aria-disabled="true" data-testid={`pair-blocked-${e.tier.swapState}`}>
                <PairIcon a={{ symbol: e.tier.symbolA, mint: e.tier.mintA }} b={{ symbol: e.tier.symbolB, mint: e.tier.mintB }} />
                <span className="trow-id">
                  <span className="trow-sym">{e.tier.pairName}<TokenTag facts={e.tier.tokenA} testid={`blocked-tag-a-${e.tier.swapState}`} /><TokenTag facts={e.tier.tokenB} testid={`blocked-tag-b-${e.tier.swapState}`} /></span>
                  <span className="trow-why" data-testid={`pair-blocked-why-${e.tier.swapState}`}>Not tradeable · {e.why}</span>
                </span>
                <span className="trow-addr mono">{e.tier.tier}</span>
              </button>
            ))}
          </div>
        </Dialog>
      )}

      {/* Token picker: the pills of You pay / You receive */}
      {pickSide && (
        <TokenPickerModal title="Select token" testid="token-picker" tokens={pickerTokens} selectedMint={pickSide === "in" ? mintIn : mintOut} onClose={() => setPickSide(null)} onPick={onPickToken} />
      )}

      {/* Confirm modal overlay */}
      {showConfirm && q && (
        <Dialog title="Review swap" onClose={onCancelSwap} testid="confirm-modal" closeTestid="confirm-modal-close" dismissOnGround={false}>
            <div className="meta" style={{ marginTop: 0 }}>
              <div className="r">
                <span className="k">You pay</span>
                <span className="v mono" data-testid="review-pay">
                  <TokenIcon symbol={tokenIn.sym} mint={mintIn} size={18} /> {fmtPlain(q.amountIn, decIn)} {tokenIn.sym}{mode === "exactIn" ? "" : " (est.)"}
                  <UsdValue mint={mintIn} rawAmount={q.amountIn} decimals={decIn} className="review-usd" block />
                </span>
              </div>
              <div className="r">
                <span className="k">You receive</span>
                <span className="v mono" data-testid="review-receive">
                  <TokenIcon symbol={tokenOut.sym} mint={mintOut} size={18} /> {fmtPlain(q.amountOut, decOut)} {tokenOut.sym}{mode === "exactIn" ? " (est.)" : ""}
                  <UsdValue mint={mintOut} rawAmount={q.amountOut} decimals={decOut} className="review-usd" block />
                </span>
              </div>
              <div className="r">
                <span className="k">Signing with</span>
                <span className="v mono" data-testid="review-wallet">{activeLane === "evm" ? `EVM wallet ${shortAddr(String(wallet.evm), 6)}` : `Solana wallet ${shortAddr(String(wallet.solana), 4)}`}</span>
              </div>
              {rateText && (
                <div className="r">
                  <span className="k">Rate</span>
                  <button type="button" className="rate-line mono" data-testid="review-rate" onClick={() => setRateInverted((v) => !v)} aria-label="Show the rate the other way round">
                    <span>{rateText}</span>
                    {rateUsdText && <span className="rate-usd">({rateUsdText})</span>}
                    <span aria-hidden="true" className="rate-flip">⇄</span>
                  </button>
                </div>
              )}
              <div className="r">
                <span className="k">Price impact</span>
                <span className={`v mono ${impactClass(q.priceImpactPct)}`} style={{ color: impactColor(q.priceImpactPct) }}>
                  {fmtImpact(q.priceImpactPct)}
                </span>
              </div>
              <div className="r">
                <span className="k">{feeLabel}</span>
                <span className="v mono">{fmtFee(q.feePaid, decIn)} {tokenIn.sym}</span>
              </div>
              {activePool?.source === "open" && (
                <div className="r">
                  <span className="k">Pool</span>
                  <span className="v mono" data-testid="review-pool">Open pool · {shortMint(activePool.swapState.toBase58())}</span>
                </div>
              )}
              {mode === "exactIn" && q.minReceived && (
                <div className="r">
                  <span className="k">Min received ({slipText}% slip)</span>
                  <span className="v mono" style={{ color: "var(--rome-purple)" }}>
                    {fmtRaw(q.minReceived, decOut)} {tokenOut.sym}
                  </span>
                </div>
              )}
              {mode === "exactOut" && q.maxSold && (
                <div className="r">
                  <span className="k">Max sold ({slipText}% slip)</span>
                  <span className="v mono" style={{ color: "var(--rome-purple)" }}>
                    {fmtRaw(q.maxSold, decIn)} {tokenIn.sym}
                  </span>
                </div>
              )}
            </div>
            {factsIn && blockIn && <ReviewToken symbol={tokenIn.sym} mint={mintIn} facts={factsIn} testid="review-token-in" />}
            {factsOut && blockOut && <ReviewToken symbol={tokenOut.sym} mint={mintOut} facts={factsOut} testid="review-token-out" />}
            {loss && lossLevel !== "none" && (
              <div data-testid="loss-warning-review" role="alert" style={{ marginTop: 12, padding: "10px 12px", borderRadius: 10, border: "1px solid var(--down)", color: "var(--down)", fontSize: 14, lineHeight: 1.4 }}>
                {lossSentence(loss)}
                {lossLevel === "confirm" && (
                  <label style={{ display: "flex", gap: 8, alignItems: "flex-start", marginTop: 8, color: "var(--ink)", cursor: "pointer" }}>
                    <input type="checkbox" data-testid="loss-ack" checked={lossAck} onChange={(e) => setLossAck(e.target.checked)} style={{ marginTop: 3 }} />
                    <span>I understand I get much less than I pay</span>
                  </label>
                )}
              </div>
            )}
            <div className="modal-actions">
              <button
                data-testid="cancel-swap-btn"
                className="btn ghost"
                onClick={onCancelSwap}
              >
                Cancel
              </button>
              <button
                data-testid="confirm-swap-btn"
                className={swapAnyway ? "btn btn-swap-anyway" : "btn"}
                onClick={onConfirmSwap}
                disabled={lossLevel === "confirm" && !lossAck}
              >
                {swapAnyway ? "Swap anyway" : "Confirm"}
              </button>
            </div>
        </Dialog>
      )}
    </div>
  );
}
