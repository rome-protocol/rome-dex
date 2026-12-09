"use client";

// MyPoolsSection — "Pools you created" on /pools. Created pools aren't in the
// static list and can't be RPC-scanned (getProgramAccounts throttled), so we list
// them from the local registry (lib/myPools.ts) and read each one's live reserves
// client-side to confirm it's real + funded. Renders nothing if you've created none. With open pools on, a pool the indexer already holds (`indexed`: the
// addresses of the rows the page has) is shown by its row in the table, so it is dropped from here: this list is the bridge for pools not indexed yet.

import "@/app/pools/pools.css";
import { useEffect, useState } from "react";
import Link from "next/link";
import { explorerUrl } from "@/lib/explorer";
import { rawToNum } from "@/lib/format";
import { PairIcon } from "@/components/TokenIcon";
import { listMyPools, readMyPoolState, removeMyPool, MY_POOLS_CHANGED, type MyPool } from "@/lib/myPools";
import { useActiveChain } from "@/lib/chains/store";
import TradeMyPool from "@/components/TradeMyPool";
import { PoolTags } from "@/components/PoolTags";
import { useEntryReview, useClmmEntryReview } from "@/lib/useUnlistedPools";
import type { PoolRow } from "@/lib/usePools";
import { OpenLiquidityForEntry } from "@/components/OpenLiquidity";
import { useFeature } from "@/components/Features";
import { OutIcon } from "@/components/Icons";
import { dropIndexed } from "@/lib/creatorMatch.mjs";
import { Tip } from "@/components/Tooltip";

const fmtReserve = (raw: bigint, decimals: number) => rawToNum(raw.toString(), decimals).toLocaleString(undefined, { maximumFractionDigits: 4 });
// The day the pool was made, e.g. "Nov 3" (the year too when it is not this year).
function createdText(at: number) {
  if (!at) return "—";
  const d = new Date(at);
  return d.toLocaleDateString("en-US", d.getFullYear() === new Date().getFullYear() ? { month: "short", day: "numeric" } : { year: "numeric", month: "short", day: "numeric" });
}

interface Row { p: MyPool; reserveA: bigint; reserveB: bigint; loading: boolean; }

export default function MyPoolsSection({ indexed, book }: { indexed?: ReadonlySet<string>; /** The pool list the page holds (open pools included): it tells a pool added here that the book has, and how to review a trade on it. */ book?: PoolRow[] | null }) {
  const { chain } = useActiveChain();
  const solanaRpc = chain?.solanaRpc;
  const [rows, setRows] = useState<Row[]>([]);
  const [tradingPool, setTradingPool] = useState<string | null>(null);
  // Add / Remove liquidity on a pool you created (a simple pool, behind the open-pools switch): one panel at a time, opened on the tab the button names.
  const [liqPool, setLiqPool] = useState<{ pool: string; mode: "add" | "remove" } | null>(null);
  const swapOn = useFeature("swap");
  const liquidityOn = useFeature("liquidity");
  const openOn = useFeature("open-pools");
  const liqToggle = (pool: string, mode: "add" | "remove") => setLiqPool((cur) => (cur && cur.pool === pool && cur.mode === mode ? null : { pool, mode }));
  const clmmOn = useFeature("clmm");

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      const mine = listMyPools();
      setRows(mine.map((p) => ({ p, reserveA: 0n, reserveB: 0n, loading: true })));
      if (!solanaRpc) return;
      (async () => {
        for (const p of mine) {
          const s = await readMyPoolState(p, solanaRpc).catch(() => ({ reserveA: 0n, reserveB: 0n }));
          if (cancelled) return;
          setRows((prev) => prev.map((r) => (r.p.pool === p.pool ? { ...r, ...s, loading: false } : r)));
        }
      })();
    };
    load();
    // Re-read when a pool is created / found / forgotten anywhere in the app.
    window.addEventListener(MY_POOLS_CHANGED, load);
    return () => { cancelled = true; window.removeEventListener(MY_POOLS_CHANGED, load); };
  }, [solanaRpc]);

  const shown = indexed ? (dropIndexed(rows.map((r) => r.p), indexed) as MyPool[]).map((p) => rows.find((r) => r.p.pool === p.pool)!) : rows;
  if (shown.length === 0) return null;

  const forget = (pool: string) => setRows(() => removeMyPool(pool).map((p) => ({ p, reserveA: 0n, reserveB: 0n, loading: true })));

  return (
    <div style={{ marginBottom: 22 }} data-testid="my-pools">
      <div className="rowhead" style={{ marginBottom: 10 }}>
        <span className="eyebrow">Pools you created</span>
        <span className="side mono" style={{ color: "var(--faint)" }}>on this device</span>
      </div>
      <div className="card my-pools-card" style={{ padding: "6px 4px", overflowX: "auto" }}>
        <table className="tbl">
          <thead>
            <tr>
              <th>Pool</th><th className="hide-sm">Type</th><th className="hide-sm">Fee</th>
              <th className="th-right hide-sm">Reserves</th><th className="th-right hide-sm">Created</th><th></th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <MyPoolRows key={r.p.pool} r={r} book={book ?? null} openOn={openOn} swapOn={swapOn} liquidityOn={liquidityOn} clmmOn={clmmOn} chain={chain}
                trading={tradingPool === r.p.pool} onTrade={() => setTradingPool((cur) => (cur === r.p.pool ? null : r.p.pool))}
                liq={liqPool?.pool === r.p.pool ? liqPool.mode : null} liqToggle={liqToggle} forget={forget} />
            ))}
          </tbody>
        </table>
      </div>
      <div className="sub" style={{ marginTop: 8 }}>
        Saved on this device only.
      </div>
    </div>
  );
}

