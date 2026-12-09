"use client";

// OrdersForm — Limit + DCA order placement (dual-lane).
//   • Limit: one-shot. minOutPerTranche = amountIn × limit price (dst units).
//   • DCA:   N tranches every `interval`. trancheIn = amountIn / N, rounded up; the min price sets a
//            per-tranche floor and starts at the market less the chain's setting (1% unless set).
// Fills happen automatically once the price is met; the filler earns a small fee
// (0.10%, ≤0.50% cap). Orders expire after 7 days (1d, 7d or 30d with the trade-polish switch on).
//
// The limit price starts at the current market rate for the pair, direction and tier
// (what the order would pay out right now) and follows them until the person types
// their own; then their value stays, and "use market" resets it. Under the box the
// form says, live, what the order pays at least (amount x price) and how the price
// compares with the market.
//
// The compact flow strip below the CTA is a TRUTHFUL look-ahead + live tracker:
// the Solana lane is one signature; the EVM lane names the exact prompt count
// from a real chain read (account setup, then the order). Steps advance from the
// actual placement callbacks; on success the tx hash lands in the strip; on
// failure it says what landed (orderFailText): nothing moved only when nothing was sent.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWallet } from "./WalletContext";
import { useActiveChain } from "@/lib/chains/store";
import { useActionFlow } from "./useActionFlow";
import FlowStrip, { type FlowCopy } from "./FlowStrip";
import type { FlowStep } from "@/lib/flowState";
import {
  pairsOf,
  pairById,
  findPoolForTier,
} from "@/lib/walletActions";
import {
  placeOrder,
  placeOrderEvm,
  previewOrderEvm,
  precheckOrderEvm,
  saveTrackedOrder,
  KEEPER_FEE_BPS,
  MAX_KEEPER_FEE_BPS,
} from "@/lib/orders";
import { readOrderBalance } from "@/lib/orderBalances";
import { dcaFloorBpsOf } from "@/lib/ordersProgram.mjs";
import { parseHuman, fmtPlain, fmtShort } from "@/lib/amounts.mjs";
import { cleanAmountInput } from "@/lib/swapView.mjs";
import { useFitAmount } from "./useFitAmount";
import { BALANCE_UNREADABLE_TEXT } from "@/lib/rpcRead.mjs";
import {
  PRICE_SCALE, priceToMinOut, marketRateOf, priceText, effectivePrice, limitVsMarket,
  receiveAtLeastText, isInsufficient, orderFailText, fillsNow, amountAfterKeeperFee, flipPrice,
  fmtSpan, fmtEvery, dcaRunSecs, dcaTooLong, orderButtonLabel, vsMarketWarning, dcaTrancheIn, dcaFloorMinOut, minOutToPrice,
  ORDER_LIFETIME_SECS, EXPIRY_CHOICES, DEFAULT_EXPIRY_ID, expirySecsOf, LIMIT_CHIPS, limitChipPrice, orderLiveText,
} from "@/lib/orderView.mjs";
import { useFeature } from "./Features";
import { TokenButton, TokenPickerModal, type PickerToken } from "@/components/TokenPicker";
import { Tip } from "@/components/Tooltip";
import { SwapIcon } from "@/components/Icons";
import { allTokens, marketAfterPick } from "@/lib/swapPick.mjs";
import UsdValue from "@/components/UsdValue";
import type { MarketProps } from "./SwapCard";
import { toTxStatus } from "@/lib/txerror";
import { CONFIRMING_TEXT } from "@/lib/txWait.mjs";
import { explorerUrl } from "@/lib/explorer";

type Dir = "AtoB" | "BtoA";
type OrderKind = "limit" | "dca";
type ActiveLane = "evm" | "solana";

const SPOT_REFRESH_MS = 15_000;
const FILL_QUOTE_DEBOUNCE_MS = 400;

const KEEPER_FEE_PCT = (KEEPER_FEE_BPS / 100).toFixed(2); // "0.10"
const KEEPER_FEE_CAP_PCT = (MAX_KEEPER_FEE_BPS / 100).toFixed(2); // "0.50"

const INTERVAL_UNITS: { id: string; label: string; secs: number }[] = [
  { id: "min", label: "min", secs: 60 },
  { id: "hour", label: "hour", secs: 3600 },
  { id: "day", label: "day", secs: 86400 },
];

