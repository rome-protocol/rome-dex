"use client";

import { use, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePools, usePoolTvlInfo, type PoolRow, type TvlInfo } from "@/lib/usePools";
import { useOraclePriceMap } from "@/components/UsdValue";
import MarketGap from "@/components/MarketGap";
import { sidePrice } from "@/lib/priceByMint.mjs";
import { tvlFigure, tvlQuantities, listingTvlInfo } from "@/lib/tvlFigure.mjs";
import { listingProgress } from "@/lib/listingProgress.mjs";
import { isCreatedBy } from "@/lib/creatorMatch.mjs";
import { useCreatorIds } from "@/lib/useCreatorIds";
import { useOnChainPool } from "@/lib/useOnChainPool";
import { Tip } from "@/components/Tooltip";
import { pairLabel } from "@/lib/pairName.mjs";
import { poolsErrorText } from "@/lib/poolsAnswer.mjs";
import { useAnalytics } from "@/lib/useAnalytics";
import { dayLabel } from "@/lib/analyticsView.mjs";
import { fmtUsd, fmtPct, fmtAmount, rawToNum, figStyle } from "@/lib/format";
import { PairIcon } from "@/components/TokenIcon";
import { AreaChartData } from "@/components/Charts";
import LiquidityPanel from "@/components/LiquidityPanel";
import { useFeature, useFeatureStatus } from "@/components/Features";
import OpenPoolTrade, { useOpenPoolEntry } from "@/components/OpenPoolTrade";
import { PoolTags, CreatedTag } from "@/components/PoolTags";
import OpenLiquidity from "@/components/OpenLiquidity";
import { useUnlistedPool } from "@/lib/useUnlistedPools";
import { useActiveChain } from "@/lib/chains/store";
import { readMyPoolState } from "@/lib/myPools";
import { findOpenRow, lookupState, openPoolView, shownOpenRow, wantsLiveRead } from "@/lib/openPoolPage.mjs";
import { isOpenRow, poolHref } from "@/lib/openPoolsTable.mjs";
import { addressUrl } from "@/lib/explorerLinks.mjs";
import { ArrowLeft } from "@/components/Icons";

