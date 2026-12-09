"use client";

// Liquidity panel for a single pool (tier). Add / Remove.
//   • EVM lane (the EVM wallet) → the dex program called directly through the CPI
//     precompile (lib/directPath.ts): account setup first when a token account is
//     missing, then a single-leg atomic add/remove. Tier-aware.
//   • Solana lane (the Solana wallet) → native solanaDeposit/solanaWithdraw.
//   • No wallet → the CTA reads "Connect wallet" and opens the wallet chooser. There is NO
//     backend/demo signer — liquidity only ever signs with the user's wallet.
//   • A button that cannot be pressed says why ("Enter an amount", "Insufficient X", ...: lib/liqLabels.mjs).
//   • /pools/<id>?tab=remove opens the Remove tab (the Positions screen's Withdraw link).
//   • An OPEN pool (one anyone created: components/OpenLiquidity.tsx) passes `open`: its pinned config (lib/openLiquidity.mjs openPoolOf) is used as is by every read and
//     send here (no lookup by (pair, tier)), its reserves are the live chain read (the LP supply counts the program's 1,000 locked units), and an Add of a pool that is
//     not listed, or has a tagged token, goes through a review with "Add anyway". Remove never does.
//
// The compact flow strip below the CTA is a TRUTHFUL look-ahead + live tracker:
// the account-setup step appears only when a real read says that
// prompt is coming; steps advance from the actual add/remove callbacks; on
// success the tx hash lands in the strip; on failure it says nothing moved, or,
// when setup transactions already landed, that they did.
//
// Checks before anything is sent (lib/liqCheck.mjs, the same promises as the swap):
//   • both balances (and the LP held) are shown; Max puts in the largest deposit both balances
//     cover at the pool ratio, 1% headroom included; "Insufficient X" when they do not;
//   • after the click the pool is read again: a price that broke the reviewed limits stops the
//     send and shows the new numbers; otherwise it goes out with the tighter of the two limits;
//   • EVM lane: the inputs and the network fee of every transaction of the sequence are checked
//     before the first wallet prompt (lib/liqPrecheck.ts).

import { pairOrder } from "@/lib/pairName.mjs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { ReactNode } from "react";
import { PublicKey } from "@solana/web3.js";
import { useWallet } from "./WalletContext";
import { shortAddr } from "@/lib/mode";
import { useActiveChain } from "@/lib/chains/store";
import { useActionFlow } from "./useActionFlow";
import FlowStrip, { type FlowCopy } from "./FlowStrip";
import type { FlowStep } from "@/lib/flowState";
import {
  solanaDeposit,
  solanaWithdraw,
  findPoolForTier,
  evmPdaFor,
  type Pool,
} from "@/lib/walletActions";
import { directAddLiquidity, directRemoveLiquidity, missingAtas, type DirectStage } from "@/lib/directPath";
import { parseHuman, fmtPlain, fmtShort, fmtSig } from "@/lib/amounts.mjs";
import { usdOf, approxUsd, sumUsd, fmtUsdPrice } from "@/lib/usd.mjs";
import { usePrice } from "@/components/UsdValue";
import { SwapIcon } from "@/components/Icons";
import { cleanAmountInput } from "@/lib/swapView.mjs";
import { addButtonLabel, removeButtonLabel, hasNonZeroDigit, poolPrice } from "@/lib/liqLabels.mjs";
import { readLiqBalances, type LiqBalances } from "@/lib/liqBalances";
import { readLpHolding } from "@/lib/lpHoldingRead";
import { planWithdrawal, withdrawable } from "@/lib/lpHolding.mjs";
import { BALANCE_NOT_READ_TEXT } from "@/lib/swapCheck.mjs";
import { readFreshReserves, reservesOf, type Reserves } from "@/lib/freshPool";
import { precheckEvmLiquidity } from "@/lib/liqPrecheck";
import {
  depositFromA, depositFromB, depositShown, maxLimitedBy, priceMovedText, withdrawalFor, maxDepositA, depositShortfall, decideFreshDeposit, decideFreshWithdrawal, movedRemoveSide,
  POOL_NOT_REFRESHED_TEXT, POOL_CANNOT_PRICE_TEXT, POOL_CANNOT_PAY_TEXT,
} from "@/lib/liqCheck.mjs";
import { flowFailText } from "@/lib/swapErrors.mjs";
import { BALANCE_UNREADABLE_TEXT } from "@/lib/rpcRead.mjs";
import { isNativeMint } from "@/lib/solPrep";
import { TokenIcon, PairIcon } from "@/components/TokenIcon";
import type { PoolRow } from "@/lib/usePools";
import { toTxStatus } from "@/lib/txerror";
import { CONFIRMING_TEXT } from "@/lib/txWait.mjs";
import { explorerUrl } from "@/lib/explorer";
import { Tip } from "@/components/Tooltip";
import { ReviewToken, MintCopy } from "@/components/ReviewToken";
import { addReviewFacts } from "@/lib/addReview.mjs";
import { reviewTokenBlocks } from "@/lib/tokenLabel.mjs";
import type { OpenReview } from "@/components/TradeMyPool";

/** An open pool's side of the panel: its pinned config, its live reserves (null until read), a fresh read for right before a send, and the review an Add needs (none for a listed pool of verified tokens). */
export interface OpenPanel { pinned: Pool; reserves: Reserves | null; error: boolean; readFresh: () => Promise<Reserves | null>; review?: OpenReview }

type Slice = { source: string; lp: bigint; minA: bigint; minB: bigint };
type WithdrawalPlan = { ok: true; slices: Slice[] } | { ok: false; side: "A" | "B" };
/** The fact when no whole amount of the LP can be withdrawn without a slice that pays 0 of a token. */
const STEP1_CONFIRMING_TEXT = "Step 1 is still confirming. Step 2 was not sent; Remove again once it lands.";
const dustFact = (symbol: string) => `Too little LP to withdraw: pays 0 ${symbol}`;
type Mode = "add" | "remove";
type ActiveLane = "evm" | "solana";

