"use client";

// A concentrated pool anyone created, as a row of the Pools table: listed (a main row) or unlisted (Show all). Its tags are the simple open pools' (Open pool, Unlisted with the listing
// reason, Unverified, Look-alike, Created by you, partial TVL). Its page is the range screen with THAT pool selected (/clmm?pool=...), and Trade opens the existing inline trade on
// it (TradeMyPool, concentrated); an unlisted pool or one with a tagged token goes through the "Swap anyway" review. Provide and Withdraw are on its page and never asked to review.
import { Fragment, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import TradeMyPool from "@/components/TradeMyPool";
import { PairIcon } from "@/components/TokenIcon";
import { PoolTags, CreatedTag } from "@/components/PoolTags";
import { Tip } from "@/components/Tooltip";
import { useFeature } from "@/components/Features";
import { fmtUsd } from "@/lib/format";
import { tvlFigure } from "@/lib/tvlFigure.mjs";
import { pairLabel } from "@/lib/pairName.mjs";
import { listingProgress } from "@/lib/listingProgress.mjs";
import { clmmHref, clmmMyPoolOf, clmmReview, clmmWhy } from "@/lib/openClmm.mjs";
import type { OpenClmmRow } from "@/lib/useOpenClmm";
import type { MyPool } from "@/lib/myPools";
import type { OpenReview } from "@/components/TradeMyPool";

const NOT_TRACKED = "Not tracked yet for concentrated pools";

interface Entry { tvl: number | null; partial?: boolean; unpriced?: string | null; reason?: string | null }

/** The row (and the trade row under it). `unlisted`: a Show all row (the Unlisted tag, no total). `mine`: the connected wallet created it. */
export default function OpenClmmTableRow({ row, entry, unlisted, mine }: { row: OpenClmmRow; entry: Entry; unlisted: boolean; mine: boolean }) {
  const router = useRouter();
  const clmmOn = useFeature("clmm");
  const swapOn = useFeature("swap");
  const [trading, setTrading] = useState(false);
  const href = clmmHref(row);
  const why = clmmWhy(row);
  const pool = useMemo(() => clmmMyPoolOf(row) as MyPool, [row.pool, row.program, row.mintA, row.mintB, row.vaultA, row.vaultB, row.bps, row.tier, row.symbolA, row.symbolB, row.decimalsA, row.decimalsB]); // eslint-disable-line react-hooks/exhaustive-deps
  const review = clmmReview(row) as OpenReview | undefined;
  const f = tvlFigure(entry.tvl == null ? null : { usd: entry.tvl, partial: entry.partial ?? false, unpriced: entry.unpriced ?? null }, fmtUsd) as { text: string; partial: boolean; note: string | null };
  const name = pairLabel(row.symbolA, row.symbolB);
  const go = (e: React.MouseEvent) => {
    if (!clmmOn || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (e.target as HTMLElement).closest("a,button")) return;
    router.push(href);
  };
  const tvl = entry.tvl == null || !f.partial ? <>{f.text}</> : <span>{f.text}<span className="tvl-note" data-testid="tvl-partial">{f.note}</span></span>;
  return (
    <Fragment>
      <tr className={clmmOn ? "clickable" : undefined} data-testid={unlisted ? "unlisted-row" : "pool-row"} data-open="yes" data-clmm-open="yes" onClick={go}>
        <td>
          <div className="pair">
            <PairIcon a={{ symbol: row.symbolA, mint: row.mintA }} b={{ symbol: row.symbolB, mint: row.mintB }} />
            <div className="pair-text">
              {clmmOn ? <Link href={href} className="pair-link"><b>{name}</b></Link> : <b>{name}</b>}
              <div className="open-marks">
                <span className="badge open" data-testid="open-pool-marker">Open pool</span>
                {unlisted && <Tip text={listingProgress(row) ?? entry.reason ?? undefined} align="start"><span className="badge open" data-testid="unlisted-badge" tabIndex={0}>Unlisted</span></Tip>}
                {mine && <CreatedTag />}
                <PoolTags a={row.tokenA} b={row.tokenB} testid="row-tag" />
              </div>
              <div className="pool-meta show-sm">{row.tier} · concentrated</div>
            </div>
          </div>
        </td>
        <td className="hide-sm"><span className="badge tier">{row.tier} · concentrated</span></td>
        <td className="r-right num" data-testid={unlisted ? "unlisted-row-tvl" : "clmm-row-tvl"}>{entry.tvl == null ? "—" : tvl}</td>
        <td className="r-right num hide-sm"><Tip text={NOT_TRACKED} align="end"><span>—</span></Tip></td>
        <td className="r-right num hide-sm"><Tip text={NOT_TRACKED} align="end"><span>—</span></Tip></td>
        <td className="r-right hide-sm" />
        <td className="r-right"><div className="row-acts">
          {why && <Tip text={why} align="end"><span className="row-no-trade" data-testid="clmm-open-no-trade" tabIndex={0}>Not supported</span></Tip>}
          {!why && swapOn && <>
            <button className="btn row-btn hide-sm" data-testid="clmm-open-trade" aria-pressed={trading} onClick={() => setTrading((v) => !v)}>{trading ? "Close" : "Trade"}</button>
          </>}
          {!why && clmmOn && <Link href={href} className="btn ghost row-btn" data-testid="clmm-open-manage">Provide</Link>}
        </div></td>
      </tr>
      {swapOn && !why && trading && (
        <tr className="hide-sm" data-testid="clmm-open-trade-row"><td colSpan={7} style={{ background: "var(--panel-2)" }}><TradeMyPool entry={pool} review={review} /></td></tr>
      )}
    </Fragment>
  );
}