export default function PoolDetailScreen({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { pools, error } = usePools({ open: true });
  // A configured pool is /pools/<its number>; a pool anyone created is /pools/<its address> (its number is a stand-in).
  const byAddress = !/^\d+$/.test(id);
  const openStatus = useFeatureStatus("open-pools");
  const pool = byAddress ? undefined : pools?.find((p) => !isOpenRow(p) && String(p.poolId) === id);
  const listedOpen = byAddress ? (findOpenRow(pools, id) as PoolRow | undefined) : undefined;
  // Not among the listed pools: it may be one that is not listed, which only the paged unlisted list holds.
  // Asked again every 15 s while the pool is not in the book yet, so a pool shown from the chain turns into its indexed row by itself.
  const [chainFound, setChainFound] = useState(false);
  const search = useUnlistedPool(id, byAddress && openStatus === "on" && !!pools && !listedOpen, chainFound);
  // A listed pool that drops to unlisted while its page is open starts a new search: the last row found stays on screen (and the trade on it, with a send in
  // flight) until the search finds the pool or ends without it.
  const { chainId } = useActiveChain();
  const held = useRef<{ chainId: string | null; row: PoolRow } | undefined>(undefined);
  const found = listedOpen ?? search.row;
  if (found) held.current = { chainId, row: found };
  const openRow = shownOpenRow({ found, held: held.current && held.current.chainId === chainId ? held.current.row : undefined, key: id, done: search.done }) as PoolRow | undefined;
  // The book does not hold it: a pool just created is not indexed for up to a minute, so the page reads it on chain. Only a successful empty read says it does not exist.
  const chainRead = useOnChainPool(id, byAddress && openStatus === "on" && !!pools && !openRow && search.done);
  // The lookup is asked again (every 15 s) only while the chain read has found the pool: a page for a pool that does not exist stops asking.
  useEffect(() => { setChainFound(chainRead.state === "found"); }, [chainRead.state]);

  // One failed poll must not unmount the detail (a send may be in progress):
  // the error screen shows only when there is no pool list to show at all.
  if (error && !pools) return <Msg text={poolsErrorText(false, error)} err />;
  if (!pools || (byAddress && openStatus === "pending")) return <Msg text="Loading pool…" />;
  if (openRow) return <OpenDetail row={openRow} readError={error} />;
  if (byAddress && openStatus === "on") {
    // A failed read is not a missing pool: it says it could not read and offers to try again; "does not exist" only follows a successful empty answer AND a successful empty read on chain.
    const ls = lookupState({ shown: openRow, done: search.done, error: search.error, onChain: chainRead.state });
    if (ls === "failed") return <Msg text="Couldn't read this pool." err retry={search.error ? search.retry : chainRead.retry} />;
    if (ls === "loading") return <Msg text="Loading pool…" />;
    if (ls === "chain" && chainRead.row) return <OpenDetail row={chainRead.row} readError={error} />;
  }
  if (!pool) return <Msg text="This pool does not exist." err />;

  return <Detail pool={pool} readError={error} tiers={pools.filter((p) => !isOpenRow(p) && p.pairId === pool.pairId)} />;
}

// The page of a pool anyone created: header with its labels and its creator, the reserves, TVL (a dash when no side can be priced) and fee tier, and the inline
// trade (an unlisted pool asks for "Swap anyway"). The indexer has no history for these pools yet, so there are no charts: one line says so.
function OpenDetail({ row, readError }: { row: PoolRow; readError: string | null }) {
  const { chain } = useActiveChain();
  const entry = useOpenPoolEntry(row);
  const [live, setLive] = useState<{ reserveA: bigint; reserveB: bigint } | null>(null);
  const needsLive = row.reserveA == null || row.reserveB == null;
  const rpc = chain?.solanaRpc;
  const readLive = wantsLiveRead(row, chain?.dex.dexProgram);
  // An unlisted pool has no reserves in the list: they are read from the chain (through the app's own /rpc), as the trade panel does. Only a pool that can be traded
  // (classic SPL) is read, and a read that fails shows a dash, never 0.
  useEffect(() => {
    if (!readLive || !entry || !rpc) { setLive(null); return; }
    let on = true;
    const read = () => readMyPoolState(entry, rpc, { strict: true }).then((s) => { if (on) setLive({ reserveA: s.reserveA, reserveB: s.reserveB }); }).catch(() => { if (on) setLive(null); });
    read();
    const t = setInterval(read, 15_000);
    return () => { on = false; clearInterval(t); };
  }, [readLive, entry, rpc]);
  const v = openPoolView(row, live);
  // TVL is the PRICED value. A pool with a figure from the listing (unlisted rows) shows that figure, the one the listing progress is told in; a listed pool, or one read on
  // chain with no figure yet, is valued from its reserves at the oracle prices.
  const oracle = useOraclePriceMap();
  const withReserves: PoolRow | null = !needsLive ? row : live ? { ...row, reserveA: live.reserveA.toString(), reserveB: live.reserveB.toString() } : null;
  const fromReserves = usePoolTvlInfo(typeof row.listing?.tvlUsd === "number" && !v.listed ? null : withReserves);
  const tvlI = fromReserves ?? (v.listed ? null : listingTvlInfo(row, (r: PoolRow, side: "A" | "B") => sidePrice(r, side, oracle)));
  const progress = listingProgress(row);
  const ids = useCreatorIds();
  const mine = isCreatedBy(row, ids);
  const creatorLink = row.creator && chain ? addressUrl(row.creator, "solana", chain) : null;

  return (
    <div className="wrap page" data-testid="open-pool-page">
      {readError && (
        <div className="note err" data-testid="pool-read-err" style={{ marginBottom: 12 }}>
          {poolsErrorText(true, readError)}
        </div>
      )}
      <div className="sc-head">
        <div>
          <div className="eyebrow"><Link href="/pools" className="back-link"><ArrowLeft size={13} />Pools</Link></div>
          <h2 style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <PairIcon a={{ symbol: row.symbolA, mint: row.mintA }} b={{ symbol: row.symbolB, mint: row.mintB }} />
            <span data-testid="open-pool-title">{pairLabel(row.symbolA, row.symbolB)}</span>
            <span className="badge tier" data-testid="open-pool-fee">{v.fee}</span>
            {v.listed && <Link href={`/?pair=${encodeURIComponent(row.pairId)}`} className="btn ghost" data-testid="pool-swap" style={{ marginLeft: "auto", fontSize: 14, padding: "8px 16px" }}>Swap</Link>}
          </h2>
          <div className="open-marks" data-testid="open-pool-marks">
            <span className="badge open" data-testid="open-pool-marker">Open pool</span>
            {row.indexing
              ? <span className="badge open" data-testid="indexing-badge">Indexing…</span>
              : !v.listed && <Tip text={progress ?? v.reason} align="start"><span className="badge open" data-testid="unlisted-badge" tabIndex={0}>Unlisted</span></Tip>}
            {mine && <CreatedTag testid="open-pool-mine" />}
            <PoolTags a={row.tokenA} b={row.tokenB} testid="open-tag" />
          </div>
          {progress && !row.indexing && <div className="listing-progress" data-testid="listing-progress">{progress}</div>}
          {v.creatorShort && (
            <div className="sub" style={{ marginTop: 8 }} data-testid="open-pool-creator">
              Created by {creatorLink
                ? <a className="mono" href={creatorLink} target="_blank" rel="noopener noreferrer" title={v.creator ?? undefined}>{v.creatorShort}</a>
                : <span className="mono" title={v.creator ?? undefined}>{v.creatorShort}</span>}
            </div>
          )}
        </div>
      </div>

      <div className="detail-grid">
        <div>
          <div className="chartcard card" data-testid="pool-chart">
            <div className="eyebrow">Vol · 30d</div>
            <div className="sub" data-testid="pool-no-history" style={{ marginTop: 10 }}>{v.history}</div>
          </div>

          <div className="kv" style={{ marginTop: 16 }}>
            <TvlCell info={tvlI} quantities={tvlQuantities(row)} />
            <Cell k="Fee" v={v.fee} />
            <Cell k={`Reserve ${row.symbolA}`} v={v.reserves ? fmtAmount(rawToNum(v.reserves.a, row.decimalsA)) : "—"} />
            <Cell k={`Reserve ${row.symbolB}`} v={v.reserves ? fmtAmount(rawToNum(v.reserves.b, row.decimalsB)) : "—"} />
          </div>
        </div>

        <div style={{ display: "grid", gap: 16, alignSelf: "start", minWidth: 0 }}>
          <div className="card" data-testid="open-pool-trade" style={{ padding: 16 }}>
            <OpenPoolTrade row={row} />
          </div>
          <OpenLiquidity row={row} />
        </div>
      </div>
    </div>
  );
}

function Detail({ pool, readError, tiers }: { pool: PoolRow; readError: string | null; tiers: PoolRow[] }) {
  const tvlI = usePoolTvlInfo(pool);
  const liquidityOn = useFeature("liquidity");
  const { data, byPoolId } = useAnalytics();
  const a = byPoolId[pool.poolId];
  const daily = a?.dailyVolumeUsd ?? [];

  return (
    <div className="wrap page">
      {readError && (
        <div className="note err" data-testid="pool-read-err" style={{ marginBottom: 12 }}>
          {poolsErrorText(true, readError)}
        </div>
      )}
      <div className="sc-head">
        <div>
          <div className="eyebrow"><Link href="/pools" className="back-link"><ArrowLeft size={13} />Pools</Link></div>
          <h2 style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <PairIcon a={{ symbol: pool.symbolA }} b={{ symbol: pool.symbolB }} />
            {pairLabel(pool.symbolA, pool.symbolB)}
            <span className="badge tier">{pool.tier}</span>
            <Link href={`/?pair=${encodeURIComponent(pool.pairId)}`} className="btn ghost" data-testid="pool-swap" style={{ marginLeft: "auto", fontSize: 14, padding: "8px 16px" }}>Swap</Link>
          </h2>
          <MarketGap symbolA={pool.symbolA} symbolB={pool.symbolB} mintA={pool.mintA} mintB={pool.mintB} bPerA={rawToNum(pool.reserveA, pool.decimalsA) > 0 ? rawToNum(pool.reserveB, pool.decimalsB) / rawToNum(pool.reserveA, pool.decimalsA) : null} />
          {tiers.length > 1 && (
            <div className="liq-tiers" data-testid="pool-tiers">
              {tiers.map((p) => <TierChip key={p.poolId} p={p} current={p.poolId === pool.poolId} />)}
            </div>
          )}
        </div>
      </div>

      <div className="detail-grid">
        <div>
          <div className="chartcard card" data-testid="pool-chart">
            <div className="ch-head">
              <div>
                <div className="eyebrow">Vol · 30d</div>
                <div className="big" style={figStyle(a ? fmtUsd(a.volumeUsd30d) : "—")}>{a ? fmtUsd(a.volumeUsd30d) : "—"}</div>
              </div>
            </div>
            <AreaChartData data={daily} color="var(--chart-a)" emptyLabel="No trades yet" labels={data ? daily.map((_, i) => dayLabel(data.generatedAt, i + 30 - daily.length)) : undefined} format={fmtUsd} />
          </div>

          <div className="kv" style={{ marginTop: 16 }}>
            <TvlCell info={tvlI} quantities={tvlQuantities(pool)} />
            <Cell fig k="24h Vol" v={a ? fmtUsd(a.volumeUsd24h) : "—"} />
            <Cell fig k="24h Fees" v={a ? fmtUsd(a.feesUsd24h) : "—"} />
            <Cell fig apr k="APR" v={a?.aprPct == null ? "—" : fmtPct(a.aprPct)} />
            <Cell k={`Reserve ${pool.symbolA}`} v={fmtAmount(rawToNum(pool.reserveA, pool.decimalsA))} />
            <Cell k={`Reserve ${pool.symbolB}`} v={fmtAmount(rawToNum(pool.reserveB, pool.decimalsB))} />
          </div>
        </div>

        {liquidityOn && <LiquidityPanel pool={pool} />}
      </div>
    </div>
  );
}

// The other fee tiers of this pair, each with its TVL and APR: switching is a client-side link, not a page reload.
function TierChip({ p, current }: { p: PoolRow; current: boolean }) {
  const tvl = usePoolTvlInfo(p);
  const { byPoolId } = useAnalytics();
  const apr = byPoolId[p.poolId]?.aprPct ?? null;
  return (
    <Link href={poolHref(p)} className="liq-tier" data-testid="pool-tier-chip" aria-current={current ? "page" : undefined}>
      <b>{p.tier}</b>
      <span>{`TVL ${tvlFigure(tvl, fmtUsd).label}`} · {apr == null ? "APR —" : `APR ${fmtPct(apr)}`}</span>
    </Link>
  );
}

// The TVL cell of a pool's page: the PRICED value; with an unpriced token it says "partial" and names it, and the tooltip gives the token quantities.
function TvlCell({ info, quantities }: { info: TvlInfo | null; quantities: string | null }) {
  const f = tvlFigure(info, fmtUsd) as { text: string; partial: boolean; note: string | null };
  return <Cell fig k="TVL" v={f.text} note={f.note ?? undefined} tip={f.partial ? quantities ?? undefined : undefined} />;
}

// `fig`: a headline figure (big sans numerals under the theme); a reserve is an amount and stays mono. `apr`: the APR figure's own colour.
function Cell({ k, v, up, tip, fig, apr, note }: { k: string; v: string; up?: boolean; tip?: string; fig?: boolean; apr?: boolean; note?: string }) {
  return (
    <div className={["c", fig ? "fig" : "", apr ? "apr" : ""].filter(Boolean).join(" ")}>
      <div className="k">{k}</div>
      <div className={`v ${up ? "up" : ""}`} style={fig ? figStyle(v) : undefined}><Tip text={tip} align="start" cue><span>{v}</span></Tip>{note && <span className="tvl-note" data-testid="tvl-partial">{note}</span>}</div>
    </div>
  );
}

function Msg({ text, err, retry }: { text: string; err?: boolean; retry?: () => void }) {
  return (
    <div className="wrap page">
      <div style={{ color: err ? "var(--down)" : "var(--muted)" }} data-testid={retry ? "pool-read-failed" : undefined}>{text}</div>
      {retry && <div style={{ marginTop: 12 }}><button className="btn ghost pools-retry" data-testid="pool-read-retry" onClick={retry}>Try again</button></div>}
      <div style={{ marginTop: 12 }}><Link href="/pools" className="badge tier back-link"><ArrowLeft size={13} />Back to pools</Link></div>
    </div>
  );
}