/** Honest wallet-prompt count for the EVM look-ahead (account setups + the tx). */
function evmLiqHint(setupCount: number, mode: Mode, withdrawals = 1): string {
  if (setupCount <= 0 && withdrawals === 1) return ""; // the tag above the steps already says "one confirmation"
  const total = setupCount + withdrawals;
  const totalWord = total === 2 ? "Two" : total === 3 ? "Three" : String(total);
  const appr = setupCount > 1 ? "account setup" : "one account setup";
  // A remove of LP held in two accounts (the creator's seed LP) is two withdrawals: the CPI precompile runs one per transaction.
  if (withdrawals === 2) return setupCount > 0 ? `${totalWord} wallet prompts: ${appr}, then two to remove your liquidity` : `${totalWord} wallet prompts to remove your liquidity`;
  return `${totalWord} wallet prompts: ${appr}, then ${mode === "add" ? "adding" : "removing"} your liquidity`;
}

export default function LiquidityPanel({ pool, open, initialMode }: { pool: PoolRow; open?: OpenPanel; initialMode?: Mode }) {
  const wallet = useWallet();
  const { chain } = useActiveChain();
  const flowApi = useActionFlow();
  const [mode, setMode] = useState<Mode>(initialMode ?? "add");
  // The review of an Add on a pool that is not listed or has a tagged token. Any change of amount, tab or pool closes it, so what is confirmed is what was reviewed.
  const [reviewing, setReviewing] = useState(false);
  // /pools/<id>?tab=remove (the Positions screen's Withdraw) opens on Remove. Read after mount so the
  // server and the first client render agree.
  useEffect(() => {
    try { if (new URLSearchParams(window.location.search).get("tab") === "remove") setMode("remove"); } catch { /* no URL to read */ }
  }, []);
  // What the person typed, and in which box. The other box is DERIVED from it (never typed back), so typing 0.0139 SOL
  // deposits 0.0139 SOL and the derived figure is never a round trip through the other side.
  const [addText, setAddText] = useState("");
  const [addSide, setAddSide] = useState<"A" | "B">("A");
  const [maxed, setMaxed] = useState(false); // the amounts came from Max (says what limited it)
  const [flipped, setFlipped] = useState(() => pairOrder(pool.symbolA, pool.symbolB)[0] !== pool.symbolA); // price line direction: opens as the pair is named, quote token last
  const [doneNote, setDoneNote] = useState<string | null>(null); // what the last add / remove did
  const [removeAmt, setRemoveAmt] = useState(""); // LP (human)
  const [planHint, setPlanHint] = useState("");
  const [planPrompts, setPlanPrompts] = useState(1);
  // What stopped a send before anything moved (the pool moved, a balance or the network fee falls short, a read failed).
  const [status, setStatus] = useState<{ kind: "pending" | "err"; msg: string } | null>(null);

  const activeLane: ActiveLane | null = wallet.evm ? "evm" : wallet.solana ? "solana" : null;
  const noWallet = !activeLane;

  const SYM_A = pool.symbolA, SYM_B = pool.symbolB;
  const decA = pool.decimalsA, decB = pool.decimalsB, decLp = 6;
  // The pool numbers the screen works from: the pool list's, unless a fresh read right before a send
  // found the pool moved; that read is shown until the list itself catches up (its numbers change).
  // An open pool's numbers are its own live read (pool rows of unlisted pools carry none).
  const openRes = open ? open.reserves : null;
  const openLoading = !!open && openRes === null;
  const baseKey = open ? `${open.pinned.swapState.toBase58()}|${openRes?.rA}|${openRes?.rB}|${openRes?.lpS}` : `${pool.poolId}|${pool.reserveA}|${pool.reserveB}|${pool.lpSupply}`;
  const [seen, setSeen] = useState<{ base: string; r: Reserves } | null>(null);
  const reserves: Reserves = useMemo(
    () => (seen && seen.base === baseKey ? seen.r : open ? (openRes ?? { rA: 0n, rB: 0n, lpS: 0n }) : reservesOf(pool)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [seen, baseKey],
  );
  const { rA, rB, lpS } = reserves;
  const pinned = open?.pinned;
  const tierPool = useMemo(() => (pinned ?? (chain ? findPoolForTier(chain, pool.tier, pool.pairId) ?? null : null)), [pinned, chain, pool.tier, pool.pairId]);

  // The wallet's balances for THIS pool: both tokens (what a deposit can put in; for SOL on the Solana lane plain SOL + wSOL
  // minus what the deposit transaction itself costs) and the LP held. null = not read yet; a field that is null in a
  // read answer = that read FAILED (never shown as a zero balance). Re-read on wallet, lane, pool or tab change and
  // after every add or remove (refreshBalances).
  const balKey = `${activeLane}|${wallet.evm}|${wallet.solana}|${chain?.chainId}|${pool.tier}|${pool.pairId}`;
  const [balState, setBalState] = useState<{ key: string; bal: LiqBalances } | null>(null);
  const bal: LiqBalances | null = balState && balState.key === balKey ? balState.bal : null;
  const [retryTick, setRetryTick] = useState(0);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!chain || !activeLane || !tierPool) { setBalState(null); return; }
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    (async () => {
      const b = await readLiqBalances({ chain, lane: activeLane, evm: wallet.evm, solana: wallet.solana, tier: pool.tier, pairId: pool.pairId, pool: pinned });
      if (cancelled) return;
      setBalState({ key: balKey, bal: b });
      // A failed read is read again; a good read is only re-read on the events above.
      if (b.spendA === null || b.spendB === null || b.lp === null) retry = setTimeout(() => { if (!cancelled) setRetryTick((n) => n + 1); }, 20_000);
    })();
    return () => { cancelled = true; if (retry) clearTimeout(retry); };
    // mode is a dep so switching tab re-reads the (now-settled) balances: a read right after a tx can land before it settles.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, activeLane, wallet.evm, wallet.solana, tierPool, pool.tier, pool.pairId, mode, retryTick]);
  // After an add / remove lands: read the balances now and again 4 s later (the chain may not have settled on the first read).
  const refreshBalances = useCallback(() => {
    setRetryTick((n) => n + 1);
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(() => setRetryTick((n) => n + 1), 4_000);
  }, []);
  useEffect(() => () => { if (refreshTimer.current) clearTimeout(refreshTimer.current); }, []);
  // What can be withdrawn: an LP account whose whole balance pays 0 of a side (1 raw LP dropped into the creator's ATA, say) is left out, since the program refuses any withdraw from it.
  // The balance shown, the chips and the limit all use that amount; when nothing else is held the whole holding shows and the amount is refused with the fact.
  const wd = useMemo(() => (bal?.holding ? withdrawable({ holding: bal.holding, reserves }) : null), [bal, reserves]);
  const userLp = wd && wd.total > 0n ? wd.total : (bal?.lp ?? 0n);
  const lpUnreadable = bal !== null && bal.lp === null;
  const noLp = bal !== null && bal.lp === 0n; // read, and the wallet holds none

  // A pool deposit always moves BOTH tokens at the live reserve ratio — so both
  // sides are real inputs, editing either computes the other (live-user report:
  // a single "Deposit USDC" box read as a one-sided deposit). Plain digits (no
  // thousands grouping) so values round-trip through the inputs.
  const clearStatus = () => { setStatus(null); setDoneNote(null); };
  const onEdit = (side: "A" | "B") => (v: string) => {
    clearStatus();
    setMaxed(false);
    setAddSide(side);
    setAddText(v);
  };
  const onEditA = onEdit("A");
  const onEditB = onEdit("B");

  const addPreview = useMemo(() => {
    const d = addSide === "A" ? depositFromA(parseHuman(addText, decA), reserves) : depositFromB(parseHuman(addText, decB), reserves);
    if (!d) return null;
    const sharePct = (Number(d.lp) / (Number(lpS) + Number(d.lp))) * 100;
    return { ...d, lpToMint: d.lp, sharePct };
  }, [addText, addSide, reserves, lpS, decA, decB]);
  // The two boxes: the typed one shows what was typed; the other shows the derived figure at no more than 6 significant digits.
  const addAmt = addSide === "A" ? addText : addPreview ? fmtSig(addPreview.rawA, decA) : "";
  const addAmtB = addSide === "B" ? addText : addPreview ? fmtSig(depositShown(addPreview).b, decB) : "";

  // Max: the largest deposit BOTH balances cover at the pool ratio, with the 1% headroom the deposit may take.
  const maxA = useMemo(() => (bal ? maxDepositA({ spendA: bal.spendA, spendB: bal.spendB, reserves }) : null), [bal, reserves]);
  const maxLimit = useMemo(() => (bal ? maxLimitedBy({ spendA: bal.spendA, spendB: bal.spendB, reserves }) : null), [bal, reserves]);
  // Max needs a token the wallet does not hold: it is off, the typed amounts stay, and the screen names the token.
  const noMax = maxA === 0n && rA > 0n;
  const missingSyms = bal ? [bal.spendA === 0n ? SYM_A : null, bal.spendB === 0n ? SYM_B : null].filter((x): x is string => x !== null) : [];
  const onMax = () => {
    if (maxA == null || maxA <= 0n || rA <= 0n) return;
    clearStatus();
    setAddSide("A");
    setAddText(fmtPlain(maxA, decA));
    setMaxed(true);
  };
  const shortSide = bal ? depositShortfall({ deposit: addPreview, spendA: bal.spendA, spendB: bal.spendB }) : null;
  useEffect(() => { setReviewing(false); }, [addText, addSide, baseKey]);
  useEffect(() => { if (!addPreview) setReviewing(false); }, [addPreview]);

  const removePreview = useMemo(() => withdrawalFor(parseHuman(removeAmt, decLp), reserves), [removeAmt, reserves]);
  // What the LP held is worth right now, in tokens and dollars.
  const position = useMemo(() => (userLp > 0n ? withdrawalFor(userLp, reserves) : null), [userLp, reserves]);
  const positionShare = lpS > 0n ? (Number(userLp) / Number(lpS)) * 100 : 0;
  const lpShort = removePreview !== null && bal !== null && bal.lp !== null && removePreview.rawLp > userLp;
  // The withdrawals this Remove makes: one per LP account it burns from (the wallet's LP ATA, then the pool's creation account that holds the creator's seed LP).
  // A slice that would pay 0 of a side is never sent (the program refuses it): it is folded into the other account, or the amount is refused with the side named.
  const planNow = useMemo(
    () => (removePreview && bal?.holding && removePreview.rawLp <= bal.holding.total
      ? (planWithdrawal({ lp: removePreview.rawLp, holding: bal.holding, minA: removePreview.minA, minB: removePreview.minB, reserves }) as WithdrawalPlan)
      : null),
    [removePreview, bal, reserves],
  );
  const slicesNow = planNow?.ok ? planNow.slices : null;
  const dustSide = planNow && !planNow.ok ? planNow.side : null;
  const dustText = (side: "A" | "B") => dustFact(side === "A" ? SYM_A : SYM_B);
  const withdrawalsNow = mode === "remove" && slicesNow ? slicesNow.length : 1;
  const poolPriced = rA > 0n && rB > 0n && lpS > 0n;
  // Dollar figures: the one price rule (oracle, or the pool estimate for a token with no feed). Nothing shown when neither side has a price.
  const priceA = usePrice(pool.mintA ?? tierPool?.mintA.toBase58())?.price ?? null, priceB = usePrice(pool.mintB ?? tierPool?.mintB.toBase58())?.price ?? null; // by mint
  const usdA = (raw: bigint | null | undefined) => usdOf(priceA, raw, decA);
  const usdB = (raw: bigint | null | undefined) => usdOf(priceB, raw, decB);
  const usdBoth = (a: bigint | null | undefined, b: bigint | null | undefined) => sumUsd(usdA(a), usdB(b));
  const price = useMemo(() => poolPrice({ rA, rB }, decA, decB), [rA, rB, decA, decB]);
  // No wallet: the button is the connect control (one chooser, any wallet), like the swap's.
  const onConnect = () => { void wallet.connect(); };

  // `sending` covers the whole send: the screen may already say "still confirming" while it is re-sending.
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const busy = flowApi.flow.phase === "running" || sending;
  const account = wallet.evm ?? wallet.solana;
  const laneLabel = account ? shortAddr(account) : "No wallet connected";

  // ── Journey look-ahead ────────────────────────────────────────────────────
  // Publish a TRUTHFUL per-user plan whenever there's a valid add/remove preview
  // and a wallet: on the EVM lane a real read of the token accounts decides whether
  // the account-setup prompt(s) will actually happen.
  const activeAmt = mode === "add" ? `${addSide}${addText}` : removeAmt;
  const preview = mode === "add" ? addPreview : removePreview;
  const planKey =
    preview && activeLane
      ? `${activeLane}|${mode}|${pool.pairId}|${pool.tier}|${activeAmt}|${withdrawalsNow}`
      : null;
  const plannedKey = useRef<string | null>(null);
  // The steps of the journey after any account setup: an add; a remove (the EVM lane sends one withdrawal per LP account, so it can be two).
  const liqTail = (m: Mode, lane: ActiveLane, withdrawals: number): FlowStep[] =>
    m === "add"
      ? [
          { id: "confirm", title: "Confirm adding liquidity in your wallet", state: "todo" },
          { id: "receive", title: `Your ${SYM_A} / ${SYM_B} position lands in your wallet`, sub: "your share of the pool, held in both worlds", state: "todo" },
        ]
      : lane === "evm" && withdrawals === 2
        ? [
            { id: "confirm", title: "Step 1 of 2: confirm removing liquidity in your wallet", state: "todo" },
            { id: "confirm2", title: "Step 2 of 2: confirm removing the rest in your wallet", sub: "your LP is held in two accounts", state: "todo" },
            { id: "receive", title: `${SYM_A} and ${SYM_B} land in your wallet`, sub: "your share of the pool", state: "todo" },
          ]
        : [
            { id: "confirm", title: "Confirm removing liquidity in your wallet", state: "todo" },
            { id: "receive", title: `${SYM_A} and ${SYM_B} land in your wallet`, sub: "your share of the pool", state: "todo" },
          ];
  useEffect(() => {
    const phase = flowApi.flow.phase;
    if (phase === "running" || sendingRef.current) return;
    if (!planKey || !preview || !activeLane) {
      plannedKey.current = null;
      if (phase === "idle") flowApi.reset();
      return;
    }
    if (phase !== "idle" && planKey === plannedKey.current) return;

    let cancelled = false;
    const tail = liqTail(mode, activeLane, withdrawalsNow);

    if (activeLane === "solana") {
      plannedKey.current = planKey;
      setPlanHint(""); setPlanPrompts(1); // the tag above the steps already says "one signature"
      flowApi.plan("sol", tail, false);
      return;
    }

    // EVM lane: read the chain to see which account-setup prompt(s) will happen
    // (only the token accounts that do not exist yet).
    (async () => {
      let setupCount = 0;
      try {
        if (!chain || !tierPool) throw new Error("chain not ready");
        setupCount = (await missingAtas(chain, wallet.evm!, mode === "add" ? "add" : "remove", "AtoB", pool.tier, pool.pairId, undefined, pinned)).length;
      } catch {
        // Unknown → don't promise it away; show the setup as possible.
        setupCount = 1;
      }
      if (cancelled) return;
      const needsSetup = setupCount > 0;
      const steps: FlowStep[] = needsSetup
        ? [{ id: "prepare", title: "Prepare your account", sub: "a quick extra confirmation, only the first time", state: "todo" }, ...tail]
        : tail;
      plannedKey.current = planKey;
      const withdrawals = mode === "remove" ? withdrawalsNow : 1;
      setPlanHint(evmLiqHint(setupCount, mode, withdrawals)); setPlanPrompts(setupCount + withdrawals);
      flowApi.plan("evm", steps, needsSetup || withdrawals === 2);
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planKey, flowApi.flow.phase, sending]);

  const twoWithdrawals = mode === "remove" && activeLane === "evm" && withdrawalsNow === 2; // the EVM lane sends one withdrawal per LP account
  const flowCopy: FlowCopy = {
    eyebrow: mode === "add" ? "Adding liquidity · step by step" : "Removing liquidity · step by step",
    doneVerb: mode === "add" ? "added" : "removed",
    extraTag: twoWithdrawals ? (planPrompts > 2 ? "includes a one-time account setup · two withdrawals" : "two confirmations") : "includes a one-time account setup",
    idleHint: planHint,
    prompts: planPrompts,
    // With a setup step ahead, "nothing moves" can be false (the setup may land and the deposit not).
    assurance: flowApi.flow.needsApproval ? (mode === "add" ? "If adding fails, your tokens stay in your wallet" : twoWithdrawals ? "If step 2 fails, step 1 still stands" : "If removing fails, your LP stays in your wallet") : undefined,
    successHint: doneNote ?? (mode === "add" ? "Done. Your liquidity is in the pool." : "Done. Your tokens are back in your wallet."),
  };

  // Advance the flow from the ACTUAL stage callbacks of the direct path (lib/directPath.ts).
  const evmStage = (stage: DirectStage) => {
    if (stage === "prepare") flowApi.step("prepare", "active");
    if (stage === "prepared") flowApi.step("prepare", "done");
    if (stage === "sign") flowApi.step("confirm", "active");
    if (stage === "sign2") { flowApi.step("confirm", "done"); flowApi.step("confirm2", "active"); }
  };

  async function submit() {
    if (sendingRef.current) return;
    setReviewing(false);
    sendingRef.current = true;
    setSending(true);
    try { await submitInner(); } finally { sendingRef.current = false; setSending(false); }
  }

  async function submitInner() {
    const isAdd = mode === "add";
    if (isAdd ? !addPreview : !removePreview) return;
    if (!activeLane) return; // defensive: without a wallet the CTA opens the chooser and never calls submit
    if (!chain) return; // defensive — wait for the active chain
    const action = isAdd ? "deposit" : "withdrawal";

    // Before the first prompt: the pool is read again, and (EVM lane) the whole sequence is checked.
    setStatus({ kind: "pending", msg: "Checking the latest pool numbers…" });
    const fresh = open ? await open.readFresh() : await readFreshReserves(chain.chainId, pool.poolId);
    // limits that will be sent: the tighter of what the person reviewed and what the fresh pool says
    let lp = 0n, limA = 0n, limB = 0n;
    if (isAdd) {
      const d = decideFreshDeposit({ shown: addPreview, fresh });
      if (d.kind === "stale") { setStatus({ kind: "err", msg: POOL_NOT_REFRESHED_TEXT }); return; }
      if (d.kind === "unpriced") { setStatus({ kind: "err", msg: POOL_CANNOT_PRICE_TEXT }); return; }
      if (d.kind === "moved") {
        // Show the new numbers: the fields follow the fresh pool, and the person reviews them again.
        setSeen({ base: baseKey, r: fresh! });
        // The derived box follows the fresh pool by itself; the message names the figure that changed.
        const shown = addPreview!, now = d.fresh;
        const sideB = shown.side === "A";
        setStatus({ kind: "err", msg: priceMovedText({
          symbol: sideB ? SYM_B : SYM_A,
          before: sideB ? fmtShort(depositShown(shown).b, decB, 6, "up") : fmtShort(depositShown(shown).a, decA, 6, "up"),
          after: sideB ? fmtShort(depositShown(now).b, decB, 6, "up") : fmtShort(depositShown(now).a, decA, 6, "up"),
          button: "Add",
        }) });
        return;
      }
      lp = d.lp; limA = d.maxA; limB = d.maxB;
      // The deposit is covered by the balance (the button said so): the 1% room in the limit never asks for more than the wallet holds.
      if (bal?.spendA != null && limA > bal.spendA && bal.spendA >= d.fresh.needA) limA = bal.spendA;
      if (bal?.spendB != null && limB > bal.spendB && bal.spendB >= d.fresh.needB) limB = bal.spendB;
    } else {
      const d = decideFreshWithdrawal({ shown: removePreview, fresh });
      if (d.kind === "stale") { setStatus({ kind: "err", msg: POOL_NOT_REFRESHED_TEXT }); return; }
      if (d.kind === "unpriced") { setStatus({ kind: "err", msg: POOL_CANNOT_PAY_TEXT }); return; }
      if (d.kind === "moved") {
        setSeen({ base: baseKey, r: fresh! });
        const sh = removePreview!, now = d.fresh;
        const useA = movedRemoveSide(sh, now) === "A"; // name the token whose payout fell below its minimum
        setStatus({ kind: "err", msg: priceMovedText({
          symbol: useA ? SYM_A : SYM_B,
          before: useA ? fmtShort(sh.outA, decA, 6) : fmtShort(sh.outB, decB, 6),
          after: useA ? fmtShort(now.outA, decA, 6) : fmtShort(now.outB, decB, 6),
          button: "Remove",
        }) });
        return;
      }
      lp = removePreview!.rawLp; limA = d.minA; limB = d.minB;
    }

    // A remove burns from the wallet's LP ATA first, then the pool's creation account (the creator's seed LP): the holding is read again right before the send, and each
    // account gets its own withdrawal with the minimums of its own LP share (lib/lpHolding.mjs). Without it, nothing is sent.
    let slices: Slice[] | undefined;
    if (!isAdd) {
      let holding = null;
      try {
        const ownerKey = activeLane === "evm" ? evmPdaFor(wallet.evm!, chain.romeEvmProgramId) : new PublicKey(wallet.solana!);
        holding = tierPool ? await readLpHolding(chain.solanaRpc, ownerKey, tierPool) : null;
      } catch { holding = null; }
      if (!holding) { setStatus({ kind: "err", msg: BALANCE_NOT_READ_TEXT }); return; }
      if (lp > holding.total) { setStatus({ kind: "err", msg: "Your LP balance is lower than this amount. Nothing was sent." }); refreshBalances(); return; }
      // The plan is made on the pool numbers just read, and the strip and the balance follow the same read the send uses.
      const plan = planWithdrawal({ lp, holding, minA: limA, minB: limB, reserves: fresh ?? reserves }) as WithdrawalPlan;
      if (!plan.ok) { setStatus({ kind: "err", msg: `${dustText(plan.side)}. Nothing was sent.` }); return; }
      slices = plan.slices;
      const read = holding;
      setBalState((st) => (st && bal ? { key: st.key, bal: { ...st.bal, holding: read, lp: read.total } } : st));
      if (activeLane === "evm" && slices.length !== withdrawalsNow) {
        const setupCount = Math.max(0, planPrompts - withdrawalsNow);
        const prep = flowApi.flow.steps?.find((x) => x.id === "prepare");
        flowApi.plan("evm", [...(prep ? [prep] : []), ...liqTail("remove", "evm", slices.length)], !!prep || slices.length === 2);
        setPlanHint(evmLiqHint(setupCount, "remove", slices.length)); setPlanPrompts(setupCount + slices.length);
        plannedKey.current = `${activeLane}|${mode}|${pool.pairId}|${pool.tier}|${activeAmt}|${slices.length}`;
      }
    }

    if (activeLane === "evm" && wallet.evm) {
      try {
        setStatus({ kind: "pending", msg: "Checking your balances…" });
        const check = await precheckEvmLiquidity({
          chain, eoa: wallet.evm, op: isAdd ? "add" : "remove", tier: pool.tier, pairId: pool.pairId, pool: pinned, lp, a: limA, b: limB, slices,
          symbolA: SYM_A, decimalsA: decA, symbolB: SYM_B, decimalsB: decB, lpDecimals: decLp,
        });
        if (!check.ok) { setStatus({ kind: "err", msg: check.reason }); return; }
      } catch (e: unknown) {
        // The estimate or a read failed before anything was sent.
        setStatus({ kind: "err", msg: toTxStatus(e, { action }).message });
        return;
      }
    }
    setStatus(null);

    // Setup transactions that already landed when a later step fails: the failure text must say so.
    let setupLanded = 0;
    const onSetupLanded = () => { setupLanded += 1; };
    // A remove of LP held in two accounts on the EVM lane is two sends: set when the first one landed.
    let sliceLanded = false;
    // Set when the first withdrawal is about to be sent (after any account setup landed): a still-confirming error before that is the setup, not step 1.
    let firstWithdrawSent = false;
    const onRemoveStage = (stage: DirectStage) => { if (stage === "sign") firstWithdrawSent = true; evmStage(stage); };
    flowApi.start();
    try {
      let tx: string;
      if (isAdd) {
        if (activeLane === "evm" && wallet.evm) {
          tx = await directAddLiquidity({ chain, eoa: wallet.evm, tier: pool.tier, pairId: pool.pairId, pool: pinned, lp, a: limA, b: limB, onStage: evmStage, onSetupLanded });
        } else if (activeLane === "solana" && wallet.solana) {
          tx = await solanaDeposit({ chain, userPubkey: wallet.solana, tier: pool.tier, pairId: pool.pairId, pool: pinned, lp, maxA: limA, maxB: limB, onSign: () => flowApi.step("confirm", "active"), onConfirming: (sig) => { flowApi.confirming(sig, explorerUrl(sig, chain), CONFIRMING_TEXT); refreshBalances(); } });
        } else return;
        {
          const added = addPreview!;
          const held = bal?.lp != null ? bal.lp + added.lp : null;
          const sharePct = held != null ? (Number(held) / (Number(lpS) + Number(added.lp))) * 100 : null;
          setDoneNote(`Added ${fmtSig(depositShown(added).a, decA, 6, "up")} ${SYM_A} + ${fmtSig(depositShown(added).b, decB, 6, "up")} ${SYM_B}.${sharePct != null ? ` You hold about ${sharePct < 0.01 ? "<0.01" : sharePct.toFixed(2)}% of this pool.` : ""}`);
        }
        setAddText(""); setMaxed(false);
      } else {
        if (activeLane === "evm" && wallet.evm) {
          tx = await directRemoveLiquidity({ chain, eoa: wallet.evm, tier: pool.tier, pairId: pool.pairId, pool: pinned, lp, a: limA, b: limB, slices, onStage: onRemoveStage, onSetupLanded, onSliceLanded: () => { sliceLanded = true; refreshBalances(); } });
        } else if (activeLane === "solana" && wallet.solana) {
          tx = await solanaWithdraw({ chain, userPubkey: wallet.solana, tier: pool.tier, pairId: pool.pairId, pool: pinned, lp, minA: limA, minB: limB, slices, onSign: () => flowApi.step("confirm", "active"), onConfirming: (sig) => { flowApi.confirming(sig, explorerUrl(sig, chain), CONFIRMING_TEXT); refreshBalances(); } });
        } else return;
        setDoneNote(`Received about ${fmtSig(removePreview!.outA, decA)} ${SYM_A} + ${fmtSig(removePreview!.outB, decB)} ${SYM_B}.`);
        setRemoveAmt("");
      }
      flowApi.succeed(tx, explorerUrl(tx, chain));
      // Read the balances now and again 4 s later, so they reflect the tx even if the first read landed before it settled.
      refreshBalances();
    } catch (e: unknown) {
      const t = toTxStatus(e, { setupLanded, action });
      if (t.confirming) {
        // Two withdrawals, the first one sent and not landed: the second was never sent, and the person is told. A setup transaction still confirming keeps the setup text.
        const step1Pending = !isAdd && activeLane === "evm" && !!slices && slices.length > 1 && firstWithdrawSent && !sliceLanded;
        flowApi.confirming(t.confirming.txHash, explorerUrl(t.confirming.txHash, chain), step1Pending ? STEP1_CONFIRMING_TEXT : t.message);
        refreshBalances(); // it may still land
        return;
      }
      if (sliceLanded) {
        flowApi.fail(`Step 1 of 2 went through. ${t.cancelled ? "Step 2 was cancelled in your wallet." : `Step 2 did not: ${t.message}`} The rest of your LP is still in your wallet. Remove again to finish.`);
        return;
      }
      flowApi.fail(flowFailText({ message: t.message, cancelled: t.cancelled, setupLanded }));
      // Setup that landed changed the facts (an account now exists): read the balances again.
      if (setupLanded > 0) refreshBalances();
    }
  }

  const switchMode = (m: Mode) => { if (sendingRef.current) return; setReviewing(false); setMode(m); flowApi.reset(); setPlanHint(""); setPlanPrompts(1); setStatus(null); setDoneNote(null); };

  // The balance line of a deposit side: what the wallet can put in (a failed read says so, never shows 0), and Max.
  const balanceRow = (side: "a" | "b", spend: bigint | null | undefined, sym: string, dec: number, withMax: boolean): ReactNode => {
    if (noWallet || bal === null) return null;
    if (spend == null) return <div className="balance-row"><span data-testid={`liq-balance-unreadable-${side}`}>{BALANCE_UNREADABLE_TEXT}</span></div>;
    const native = activeLane === "solana" && isNativeMint(side === "a" ? tierPool!.mintA : tierPool!.mintB);
    return (
      <div className="balance-row">
        <Tip text={native ? "Your SOL, minus what this deposit itself costs (account rent and fees)" : undefined} focusable>
          <span data-testid={`liq-balance-${side}`}>
            Balance {fmtShort(spend, dec)} {sym}
          </span>
        </Tip>
        {withMax && <button type="button" data-testid={`liq-max-${side}`} onClick={onMax} disabled={maxA == null || maxA <= 0n}>Max</button>}
      </div>
    );
  };

  return (
    <div className="swapcard card" data-testid="liquidity-panel">
      <div className="eyebrow" style={{ marginBottom: 14 }}>Liquidity · {pool.tier}</div>

      {/* With no wallet there is no account to show: the button below says Connect wallet. */}
      {!noWallet && <div className="liq-lane-bar" data-testid="liq-lane-indicator">
        <span style={{ fontFamily: "var(--font-mono)", fontSize: 13.5, letterSpacing: ".03em" }}>{laneLabel}</span>
      </div>}

      <div className="seg" style={{ width: "100%", marginBottom: 14 }}>
        {(["add", "remove"] as Mode[]).map((m) => (
          <button key={m} data-testid={`liq-tab-${m}`} aria-selected={mode === m} style={{ flex: 1, textTransform: "capitalize" }} onClick={() => switchMode(m)}>
            {m}
          </button>
        ))}
      </div>

      {mode === "add" && (
        <>
          <TokenRow label={`Deposit ${SYM_A}`} right={balanceRow("a", bal?.spendA, SYM_A, decA, true)} value={addAmt} onChange={onEditA} sym={SYM_A} icon={<TokenIcon symbol={SYM_A} />} testid="liq-add-input" dec={decA} usd={addPreview ? approxUsd(usdA(depositShown(addPreview).a)) : ""} usdTestid="liq-usd-a" />
          <TokenRow label={`Deposit ${SYM_B}`} right={balanceRow("b", bal?.spendB, SYM_B, decB, true)} value={addAmtB} onChange={onEditB} sym={SYM_B} icon={<TokenIcon symbol={SYM_B} />} testid="liq-add-input-b" dec={decB} usd={addPreview ? approxUsd(usdB(depositShown(addPreview).b)) : ""} usdTestid="liq-usd-b" />
          {noMax && !noWallet && (
            <div className="liq-hint" data-testid="liq-no-token" role="status">
              {missingSyms.length
                ? `You have no ${missingSyms.join(" or ")}.`
                : "Your balances are too small to deposit here."}{" "}
              {missingSyms.length > 0 && <Link href="/" data-testid="liq-get-token">Get {missingSyms.join(" or ")} with Swap</Link>}
            </div>
          )}
          {maxed && maxLimit && !noMax && (
            <div className="liq-hint" data-testid="liq-max-note">Limited by your {maxLimit === "A" ? SYM_A : SYM_B} balance (1% kept for price moves)</div>
          )}
          {price && (
            <div className="route" data-testid="liq-price">
              <div className="r">
                <span>Pool price</span>
                <b data-testid="liq-price-a">
                  {flipped
                    ? `1 ${SYM_B} = ${price.perB} ${SYM_A}`
                    : `1 ${SYM_A} = ${price.perA} ${SYM_B}`}
                  {(flipped ? priceB : priceA) != null && <span className="liq-usd" data-testid="liq-price-usd"> (≈ {fmtUsdPrice((flipped ? priceB : priceA) as number)})</span>}
                  <button type="button" className="liq-flip" data-testid="liq-price-flip" aria-label="Flip the price direction" onClick={() => setFlipped((f) => !f)}><SwapIcon size={14} /></button>
                </b>
              </div>
            </div>
          )}
          {addPreview && (
            <div className="route" data-testid="add-preview">
              <div className="r"><span>You deposit</span><b data-testid="paired-b">{fmtSig(depositShown(addPreview).a, decA, 6, "up")} {SYM_A} + {fmtSig(depositShown(addPreview).b, decB, 6, "up")} {SYM_B}</b></div>
              {usdBoth(depositShown(addPreview).a, depositShown(addPreview).b) != null && <div className="r"><span>Total</span><b data-testid="liq-total-usd">{approxUsd(usdBoth(depositShown(addPreview).a, depositShown(addPreview).b))}</b></div>}
              <div className="r"><span>New pool share</span><b data-testid="pool-share">{addPreview.sharePct > 0 && addPreview.sharePct < 0.0001 ? "<0.0001" : addPreview.sharePct.toFixed(4)}%</b></div>
              <div className="r"><span>LP minted</span><b data-testid="lp-minted">{fmtShort(addPreview.lpToMint, decLp, decLp)}</b></div>
            </div>
          )}
          {addPreview && (
            <div className="liq-hint" data-testid="liq-may-take">Max {fmtShort(addPreview.maxA, decA, 6, "up")} {SYM_A} + {fmtShort(addPreview.maxB, decB, 6, "up")} {SYM_B} (1% slippage)</div>
          )}
          {addPreview && shortSide && bal && (
            <div className="liq-hint" data-testid="liq-short-note">
              This deposit needs {fmtShort(shortSide === "A" ? addPreview.needA : addPreview.needB, shortSide === "A" ? decA : decB, 6, "up")} {shortSide === "A" ? SYM_A : SYM_B}
              ; you have {fmtShort(shortSide === "A" ? bal.spendA : bal.spendB, shortSide === "A" ? decA : decB)}.
            </div>
          )}
          {reviewing && open?.review && addPreview && (
            <div className="note trade-review" data-testid="liq-review" style={{ marginTop: 14 }}>
              {(() => {
                // The same review for every add to an unlisted or tagged pool, its creator's included.
                const rf = addReviewFacts({
                  symA: SYM_A, symB: SYM_B, mintA: open.pinned.mintA.toBase58(), mintB: open.pinned.mintB.toBase58(), perA: price ? String(price.perA) : null,
                  deposit: { a: fmtSig(depositShown(addPreview).a, decA, 6, "up"), b: fmtSig(depositShown(addPreview).b, decB, 6, "up") },
                  lp: fmtShort(addPreview.lpToMint, decLp, decLp), review: open.review,
                }) as { mints: { symbol: string; mint: string; short: string }[]; warning: string; price: string | null; deposit: string; lp: string };
                return <>
                  <div data-testid="liq-review-add">{rf.deposit}</div>
                  <div data-testid="liq-review-pool">Open pool · {pool.tier} · {open.pinned.swapState.toBase58().slice(0, 4)}…{open.pinned.swapState.toBase58().slice(-4)}</div>
                  {rf.price && <div data-testid="liq-review-price">{rf.price}</div>}
                  <div data-testid="liq-review-lp">{rf.lp}</div>
                  <div data-testid="liq-review-facts">{rf.warning}</div>
                  <div className="rv-mints" data-testid="liq-review-mints">
                    {rf.mints.map((m, i) => <MintCopy key={m.mint} symbol={m.symbol} mint={m.mint} short={m.short} testid={`liq-review-mint-${i === 0 ? "a" : "b"}`} />)}
                  </div>
                </>;
              })()}
              {(() => {
                const [showA, showB] = reviewTokenBlocks([open.review.tokenA, open.review.tokenB], open.review.unlisted);
                return <>
                  {open.review.tokenA && showA && <ReviewToken symbol={open.review.tokenA.symbol} mint={open.pinned.mintA.toBase58()} facts={open.review.tokenA} testid="review-token-a" />}
                  {open.review.tokenB && showB && <ReviewToken symbol={open.review.tokenB.symbol} mint={open.pinned.mintB.toBase58()} facts={open.review.tokenB} testid="review-token-b" />}
                </>;
              })()}
              <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
                <button className="btn ghost" data-testid="liq-review-cancel" onClick={() => setReviewing(false)}>Back</button>
                <button className="btn btn-swap-anyway" data-testid="liq-confirm" onClick={submit} disabled={busy}>Add anyway</button>
              </div>
            </div>
          )}
          {!(reviewing && open?.review && addPreview) && <button className="btn block" data-testid="add-liquidity-btn" style={{ marginTop: 14 }}
            onClick={noWallet ? onConnect : open?.review && addPreview && !openLoading ? () => setReviewing(true) : submit}
            disabled={!noWallet && (openLoading || !addPreview || busy || shortSide !== null)}>
            {!noWallet && openLoading ? (open?.error ? "Pool not read" : "Reading pool…") : addButtonLabel({ noWallet, busy, shortSide, symA: SYM_A, symB: SYM_B, typedNonZero: hasNonZeroDigit(addText), hasDeposit: addPreview !== null, poolPriced })}
          </button>}
        </>
      )}

      {mode === "remove" && (
        <>
          {position && (
            <div className="route liq-position" data-testid="liq-position">
              <div className="r"><span>Your position</span><b data-testid="liq-position-amounts">{fmtSig(position.outA, decA)} {SYM_A} + {fmtSig(position.outB, decB)} {SYM_B}{usdBoth(position.outA, position.outB) != null ? ` (${approxUsd(usdBoth(position.outA, position.outB))})` : ""}</b></div>
              <div className="r"><span>Pool share</span><b data-testid="liq-position-share">{positionShare < 0.01 ? "<0.01" : positionShare.toFixed(2)}%</b></div>
            </div>
          )}
          <div className="rowhead"><span className="side">LP to remove</span><span className="bal" data-testid="lp-balance">{bal === null ? "Balance —" : lpUnreadable ? "balance could not be read" : `Balance ${fmtShort(userLp, decLp)} LP`}</span></div>
          <TokenRow dec={decLp} testid="liq-remove-input" value={removeAmt} onChange={(v) => { setRemoveAmt(v); clearStatus(); }} sym="LP" icon={<PairIcon a={{ symbol: SYM_A }} b={{ symbol: SYM_B }} size={24} />} />
          <div className="chips">
            {[25, 50, 75, 100].map((pct) => (
              <button key={pct} className="chip" data-testid={`chip-${pct}`} disabled={lpUnreadable || bal === null || noLp} onClick={() => { clearStatus(); setRemoveAmt(fmtPlain((userLp * BigInt(pct)) / 100n, decLp)); }}>{pct}%</button>
            ))}
          </div>
          {noLp && !noWallet && (
            <div className="liq-hint" data-testid="liq-no-lp" role="status">
              You have no liquidity in this pool.{" "}
              <button type="button" className="liq-link" data-testid="liq-no-lp-add" onClick={() => switchMode("add")}>Add liquidity</button>
            </div>
          )}
          {removePreview && (
            <div className="route">
              <div className="r"><span>Receive {SYM_A}</span><b>{fmtShort(removePreview.outA, decA, decA)} {SYM_A}{usdA(removePreview.outA) != null && <span className="liq-usd" data-testid="liq-receive-usd-a"> ({approxUsd(usdA(removePreview.outA))})</span>}</b></div>
              <div className="r"><span>Receive {SYM_B}</span><b>{fmtShort(removePreview.outB, decB, decB)} {SYM_B}{usdB(removePreview.outB) != null && <span className="liq-usd" data-testid="liq-receive-usd-b"> ({approxUsd(usdB(removePreview.outB))})</span>}</b></div>
              <div className="r"><span>Min received</span><b data-testid="liq-receive-min">{fmtShort(removePreview.minA, decA, 6)} {SYM_A} + {fmtShort(removePreview.minB, decB, 6)} {SYM_B}</b></div>
            </div>
          )}
          {dustSide && !lpShort && <div className="liq-hint" data-testid="liq-dust" role="status">{dustText(dustSide)}</div>}
          <button className="btn block" data-testid="remove-liquidity-btn" style={{ marginTop: 14 }} onClick={noWallet ? onConnect : submit} disabled={!noWallet && (openLoading || !removePreview || busy || lpShort || dustSide !== null)}>
            {!noWallet && openLoading ? (open?.error ? "Pool not read" : "Reading pool…") : removeButtonLabel({ noWallet, busy, lpShort, typedNonZero: hasNonZeroDigit(removeAmt), hasWithdrawal: removePreview !== null, poolPriced, dust: dustSide !== null })}
          </button>
        </>
      )}

      {status && (
        <div className={`note ${status.kind}`} data-testid="liq-status" role={status.kind === "err" ? "alert" : "status"}>{status.msg}</div>
      )}

      <FlowStrip flow={flowApi.flow} testid="liqflow" copy={flowCopy} containerTestId="liq-flow" />
      {flowApi.flow.phase === "success" && (
        <div className="liq-hint" data-testid="liq-view-positions"><Link href="/positions">View in Positions</Link></div>
      )}
    </div>
  );
}

function TokenRow({ label, right, value, onChange, sym, icon, testid, dec, usd, usdTestid }: { label?: string; right?: ReactNode; value: string; onChange: (v: string) => void; sym: string; icon: ReactNode; testid?: string; dec: number; usd?: string; usdTestid?: string }) {
  return (
    <div className="tokenrow">
      {(label || right) && <div className="lbl"><span>{label}</span>{right}</div>}
      <div className="mid">
        <input className="amt" data-testid={testid} inputMode="decimal" placeholder="0.0" value={value} onChange={(e) => onChange(cleanAmountInput(value, e.target.value, dec))} />
        <span className="tselect">{icon}{sym}</span>
      </div>
      {usd ? <div className="usd-line" data-testid={usdTestid}>{usd}</div> : null}
    </div>
  );
}
