"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import CreatePoolPanel from "@/components/CreatePoolPanel";
import CreateClmmPoolPanel from "@/components/CreateClmmPoolPanel";
import MyPoolsSection from "@/components/MyPoolsSection";
import FindPoolPanel from "@/components/FindPoolPanel";
import { useOraclePriceMap } from "@/components/UsdValue";
import PriceNotice from "@/components/PriceNotice";
import { Tip } from "@/components/Tooltip";
import { usePools, type PoolRow } from "@/lib/usePools";
import { useUnlistedPools, useCreatorPools } from "@/lib/useUnlistedPools";
import { useCreatorIds } from "@/lib/useCreatorIds";
import { isCreatedBy, readMine, writeMine, browserStore } from "@/lib/creatorMatch.mjs";
import { tvlFigure, tvlQuantities } from "@/lib/tvlFigure.mjs";
import { listingProgress } from "@/lib/listingProgress.mjs";
import { sidePrice } from "@/lib/priceByMint.mjs";
import OpenPoolTrade from "@/components/OpenPoolTrade";
import { PoolTags, CreatedTag } from "@/components/PoolTags";
import OpenLiquidity from "@/components/OpenLiquidity";
import { canCreate } from "@/lib/createTypes.mjs";
import { buildEntries, useClmmRows, type Entry } from "@/lib/usePoolsSummary";
import { useAnalytics, type PoolIndex } from "@/lib/useAnalytics";
import type { ClmmConfigFlat } from "@/lib/clmm";
import { fmtUsd, fmtPct, figStyle } from "@/lib/format";
import { aprFill } from "@/lib/aprBar.mjs";
import { useTheme } from "@/components/Theme";
import { pairLabel } from "@/lib/pairName.mjs";
import { PairIcon } from "@/components/TokenIcon";
import { SparklineData } from "@/components/Charts";
import { useFeature } from "@/components/Features";
import { poolsErrorText } from "@/lib/poolsAnswer.mjs";
import { nextSort, poolTotals, unpricedNote, searchForTable, tableFromSearch, DEFAULT_SORT } from "@/lib/poolsTable.mjs";
import { tradeWhy } from "@/lib/openPoolPage.mjs";
import { useActiveChain } from "@/lib/chains/store";
import { isOpenRow, poolHref, searchWithShowAll, showAllFromSearch, tableSections, mySections } from "@/lib/openPoolsTable.mjs";
import OpenClmmTableRow from "@/components/OpenClmmRows";
import { useOpenClmmListed, useUnlistedClmm, useCreatorClmm, type OpenClmmRow } from "@/lib/useOpenClmm";
import { isClmmRow, openClmmEntry, clmmMineSections, mergeUnlistedEntries } from "@/lib/openClmm.mjs";
import { sortEntries, filterEntries } from "@/lib/poolsTable.mjs";
import "./pools.css";
import { ArrowRight, ChevronDown } from "@/components/Icons";

// The note on a 24 h figure: it is read from the simple pools only. A tooltip, not a line under the figure.
const SIMPLE_ONLY = "Simple pools only";

type UnlistedEntry = Entry & { reason: string | null };
type SortKey = "name" | "bps" | "tvl" | "vol" | "apr";
type Sort = { key: SortKey; dir: "asc" | "desc" };

