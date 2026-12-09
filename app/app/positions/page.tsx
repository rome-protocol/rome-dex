"use client";

import { shortAddr } from "@/lib/mode";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { PublicKey } from "@solana/web3.js";
import { useWallet } from "@/components/WalletContext";
import { useOraclePriceMap } from "@/components/UsdValue";
import PriceNotice from "@/components/PriceNotice";
import { Tip } from "@/components/Tooltip";
import { useActiveChain } from "@/lib/chains/store";
import { usePools, tvlInfo, type PoolRow } from "@/lib/usePools";
import { useAnalytics, type PoolIndex } from "@/lib/useAnalytics";
import { evmPdaFor, poolForTier } from "@/lib/walletActions";
import { readLpHolding } from "@/lib/lpHoldingRead";
import { fmtPct, fmtShare } from "@/lib/format";
import { fmtUsd } from "@/lib/usd.mjs";
import { figStyle } from "@/lib/format";
import { fmtShort, fmtSig } from "@/lib/amounts.mjs";
import { withdrawalFor } from "@/lib/liqCheck.mjs";
import { useOpenPositions } from "@/lib/useOpenPositions";
import { positionFigures, positionsNote } from "@/lib/openPositions.mjs";
import { poolHref } from "@/lib/openPoolsTable.mjs";
import { PairIcon } from "@/components/TokenIcon";
import { pairLabel } from "@/lib/pairName.mjs";
import OpenOrders from "@/components/OpenOrders";
import ClmmPositions from "@/components/ClmmPositions";
import { useFeature } from "@/components/Features";
import { ArrowRight } from "@/components/Icons";

interface Position {
  pool: PoolRow;
  lp: bigint;
  sharePct: number;
  valueUsd: number | null;
  partial: boolean; // one token has no oracle price: the value counts the priced side only
  unpriced: string | null; // that token
  outA: bigint;
  outB: bigint;
  aprPct: number | null;
  laneLabel: string;
  /** A pool anyone created: its numbers are the live read, and the card says Remove. */
  open?: boolean;
}