interface RowsProps {
  r: Row; book: PoolRow[] | null; openOn: boolean; swapOn: boolean; liquidityOn: boolean; clmmOn: boolean; chain: ReturnType<typeof useActiveChain>["chain"];
  trading: boolean; onTrade: () => void; liq: "add" | "remove" | null; liqToggle: (pool: string, mode: "add" | "remove") => void; forget: (pool: string) => void;
}

// One pool of the device list: its row and the panel under it. A pool that is not listed, or has a tagged token, is traded through the review ("Swap anyway") like every open
// pool (lib/openPoolPage.mjs entryReview); its token tags show on the row. A concentrated pool the chain does not configure is reviewed the same way (clmmEntryReview): anyone can
// create one. A configured pool, or the switch off, keeps the plain path.
function MyPoolRows({ r: { p, reserveA, reserveB, loading }, book, openOn, swapOn, liquidityOn, clmmOn, chain, trading, onTrade, liq, liqToggle, forget }: RowsProps) {
  const simple = useEntryReview(p.pool, book, openOn && p.kind === "simple");
  const clmm = useClmmEntryReview(p, openOn);
  const review = p.kind === "clmm" ? clmm : simple;
  return (
              <>
              <tr data-testid="my-pool-row">
                <td>
                  <div className="pair">
                    <PairIcon a={{ symbol: p.symbolA, mint: p.mintA }} b={{ symbol: p.symbolB, mint: p.mintB }} />
                    <div className="pair-text">
                      <b>{p.symbolA} / {p.symbolB}</b>
                      {review.row && <div className="open-marks"><PoolTags a={review.row.tokenA} b={review.row.tokenB} testid="row-tag" /></div>}
                      <div className="pool-meta show-sm">{p.kind === "clmm" ? "Concentrated" : "Simple"} · {p.tier}</div>
                    </div>
                  </div>
                </td>
                <td className="hide-sm"><span className="badge">{p.kind === "clmm" ? "Concentrated" : "Simple"}</span></td>
                <td className="hide-sm"><span className="badge tier">{p.tier}</span></td>
                <td className="r-right num hide-sm" data-testid="my-pool-reserves">
                  {loading ? "…" : <>
                    <div>{fmtReserve(reserveA, p.decimalsA)} {p.symbolA}</div>
                    <div>{fmtReserve(reserveB, p.decimalsB)} {p.symbolB}</div>
                  </>}
                </td>
                <td className="r-right hide-sm">
                  {p.createdSig
                    ? <Link href={chain ? explorerUrl(p.createdSig, chain) : "#"} target="_blank" rel="noopener noreferrer" style={{ color: "var(--bridge)" }} aria-label="Open the transaction that created this pool" data-testid="my-pool-created">{createdText(p.createdAt)}<OutIcon size={12} className="lnk-ico" /></Link>
                    : <span style={{ color: "var(--muted)" }}>{createdText(p.createdAt)}</span>}
                </td>
                <td className="r-right">
                  <div className="row-acts" style={{ flexWrap: "wrap" }}>
                    {p.kind === "clmm" && clmmOn && (
                      <Link className="btn row-btn" data-testid="my-pool-provide"
                        href={`/clmm?pool=${p.pool}`} aria-label="Provide: open the range screen with this pool selected">
                        Provide
                      </Link>
                    )}
                    {swapOn && <button className="btn row-btn" data-testid="my-pool-trade"
                      aria-pressed={trading}
                      onClick={onTrade}>
                      {trading ? "Close" : "Trade"}
                    </button>}
                    {openOn && liquidityOn && p.kind === "simple" && <>
                      <button className="btn row-btn" data-testid="my-pool-add" aria-pressed={liq === "add"} onClick={() => liqToggle(p.pool, "add")}>{liq === "add" ? "Close" : "Add"}</button>
                      <button className="btn ghost row-btn" data-testid="my-pool-remove" aria-pressed={liq === "remove"} onClick={() => liqToggle(p.pool, "remove")}>{liq === "remove" ? "Close" : "Remove"}</button>
                    </>}
                    <Tip text="Remove from this list (doesn't touch the pool)" align="end"><button className="btn ghost row-btn" data-testid="my-pool-forget" onClick={() => forget(p.pool)}>Forget</button></Tip>
                  </div>
                </td>
              </tr>
              {swapOn && trading && (
                <tr data-testid="my-pool-trade-row">
                  <td colSpan={6} style={{ background: "var(--panel-2)" }}>
                    {review.state === "loading"
                      ? <div className="sub" data-testid="my-pool-trade-loading">Reading the pool…</div>
                      : <TradeMyPool entry={p} review={review.review} />}
                  </td>
                </tr>
              )}
              {openOn && liquidityOn && p.kind === "simple" && liq !== null && (
                <tr data-testid="my-pool-liq-row">
                  <td colSpan={6} style={{ background: "var(--panel-2)" }}>
                    <OpenLiquidityForEntry key={liq} entry={p} mode={liq} />
                  </td>
                </tr>
              )}
              </>

  );
}