export default function PoolsScreen() {
  const { pools, error, retry } = usePools({ open: true });
  const openOn = useFeature("open-pools");
  const prices = useOraclePriceMap();
  const { data: analytics, byPoolId } = useAnalytics();
  const { cfgs: clmmCfgs, tvls: clmmTvls, settled: clmmSettled } = useClmmRows(prices);

  // The concentrated pools anyone created (open-pools on): the listed ones are rows of the table, counted like the listed simple ones; Show all adds the unlisted ones.
  const clmmOpen = useOpenClmmListed(openOn);
  const priceOfRow = (row: { mintA?: string; mintB?: string; symbolA: string; symbolB: string }, side: "A" | "B") => sidePrice(row, side, prices);
  // One list for simple and concentrated rows: the header totals count exactly the rows the table shows, and a sort orders them together.
  const entries = [...buildEntries(pools, prices, byPoolId, clmmCfgs, clmmTvls), ...clmmOpen.rows.map((r) => openClmmEntry(r, priceOfRow) as Entry)];
  // Sort and search live in the address, so Back from another page brings them back. Read once after mount.
  const [sort, setSort] = useState<Sort>(DEFAULT_SORT as Sort);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [urlRead, setUrlRead] = useState(false);
  useEffect(() => {
    const t = tableFromSearch(window.location.search);
    setSort(t.sort as Sort); setQuery(t.q);
    setShowAll(showAllFromSearch(window.location.search));
    setUrlRead(true);
  }, []);
  // Show all (the unlisted open pools) is a choice of the person's, and only with the open-pools switch on; it lives in the address too.
  const showAllOn = openOn && showAll;
  useEffect(() => {
    if (!urlRead) return;
    const search = searchWithShowAll(searchForTable(window.location.search, { sort, q: query }), showAllOn);
    const next = `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`;
    if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) window.history.replaceState(window.history.state, "", next);
  }, [sort, query, urlRead, showAllOn]);
  const unlistedSimple = useUnlistedPools(showAllOn);
  const unlistedClmm = useUnlistedClmm(showAllOn);
  // My pools: only the pools the connected wallet created (listed and unlisted together), remembered per browser. The creator on every row is the one the server served.
  const creatorIds = useCreatorIds();
  const [mine, setMine] = useState(false);
  useEffect(() => { setMine(readMine(browserStore())); }, []);
  const toggleMine = () => setMine((v) => { writeMine(browserStore(), !v); return !v; });
  const mineOn = openOn && mine && creatorIds.length > 0;
  const made = useCreatorPools(creatorIds[0] ?? null, openOn && creatorIds.length > 0);
  const madeClmm = useCreatorClmm(creatorIds[0] ?? null, openOn && creatorIds.length > 0);
  const priceOf = (row: PoolRow, side: "A" | "B") => sidePrice(row, side, prices);
  // The unlisted pools come after the main rows and are in no total below: poolTotals is over `entries`, which never holds them. Simple and concentrated unlisted pools are one list.
  const unlisted = combineUnlisted(unlistedSimple, unlistedClmm);
  const simpleSections = (mineOn
    ? mySections(entries, made.rows, creatorIds, { query, sort, sidePrice: priceOf })
    : tableSections(entries, unlistedSimple.rows, { query, sort, showAll: showAllOn, sidePrice: priceOf })) as { main: Entry[]; unlisted: UnlistedEntry[] };
  const sections = (() => {
    if (mineOn) {
      const c = clmmMineSections(entries, madeClmm.rows, creatorIds, { query, sort, sidePrice: priceOfRow }) as { main: Entry[]; unlisted: UnlistedEntry[] };
      return { main: sortEntries([...simpleSections.main, ...c.main], sort) as Entry[], unlisted: mergeUnlistedEntries(simpleSections.unlisted, c.unlisted, "") as UnlistedEntry[] };
    }
    if (!showAllOn) return simpleSections;
    const c = unlistedClmm.rows.filter((r) => r.listed === false).map((r) => openClmmEntry(r, priceOfRow) as UnlistedEntry);
    return { main: simpleSections.main, unlisted: mergeUnlistedEntries(simpleSections.unlisted, filterEntries(c, query), "") as UnlistedEntry[] };
  })();
  // My pools: the unlisted section is there only when the wallet has unlisted pools (or they are still being read); a wallet with no pool at all gets one line instead.
  const madeLoaded = made.loaded && (madeClmm.loaded || madeClmm.error);
  const madeError = made.error;
  const mineEmpty = mineOn && !!pools && madeLoaded && sections.main.length === 0 && sections.unlisted.length === 0 && !query.trim();
  const unlistedShown = mineOn ? sections.unlisted.length > 0 || (!madeLoaded && !madeError) || madeError : showAllOn;
  // The device's "Pools you created" that the book holds already are shown by their rows, not twice.
  const indexed = new Set<string>([...(pools ?? []).filter(isOpenRow).map((r) => r.swapState), ...made.rows.map((r) => r.swapState), ...unlistedSimple.rows.map((r) => r.swapState), ...clmmOpen.rows.map((r) => r.pool), ...madeClmm.rows.map((r) => r.pool), ...unlistedClmm.rows.map((r) => r.pool)]);
  const shown = sections.main;
  const { tvl: totalTvl, anyTvl, unknown: unpriced, count: poolCount, pairs: pairCount, partial: totalPartial } = poolTotals(entries) as { tvl: number; anyTvl: boolean; unknown: number; count: number; pairs: number; partial: boolean };
  const totalVol = analytics?.totals.volumeUsd24h ?? 0;
  const totalFees = analytics?.totals.feesUsd24h ?? 0;
  const tvlText = pools && anyTvl ? fmtUsd(totalTvl) : "—";
  // Pools with no price are left out of the total; the tile says how many (once the concentrated pools have been read).
  const tvlNote = pools && anyTvl && clmmSettled ? unpricedNote(unpriced) : null;
  const volText = analytics ? fmtUsd(totalVol) : "—";
  const feesText = analytics ? fmtUsd(totalFees) : "—";
  const countText = pools ? String(poolCount) : "—";
  const { on: themed } = useTheme();
  const simpleOnly = clmmCfgs.length > 0;
  const createOn = useFeature("create-pool");
  const clmmOn = useFeature("clmm");
  // Concentrated creation has its own switch (default off): with it off the chooser is gone (only a simple pool can be made) and no concentrated create path shows.
  const createClmmOn = useFeature("create-clmm");
  const clmmCreate = canCreate("concentrated", { createPool: createOn, createClmm: createClmmOn }) as boolean;
  const [creating, setCreating] = useState(false);
  const [poolType, setPoolType] = useState<"simple" | "concentrated" | null>(null);
  const [finding, setFinding] = useState(false);
  const closeCreate = () => { setCreating(false); setPoolType(null); };
  // With only simple creation there is nothing to choose: Create pool opens the simple form.
  const shownType = poolType === "concentrated" && !clmmCreate ? null : poolType ?? (creating && createOn && !clmmCreate ? "simple" : null);

  return (
    <div className="wrap page">
      <div className="sc-head">
        <div>
          <h2>Pools</h2>
        </div>
        <div className="pools-actions" style={{ display: "flex", gap: 8 }}>
          <button className={createOn ? "btn ghost" : "btn"} data-testid="find-pool-toggle" aria-pressed={finding} onClick={() => { setFinding((v) => !v); closeCreate(); }}>
            {finding ? "Close" : "Find a pool"}
          </button>
          {createOn && <button className="btn" data-testid="create-pool-toggle" aria-pressed={creating} onClick={() => { creating ? closeCreate() : setCreating(true); setFinding(false); }}>
            {creating ? "Close" : "+ Create pool"}
          </button>}
        </div>
      </div>

      {finding && (
        <div style={{ marginBottom: 22, display: "flex", justifyContent: "center" }}>
          {/* The panel stays open after a find, so its message ("Found. Added to your pools below.") is read. */}
          <FindPoolPanel createOn={createOn} createClmmOn={clmmCreate} onCreate={(type) => { setFinding(false); setCreating(true); setPoolType(type); }} />
        </div>
      )}

      {createOn && creating && !shownType && (
        <div className="stage" style={{ marginBottom: 22 }} data-testid="create-pool-chooser">
          <div className="eyebrow" style={{ marginBottom: 12 }}>Create pool</div>
          <button className="card" data-testid="choose-simple" onClick={() => setPoolType("simple")}
            style={{ width: "100%", textAlign: "left", cursor: "pointer", marginBottom: 14, border: "1px solid var(--line)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <b style={{ fontSize: 18, color: "var(--ink)" }}>Simple pool</b><ArrowRight size={16} className="card-arrow" />
            </div>
            <div className="sub" style={{ marginTop: 6 }}>One even price across the whole range.</div>
          </button>
          {clmmCreate && <button className="card" data-testid="choose-concentrated" onClick={() => setPoolType("concentrated")}
              style={{ width: "100%", textAlign: "left", cursor: "pointer", border: "1px solid var(--line)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <b style={{ fontSize: 18, color: "var(--ink)" }}>Concentrated pool</b><ArrowRight size={16} className="card-arrow" />
              </div>
              <div className="sub" style={{ marginTop: 6 }}>Liquidity in a price band you set.</div>
            </button>}
        </div>
      )}

      {createOn && creating && shownType === "simple" && (
        <div style={{ marginBottom: 22, display: "flex", justifyContent: "center" }}>
          <CreatePoolPanel onBack={() => (clmmCreate ? setPoolType(null) : closeCreate())} />
        </div>
      )}
      {createOn && clmmCreate && creating && shownType === "concentrated" && (
        <div style={{ marginBottom: 22, display: "flex", justifyContent: "center" }}>
          <CreateClmmPoolPanel onBack={() => setPoolType(null)} />
        </div>
      )}

      <MyPoolsSection indexed={openOn ? indexed : undefined} book={pools} />

      <PriceNotice />
      <div className="stats pools-stats">
        <div className="stat card">
          <div className="k">TVL</div>
          <div className="vrow">
            <Tip text={tvlNote} align="start" block cue focusable><div className="v" data-testid="pools-tvl" style={figStyle(tvlText)}>{tvlText}</div></Tip>
            {pools && anyTvl && totalPartial && <Tip text="Sum of priced values; a pool with an unpriced token counts its priced side only" align="start"><span className="tvl-partial-chip" data-testid="pools-tvl-partial" tabIndex={0}>partial</span></Tip>}
          </div>
        </div>
        <div className="stat card">
          <div className="k">24h Vol</div>
          <Tip text={simpleOnly ? SIMPLE_ONLY : null} align="start" block cue focusable><div className="v" style={figStyle(volText)}>{volText}</div></Tip>
        </div>
        <div className="stat card">
          <div className="k">24h Fees</div>
          <Tip text={simpleOnly ? SIMPLE_ONLY : null} align="start" block cue focusable><div className="v" style={figStyle(feesText)}>{feesText}</div></Tip>
        </div>
        <div className="stat card">
          <div className="k">Pools</div>
          <div className="vrow">
            <div className="v" data-testid="pool-count" style={figStyle(countText)}>{countText}</div>
            {pools && <span className="unit">{pairCount} {pairCount === 1 ? "pair" : "pairs"}</span>}
          </div>
        </div>
      </div>

      <div className="pools-search">
        <input type="search" data-testid="pools-search" aria-label="Search pools" placeholder="Search pools" autoComplete="off" spellCheck={false}
          value={query} onChange={(e) => setQuery(e.target.value)} />
        {openOn && creatorIds.length > 0 && <button type="button" className="chip" data-testid="pools-mine" aria-pressed={mineOn} onClick={toggleMine}>My pools</button>}
        {openOn && !mineOn && <button type="button" className="chip" data-testid="pools-show-all" aria-pressed={showAllOn} onClick={() => setShowAll((v) => !v)}>Show all</button>}
      </div>

      <ScrollCard top={
        <>
          {!pools && !error && <div className="pools-state" data-testid="pools-loading">Loading pools…</div>}
          {error && (
            <div className="pools-state err" data-testid="pools-error">
              <span>{poolsErrorText(!!pools, error)}</span>
              <button className="btn ghost pools-retry" data-testid="pools-retry" onClick={retry}>Try again</button>
            </div>
          )}
        </>
      }>
        <table className="tbl">
          <thead>
            <tr>
              <SortTh k="name" sort={sort} onSort={setSort}>Pool</SortTh>
              <SortTh k="bps" sort={sort} onSort={setSort} hide>Fee</SortTh>
              <SortTh k="tvl" sort={sort} onSort={setSort} right>TVL</SortTh>
              <SortTh k="vol" sort={sort} onSort={setSort} right hide>24h Vol</SortTh>
              <SortTh k="apr" sort={sort} onSort={setSort} right hide tip="24h fees at a yearly rate. Moves a lot on small pools.">APR</SortTh>
              <th className="th-right hide-sm">7d</th>
              <th className="th-right" aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {shown.map((e) => e.kind === "simple"
              ? <PoolRowView key={e.key} themed={themed} p={e.ref as PoolRow} tvl={e.tvl} partial={e.partial ?? false} unpriced={e.unpriced ?? null} mine={isCreatedBy(e.ref, creatorIds)} a={isOpenRow(e.ref) ? undefined : byPoolId[(e.ref as PoolRow).poolId]} />
              : isClmmRow(e.ref)
                ? <OpenClmmTableRow key={e.key} row={e.ref as unknown as OpenClmmRow} entry={e} unlisted={false} mine={isCreatedBy(e.ref, creatorIds)} />
                : <ClmmRowView key={e.key} c={e.ref as ClmmConfigFlat} tvl={e.tvl} link={clmmOn} noPrice={[(e.ref as ClmmConfigFlat).symbol0, (e.ref as ClmmConfigFlat).symbol1].find((x) => prices[x] == null) ?? null} />)}
            {mineEmpty && <tr><td colSpan={7} style={{ color: "var(--muted)" }} data-testid="my-pools-empty">No pools created by this wallet.</td></tr>}
            {unlistedShown && <UnlistedRows entries={sections.unlisted} ids={creatorIds} title={mineOn ? "Your unlisted pools" : undefined}
              state={mineOn ? { rows: [...made.rows.filter((r) => r.listed === false), ...madeClmm.rows.filter((r) => r.listed === false)], total: null, more: false, loading: !madeLoaded && !madeError, error: madeError, loadMore: () => {}, retry: made.retry } : unlisted} />}
            {pools && shown.length === 0 && sections.unlisted.length === 0 && query.trim() && (
              <tr><td colSpan={7} style={{ color: "var(--muted)" }} data-testid="pools-no-match">No pool matches "{query.trim()}".</td></tr>
            )}
          </tbody>
        </table>
      </ScrollCard>
    </div>
  );
}

// The table card. When the table is wider than the screen (a phone), a fade on the right edge and a line under the table say there is more to the right; both go once the last column is in view.
function ScrollCard({ children, top }: { children: React.ReactNode; top?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const check = () => setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
    check();
    el.addEventListener("scroll", check, { passive: true });
    window.addEventListener("resize", check);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(check) : null;
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => { el.removeEventListener("scroll", check); window.removeEventListener("resize", check); ro?.disconnect(); };
  }, []);
  return (
    <div className="card pools-card" style={{ padding: "8px 4px" }}>
      {top}
      <div className="pools-scroll" ref={ref} data-testid="pools-scroll">{children}</div>
      {more && <div className="pools-fade" aria-hidden />}
      {more && <div className="pools-cue" data-testid="pools-scroll-cue">Swipe for more<ArrowRight size={13} className="lnk-arrow" /></div>}
    </div>
  );
}

// A column heading that sorts the table; a second click reverses the order. `tip` explains a figure (APR) on hover and focus.
// `hide`: a secondary column, left out on a phone (its figures move under the pool name).
function SortTh({ k, sort, onSort, right, hide, tip, children }: { k: SortKey; sort: Sort; onSort: (s: Sort) => void; right?: boolean; hide?: boolean; tip?: string; children: React.ReactNode }) {
  const on = sort?.key === k ? sort.dir : null;
  return (
    <th className={[right ? "th-right" : "", hide ? "hide-sm" : ""].filter(Boolean).join(" ") || undefined} aria-sort={on === "asc" ? "ascending" : on === "desc" ? "descending" : "none"}>
      <Tip text={tip} align={right ? "end" : "start"}>
        <button className="sort-btn" data-testid={`sort-${k}`} onClick={() => onSort(nextSort(sort, k) as Sort)}>
          {children}<span aria-hidden className="sort-mark">{on ? <ChevronDown size={13} className={on === "asc" ? "up" : ""} /> : null}</span>
        </button>
      </Tip>
    </th>
  );
}

// A row is a link as well as a click target: Tab reaches the pair name, and open in a new tab and copy link work. A click on the
// link itself (or with a modifier key) is left to the link.
function rowClick(router: ReturnType<typeof useRouter>, href: string) {
  return (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || (e.target as HTMLElement).closest("a,button")) return;
    router.push(href);
  };
}

// A concentrated pool row: liquidity lives in price bands on /clmm, so the row
// links there with the pool preselected. TVL is a vault read; volume/APR
// aren't tracked for concentrated pools yet, so a dash with the reason on hover.
function ClmmRowView({ c, tvl, link, noPrice }: { c: ClmmConfigFlat; tvl: number | null; link: boolean; noPrice: string | null }) {
  const router = useRouter();
  const href = `/clmm?pool=${c.pool}`;
  const name = pairLabel(c.symbol0, c.symbol1);
  return (
    <tr className={link ? "clickable" : undefined} data-testid="clmm-pool-row" onClick={link ? rowClick(router, href) : undefined}>
      <td>
        <div className="pair">
          <PairIcon a={{ symbol: c.symbol0, mint: c.mint0 }} b={{ symbol: c.symbol1, mint: c.mint1 }} />
          <div className="pair-text">
            {link ? <Link href={href} className="pair-link"><b>{name}</b></Link> : <b>{name}</b>}
            <div className="pool-meta show-sm">{(c.feePips / 10_000).toFixed(2)}% · concentrated</div>
          </div>
        </div>
      </td>
      <td className="hide-sm"><span className="badge tier">{(c.feePips / 10_000).toFixed(2)}% · concentrated</span></td>
      <td className="r-right num" data-testid="clmm-row-tvl">{tvl == null ? <Tip text={noPrice ? `No USD price for ${noPrice}` : undefined} align="end"><span>—</span></Tip> : fmtUsd(tvl)}</td>
      <td className="r-right num hide-sm"><Tip text="Not tracked yet for concentrated pools" align="end"><span>—</span></Tip></td>
      <td className="r-right num hide-sm"><Tip text="Not tracked yet for concentrated pools" align="end"><span>—</span></Tip></td>
      <td className="r-right hide-sm" />
      <td className="r-right">{link && <div className="row-acts"><Link href={href} className="btn row-btn" data-testid="clmm-row-add">Add</Link></div>}</td>
    </tr>
  );
}

// A TVL cell: the PRICED value; a pool with an unpriced token says "partial" and names it, with the token quantities on hover.
function TvlCell({ tvl, partial, unpriced, quantities }: { tvl: number | null; partial: boolean; unpriced: string | null; quantities: string | null }) {
  const f = tvlFigure(tvl == null ? null : { usd: tvl, partial, unpriced }, fmtUsd) as { text: string; partial: boolean; note: string | null };
  if (tvl == null || !f.partial) return <>{f.text}</>;
  return <Tip text={quantities ?? undefined} align="end" cue><span>{f.text}<span className="tvl-note" data-testid="tvl-partial">{f.note}</span></span></Tip>;
}

function PoolRowView({ p, tvl, partial, unpriced, mine, a, themed }: { themed: boolean; p: PoolRow; tvl: number | null; partial: boolean; unpriced: string | null; mine: boolean; a: PoolIndex | undefined }) {
  const router = useRouter();
  const liquidityOn = useFeature("liquidity");
  const { chain } = useActiveChain();
  const vol = a?.volumeUsd24h ?? null;
  const apr = a?.aprPct ?? null;
  const spark7d = (a?.dailyVolumeUsd ?? []).slice(-7);
  const open = isOpenRow(p);
  const href = poolHref(p);
  return (
    <tr className="clickable" data-testid="pool-row" data-open={open ? "yes" : undefined} onClick={rowClick(router, href)}>
      <td>
        <div className="pair">
          <PairIcon a={{ symbol: p.symbolA, mint: p.mintA }} b={{ symbol: p.symbolB, mint: p.mintB }} />
          <div className="pair-text">
            <Link href={href} className="pair-link"><b>{pairLabel(p.symbolA, p.symbolB)}</b></Link>
            {open && <div className="open-marks"><span className="badge open" data-testid="open-pool-marker">Open pool</span>{mine && <CreatedTag />}<PoolTags a={p.tokenA} b={p.tokenB} testid="row-tag" /></div>}
            <div className="pool-meta show-sm">
              {p.tier}{vol == null ? null : ` · Vol ${fmtUsd(vol)}`}{apr == null ? null : <> · <span className="apr-chip">APR {fmtPct(apr)}</span></>}
            </div>
          </div>
        </div>
      </td>
      <td className="hide-sm"><span className="badge tier">{p.tier}</span></td>
      <td className="r-right num" data-testid="pool-row-tvl">
        <TvlCell tvl={tvl} partial={partial} unpriced={unpriced} quantities={tvlQuantities(p)} />
      </td>
      <td className="r-right num hide-sm">{vol == null ? "—" : fmtUsd(vol)}</td>
      <td className="r-right num hide-sm">
        {apr == null ? "—" : themed
          ? <div className="apr-cell" style={{ "--fill": aprFill(apr) } as React.CSSProperties}><span>{fmtPct(apr)}</span><i className="apr-bar" aria-hidden /></div>
          : fmtPct(apr)}
      </td>
      <td className="r-right hide-sm">{spark7d.length ? <SparklineData data={spark7d} /> : <span style={{ color: "var(--muted)" }}>—</span>}</td>
      <td className="r-right"><div className="row-acts">
        <Link href={`/?pair=${encodeURIComponent(p.pairId)}`} className="btn ghost row-btn" data-testid="pool-row-swap">Swap</Link>
        {liquidityOn && (!open || tradeWhy(p, chain?.dex.dexProgram) === null) && <Link href={href} className="btn row-btn hide-sm" data-testid="pool-row-add">Add</Link>}
      </div></td>
    </tr>
  );
}

// The unlisted open pools (Show all): after the main rows, best TVL first as the server sends them, a page at a time. Each is labelled (Unlisted, with the listing
// reason on hover, and Unverified or Look-alike on a token) and is traded from its row through the inline panel, which asks for "Swap anyway".
type UnlistedFoot = { rows: unknown[]; total: number | null; more: boolean; loading: boolean; error: boolean; loadMore: () => void; retry: () => void };

// The two Show all lists (simple and concentrated pools) as one footer state: rows and totals add up, a read in flight or failed in either shows, Show more asks both.
function combineUnlisted(a: ReturnType<typeof useUnlistedPools>, b: ReturnType<typeof useUnlistedClmm>): UnlistedFoot {
  return {
    rows: [...a.rows, ...b.rows], total: a.total != null && b.total != null ? a.total + b.total : a.total ?? b.total,
    more: a.more || b.more, loading: a.loading || b.loading, error: a.error || b.error,
    loadMore: () => { a.loadMore(); b.loadMore(); }, retry: () => { if (a.error) a.retry(); if (b.error) b.retry(); },
  };
}

function UnlistedRows({ entries, state, ids, title }: { entries: UnlistedEntry[]; state: UnlistedFoot; ids: string[]; title?: string }) {
  // The inline panel open under a row: Trade, Add or Remove (one at a time).
  const [panel, setPanel] = useState<{ key: string; kind: "trade" | "add" | "remove" } | null>(null);
  const toggle = (key: string, kind: "trade" | "add" | "remove") => (ev: React.MouseEvent) => { ev.stopPropagation(); setPanel((cur) => (cur && cur.key === key && cur.kind === kind ? null : { key, kind })); };
  const swapOn = useFeature("swap");
  const liquidityOn = useFeature("liquidity");
  const router = useRouter();
  const { chain } = useActiveChain();
  const total = state.total;
  return (
    <>
      <tr data-testid="unlisted-head"><td colSpan={7} className="unl-head">{title ?? "Unlisted pools"}{total != null ? ` · ${state.rows.length} of ${total}` : ""}</td></tr>
      {entries.map((e) => {
        if (isClmmRow(e.ref)) return <OpenClmmTableRow key={e.key} row={e.ref as unknown as OpenClmmRow} entry={e} unlisted mine={isCreatedBy(e.ref, ids)} />;
        const p = e.ref as PoolRow;
        const href = poolHref(p);
        const why = tradeWhy(p, chain?.dex.dexProgram);
        return (
          <Fragment key={e.key}>
            <tr className="clickable" data-testid="unlisted-row" onClick={rowClick(router, href)}>
              <td>
                <div className="pair">
                  <PairIcon a={{ symbol: p.symbolA, mint: p.mintA }} b={{ symbol: p.symbolB, mint: p.mintB }} />
                  <div className="pair-text">
                    <Link href={href} className="pair-link"><b>{pairLabel(p.symbolA, p.symbolB)}</b></Link>
                    <div className="open-marks">
                      <span className="badge open" data-testid="open-pool-marker">Open pool</span>
                      <Tip text={listingProgress(p) ?? e.reason} align="start"><span className="badge open" data-testid="unlisted-badge" tabIndex={0}>Unlisted</span></Tip>
                      {isCreatedBy(p, ids) && <CreatedTag />}
                      <PoolTags a={p.tokenA} b={p.tokenB} testid="row-tag" />
                    </div>
                    <div className="pool-meta show-sm">{p.tier}</div>
                  </div>
                </div>
              </td>
              <td className="hide-sm"><span className="badge tier">{p.tier}</span></td>
              <td className="r-right num" data-testid="unlisted-row-tvl"><TvlCell tvl={e.tvl} partial={e.partial ?? false} unpriced={e.unpriced ?? null} quantities={null} /></td>
              <td className="r-right num hide-sm">—</td>
              <td className="r-right num hide-sm">—</td>
              <td className="r-right hide-sm"><span style={{ color: "var(--muted)" }}>—</span></td>
              <td className="r-right"><div className="row-acts">
                {(swapOn || liquidityOn) && why && <Tip text={why} align="end"><span className="row-no-trade" data-testid="unlisted-no-trade" tabIndex={0}>{swapOn ? "Not tradeable" : "Not supported"}</span></Tip>}
                {!why && <>
                  {swapOn && <>
                    <button className="btn row-btn hide-sm" data-testid="unlisted-trade" aria-pressed={panel?.key === e.key && panel.kind === "trade"} onClick={toggle(e.key, "trade")}>{panel?.key === e.key && panel.kind === "trade" ? "Close" : "Trade"}</button>
                    {/* A phone is too narrow for a panel in a table row: Trade opens the pool's page, which has the same panel. */}
                    <Link href={href} className="btn row-btn show-sm" data-testid="unlisted-trade-link">Trade</Link>
                  </>}
                  {liquidityOn && <>
                    <button className="btn row-btn hide-sm" data-testid="unlisted-add" aria-pressed={panel?.key === e.key && panel.kind === "add"} onClick={toggle(e.key, "add")}>{panel?.key === e.key && panel.kind === "add" ? "Close" : "Add"}</button>
                    <button className="btn ghost row-btn hide-sm" data-testid="unlisted-remove" aria-pressed={panel?.key === e.key && panel.kind === "remove"} onClick={toggle(e.key, "remove")}>{panel?.key === e.key && panel.kind === "remove" ? "Close" : "Remove"}</button>
                    <Link href={href} className="btn row-btn show-sm" data-testid="unlisted-add-link">Add</Link>
                  </>}
                </>}
              </div></td>
            </tr>
            {swapOn && !why && panel?.key === e.key && panel.kind === "trade" && (
              <tr className="hide-sm" data-testid="unlisted-trade-row"><td colSpan={7} style={{ background: "var(--panel-2)" }}><OpenPoolTrade row={p} /></td></tr>
            )}
            {liquidityOn && !why && panel?.key === e.key && panel.kind !== "trade" && (
              <tr className="hide-sm" data-testid="unlisted-liq-row"><td colSpan={7} style={{ background: "var(--panel-2)" }}><OpenLiquidity key={panel.kind} row={p} mode={panel.kind} /></td></tr>
            )}
          </Fragment>
        );
      })}
      <tr data-testid="unlisted-foot"><td colSpan={7} className="unl-foot">
        {state.loading ? <span data-testid="unlisted-loading">Loading…</span>
          : state.error ? <span data-testid="unlisted-error">Could not read the unlisted pools. <button className="btn ghost pools-retry" data-testid="unlisted-retry" onClick={state.retry}>Try again</button></span>
          : state.rows.length === 0 ? <span data-testid="unlisted-empty">No unlisted pools.</span>
          : entries.length === 0 ? <span>No unlisted pool matches.</span> : null}
        {!state.loading && !state.error && state.more && <button className="btn ghost" data-testid="unlisted-more" onClick={state.loadMore}>Show more</button>}
      </td></tr>
    </>
  );
}