export default function PositionsScreen() {
  const liquidityOn = useFeature("liquidity");
  const farmOn = useFeature("farm");
  const clmmOn = useFeature("clmm");
  const openOn = useFeature("open-pools");
  const wallet = useWallet();
  const ready = wallet.ready; // until the remembered wallet is restored, "no wallet" is not yet a fact
  const { chain } = useActiveChain();
  const ordersOn = useFeature("orders") && (!chain || !!chain.orders); // a chain known to have no orders entry has none
  const { pools } = usePools();
  const prices = useOraclePriceMap();
  const { byPoolId } = useAnalytics();
  const [lpByPoolId, setLpByPoolId] = useState<Record<number, bigint>>({});
  const [loaded, setLoaded] = useState(false);
  const [readFailed, setReadFailed] = useState(false);

  const lane = wallet.evm ? "evm" : wallet.solana ? "solana" : "none";
  const account = wallet.evm ?? wallet.solana;
  const laneLabel = account ? shortAddr(account) : "No wallet";

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!pools || !chain) return;
      let owner: PublicKey | null = null;
      if (lane === "evm" && wallet.evm) owner = evmPdaFor(wallet.evm, chain.romeEvmProgramId);
      else if (lane === "solana" && wallet.solana) { try { owner = new PublicKey(wallet.solana); } catch { owner = null; } }

      const out: Record<number, bigint> = {};
      let failed = false;
      if (owner) {
        await Promise.all(pools.map(async (p) => {
          // The one balance rule: the LP ATA + the pool's creation account the wallet owns (the same figure the Remove panel withdraws from).
          const holding = await readLpHolding(chain.solanaRpc, owner!, poolForTier(chain, p.tier, p.pairId)).catch(() => null);
          if (holding === null) failed = true; else out[p.poolId] = holding.total;
        }));
      }
      if (!cancelled) { setLpByPoolId(out); setReadFailed(failed); setLoaded(true); }
    })();
    return () => { cancelled = true; };
  }, [pools, chain, lane, wallet.evm, wallet.solana]);

  // The wallet's LP in pools anyone created (behind the open-pools switch): its token accounts are read once and matched to open pools by LP mint (lib/useOpenPositions.ts).
  const openOwner = useMemo(() => {
    if (!chain) return null;
    try {
      if (lane === "evm" && wallet.evm) return evmPdaFor(wallet.evm, chain.romeEvmProgramId).toBase58();
      if (lane === "solana" && wallet.solana) return new PublicKey(wallet.solana).toBase58();
    } catch { /* not an address */ }
    return null;
  }, [chain, lane, wallet.evm, wallet.solana]);
  const openPos = useOpenPositions(openOwner, openOn && liquidityOn);
  const openPositions: Position[] = useMemo(() => openPos.positions.map(({ row, lp, reserves }) => {
    const live = { ...row, reserveA: reserves.rA.toString(), reserveB: reserves.rB.toString(), lpSupply: reserves.lpS.toString() };
    const f = positionFigures(lp, reserves) as { sharePct: number; outA: bigint; outB: bigint };
    const tvl = tvlInfo(live, prices);
    return { pool: live, lp, sharePct: f.sharePct, valueUsd: tvl == null ? null : tvl.usd * (f.sharePct / 100), partial: tvl?.partial ?? false, unpriced: tvl?.unpriced ?? null, outA: f.outA, outB: f.outB, aprPct: null, laneLabel, open: true };
  }), [openPos.positions, prices, laneLabel]);

  const configuredPositions: Position[] = useMemo(() => {
    if (!pools) return [];
    return pools
      .map((pool) => {
        const lp = lpByPoolId[pool.poolId] ?? 0n;
        if (lp <= 0n) return null;
        const lpS = BigInt(pool.lpSupply);
        const share = lpS > 0n ? Number(lp) / Number(lpS) : 0; // 0..1
        const sharePct = share * 100;
        const tvl = tvlInfo(pool, prices);
        const valueUsd = tvl == null ? null : tvl.usd * share;
        const a: PoolIndex | undefined = byPoolId[pool.poolId];
        // What the LP holds in tokens right now (the same arithmetic as the Remove tab).
        const w = withdrawalFor(lp, { rA: BigInt(pool.reserveA), rB: BigInt(pool.reserveB), lpS });
        return { pool, lp, sharePct, valueUsd, partial: tvl?.partial ?? false, unpriced: tvl?.unpriced ?? null, outA: w?.outA ?? 0n, outB: w?.outB ?? 0n, aprPct: a?.aprPct ?? null, laneLabel };
      })
      .filter((x): x is Position => x !== null);
  }, [pools, lpByPoolId, prices, byPoolId, laneLabel]);
  const positions: Position[] = useMemo(() => [...configuredPositions, ...openPositions], [configuredPositions, openPositions]);

  // The concentrated positions report their own dollar value (null while a price is missing) and how many there are.
  const [clmmUsd, setClmmUsd] = useState<number | null>(0);
  const [clmmCount, setClmmCount] = useState(0);
  const totalValue = positions.reduce((s, p) => s + (p.valueUsd ?? 0), 0) + (clmmUsd ?? 0);
  const unpriced = positions.some((x) => x.valueUsd == null) || clmmUsd == null;
  const count = positions.length + clmmCount;
  const noWallet = ready && lane === "none"; // no wallet: nothing is known about positions, so no zeros either
  const openOnScreen = openOn && liquidityOn;
  const settled = ready && loaded && !noWallet && (!openOnScreen || openPos.loaded); // before that the figures are not known yet, not zero

  const totalText = !settled || unpriced ? "—" : fmtUsd(totalValue);
  const totalPartial = settled && !unpriced && positions.some((x) => x.partial);
  const countText = settled ? String(count) : "—";

  return (
    <div className="wrap page">
      <div className="sc-head">
        <div>
          <h2>Your positions</h2>
        </div>
      </div>

      <PriceNotice />
      <div className="stats" style={{ gridTemplateColumns: "repeat(2,1fr)" }}>
        <div className="stat card">
          <div className="k">Value</div>
          <div className="vrow">
            <div className="v" data-testid="positions-total" style={figStyle(totalText)}>{totalText}</div>
            {totalPartial && <span className="tvl-partial-chip" data-testid="positions-total-partial">partial</span>}
          </div>
        </div>
        <div className="stat card">
          <div className="k">Positions</div>
          <Tip text={settled ? `${positions.length} simple · ${clmmCount} concentrated` : null} align="start" block cue focusable><div className="v" data-testid="positions-count" style={figStyle(countText)}>{countText}</div></Tip>
        </div>
      </div>

      {positions.length > 0 && (
        <div className="card" style={{ color: "var(--muted)", fontSize: 13.5, padding: "10px 14px" }}>
          Fees compound into the pool: <b style={{ color: "var(--text)" }}>claim = withdraw</b>.{" "}
          {farmOn && <Link href="/farms" style={{ color: "var(--bridge)" }}>Stake LP to earn RDX<ArrowRight size={13} className="lnk-arrow" /></Link>}
        </div>
      )}

      {positions.map((pos) => (
        <PositionCard key={pos.open ? `o${pos.pool.swapState}` : pos.pool.poolId} pos={pos} manage={liquidityOn} />
      ))}

      {settled && (readFailed || openPos.failed || openPos.truncated) && (
        <div className="note err" data-testid="positions-read-failed">
          {positionsNote({ failed: readFailed || openPos.failed, truncated: openPos.truncated })}
        </div>
      )}

      {settled && !readFailed && !openPos.failed && positions.length === 0 && (
        <div className="card" style={{ color: "var(--muted)" }}>
          No LP positions for this wallet.{" "}
          {liquidityOn && <Link href="/pools" style={{ color: "var(--bridge)" }}>Choose a pool<ArrowRight size={13} className="lnk-arrow" /></Link>}
          {liquidityOn && farmOn && " · "}
          {farmOn && <Link href="/farms" style={{ color: "var(--bridge)" }}>Stake LP to earn RDX<ArrowRight size={13} className="lnk-arrow" /></Link>}
        </div>
      )}
      {noWallet
        ? <div className="card" style={{ color: "var(--muted)" }}>Connect a wallet to see your positions.</div>
        : !settled && <div className="card" style={{ color: "var(--muted)" }}>Reading your positions…</div>}

      {clmmOn && <ClmmPositions onValue={setClmmUsd} onCount={setClmmCount} />}

      {ordersOn && <OpenOrders />}
    </div>
  );
}