// The market (pair) and the direction belong to the swap card (SwapCard.tsx), so Market, Limit and DCA open on the same two tokens.
export default function OrdersForm({ kind, pairId, dir, onMarket }: { kind: OrderKind } & MarketProps) {
  const wallet = useWallet();
  const { chain } = useActiveChain();
  const flowApi = useActionFlow();
  // trade-polish switch: limit price chips, a 1d / 7d / 30d expiry, and the card's screen-reader announcements. Off: the form is as it was.
  const polish = useFeature("trade-polish");
  const [expiryId, setExpiryId] = useState(DEFAULT_EXPIRY_ID);
  const lifetimeSecs = polish ? expirySecsOf(expiryId) : ORDER_LIFETIME_SECS;
  const pairs = useMemo(() => (chain ? pairsOf(chain, []) : []), [chain]); // configured markets only: orders are not placed on open pools
  const [tier, setTier] = useState<string>("0.30%");
  const [amount, setAmount] = useState("");
  const amountInput = useRef<HTMLInputElement>(null), priceInput = useRef<HTMLInputElement>(null);
  // null = the person has not typed a price: the box shows the market rate and follows it. Any typed value (even empty) is theirs.
  const [userPrice, setUserPrice] = useState<string | null>(null);
  const [tranches, setTranches] = useState("4");
  const [intervalVal, setIntervalVal] = useState("1");
  const [intervalUnit, setIntervalUnit] = useState("hour");
  // The market rate (dst per 1 src) of each pool of the pair, keyed by the pool's swap-state address: the order names exactly one pool.
  // Kept with the chain, pair and direction it was read for, so a rate in the old direction's units is never used for the new one.
  const [spot, setSpot] = useState<{ key: string; rates: Record<string, number> } | null>(null);
  // The pool's quote (dst raw) of the amount after the keeper fee, for the "fills at once" claim: what the keeper itself would ask.
  const [fillQuote, setFillQuote] = useState<{ key: string; out: bigint | null } | null>(null);
  // What the price box showed before a flip turned it into the other direction's units (flipPrice), so a flip straight back restores it.
  const flipOrigin = useRef<{ typed: string; shown: string } | null>(null);
  const [spotFailed, setSpotFailed] = useState(false);
  const [spotTick, setSpotTick] = useState(0);
  const [planHint, setPlanHint] = useState("");
  const [planPrompts, setPlanPrompts] = useState(1);
  // What the wallet can put in (null = unknown or the read failed), and whether the read failed.
  const [balance, setBalance] = useState<bigint | null>(null);
  const [balanceUnreadable, setBalanceUnreadable] = useState(false);
  const [balanceTick, setBalanceTick] = useState(0);

  const pair = useMemo(() => (chain ? pairById(chain, pairId, []) : undefined), [chain, pairId]);
  // Reset the tier if the selected pair doesn't offer it.
  useEffect(() => {
    if (pair && !pair.tiers.some((t) => t.tier === tier)) setTier(pair.tiers[0]?.tier ?? "0.30%");
  }, [pair, tier]);

  // Limit and DCA share this form (it stays mounted between the tabs): a price typed on one tab is not the other's.
  useEffect(() => { setUserPrice(null); flipOrigin.current = null; }, [kind]);

  const pool = useMemo(() => (chain ? findPoolForTier(chain, tier, pairId, []) ?? null : null), [chain, tier, pairId]);
  const srcSym = dir === "AtoB" ? (pair?.symbolA ?? "A") : (pair?.symbolB ?? "B");
  const dstSym = dir === "AtoB" ? (pair?.symbolB ?? "B") : (pair?.symbolA ?? "A");
  const decSrc = dir === "AtoB" ? (pair?.decimalsA ?? 6) : (pair?.decimalsB ?? 9);
  const decDst = dir === "AtoB" ? (pair?.decimalsB ?? 9) : (pair?.decimalsA ?? 6);

  const activeLane: ActiveLane | null = wallet.evm ? "evm" : wallet.solana ? "solana" : null;

  // The market rate of the chosen pair and direction on the ACTIVE chain (wallet-independent, like the swap quote): it prefills the
  // limit price. Read again every 15 s while the form is open (the old numbers stay until the new ones arrive, so an unedited box
  // does not flash empty). A failed read says so on the form and never blocks placement.
  const chainId = chain?.chainId;
  const spotKey = `${chainId}|${pairId}|${dir}`;
  useEffect(() => {
    const t = setInterval(() => setSpotTick((n) => n + 1), SPOT_REFRESH_MS);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!pairId || !chainId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/tiers?chain=${encodeURIComponent(chainId)}&dir=${dir}&pairId=${encodeURIComponent(pairId)}`, { cache: "no-store" });
        const data = await res.json();
        if (!Array.isArray(data?.tiers)) throw new Error("no tiers");
        const map: Record<string, number> = {};
        for (const t of data.tiers) {
          // spotPrice is raw reserveOut/reserveIn → human dst-per-src.
          const rate = marketRateOf(t.spotPrice, decSrc, decDst);
          if (rate != null && typeof t.swapState === "string") map[t.swapState] = rate;
        }
        if (cancelled) return;
        setSpot({ key: `${chainId}|${pairId}|${dir}`, rates: map });
        setSpotFailed(false);
      } catch {
        if (!cancelled) setSpotFailed(true);
      }
    })();
    return () => { cancelled = true; };
  }, [chainId, dir, pairId, decSrc, decDst, spotTick]);

  const poolKey = pool?.swapState.toBase58();
  const marketRate = poolKey && spot?.key === spotKey ? spot.rates[poolKey] : undefined;
  const amountRaw = parseHuman(amount, decSrc);
  const trancheCount = kind === "dca" ? Math.max(1, Math.floor(Number(tranches) || 0)) : 1;
  const trancheInRaw = dcaTrancheIn(amountRaw, trancheCount);
  // The pool's quote of what a fill swaps (the limit order's amount, or a DCA tranche, less the keeper fee): what the keeper itself would ask.
  // It decides "fills at once" and the DCA's default floor. Read once an amount is typed (debounced, like the swap's quote); unknown while
  // it loads or fails, and then neither is claimed.
  const fillBase = kind === "limit" ? amountRaw : trancheInRaw;
  const fillNet = fillBase && fillBase > 0n ? amountAfterKeeperFee(fillBase, KEEPER_FEE_BPS) : 0n;
  const fillKey = chainId && poolKey && fillNet > 0n ? `${chainId}|${pairId}|${dir}|${poolKey}|${fillNet}` : null;
  useEffect(() => {
    if (!fillKey || !chainId || !poolKey) { setFillQuote(null); return; }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/tiers?chain=${encodeURIComponent(chainId)}&dir=${dir}&pairId=${encodeURIComponent(pairId)}&amountIn=${fillNet}`, { cache: "no-store" });
        const data = await res.json();
        if (!res.ok || !Array.isArray(data?.tiers)) throw new Error("no quote");
        const mine = data.tiers.find((t: { swapState?: string }) => t.swapState === poolKey);
        if (!cancelled) setFillQuote({ key: fillKey, out: mine?.amountOut != null ? BigInt(mine.amountOut) : null });
      } catch {
        if (!cancelled) setFillQuote(null);
      }
    }, FILL_QUOTE_DEBOUNCE_MS);
    return () => { cancelled = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fillKey, spotTick]);
  // The limit order starts at the market. A DCA's floor starts at the pool's quote of one tranche less the chain's floor setting (1% by
  // default), since the program refuses an order with no floor. Both follow the pool until the person types their own price.
  const dcaDefaultMinOut = kind === "dca" && fillQuote && fillQuote.key === fillKey ? dcaFloorMinOut(fillQuote.out, dcaFloorBpsOf(chain)) : null;
  const marketText = kind === "limit"
    ? (marketRate ? priceText(marketRate) : "")
    : (dcaDefaultMinOut != null && trancheInRaw ? minOutToPrice(dcaDefaultMinOut, trancheInRaw, decSrc, decDst) : "");
  const limitPrice = effectivePrice(userPrice, marketText);
  const priceEdited = userPrice !== null;
  useFitAmount(amountInput, amount);
  useFitAmount(priceInput, limitPrice);

  // Balance of what is sold (for SOL on the Solana lane: plain SOL + wSOL minus what the order itself costs).
  // Read again on wallet, pair or direction change, after a placement, and while it keeps failing.
  useEffect(() => {
    if (!activeLane || !chain || !pair) { setBalance(null); setBalanceUnreadable(false); return; }
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      const b = await readOrderBalance({ chain, lane: activeLane, evm: wallet.evm, solana: wallet.solana, pair, dir });
      if (cancelled) return;
      setBalance(b);
      setBalanceUnreadable(b === null);
      if (b === null) retry = setTimeout(() => { if (!cancelled) setBalanceTick((n) => n + 1); }, 20_000);
    })();
    return () => { cancelled = true; if (retry) clearTimeout(retry); };
  }, [activeLane, chain, pair, dir, wallet.evm, wallet.solana, balanceTick]);

  // ---- derived order params ----
  const insufficient = isInsufficient(amountRaw, balance);
  const intervalSecs = kind === "dca"
    ? BigInt(Math.max(0, Math.floor(Number(intervalVal) || 0)) * (INTERVAL_UNITS.find((u) => u.id === intervalUnit)?.secs ?? 3600))
    : 0n;
  // Limit → per-order floor over the full amount; DCA → per-tranche floor.
  const minOutPerTranche = kind === "limit"
    ? (amountRaw ? priceToMinOut(amountRaw, limitPrice, decSrc, decDst) : 0n)
    : (userPrice === null && dcaDefaultMinOut != null ? dcaDefaultMinOut : limitPrice.trim() && trancheInRaw ? priceToMinOut(trancheInRaw, limitPrice, decSrc, decDst) : 0n);


  const fills = kind === "limit" && fillQuote && fillQuote.key === fillKey ? fillsNow({ quoteOut: fillQuote.out, minOut: minOutPerTranche }) : null;
  const vsMarket = kind === "limit" ? limitVsMarket(limitPrice, marketRate, fills) : null;
  const warning = vsMarketWarning(vsMarket, lifetimeSecs);

  // A schedule whose last tranche falls on or after the order's expiry (7 days, or the chosen one) would silently stop early: not offered.
  const scheduleTooLong = kind === "dca" && dcaTooLong(trancheCount, Number(intervalSecs), lifetimeSecs);
  const runSecs = kind === "dca" ? dcaRunSecs(trancheCount, Number(intervalSecs)) : 0;
  // Ready to place exactly when the button has no reason to give (one check for the label and the disabled state).
  const priceSet = (parseHuman(limitPrice, PRICE_SCALE) ?? 0n) > 0n;
  const marketBase = kind === "limit" ? amountRaw : trancheInRaw;
  const marketMinOut = marketRate && marketBase ? priceToMinOut(marketBase, priceText(marketRate), decSrc, decDst) : null;
  const orderWhy = orderButtonLabel({
    kind, amountRaw, insufficientBy: insufficient, srcSym, trancheCount, intervalSecs, priceSet, minOut: minOutPerTranche, marketMinOut, lifetimeSecs,
  });
  const inputsValid = orderWhy === null && Boolean(amountRaw && amountRaw > 0n);

  // `sending` covers the whole send: the screen may already say "still confirming" while it is re-sending.
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const busy = flowApi.flow.phase === "running" || sending;

  function selectPair(id: string, nextDir: "AtoB" | "BtoA" = "AtoB") {
    // A different pair has different units: a typed price does not carry over to it.
    if (id !== pairId) { setUserPrice(null); flipOrigin.current = null; }
    onMarket(id, nextDir);
  }
  // The two token chips open the token picker: the tokens that have a pool with the token on the other side. Choosing one sets the market.
  const [pickSide, setPickSide] = useState<"src" | "dst" | null>(null);
  const plainPairs = useMemo(() => pairs.map((p) => ({ pairId: p.pairId, mintA: p.mintA.toBase58(), mintB: p.mintB.toBase58(), symbolA: p.symbolA, symbolB: p.symbolB, decimalsA: p.decimalsA, decimalsB: p.decimalsB })), [pairs]);
  const mintSrc = pair ? (dir === "AtoB" ? pair.mintA : pair.mintB).toBase58() : "";
  const mintDst = pair ? (dir === "AtoB" ? pair.mintB : pair.mintA).toBase58() : "";
  const pickerTokens: PickerToken[] = pickSide
    ? allTokens(plainPairs).map((t: { mint: string; symbol: string; decimals: number }) => ({ mint: t.mint, symbol: t.symbol, decimals: t.decimals }))
    : [];
  function onPickToken(t: PickerToken) {
    const side = pickSide;
    setPickSide(null);
    if (!side || t.mint === (side === "src" ? mintSrc : mintDst)) return;
    if (t.mint === (side === "src" ? mintDst : mintSrc)) { flip(); return; } // the token on the other side: the two sides swap
    const m = marketAfterPick(plainPairs, { side: side === "src" ? "in" : "out", pickedMint: t.mint, otherMint: side === "src" ? mintDst : mintSrc });
    if (m) selectPair(m.pairId, m.dir as "AtoB" | "BtoA");
  }
  // Flip keeps the person's limit as the same price in the new direction's units (0.0072 SOL per USDC becomes 138.8889 USDC per
  // SOL); flipping straight back restores what they typed. An unedited box follows the market of the new direction.
  // The order keeps its size: the new sell amount is what the order paid out (amount x the price, "You receive at least"), so 1 USDC
  // at 0.0169 SOL becomes 0.0169 SOL sold at 59.2 USDC, not 1 SOL.
  function flip() {
    const f = flipPrice(userPrice, flipOrigin.current);
    flipOrigin.current = f.origin;
    setUserPrice(f.price);
    const priceNow = limitPrice.trim() ? limitPrice : marketRate ? priceText(marketRate) : "";
    const carried = amountRaw && priceNow ? priceToMinOut(amountRaw, priceNow, decSrc, decDst) : 0n;
    setAmount(carried > 0n ? fmtPlain(carried, decDst) : "");
    onMarket(pairId, dir === "AtoB" ? "BtoA" : "AtoB");
  }
  // The market rate into the box. A limit order goes back to following the market; a DCA's minimum price takes the value.
  function useMarket() {
    if (!marketRate) return;
    setUserPrice(kind === "limit" ? null : priceText(marketRate));
  }

  // ── Journey look-ahead ────────────────────────────────────────────────────
  // Publish a TRUTHFUL per-user plan once the order inputs are placeable: the
  // Solana lane is one signature; the EVM lane reads the chain for the honest
  // wallet-prompt count (account setup, then the order).
  const kindWord = kind === "dca" ? "DCA" : "limit";
  const planKey = inputsValid && activeLane
    ? `${activeLane}|${kind}|${pairId}|${tier}|${dir}|${amount}`
    : null;
  const plannedKey = useRef<string | null>(null);
  useEffect(() => {
    const phase = flowApi.flow.phase;
    if (phase === "running" || sendingRef.current) return;
    if (!planKey || !activeLane) {
      plannedKey.current = null;
      if (phase === "idle") flowApi.reset();
      return;
    }
    if (phase !== "idle" && planKey === plannedKey.current) return;

    let cancelled = false;
    const confirm: FlowStep = { id: "confirm", title: `Confirm your ${kindWord} order`, state: "todo" };
    const live: FlowStep = { id: "live", title: "Your order goes live", sub: "it fills automatically once your price is met", state: "todo" };

    if (activeLane === "solana") {
      plannedKey.current = planKey;
      setPlanHint(""); setPlanPrompts(1); // the strip's tag already says "one signature"
      flowApi.plan("sol", [confirm, live], false);
      return;
    }
    // EVM lane: read the chain for the honest prompt count.
    (async () => {
      let prompts = 2;
      try { if (chain) prompts = (await previewOrderEvm(chain, wallet.evm!, pool ? { pool, aToB: dir === "AtoB" } : undefined)).prompts; } catch { /* keep default */ }
      if (cancelled) return;
      const totalWord = prompts === 2 ? "Two" : prompts === 3 ? "Three" : String(prompts);
      const setup: FlowStep = { id: "setup", title: "Set up your order account", sub: "a quick one-time setup", state: "todo" };
      plannedKey.current = planKey;
      setPlanHint(`${totalWord} quick prompts: account setup, then your order`); setPlanPrompts(prompts);
      flowApi.plan("evm", [setup, confirm, live], true);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey, flowApi.flow.phase, sending]);

  const flowCopy: FlowCopy = {
    eyebrow: `Your ${kindWord} order · step by step`,
    doneVerb: "placed",
    extraTag: "includes a quick account setup",
    idleHint: planHint,
    prompts: planPrompts,
    // A limit order fills when the pool reaches its price; a DCA order runs its tranches on a schedule, so only the first is a fact about the price.
    successHint: kind === "limit" ? "Order placed. It fills at your price." : "Order placed.",
    errorHint: "Press the button to try again",
  };

  async function place() {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try { await placeInner(); } finally { sendingRef.current = false; setSending(false); }
  }

  async function placeInner() {
    if (!activeLane || !amountRaw || !chain || !pool) return;
    flowApi.start();
    // Setup transactions that already landed when a later step fails: the failure text must say so.
    let setupLanded = 0;
    try {
      const trancheIn = kind === "limit" ? amountRaw : (trancheInRaw ?? amountRaw);
      // placeOrder takes the expiry as an absolute unix time (seconds) and defaults to now + 7 days when it is left out; the chosen expiry is passed only with the switch on.
      const expiry = polish ? { expiryTs: BigInt(Math.floor(Date.now() / 1000) + lifetimeSecs) } : {};
      const common = { pool, aToB: dir === "AtoB", amountInTotal: amountRaw, trancheIn, minOutPerTranche, intervalSecs, ...expiry };
      let trackKey: string, pda: string, nonce: bigint, txHash: string;
      if (activeLane === "solana" && wallet.solana) {
        const r = await placeOrder(chain, { ownerPubkey: wallet.solana, ...common, onSign: () => flowApi.step("confirm", "active"), onConfirming: (sig) => flowApi.confirming(sig, explorerUrl(sig, chain), CONFIRMING_TEXT) });
        trackKey = wallet.solana; pda = r.pda; nonce = r.nonce; txHash = r.signature;
      } else if (activeLane === "evm" && wallet.evm) {
        // EVM lane: the whole sequence (account funding, escrow, order) is checked BEFORE the first prompt, so a
        // shortfall found at the last step never costs the person the earlier ones.
        const check = await precheckOrderEvm(chain, { eoa: wallet.evm, pool, aToB: dir === "AtoB", amount: amountRaw, symbol: srcSym, decimals: decSrc });
        if (!check.ok) { flowApi.fail(/nothing was sent/i.test(check.reason) ? check.reason : `${check.reason} Nothing was sent.`); return; }
        // Account setup (escrow, and a one-time funding for a cold wallet) then the order — a few prompts, tracked from the callbacks.
        const r = await placeOrderEvm(chain, {
          eoa: wallet.evm,
          ...common,
          onSetupLanded: () => { setupLanded += 1; },
          onStage: (s) => {
            if (s === "setup") flowApi.step("setup", "active");
            if (s === "place") flowApi.step("confirm", "active");
          },
          // Save before sending: if the wait for confirmation runs out, the order
          // is probably live and must already be in the Open orders list.
          onBeforePlace: (o) =>
            saveTrackedOrder(o.owner, {
              pda: o.pda, nonce: o.nonce.toString(), pairId, tier, aToB: dir === "AtoB", kind, placedAt: Date.now(),
            }, chain.chainId),
        });
        trackKey = r.owner; pda = r.pda; nonce = r.nonce; txHash = r.txHash;
      } else return;
      saveTrackedOrder(trackKey, {
        pda, nonce: nonce.toString(), pairId, tier, aToB: dir === "AtoB", kind, placedAt: Date.now(),
      }, chain.chainId);
      flowApi.succeed(txHash, explorerUrl(txHash, chain));
      setAmount("");
      setUserPrice(null);
      // The sold token left the wallet: read the balance now and again once the chain has settled.
      setBalanceTick((n) => n + 1);
      setTimeout(() => setBalanceTick((n) => n + 1), 4_000);
    } catch (e) {
      const t = toTxStatus(e);
      if (t.confirming) {
        flowApi.confirming(t.confirming.txHash, explorerUrl(t.confirming.txHash, chain), t.message);
        return;
      }
      const { cancelled, message } = t;
      flowApi.fail(orderFailText({ message, cancelled, setupLanded }));
      // A setup step that landed changed the facts (an account now exists): read the balance again.
      if (setupLanded > 0) setBalanceTick((n) => n + 1);
    }
  }

  const buttonLabel = busy ? "Placing…" : orderWhy ?? `Place ${kindWord} order`;

  // The limit price chips: that far above the market (the price is dst per 1 src, so a higher price pays more dst). Limit tab only.
  const chips = polish && kind === "limit" && marketRate != null && marketRate > 0
    ? LIMIT_CHIPS.map((pct) => ({ pct, price: limitChipPrice(marketRate, pct) })).filter((c) => c.price)
    : [];
  // The card's one live region: the order placed, or why it stopped (the flow strip's own words).
  const liveText = !polish ? "" : orderLiveText({ phase: flowApi.flow.phase, note: flowApi.flow.note, successHint: flowCopy.successHint });

  return (
    <div className="card" data-testid="orders-form">
      {polish && <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="orders-live">{liveText}</div>}
      {/* No header line and no explainer notes: the tab
          already says Limit / DCA, the CTA connects, and the journey line under
          it names the exact prompt count for this wallet. */}

      {/* Tier: a choice only when the market has more than one (the same rule as Market) */}
      {(pair?.tiers.length ?? 0) > 1 && <>
      <div className="rowhead" style={{ marginTop: 14, marginBottom: 6 }}>
        <span className="side">Fee tier</span>
        <span className="side mono" style={{ color: "var(--rome-purple)" }}>{tier}</span>
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
        {(pair?.tiers ?? []).map((t) => (
          <button
            key={t.tier}
            data-testid={`orders-tier-${t.tier}`}
            className={`tier-chip${t.tier === tier ? " active" : ""}`}
            aria-pressed={t.tier === tier}
            style={{ fontFamily: "var(--font-mono)" }}
            onClick={() => setTier(t.tier)}
          >
            {t.tier}
          </button>
        ))}
      </div>
      </>}

      {/* Direction: the sell token, flip, and (under the price) the receive token */}
      <div className="rowhead" style={{ marginTop: 16, marginBottom: 6 }}>
        <span className="side">You sell</span>
        <Tip text="Flip direction"><button data-testid="orders-flip" className="flip-inline" onClick={flip} aria-label="Flip direction"><SwapIcon size={16} /></button></Tip>
      </div>
      <div className="tokenrow">
        <div className="lbl">
          <span>Sell {srcSym}{kind === "dca" ? " (total)" : ""}</span>
          {activeLane !== null && balanceUnreadable && (
            <span className="balance-row" data-testid="orders-balance-unreadable">{BALANCE_UNREADABLE_TEXT}</span>
          )}
          {activeLane !== null && balance !== null && (
            <span className="balance-row">
              <Tip text={activeLane === "solana" && srcSym === "SOL" ? "Your SOL, minus what this order itself costs (account rent and fees)" : undefined} align="end" focusable>
                <span data-testid="orders-balance">
                  Balance {fmtShort(balance, decSrc)} {srcSym}
                </span>
              </Tip>
              <button data-testid="orders-max" onClick={() => setAmount(fmtPlain(balance, decSrc))}>Max</button>
              <button data-testid="orders-half" onClick={() => setAmount(fmtPlain(balance / 2n, decSrc))}>Half</button>
            </span>
          )}
        </div>
        <div className="mid">
          <input
            className="amt"
            data-testid="orders-amount"
            inputMode="decimal"
            placeholder="0.0"
            value={amount}
            onChange={(e) => { setAmount((prev) => cleanAmountInput(prev, e.target.value, decSrc)); }}
            ref={amountInput} data-fit=""
          />
          <TokenButton testid="orders-token-src" ariaLabel="Token to sell" token={{ symbol: srcSym, mint: mintSrc }} onClick={() => setPickSide("src")} />
        </div>
        <div className="usd-line"><UsdValue mint={mintSrc} rawAmount={amountRaw} decimals={decSrc} className="mono" /></div>
      </div>

      {/* Limit price: starts at the market rate and follows it until typed over (a DCA's minimum price starts a little below it) */}
      <div className="rowhead" style={{ marginTop: 14, marginBottom: 6 }}>
        {/* The direction is said once, by the box under it ("1 USDC = … SOL"); the header does not repeat it the other way round. */}
        <span className="side">{kind === "dca" ? "Min price" : "Limit price"}</span>
        {marketRate != null && marketRate > 0 && (kind === "dca" || priceEdited) && (
          <button data-testid="orders-use-market" className="use-market" onClick={useMarket}>
            Use market {priceText(marketRate)}
          </button>
        )}
      </div>
      <div className="tokenrow">
        <div className="lbl"><span>1 {srcSym} =</span></div>
        <div className="mid">
          <input
            className="amt"
            data-testid="orders-price"
            inputMode="decimal"
            placeholder="0.0"
            value={limitPrice}
            onChange={(e) => { setUserPrice(cleanAmountInput(limitPrice, e.target.value, PRICE_SCALE)); }}
            ref={priceInput} data-fit=""
          />
          <TokenButton testid="orders-token-dst" ariaLabel="Token to receive" token={{ symbol: dstSym, mint: mintDst }} onClick={() => setPickSide("dst")} />
        </div>
      </div>
      {chips.length > 0 && (
        <div className="tier-row" data-testid="orders-price-chips" role="group" aria-label="Limit price above market" style={{ marginTop: 8 }}>
          {chips.map((c) => (
            <button key={c.pct} type="button" data-testid={`orders-chip-${c.pct}`} className={`tier-chip${limitPrice === c.price ? " active" : ""}`} aria-pressed={limitPrice === c.price} onClick={() => setUserPrice(c.price)}>
              +{c.pct}%
            </button>
          ))}
        </div>
      )}
      {spotFailed && marketRate == null && (
        <div data-testid="orders-market-unavailable" style={{ marginTop: 6, fontSize: 13.5, color: "var(--muted)" }}>
          The market price could not be read right now. Enter your own price; it will try again.
        </div>
      )}

      {/* What the limit order pays at least, and how its price compares with the market (facts) */}
      {kind === "limit" && (
        <div data-testid="orders-receive" style={{ marginTop: 10, padding: "10px 14px", borderRadius: 12, border: "1px solid var(--line)", background: "var(--panel-2)" }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "baseline" }}>
            <span className="side">Min received</span>
            <b className="mono" data-testid="orders-min-out">{minOutPerTranche > 0n ? `${receiveAtLeastText(minOutPerTranche, decDst)} ${dstSym}` : "—"}</b>
          </div>
          <div className="usd-line"><UsdValue mint={mintDst} rawAmount={minOutPerTranche > 0n ? minOutPerTranche : null} decimals={decDst} className="mono" /></div>
          {vsMarket && (
            <div data-testid="orders-vs-market" data-kind={vsMarket.kind} style={{ marginTop: 4, fontSize: 13.5, color: warning ? (warning.level === "bad" ? "var(--down)" : "var(--warn)") : "var(--muted)" }}>{vsMarket.text}</div>
          )}
          {warning && (
            <div data-testid="orders-vs-market-warning" data-level={warning.level} role="note" style={{ marginTop: 4, fontSize: 13.5, color: warning.level === "bad" ? "var(--down)" : "var(--warn)" }}>{warning.text}</div>
          )}
        </div>
      )}

      {/* DCA schedule */}
      {kind === "dca" && (
        <div style={{ marginTop: 14 }}>
          <div className="rowhead" style={{ marginBottom: 6 }}><span className="side">Schedule</span></div>
          {/* Two small labelled fields and the unit chips; they wrap inside the card (never the big amount font) */}
          <div className="sched">
            <label className="sched-f">
              <span className="side">Tranches</span>
              <input
                data-testid="orders-tranches"
                inputMode="numeric"
                placeholder="4"
                aria-label="Number of tranches"
                value={tranches}
                onChange={(e) => { setTranches(e.target.value.replace(/[^0-9]/g, "")); }}
              />
            </label>
            <label className="sched-f">
              <span className="side">Every</span>
              <input
                data-testid="orders-interval"
                inputMode="numeric"
                placeholder="1"
                aria-label="Time between tranches"
                value={intervalVal}
                onChange={(e) => { setIntervalVal(e.target.value.replace(/[^0-9]/g, "")); }}
              />
            </label>
            <div className="sched-units">
              {INTERVAL_UNITS.map((u) => (
                <button
                  key={u.id}
                  data-testid={`orders-unit-${u.id}`}
                  className={`tier-chip${intervalUnit === u.id ? " active" : ""}`}
                  aria-pressed={intervalUnit === u.id}
                  onClick={() => setIntervalUnit(u.id)}
                >
                  {u.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Summary */}
      <div className="route" data-testid="orders-summary" style={{ marginTop: 16 }}>
        {kind === "dca" ? (
          <>
            <div className="r"><span>Per tranche</span><span className="r-val"><b data-testid="orders-per-tranche">{trancheInRaw ? `${fmtShort(trancheInRaw, decSrc, 9)} ${srcSym}` : "—"}</b>{trancheInRaw ? <UsdValue mint={mintSrc} rawAmount={trancheInRaw} decimals={decSrc} className="usd-inline" /> : null}</span></div>
            <div className="r"><span>Fills</span><b>{trancheCount >= 2 ? `${trancheCount} × ${fmtEvery(intervalVal, intervalUnit)}` : "—"}</b></div>
            {runSecs > 0 && <div className="r"><span>Runs for</span><b data-testid="orders-runs-for" style={scheduleTooLong ? { color: "var(--down)" } : undefined}>{fmtSpan(runSecs)}</b></div>}
            <div className="r"><span>Min out / tranche</span><span className="r-val"><b data-testid="orders-min-out">{minOutPerTranche > 0n ? `${receiveAtLeastText(minOutPerTranche, decDst)} ${dstSym}` : "—"}</b>{minOutPerTranche > 0n ? <UsdValue mint={mintDst} rawAmount={minOutPerTranche} decimals={decDst} className="usd-inline" /> : null}</span></div>
          </>
        ) : (
          <>
            <div className="r"><span>Sell</span><b>{amountRaw ? `${fmtShort(amountRaw, decSrc, 9)} ${srcSym}` : "—"}</b></div>
          </>
        )}
        <div className="r"><span>Fill fee</span><b>{KEEPER_FEE_PCT}% <span style={{ color: "var(--faint)", fontWeight: 400 }}>(≤{KEEPER_FEE_CAP_PCT}% cap)</span></b></div>
        {polish ? (
          <div className="r"><span>Expires</span>
            <span className="tier-row" data-testid="orders-expiry" role="group" aria-label="Order expires in">
              {EXPIRY_CHOICES.map((c) => (
                <button key={c.id} type="button" data-testid={`orders-expiry-${c.id}`} className={`tier-chip${expiryId === c.id ? " active" : ""}`} aria-pressed={expiryId === c.id} onClick={() => setExpiryId(c.id)}>
                  {c.id}
                </button>
              ))}
            </span>
          </div>
        ) : (
          <div className="r"><span>Expires</span><b>in 7 days</b></div>
        )}
        <div className="r"><span>Fills</span><b>automatically, once your price is met</b></div>
      </div>

      {/* CTA */}
      {!activeLane ? (
        <button className="btn block" data-testid="orders-place-btn" style={{ marginTop: 16 }} onClick={() => wallet.connect()}>
          Connect wallet
        </button>
      ) : (
        <button
          className="btn block"
          data-testid="orders-place-btn"
          style={{ marginTop: 16 }}
          onClick={place}
          disabled={!inputsValid || busy}
        >
          {buttonLabel}
        </button>
      )}

      <FlowStrip flow={flowApi.flow} testid="ordflow" copy={flowCopy} containerTestId="orders-flow" />

      {pickSide && (
        <TokenPickerModal title="Select token" testid="token-picker" tokens={pickerTokens} selectedMint={pickSide === "src" ? mintSrc : mintDst} onClose={() => setPickSide(null)} onPick={onPickToken} />
      )}
    </div>
  );
}
