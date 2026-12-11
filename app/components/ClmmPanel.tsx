"use client";

// ClmmPanel — provide + manage a concentrated position (Solana lane, ⑤b).
// Pick a PRICE band (never ticks — experience-not-engineering), enter an amount,
// and open a position that earns fees while the price trades in your band; then
// increase / collect / close it. The open flow uses the truthful tracker.
// The EVM lane lands in ⑤c; an EVM-only wallet sees an honest note.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { readErrorText, BALANCE_UNREADABLE_TEXT } from "@/lib/rpcRead.mjs";
import { useWallet } from "./WalletContext";
import { useActiveChain } from "@/lib/chains/store";
import { useActionFlow } from "./useActionFlow";
import FlowStrip, { type FlowCopy } from "./FlowStrip";
import type { FlowStep } from "@/lib/flowState";
import { clmmConfig, fetchClmmPool, type ClmmPoolState, type ClmmConfigFlat } from "@/lib/clmm";
import { trackedBands, discoverBands, saveBand, removeBand, type Band } from "@/lib/clmmPositions";
import {
  priceToTick, tickToPrice, getLiquidityForAmounts, getAmountsForLiquidity, getSqrtPriceAtTick, sqrtPriceToPrice, type ClmmPosition,
} from "@/lib/clmm-quote";
import {
  openPosition, decreaseLiquidity, collectFees, closePosition, withdrawAndClose,
  readPosition, tickArrayFor,
} from "@/lib/clmm-actions";
import {
  openPositionEvm, decreaseLiquidityEvm, collectFeesEvm, closePositionEvm, previewEvmOpen,
} from "@/lib/clmm-actions-evm";
import { evmPdaFor } from "@/lib/walletActions";
import { explorerUrl } from "@/lib/explorer";
import { toTxStatus } from "@/lib/txerror";
import { PairIcon, TokenIcon } from "@/components/TokenIcon";
import { CONFIRMING_TEXT } from "@/lib/txWait.mjs";
import { cleanAmountInput } from "@/lib/swapView.mjs";
import { readClmmBalances } from "@/lib/clmmBalances";
import { depositPlan, enteredStart, startPriceSkipsRangeGate, emptyPoolOffMarket, emptyPoolTolBpsOf } from "@/lib/clmmReprice.mjs";
import { marketRatio, priceInput } from "@/lib/startPrice.mjs";
import Link from "next/link";
import { shortNote, shortLabel, presetBand, withdrawMins, bandProblem, groupDigits, closeStep, closeLeftNote, rangePrepStart } from "@/lib/clmmView.mjs";
import { prepareClmmRangeSolana, prepareClmmRangeEvm, readClmmRentRates, clmmRangeExists, clmmRangeTopUpDue, type ClmmRentRates } from "@/lib/clmm-create-actions";
import { clmmPrepareEstimate, clmmPrepareSolCost } from "@/lib/createCheck.mjs";
import { clmmPrepareText } from "@/lib/createReview.mjs";
import { solBalance } from "@/lib/balances";
import { usePrice, usePriceStatus } from "./UsdValue";
import HelpBalloon from "./HelpBalloon";
import { fmtSig, fmtShort } from "@/lib/amounts.mjs";
import { usdOf, approxUsd, sumUsd } from "@/lib/usd.mjs";
import { ReviewToken, MintCopy } from "@/components/ReviewToken";
import { addReviewFacts } from "@/lib/addReview.mjs";
import { reviewTokenBlocks } from "@/lib/tokenLabel.mjs";
import type { OpenReview } from "@/components/TradeMyPool";

const toRaw = (human: string, dec: number): bigint => {
  const [w, f = ""] = human.split(".");
  if (!/^\d*$/.test(w) || !/^\d*$/.test(f)) return 0n;
  return BigInt((w || "0") + (f + "0".repeat(dec)).slice(0, dec) || "0");
};
const fmtRaw = (raw: bigint, dec: number, places = 4): string => {
  const s = raw.toString().padStart(dec + 1, "0");
  const w = groupDigits(s.slice(0, -dec) || "0"), f = s.slice(-dec).slice(0, places).replace(/0+$/, "");
  return f ? `${w}.${f}` : w;
};
// A price box takes any number of decimals up to this; the amount box takes the token's own.
const PRICE_BOX_DEC = 18;
const fmtPrice = (p: number): string => (!isFinite(p) || p <= 0 ? "—" : p < 1 ? p.toPrecision(4) : p.toFixed(4));

// Band index lives in lib/clmmPositions (owner+pool keyed, chain-verified,
// recorded pre-submit) — shared with the /positions page.

const PRESETS = [
  { label: "±2%", pct: 0.02 },
  { label: "±5%", pct: 0.05 },
  { label: "±10%", pct: 0.10 },
];

/** `review`: the pool is not listed, or has a tagged token (an open pool): opening or adding a position goes through a review with "Add anyway". Withdraw, Collect and Close never do.
 *  `reviewLoading`: the facts of its tokens are still being read, so no add goes ahead unreviewed. */