function PositionCard({ pos, manage }: { pos: Position; manage: boolean }) {
  const { pool } = pos;
  return (
    <div className="poscard card">
      <div>
        <div className="pair">
          <PairIcon a={{ symbol: pool.symbolA }} b={{ symbol: pool.symbolB }} />
          <div>
            <b>{pairLabel(pool.symbolA, pool.symbolB)}</b>
            <div style={{ fontSize: 13.5, color: "var(--faint)", marginTop: 2 }}>{pool.tier}{pos.aprPct != null ? ` · APR ${fmtPct(pos.aprPct)}` : ""}{pos.open && <> · <span data-testid="pos-open-marker">Open pool</span></>}</div>
          </div>
        </div>
      </div>
      <div>
        <div className="k">Value</div>
        <div className="v">{pos.valueUsd == null ? "—" : fmtUsd(pos.valueUsd)}{pos.partial && <span className="tvl-note" data-testid="pos-partial">{pos.unpriced ? `partial · ${pos.unpriced} unpriced` : "partial"}</span>}</div>
        <div className="pos-holds" data-testid="pos-holds">≈ {fmtSig(pos.outA, pool.decimalsA)} {pool.symbolA} + {fmtSig(pos.outB, pool.decimalsB)} {pool.symbolB}</div>
      </div>
      <div><div className="k">Pool share</div><div className="v">{fmtShare(pos.sharePct)}</div></div>
      <div>
        <div className="k">LP tokens</div>
        <div className="v" data-testid="pos-lp">{fmtShort(pos.lp, 6)}</div>
      </div>
      {manage && <div style={{ display: "flex", gap: 8 }}>
        <Link className="btn ghost" data-testid="pos-manage" href={poolHref(pool)}>Manage</Link>
        {pos.open
          ? <Link className="btn" data-testid="pos-remove" href={`${poolHref(pool)}?tab=remove`}>Remove</Link>
          : <Link className="btn" data-testid="pos-withdraw" href={`${poolHref(pool)}?tab=remove`}>Withdraw</Link>}
      </div>}
    </div>
  );
}