export default function ClmmPanel({ cfg: cfgProp, review, reviewLoading, onRangePrepared }: { cfg?: ClmmConfigFlat; review?: OpenReview; reviewLoading?: boolean; onRangePrepared?: () => void } = {}) {
  const wallet = useWallet();
  const { chain } = useActiveChain();
  const flow = useActionFlow();
  const [lowerPrice, setLowerPrice] = useState("");
  const [upperPrice, setUpperPrice] = useState("");
  const [amount0, setAmount0] = useState("");
  const [amount1, setAmount1] = useState("");
  // Which box the person typed in last; the other one shows what that needs.
  const [typed, setTyped] = useState<0 | 1>(0);
  // Which preset chip made the band (null once the person types a price): the chip stays marked while it is the band.
  const [preset, setPreset] = useState<string | null>(null);
  const defaulted = useRef(false);
  const [positions, setPositions] = useState<{ band: Band; state: ClmmPosition }[]>([]);
  const [manageMsg, setManageMsg] = useState<string | null>(null);
  // Link to a manage transaction that was sent but is still confirming.
  const [manageLink, setManageLink] = useState<string | null>(null);
  // "Track a position" — the recovery path for a position this device doesn't
  // remember (opened elsewhere, or a landed tx whose confirmation was missed).
  const [trackOpen, setTrackOpen] = useState(false);
  const [trackLower, setTrackLower] = useState("");
  const [trackUpper, setTrackUpper] = useState("");
  const [trackStatus, setTrackStatus] = useState<string | null>(null);

  // CLMM config for the active chain (null when the chain has no clmm product).
  // Memoized so it keeps a STABLE identity across renders — clmmConfig() returns
  // a fresh object each call, and clmm feeds loadPool's deps; without this the
  // load effect re-fires every render → fetch/render loop.
  const clmm = useMemo(() => cfgProp ?? (chain ? clmmConfig(chain) : null), [cfgProp, chain]);
  const D0 = clmm?.decimals0 ?? 6, D1 = clmm?.decimals1 ?? 6;
  const S0 = clmm?.symbol0 ?? "", S1 = clmm?.symbol1 ?? "";
  const SP = clmm?.tickSpacing ?? 64;
  // The pool's initialized price window — derived from ITS tick arrays (each
  // pool's arrays are seeded around its own price; the old hardcoded ±5632
  // only ever fit the tick-0 proof pool). Bands must sit inside it.
  const starts = useMemo(() => Object.keys(clmm?.tickArrays ?? {}).map(Number), [clmm]);
  const WINDOW_LO = starts.length ? tickToPrice(Math.min(...starts), D0, D1) : 0;
  const WINDOW_HI = starts.length ? tickToPrice(Math.max(...starts) + 88 * SP - SP, D0, D1) : 0;

  // An EMPTY pool whose pair has no market price has no price of its own: anyone can set it, so the depositor sets the starting price and the deposit
  // moves the pool there first (lib/clmmReprice.mjs depositPlan). The pool's price on chain is then only a reference. Priced pairs and pools with liquidity are as before.
  const price0 = usePrice(clmm?.mint0)?.price ?? null, price1 = usePrice(clmm?.mint1)?.price ?? null;
  const pricesLoading = usePriceStatus().state === "loading";
  const [startText, setStartText] = useState("");
  const startCheck = useMemo(
    () => enteredStart({
      text: startText, decimals0: D0, decimals1: D1, lo: WINDOW_LO, hi: WINDOW_HI, fmt: fmtPrice, quote: { priceToTick, getSqrtPriceAtTick, sqrtPriceToPrice },
      hasArray: (tick: number) => !!chain && !!clmm && tickArrayFor(chain, tick, clmm) != null,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [startText, D0, D1, WINDOW_LO, WINDOW_HI, chain, clmm],
  );
  const mRatio = marketRatio(price0, price1);
  // `plan.base` is the pool as the deposit sees it (its price, tick and caps); null while an empty unpriced pool has no starting price yet.
  const [pool, setPool] = useState<ClmmPoolState | null>(null);
  const plan = useMemo(() => (pool ? depositPlan({ pool, marketRatio: mRatio, pricesLoading, start: startCheck.start }) : null), [pool, mRatio, pricesLoading, startCheck.start]);
  const calc = plan?.base ?? null;
  const manual = plan?.mode === "manual";

  // EVM lane takes priority when both are connected (matches the swap card).
  const activeLane: "evm" | "sol" | null = wallet.evm ? "evm" : wallet.solana ? "sol" : null;
  // The position OWNER: an EVM user's external_auth PDA, or the Solana pubkey.
  // Memoized on the string keys so `owner` keeps a STABLE identity across
  // renders (a fresh PublicKey each render caused a render loop).
  const owner = useMemo(
    () => (wallet.evm && chain ? evmPdaFor(wallet.evm, chain.romeEvmProgramId) : wallet.solana ? new PublicKey(wallet.solana) : null),
    [wallet.evm, wallet.solana, chain],
  );
  const ownerKey = owner?.toBase58() ?? null;

  // A failed read keeps the last good pool and says so; the next good read clears it.
  const [poolReadErr, setPoolReadErr] = useState<string | null>(null);
  // A read that comes back after the pool changed is dropped (it would show the old pool's price).
  const clmmNow = useRef(clmm);
  clmmNow.current = clmm;
  const loadPool = useCallback(() => {
    if (chain && clmm) fetchClmmPool(chain, clmm).then((p) => { if (clmmNow.current === clmm) { setPool(p); setPoolReadErr(null); } }).catch((e) => { if (clmmNow.current === clmm) setPoolReadErr(readErrorText(e, "This pool")); });
  }, [chain, clmm]);
  // (the pool is read again every 15 s below; positions and balances are read
  //  again only after a failed read)

  const [positionsReadFailed, setPositionsReadFailed] = useState(false);
  const loadPositions = useCallback(async () => {
    if (!ownerKey || !chain || !clmm) { setPositions([]); return; }
    const ownerPk = new PublicKey(ownerKey);
    await discoverBands(chain.chainId, ownerKey);
    const bands = trackedBands(ownerKey, clmm.pool);
    const out: { band: Band; state: ClmmPosition }[] = [];
    let failed = false;
    for (const band of bands) {
      try {
        const st = await readPosition(chain, ownerPk, band.lower, band.upper, clmm);
        if (st && st.isInitialized) out.push({ band, state: st });
      } catch { failed = true; }
    }
    // A failed read is not "no position": keep what was shown and say so.
    setPositionsReadFailed(failed);
    if (!failed) setPositions(out);
  }, [ownerKey, chain, clmm]);

  // The wallet's balances of the pool's two tokens — opening a position MOVES
  // both, so the open button gates on them: a truthful "top up first" beats an
  // opaque on-chain Custom(1) revert. (On the EVM lane, SPL balances live in
  // the external_auth PDA's ATAs — `owner` already points there.)
  const [balUnreadable, setBalUnreadable] = useState(false);
  const [walletBal, setWalletBal] = useState<{ b0: bigint; b1: bigint } | null>(null);
  const loadBalances = useCallback(async () => {
    if (!ownerKey || !chain || !clmm) { setWalletBal(null); return; }
    const o = new PublicKey(ownerKey);
    // On the Solana lane SOL counts plain SOL + wSOL minus what the open itself costs: the open wraps plain SOL.
    const { b0, b1 } = await readClmmBalances(chain, clmm, o, activeLane === "sol" ? "sol" : "evm");
    // A failed read is not an empty wallet: no "not enough" gate, a plain note instead.
    setBalUnreadable(b0 === null || b1 === null);
    setWalletBal(b0 === null || b1 === null ? null : { b0, b1 });
  }, [ownerKey, chain, clmm, activeLane]);

  // A new wallet: drop the last wallet's ranges before the first read, so a
  // failed first read never leaves them listed.
  useEffect(() => { setPositions([]); setPositionsReadFailed(false); }, [ownerKey]);

  // Read now. The pool is read again every 15 s (its price moves); the positions
  // and balances are read again only after a failed read, so an error note clears
  // on its own without every open screen polling the node.
  useEffect(() => {
    loadPool(); loadPositions(); loadBalances();
    const t = setInterval(loadPool, 15000);
    return () => clearInterval(t);
  }, [loadPool, loadPositions, loadBalances]);
  const [readRetry, setReadRetry] = useState(0);
  useEffect(() => {
    if (!positionsReadFailed && !balUnreadable) return;
    const t = setTimeout(() => { loadPositions(); loadBalances(); setReadRetry((n) => n + 1); }, 15000);
    return () => clearTimeout(t);
  }, [positionsReadFailed, balUnreadable, readRetry, loadPositions, loadBalances]);

  // A pool whose create stopped before its price-range account was made has none at its price: offer to make it (permissionless, the wallet pays its rent) before a position can open.
  // Whether it exists is read from the chain, for every pool (configured or not); while it is missing the chain is asked again every 15 s.
  // Not for an empty pool with no market price while the pool has price-range accounts: the depositor's starting price decides where the pool goes (only a range that exists is accepted),
  // so the on-chain price (which anyone can move while the pool is empty) never gates the form.
  const wantStart = pool && clmm && !startPriceSkipsRangeGate(plan?.mode, starts.length) ? rangePrepStart({ currentTick: pool.currentTick, tickSpacing: clmm.tickSpacing, tickArrays: {} }) : null;
  const [rangeSeen, setRangeSeen] = useState<{ pool: string; start: number; exists: boolean } | null>(null);
  const [rangeTry, setRangeTry] = useState(0);
  const rangeProgram = clmm?.program, rangePool = clmm?.pool;
  useEffect(() => {
    if (wantStart == null || !chain || !rangeProgram || !rangePool) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = () => clmmRangeExists(chain, { program: rangeProgram, pool: rangePool }, wantStart)
      .then((exists) => { if (!live) return; setRangeSeen({ pool: rangePool, start: wantStart, exists }); if (!exists) timer = setTimeout(read, 15_000); })
      .catch(() => { if (live) timer = setTimeout(read, 15_000); });
    read();
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [chain, rangeProgram, rangePool, wantStart, rangeTry]);
  const prepStart = wantStart != null && rangeSeen && rangeSeen.pool === rangePool && rangeSeen.start === wantStart && !rangeSeen.exists ? wantStart : null;
  const [prepBusy, setPrepBusy] = useState(false);
  const [prepMsg, setPrepMsg] = useState<{ err: boolean; text: string } | null>(null);
  const [prepRates, setPrepRates] = useState<ClmmRentRates | null>(null);
  const [prepHave, setPrepHave] = useState<bigint | null>(null);
  const [prepTry, setPrepTry] = useState(0);
  useEffect(() => {
    if (prepStart == null || !chain) return;
    let live = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    readClmmRentRates(chain).then((r) => { if (live) setPrepRates(r); }).catch(() => { if (live) retry = setTimeout(() => setPrepTry((n) => n + 1), 15_000); });
    return () => { live = false; if (retry) clearTimeout(retry); };
  }, [prepStart == null, chain, prepTry]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // The balance the rent is paid from: the wallet on the Solana lane, the wallet's Rome account on the EVM lane.
    const holder = activeLane === "sol" ? wallet.solana : activeLane === "evm" ? ownerKey : null;
    if (prepStart == null || !chain || !holder) { setPrepHave(null); return; }
    let live = true;
    solBalance(chain.solanaRpc, new PublicKey(holder)).then((b) => { if (live) setPrepHave(b); });
    return () => { live = false; };
  }, [prepStart == null, chain, activeLane, wallet.solana, ownerKey, prepBusy]); // eslint-disable-line react-hooks/exhaustive-deps
  async function prepareRange() {
    if (prepStart == null || !chain || !clmm || prepBusy) return;
    setPrepBusy(true); setPrepMsg(null);
    try {
      if (activeLane === "evm") await prepareClmmRangeEvm(chain, wallet.evm!, clmm, prepStart);
      else await prepareClmmRangeSolana(chain, wallet.solana!, clmm, prepStart);
      setPrepMsg({ err: false, text: "Price range created." });
      setRangeTry((n) => n + 1);
      onRangePrepared?.();
    } catch (e) {
      const t = toTxStatus(e, { action: "creation" });
      setPrepMsg({ err: !t.confirming, text: t.cancelled ? "Cancelled in your wallet. Nothing moved." : t.message });
    } finally { setPrepBusy(false); }
  }

  // A preset centers the band on the current price.
  const applyPreset = (pct: number, label: string): boolean => {
    if (!calc) {
      // No starting price yet: remember the chip, it is applied once one is entered. A chosen band is never replaced by the default.
      if (manual) { setPreset(label); defaulted.current = true; }
      return false;
    }
    // Kept inside the pool's providable window: a preset never asks for a band the pool cannot take. Centred on the price the deposit uses.
    const b = presetBand(calc.price, pct, WINDOW_LO, WINDOW_HI);
    if (!b) return false;
    setLowerPrice(fmtPrice(b.lower));
    setUpperPrice(fmtPrice(b.upper));
    setPreset(label);
    return true;
  };
  // Every price the pool can take: the window itself, drawn a hair inside so rounding never leaves it.
  const applyWhole = () => {
    if (!(WINDOW_HI > WINDOW_LO)) return;
    setLowerPrice(fmtPrice(WINDOW_LO * 1.0002));
    setUpperPrice(fmtPrice(WINDOW_HI * 0.9998));
    setPreset("all");
    defaulted.current = true;
  };
  // The first time the pool is read, the band starts at +-10% (kept inside the window): the form works at once.
  // The panel is keyed by pool, so this runs again for every pool picked.
  useEffect(() => {
    if (!calc || defaulted.current || !(WINDOW_HI > WINDOW_LO)) return;
    // Marked done only once a band was really applied, so a read that could not make one is tried again.
    if (applyPreset(0.10, "±10%")) defaulted.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calc, WINDOW_LO, WINDOW_HI]);
  // A chip's band follows the starting price the depositor sets (a typed band stays as typed).
  useEffect(() => {
    if (!manual || !calc || !preset || preset === "all") return;
    const p = PRESETS.find((x) => x.label === preset);
    if (p) applyPreset(p.pct, p.label);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [manual, calc?.sqrtPrice]);
  // Writing a price back as the band edge it really snaps to (the box says what will be used).
  const snapEdge = (text: string, set: (v: string) => void) => {
    const v = parseFloat(text);
    if (!(v > 0) || !chain || !clmm) return;
    const t = priceToTick(v, SP, D0, D1);
    if (tickArrayFor(chain, t, clmm)) set(fmtPrice(tickToPrice(t, D0, D1)));
  };

  // Resolve the chosen band to spacing-aligned ticks + validate.
  const band = useMemo(() => {
    if (!chain || !clmm) return null;
    const lp = parseFloat(lowerPrice), up = parseFloat(upperPrice);
    if (!(lp > 0) || !(up > 0) || lp >= up) return null;
    const lower = priceToTick(lp, SP, D0, D1);
    const upper = priceToTick(up, SP, D0, D1);
    if (lower >= upper) return null;
    if (!tickArrayFor(chain, lower, clmm ?? undefined) || !tickArrayFor(chain, upper, clmm ?? undefined)) return null; // outside seeded window
    return { lower, upper };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lowerPrice, upperPrice, chain, clmm]);

  // Why the band does not work, in one plain sentence (null when it does).
  const bandErr = lowerPrice && upperPrice && !band ? bandProblem({ lower: parseFloat(lowerPrice), upper: parseFloat(upperPrice), windowLo: WINDOW_LO, windowHi: WINDOW_HI, fmt: fmtPrice }) : null;

  // Deposit preview: token0 budget → L → both token amounts (pool-favor pay-in).
  const preview = useMemo(() => {
    if (!calc || !band) return null;
    // Size L from the box that was typed in. A band wholly below the price takes only token1, wholly above only token0:
    // that token's box is the one that counts (the other is shut), never a number typed under the other label.
    const side = band.upper <= calc.currentTick ? 1 : band.lower > calc.currentTick ? 0 : typed;
    const BIG = 1n << 62n;
    let liquidity: bigint;
    if (side === 0) {
      const a0 = toRaw(amount0, D0);
      if (a0 <= 0n) return null;
      liquidity = getLiquidityForAmounts(calc.sqrtPrice, calc.currentTick, band.lower, band.upper, a0, BIG);
    } else {
      const a1 = toRaw(amount1, D1);
      if (a1 <= 0n) return null;
      liquidity = getLiquidityForAmounts(calc.sqrtPrice, calc.currentTick, band.lower, band.upper, BIG, a1);
    }
    if (liquidity <= 0n) return null;
    const [need0, need1] = getAmountsForLiquidity(calc.sqrtPrice, calc.currentTick, band.lower, band.upper, liquidity, true);
    // Max bounds with 1% headroom for pool-favor rounding, never above what the wallet can put in (the open wraps up
    // to the max of SOL: a wallet that holds only a little more than it needs must not be asked for the headroom).
    const withRoom = (need: bigint, bal: bigint | undefined) => {
      const room = (need * 101n) / 100n;
      return bal === undefined || bal >= room ? room : bal > need ? bal : need;
    };
    return { liquidity, need0, need1, max0: withRoom(need0, walletBal?.b0), max1: withRoom(need1, walletBal?.b1) };
  }, [calc, band, amount0, amount1, typed, walletBal]);

  // A band on one side of the price takes only one token.
  const bandTakes: "both" | 0 | 1 = calc && band ? (band.upper <= calc.currentTick ? 1 : band.lower > calc.currentTick ? 0 : "both") : "both";
  // Max: the largest deposit both balances cover, with a hair of room for rounding.
  const maxDeposit = () => {
    if (!calc || !band || !walletBal) return;
    let L = getLiquidityForAmounts(calc.sqrtPrice, calc.currentTick, band.lower, band.upper, walletBal.b0, walletBal.b1);
    L -= L / 1000n;
    if (L <= 0n) return;
    const [x0, x1] = getAmountsForLiquidity(calc.sqrtPrice, calc.currentTick, band.lower, band.upper, L, false);
    if (x0 > 0n) { setTyped(0); setAmount0(fmtSig(x0, D0, 18)); } else { setTyped(1); setAmount1(fmtSig(x1, D1, 18)); }
  };
  const usd0 = (raw: bigint) => usdOf(price0, raw, D0), usd1 = (raw: bigint) => usdOf(price1, raw, D1);
  // A deposit into an empty pool sets its price to the one on chain: far from the market, the first deposit would be arbitraged.
  const offMarket = !!pool && emptyPoolOffMarket(pool, mRatio, emptyPoolTolBpsOf(chain));

  // Wallet can't cover what this open would move → gate with guidance instead
  // of letting the chain reject it.
  // The chosen band is one the wallet already holds: the button adds to it instead of opening a second one.
  const existing = !!band && positions.some((x) => x.band.lower === band.lower && x.band.upper === band.upper);
  const short = !!(preview && walletBal && (walletBal.b0 < preview.need0 || walletBal.b1 < preview.need1));
  const shortArgs = preview && walletBal ? { need0: preview.need0, need1: preview.need1, have0: walletBal.b0, have1: walletBal.b1, sym0: S0, sym1: S1, dec0: D0, dec1: D1 } : null;

  // The review of an add to an unlisted or tagged pool: any change of band or amount closes it, so what is confirmed is what was reviewed.
  const [reviewing, setReviewing] = useState(false);
  useEffect(() => { setReviewing(false); }, [band?.lower, band?.upper, preview?.liquidity, preview?.need0, preview?.need1]);

  const flowCopy: FlowCopy = {
    eyebrow: "Opening your position · step by step",
    doneVerb: "position open",
    extraTag: "includes a one-time account setup",
    idleHint: "One quick signature in your wallet",
    successHint: "Position open. It earns fees while the price is in your band.",
  };

  // `sending` covers the whole send: the screen may already say "still confirming" while it is re-sending.
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  async function open() {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try { await openInner(); } finally { sendingRef.current = false; setSending(false); }
  }

  async function openInner() {
    if (!owner || !band || !preview || !plan || !activeLane || !chain || !clmm) return;
    // Index the band BEFORE submitting: if the tx lands but the UI errors
    // after, the position stays findable (display chain-verifies every band).
    saveBand(owner.toBase58(), clmm.pool, band);
    const liveStep: FlowStep = { id: "live", title: "Your position opens and starts earning", sub: `active while ${S1}/${S0} is in ${fmtPrice(tickToPrice(band.lower, D0, D1))}–${fmtPrice(tickToPrice(band.upper, D0, D1))}`, state: "todo" };
    try {
      let txHash: string;
      if (activeLane === "evm") {
        // EVM lane: a cold PDA needs a one-time setup (rent bootstrap + ATAs)
        // before the open — reflect that truthfully from a real chain read.
        const { needsSetup } = await previewEvmOpen(chain, wallet.evm!);
        const steps: FlowStep[] = needsSetup
          ? [{ id: "setup", title: "One-time account setup", sub: "a quick prep step, only the first time", state: "todo" }, { id: "confirm", title: "Confirm your position", state: "todo" }, liveStep]
          : [{ id: "confirm", title: "Confirm your position", state: "todo" }, liveStep];
        flow.plan("evm", steps, needsSetup);
        flow.start();
        const r = await openPositionEvm(chain, {
          eoa: wallet.evm!, tickLower: band.lower, tickUpper: band.upper,
          liquidity: preview.liquidity, amount0Max: preview.max0, amount1Max: preview.max1,
          setPrice: plan.setPrice,
          onStage: (s) => flow.step(s === "setup" ? "setup" : "confirm", "active"),
        }, clmm);
        txHash = r.txHash;
      } else {
        const steps: FlowStep[] = [{ id: "confirm", title: "Confirm in your wallet", state: "todo" }, liveStep];
        flow.plan("sol", steps, false);
        flow.start();
        const r = await openPosition(chain, {
          owner, tickLower: band.lower, tickUpper: band.upper,
          liquidity: preview.liquidity, amount0Max: preview.max0, amount1Max: preview.max1,
          setPrice: plan.setPrice,
          onSign: () => flow.step("confirm", "active"),
          onConfirming: (sig) => flow.confirming(sig, explorerUrl(sig, chain), CONFIRMING_TEXT),
        }, clmm);
        txHash = r.signature;
      }
      flow.succeed(txHash, explorerUrl(txHash, chain));
      setAmount0(""); setAmount1("");
      loadPositions(); loadPool(); loadBalances();
    } catch (e) {
      const t = toTxStatus(e);
      if (t.confirming) {
        flow.confirming(t.confirming.txHash, explorerUrl(t.confirming.txHash, chain), t.message);
        return;
      }
      const { cancelled, message } = t;
      flow.fail(cancelled ? "Cancelled in your wallet. Nothing moved." : `${message} Nothing moved.`);
    }
  }

  // Recover a position from its price band: snap prices to ticks exactly like
  // the open flow, then verify ON-CHAIN before indexing — never trust the input.
  async function trackPosition() {
    if (!owner || !chain || !clmm) return;
    const lp = parseFloat(trackLower), up = parseFloat(trackUpper);
    if (!(lp > 0) || !(up > 0) || lp >= up) { setTrackStatus("Enter the position's min and max price (min below max)."); return; }
    const lower = priceToTick(lp, SP, D0, D1);
    const upper = priceToTick(up, SP, D0, D1);
    if (lower >= upper) { setTrackStatus("Those prices round to the same band edge. Check them."); return; }
    setTrackStatus("Checking…");
    let st: ClmmPosition | null = null;
    try { st = await readPosition(chain, owner, lower, upper, clmm); }
    catch { setTrackStatus("Could not check the chain right now, so nothing was changed. Try again in a moment."); return; }
    if (st && st.isInitialized) {
      saveBand(owner.toBase58(), clmm.pool, { lower, upper });
      setTrackStatus("Found it. Added to your positions.");
      setTrackLower(""); setTrackUpper(""); setTrackOpen(false);
      loadPositions();
    } else {
      setTrackStatus("No position of yours found for that band in this pool. Check the prices, the pool, and which wallet you used to open it.");
    }
  }

  // Returns the signature when the step went through, or null when it stopped
  // (cancelled, failed or still confirming). A multi-step action must not go on
  // to its next step on null.
  async function manage(label: string, fn: () => Promise<string>, earlier?: string | null, step?: [number, number]): Promise<string | null> {
    setManageMsg(`${step ? `Step ${step[0]} of ${step[1]}: confirm` : "Confirm"} ${label} in your wallet…`);
    setManageLink(null);
    try {
      const sig = await fn();
      setManageMsg(`${label} confirmed`);
      loadPositions(); loadPool(); loadBalances();
      return sig;
    } catch (e) {
      const t = toTxStatus(e);
      if (t.confirming) {
        // Sent, not confirmed yet: it may still go through, so say so and link it.
        setManageMsg(t.message);
        setManageLink(chain ? explorerUrl(t.confirming.txHash, chain) : null);
        return null;
      }
      // After an earlier step went through, "Nothing moved" would be untrue: say what is done and how to finish.
      setManageMsg(earlier
        ? `${t.cancelled ? "Cancelled." : t.message} ${earlier}`
        : t.cancelled ? "Cancelled. Nothing moved." : `${t.message} Nothing moved.`);
      return null;
    }
  }

  // Chains without a CLMM product: hide the whole surface.
  if (chain && !clmm) {
    return (
      <div className="card" data-testid="clmm-panel" style={{ marginTop: 18, maxWidth: 560 }}>
        <p className="label"><span>Provide a range</span></p>
        <div className="note" style={{ marginTop: 10 }}>CLMM is not available on this chain.</div>
      </div>
    );
  }

  if (!activeLane) {
    return (
      <div className="card" data-testid="clmm-panel">
        <p className="label"><span>Provide a range</span></p>
        <div className="note" style={{ marginTop: 10 }}>Connect a wallet to add liquidity.</div>
        <button className="btn block" data-testid="clmm-connect-btn" style={{ marginTop: 12 }} onClick={() => { void wallet.connect(); }}>Connect wallet</button>
      </div>
    );
  }

  const ownerPk = owner!; // guaranteed non-null past the guard above
  const chainForActions = chain!; // clmm surface only renders with a chain present
  // Manage actions dispatch to the active lane's executor.
  const cfgForActions = clmm!; // non-null past the config guard above
  // `poke`: the position still has liquidity, so a decrease of 0 first brings its earned fees up to date (Collect alone pays nothing then).
  const doCollect = (lo: number, up: number, poke: boolean, inSequence = false) =>
    activeLane === "evm"
      ? collectFeesEvm(chainForActions, wallet.evm!, lo, up, cfgForActions, { poke, onStep: inSequence ? undefined : (n, of) => setManageMsg(of > 1 ? `Step ${n} of ${of}: confirm collect in your wallet…` : "Confirm collect in your wallet…") })
      : collectFees(chainForActions, ownerPk, lo, up, undefined, cfgForActions, poke);
  // The least a withdrawal may pay out, from what the position holds at the price right now: 99% of each side, and 0 of a side an
  // out-of-range position does not hold (a minimum of 1 on that side made every out-of-range withdrawal fail).
  const doDecrease = async (lo: number, up: number, liq: bigint) => {
    const live = await fetchClmmPool(chainForActions, cfgForActions);
    const [a0, a1] = getAmountsForLiquidity(live.sqrtPrice, live.currentTick, lo, up, liq, false);
    const { min0, min1 } = withdrawMins(a0, a1);
    return activeLane === "evm"
      ? decreaseLiquidityEvm(chainForActions, wallet.evm!, lo, up, liq, min0, min1, cfgForActions)
      : decreaseLiquidity(chainForActions, { owner: ownerPk, tickLower: lo, tickUpper: up, liquidity: liq, amount0Bound: min0, amount1Bound: min1 }, cfgForActions);
  };
  // Solana lane: withdraw, collect and close in one transaction (minimums as in doDecrease).
  const doWithdrawAndClose = async (lo: number, up: number, liq: bigint) => {
    let min0 = 0n, min1 = 0n;
    if (liq > 0n) {
      const live = await fetchClmmPool(chainForActions, cfgForActions);
      const [a0, a1] = getAmountsForLiquidity(live.sqrtPrice, live.currentTick, lo, up, liq, false);
      ({ min0, min1 } = withdrawMins(a0, a1));
    }
    return withdrawAndClose(chainForActions, { owner: ownerPk, tickLower: lo, tickUpper: up, liquidity: liq, amount0Bound: min0, amount1Bound: min1 }, cfgForActions);
  };
  const doClose = (lo: number, up: number) =>
    activeLane === "evm" ? closePositionEvm(chainForActions, wallet.evm!, lo, up, cfgForActions) : closePosition(chainForActions, ownerPk, lo, up, undefined, cfgForActions);

  return (
    <div className="card" data-testid="clmm-panel">
      <p className="label"><span>Provide a range</span><span className="pair" data-testid="clmm-form-pair" style={{ gap: 8, fontSize: 14.5, fontWeight: 600, color: "var(--ink)", textTransform: "none" }}><PairIcon a={{ symbol: S0, mint: clmm?.mint0 }} b={{ symbol: S1, mint: clmm?.mint1 }} size={22} />{S0} / {S1}</span></p>

      {prepStart != null ? (() => {
        const est = prepRates ? clmmPrepareEstimate({ rates: prepRates }) : null;
        const txt = est ? clmmPrepareText(est, activeLane === "sol" ? prepHave : null) : null;
        const shortSol = activeLane === "sol" && prepRates != null && prepHave != null && clmmPrepareSolCost({ rates: prepRates }) > prepHave;
        const topUp = activeLane === "evm" && prepRates != null && prepHave != null && clmmRangeTopUpDue(prepRates, prepHave);
        return (
          <div data-testid="clmm-prepare" style={{ marginTop: 12 }}>
            <div className="note" style={{ maxHeight: "none" }} data-testid="clmm-prepare-note">This pool has no price-range account at its price. Create it to add liquidity.</div>
            {activeLane === "sol" ? (
              <>
                <div className="sub" style={{ marginTop: 8 }} data-testid="clmm-prepare-rent">{txt ? txt.rent : "Reading rent…"}</div>
                {txt && <div className="sub" style={{ marginTop: 4 }} data-testid="clmm-prepare-network">{txt.network}.</div>}
              </>
            ) : topUp ? (
              <div className="sub" style={{ marginTop: 8 }} data-testid="clmm-prepare-rent">{est ? `About ${fmtShort(est.rent, 9, 4, "up")} SOL of rent for the price-range account, moved in from gas.` : "Reading rent…"}</div>
            ) : null}
            <button className="btn block" data-testid="clmm-prepare-btn" style={{ marginTop: 12 }} disabled={prepBusy || !prepRates || shortSol} onClick={prepareRange}>
              {prepBusy ? "Creating…" : shortSol ? "Insufficient SOL" : "Create price range"}
            </button>
            {prepMsg && <div className={`note${prepMsg.err ? " err" : ""}`} style={{ marginTop: 8, maxHeight: "none" }} data-testid="clmm-prepare-status" role={prepMsg.err ? "alert" : undefined}>{prepMsg.text}</div>}
          </div>
        );
      })() : (<>
      {manual && pool && (
        <div data-testid="clmm-start" style={{ margin: "8px 0 4px" }}>
          <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
            <span className="k" style={{ fontSize: 13.5, color: "var(--muted)" }}>Starting price · {S1} per {S0}</span>
            <HelpBalloon label="About the starting price" testid="clmm-start-help">
              An empty pool&apos;s price can be set by anyone, so the first depositor chooses it.<br />
              The pool is moved to your price before your deposit.<br />
              Enter the price you mean. The pool&apos;s current price is only a reference.
            </HelpBalloon>
          </div>
          <input className="in" style={{ marginTop: 4 }} data-testid="clmm-start-price" aria-label={`Starting price, ${S1} per ${S0}`} aria-invalid={!!startCheck.problem} value={startText}
            onChange={(e) => setStartText((prev) => cleanAmountInput(prev, e.target.value, PRICE_BOX_DEC))} placeholder="0.00" inputMode="decimal" />
          <div className="sub" style={{ color: "var(--muted)", fontSize: 13.5, marginTop: 4 }}>
            Pool now{" "}
            <button type="button" className="chip" data-testid="clmm-start-ref" aria-label={`Use the pool's current price, ${fmtPrice(pool.price)}`} onClick={() => setStartText(priceInput(pool.price))}>{fmtPrice(pool.price)}</button>
            {" "}· tap to use
          </div>
          {startCheck.problem && (
            <div className="note err" style={{ marginTop: 8, maxHeight: "none" }} data-testid="clmm-start-invalid" role="alert">{startCheck.problem}</div>
          )}
        </div>
      )}
      <div className="chips" style={{ margin: "8px 0 4px", flexWrap: "wrap" }}>
        {PRESETS.map((p) => (
          <button key={p.label} className="chip" aria-pressed={preset === p.label} data-testid={`clmm-preset-${p.label}`} onClick={() => applyPreset(p.pct, p.label)}>{p.label}</button>
        ))}
        <button className="chip" aria-pressed={preset === "all"} data-testid="clmm-preset-all" onClick={applyWhole}>All providable prices</button>
      </div>

      <div style={{ display: "flex", gap: 10 }}>
        <label style={{ flex: 1 }}>
          <div className="k" style={{ fontSize: 13.5, color: "var(--muted)" }}>Min price</div>
          <input className="in" data-testid="clmm-lower" value={lowerPrice} onChange={(e) => { setPreset(null); defaulted.current = true; setLowerPrice((prev) => cleanAmountInput(prev, e.target.value, PRICE_BOX_DEC)); }} onBlur={() => snapEdge(lowerPrice, setLowerPrice)} placeholder="0.00" inputMode="decimal" />
        </label>
        <label style={{ flex: 1 }}>
          <div className="k" style={{ fontSize: 13.5, color: "var(--muted)" }}>Max price</div>
          <input className="in" data-testid="clmm-upper" value={upperPrice} onChange={(e) => { setPreset(null); defaulted.current = true; setUpperPrice((prev) => cleanAmountInput(prev, e.target.value, PRICE_BOX_DEC)); }} onBlur={() => snapEdge(upperPrice, setUpperPrice)} placeholder="0.00" inputMode="decimal" />
        </label>
      </div>
      <div className="sub" style={{ color: "var(--muted)", fontSize: 13.5, marginTop: 4 }}>
        {S1} per {S0} · {manual ? (calc ? `starts at ${fmtPrice(calc.price)}` : "starting price not set") : `pool trades near ${pool ? fmtPrice(pool.price) : "…"}`} · providable range {fmtPrice(WINDOW_LO)}–{fmtPrice(WINDOW_HI)}
      </div>

      {([0, 1] as const).map((i) => {
        const sym = i === 0 ? S0 : S1, dec = i === 0 ? D0 : D1, mint = i === 0 ? clmm?.mint0 : clmm?.mint1;
        const shut = bandTakes === (i === 0 ? 1 : 0); // this band takes none of this token
        const typedHere = (bandTakes === "both" ? typed : bandTakes) === i;
        const need = preview ? (i === 0 ? preview.need0 : preview.need1) : null;
        // The box that was typed in shows the text; the other shows what the deposit needs of it.
        const text = typedHere ? (i === 0 ? amount0 : amount1) : need != null ? (need === 0n ? "0" : fmtSig(need, dec, 6, "up")) : "";
        const bal = walletBal ? (i === 0 ? walletBal.b0 : walletBal.b1) : null;
        const price = i === 0 ? price0 : price1;
        const raw = typedHere ? toRaw(i === 0 ? amount0 : amount1, dec) : need ?? 0n;
        const dollars = usdOf(price, raw, dec);
        return (
          <div key={i} style={{ display: "block", marginTop: 12 }}>
            <label>
              <div className="k" style={{ fontSize: 13.5, color: "var(--muted)" }}>Deposit {sym}</div>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <input className="in" style={{ flex: 1, minWidth: 0 }} data-testid={i === 0 ? "clmm-amount" : "clmm-amount1"} value={shut ? "" : text} disabled={shut}
                  onChange={(e) => { setTyped(i); (i === 0 ? setAmount0 : setAmount1)((prev) => cleanAmountInput(prev, e.target.value, dec)); }} placeholder={shut ? "—" : "0.0"} inputMode="decimal" />
                <span className="tselect" data-testid={i === 0 ? "clmm-deposit-token" : "clmm-deposit-token1"}><TokenIcon symbol={sym} mint={mint} />{sym}</span>
              </div>
            </label>
            <div className="sub" style={{ display: "flex", justifyContent: "space-between", gap: 8, flexWrap: "wrap", color: "var(--muted)", fontSize: 13, marginTop: 4 }}>
              <span data-testid={`clmm-usd${i}`}>{!shut && dollars != null && dollars > 0 ? approxUsd(dollars) : ""}</span>
              {bal != null && (
                <span data-testid={`clmm-bal${i}`}>Balance {fmtRaw(bal, dec)} {sym}{" "}
                  <button type="button" className="chip" data-testid={`clmm-max${i}`} style={{ marginLeft: 4 }} onClick={maxDeposit}>Max</button>
                </span>
              )}
            </div>
          </div>
        );
      })}
      {bandTakes !== "both" && band && (
        <div className="note" style={{ marginTop: 8, maxHeight: "none" }} data-testid="clmm-one-sided">
          Out of range: deposits only {bandTakes === 1 ? S1 : S0} and earns nothing until the price enters the band.
        </div>
      )}

      {preview && (
        <div className="route" data-testid="clmm-preview" style={{ marginTop: 10 }}>
          <div className="r"><span style={{ whiteSpace: "nowrap" }}>You provide</span><b>{fmtRaw(preview.need0, D0)} {S0} + {fmtRaw(preview.need1, D1)} {S1}</b></div>
          {sumUsd(usd0(preview.need0), usd1(preview.need1)) != null && <div className="r"><span>Total</span><b data-testid="clmm-total-usd">{approxUsd(sumUsd(usd0(preview.need0), usd1(preview.need1)))}</b></div>}
          <div className="r"><span>Band</span><b>{band ? `${fmtPrice(tickToPrice(band.lower, D0, D1))} – ${fmtPrice(tickToPrice(band.upper, D0, D1))}` : "—"}</b></div>
        </div>
      )}
      {bandErr && (
        <div className="note err" style={{ marginTop: 8, maxHeight: "none" }} data-testid="clmm-band-invalid" role="alert">
          {bandErr}
        </div>
      )}
      {balUnreadable && (
        <div className="note" style={{ marginTop: 8 }} data-testid="clmm-balance-unreadable">{BALANCE_UNREADABLE_TEXT}</div>
      )}
      {poolReadErr && (
        <div className="note err" style={{ marginTop: 8 }} data-testid="clmm-pool-read-err">{poolReadErr}</div>
      )}
      {positionsReadFailed && (
        <div className="note" style={{ marginTop: 8 }} data-testid="clmm-positions-read-failed">
          Your positions could not be read right now. The list below may be out of date. It will refresh on its own.
        </div>
      )}
      {offMarket && pool && (
        <div className="note err" style={{ marginTop: 8, maxHeight: "none" }} data-testid="clmm-off-market-note" role="alert">
          This pool is empty and priced at {fmtPrice(pool.price)} {S1} per {S0}, away from the market. A deposit would keep that price. Set it to the market first with <Link href="/pools">Create pool</Link>.
        </div>
      )}
      {short && preview && walletBal && (
        <div className="note err" style={{ marginTop: 8, maxHeight: "none" }} data-testid="clmm-balance-note" role="alert">
          {shortArgs ? shortNote(shortArgs) : ""}. Top up, then provide.
        </div>
      )}

      <FlowStrip flow={flow.flow} testid="clmmflow" copy={flowCopy} containerTestId="clmm-open-flow" />

      {reviewing && review && band && preview && clmm && (
        <div className="note trade-review" data-testid="clmm-review" style={{ marginTop: 12 }}>
          {(() => {
            // The same review for every add to an unlisted or tagged pool, its creator's included.
            const rf = addReviewFacts({
              symA: S0, symB: S1, mintA: clmm.mint0, mintB: clmm.mint1, perA: calc ? fmtPrice(calc.price) : null,
              deposit: { a: fmtRaw(preview.need0, D0), b: fmtRaw(preview.need1, D1) }, lp: "", review,
            }) as { mints: { symbol: string; mint: string; short: string }[]; warning: string; price: string | null; deposit: string };
            return <>
              <div data-testid="clmm-review-add">{rf.deposit}</div>
              <div data-testid="clmm-review-pool">Open pool · {(clmm.feePips / 10_000).toFixed(2)}% · {clmm.pool.slice(0, 4)}…{clmm.pool.slice(-4)}</div>
              {rf.price && <div data-testid="clmm-review-price">{rf.price}</div>}
              <div data-testid="clmm-review-facts">{rf.warning}</div>
              <div className="rv-mints" data-testid="clmm-review-mints">
                {rf.mints.map((m, i) => <MintCopy key={m.mint} symbol={m.symbol} mint={m.mint} short={m.short} testid={`clmm-review-mint-${i === 0 ? "a" : "b"}`} />)}
              </div>
            </>;
          })()}
          {(() => {
            const [showA, showB] = reviewTokenBlocks([review.tokenA, review.tokenB], review.unlisted || !!review.listingUnknown) as [boolean, boolean];
            return <>
              {review.tokenA && showA && <ReviewToken symbol={review.tokenA.symbol} mint={clmm.mint0} facts={review.tokenA} testid="clmm-review-token-a" />}
              {review.tokenB && showB && <ReviewToken symbol={review.tokenB.symbol} mint={clmm.mint1} facts={review.tokenB} testid="clmm-review-token-b" />}
            </>;
          })()}
          <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
            <button className="btn ghost" data-testid="clmm-review-cancel" onClick={() => setReviewing(false)}>Back</button>
            <button className="btn btn-swap-anyway" data-testid="clmm-confirm" onClick={() => { setReviewing(false); void open(); }} disabled={sending || offMarket || flow.flow.phase === "running"}>Add anyway</button>
          </div>
        </div>
      )}
      {!(reviewing && review && band && preview) && <button
        className="btn block"
        data-testid="clmm-open-btn"
        style={{ marginTop: 12 }}
        disabled={!plan?.base || !band || !preview || short || offMarket || flow.flow.phase === "running" || sending || (!!reviewLoading && !review)}
        onClick={review ? () => setReviewing(true) : open}
      >
        {flow.flow.phase === "running" || sending ? "Opening…" : plan?.mode === "pending" ? "Reading prices…" : manual && !calc ? "Set a starting price" : !band ? "Set a price band" : !preview ? "Enter an amount" : offMarket ? "Pool is off market" : short && shortArgs ? (shortLabel(shortArgs) ?? "Not enough in your wallet") : reviewLoading && !review ? "Reading pool…" : existing ? "Add to your position" : "Open position"}
      </button>}
      </>)}

      {/* Your positions */}
      <div style={{ marginTop: 22 }}>
        <p className="label">
          <span>Your positions</span>
          <button className="chip" data-testid="clmm-track-toggle" onClick={() => { setTrackOpen((v) => !v); setTrackStatus(null); }}>
            Track a position
          </button>
        </p>
        {trackOpen && (
          <div className="route" style={{ marginTop: 8 }} data-testid="clmm-track-form">
            <div className="sub" style={{ color: "var(--muted)", fontSize: 13.5 }}>
              Position not listed? Enter its price band. It&apos;s checked on-chain before it&apos;s added.
            </div>
            <div style={{ display: "flex", gap: 8, marginTop: 8, alignItems: "flex-end", flexWrap: "wrap" }}>
              <label style={{ flex: 1, minWidth: 110 }}>
                <div className="k" style={{ fontSize: 13.5, color: "var(--muted)" }}>Min price</div>
                <input className="in" data-testid="clmm-track-lower" placeholder="0.00" inputMode="decimal" value={trackLower} onChange={(e) => setTrackLower((prev) => cleanAmountInput(prev, e.target.value, PRICE_BOX_DEC))} />
              </label>
              <label style={{ flex: 1, minWidth: 110 }}>
                <div className="k" style={{ fontSize: 13.5, color: "var(--muted)" }}>Max price</div>
                <input className="in" data-testid="clmm-track-upper" placeholder="0.00" inputMode="decimal" value={trackUpper} onChange={(e) => setTrackUpper((prev) => cleanAmountInput(prev, e.target.value, PRICE_BOX_DEC))} />
              </label>
              <button className="chip" style={{ whiteSpace: "nowrap", flex: "none" }} data-testid="clmm-track-btn" onClick={trackPosition}>Find it</button>
            </div>
            {trackStatus && <div className="note" style={{ marginTop: 8, maxHeight: "none" }} data-testid="clmm-track-status">{trackStatus}</div>}
          </div>
        )}
        {positions.length === 0 ? (
          <div className="note" style={{ marginTop: 8 }} data-testid="clmm-no-positions">No positions yet.</div>
        ) : (
          positions.map(({ band: b, state }) => {
            // What Collect would pay now (fees earned so far), not only the figure the program has credited.
            const fee0 = state.earned0 ?? state.tokensOwed0, fee1 = state.earned1 ?? state.tokensOwed1;
            const owed = fee0 > 0n || fee1 > 0n;
            return (
              <div key={`${b.lower}:${b.upper}`} className="route" data-testid={`clmm-pos-${b.lower}-${b.upper}`} style={{ marginTop: 8 }}>
                <div className="r"><span>Band</span><b>{fmtPrice(tickToPrice(b.lower, D0, D1))} – {fmtPrice(tickToPrice(b.upper, D0, D1))}</b></div>
                <div className="r"><span>Status</span><b>{pool && pool.currentTick >= b.lower && pool.currentTick < b.upper ? "In range · earning" : "Out of range"}</b></div>
                {pool && state.liquidity > 0n && (() => {
                  const [h0, h1] = getAmountsForLiquidity(pool.sqrtPrice, pool.currentTick, b.lower, b.upper, state.liquidity, false);
                  const tot = sumUsd(usd0(h0), usd1(h1));
                  return <div className="r"><span>Holds</span><b data-testid="clmm-pos-holds">≈ {fmtRaw(h0, D0)} {S0} + {fmtRaw(h1, D1)} {S1}{tot != null ? ` (${approxUsd(tot)})` : ""}</b></div>;
                })()}
                {owed && <div className="r"><span>Uncollected fees</span><b>{fmtRaw(fee0, D0)} {S0} + {fmtRaw(fee1, D1)} {S1}</b></div>}
                {pool && (() => {
                  const [g0, g1] = state.liquidity > 0n ? getAmountsForLiquidity(pool.sqrtPrice, pool.currentTick, b.lower, b.upper, state.liquidity, false) : [0n, 0n];
                  return <div className="sub" style={{ color: "var(--muted)", fontSize: 13.5, marginTop: 6 }} data-testid="clmm-close-review">Withdraw &amp; close pays you about {fmtRaw(g0 + fee0, D0)} {S0} + {fmtRaw(g1 + fee1, D1)} {S1}.</div>;
                })()}
                <div className="chips" style={{ marginTop: 8, flexWrap: "wrap" }}>
                  <button className="chip" data-testid={`clmm-collect-${b.lower}-${b.upper}`} disabled={!owed} onClick={() => manage("collect", () => doCollect(b.lower, b.upper, state.liquidity > 0n))}>Collect fees</button>
                  {state.liquidity > 0n && [25, 50, 75].map((pct) => (
                    <button key={pct} className="chip" data-testid={`clmm-part-${pct}-${b.lower}-${b.upper}`} onClick={() => manage("withdraw", () => doDecrease(b.lower, b.upper, (state.liquidity * BigInt(pct)) / 100n))}>Withdraw {pct}%</button>
                  ))}
                  <button className="chip" data-testid={`clmm-close-${b.lower}-${b.upper}`} onClick={async () => {
                    if (activeLane === "sol") {
                      // One transaction, one signature: withdraw, collect and close together.
                      const sig = await manage("withdraw, collect and close", () => doWithdrawAndClose(b.lower, b.upper, state.liquidity));
                      if (sig && ownerKey && clmm) removeBand(ownerKey, clmm.pool, b);
                      return;
                    }
                    // EVM lane: one prompt per step. Each step must go through before the next one starts.
                    // The steps are counted from 1 over what is really done: an empty position has no withdraw.
                    const withdrew = state.liquidity > 0n;
                    const at = (n: number) => closeStep(withdrew, n);
                    if (withdrew && (await manage("withdraw", () => doDecrease(b.lower, b.upper, state.liquidity), undefined, at(1))) === null) return;
                    // After the withdraw the position holds no liquidity: the collect needs no update step, and the one prompt keeps the step label.
                    if ((await manage("collect", () => doCollect(b.lower, b.upper, false, true), closeLeftNote("collect", withdrew) ?? undefined, at(2))) === null) return;
                    const sig = await manage("close", () => doClose(b.lower, b.upper), closeLeftNote("close", withdrew), at(3));
                    if (sig && ownerKey && clmm) removeBand(ownerKey, clmm.pool, b);
                  }}>Withdraw &amp; close</button>
                </div>
              </div>
            );
          })
        )}
        {manageMsg && (
          <div className={`note${manageLink ? " confirming" : ""}`} style={{ marginTop: 8 }} data-testid="clmm-manage-msg">
            {manageMsg}
            {manageLink && <> <a href={manageLink} target="_blank" rel="noreferrer" data-testid="clmm-manage-link">View transaction</a></>}
          </div>
        )}
      </div>
    </div>
  );
}
