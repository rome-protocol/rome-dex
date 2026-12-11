"use client";

// CLMM screen — multi-pool. A picker over the chain's config pools PLUS pools
// created/found on this device (deduped by pool address; device pools resolve
// their tick spacing + arrays from the chain on selection). The pool card and
// the provide-a-range panel both follow the selection, so ANY pool — including
// one somebody else created — can take third-party liquidity.

import { readErrorText } from "@/lib/rpcRead.mjs";
import { useFeature } from "@/components/Features";
import { Tip } from "@/components/Tooltip";
import { PoolTags, CreatedTag } from "@/components/PoolTags";
import type { OpenReview } from "@/components/TradeMyPool";
import { useClmmLookup } from "@/lib/useOpenClmm";
import { useOnChainClmm } from "@/lib/useOnChainClmm";
import { useClmmEntryReview } from "@/lib/useUnlistedPools";
import { useCreatorIds } from "@/lib/useCreatorIds";
import { isCreatedBy } from "@/lib/creatorMatch.mjs";
import { listingProgress } from "@/lib/listingProgress.mjs";
import { clmmMyPoolOf, clmmReview, indexingState } from "@/lib/openClmm.mjs";
import { useEffect, useMemo, useState } from "react";
import { useActiveChain } from "@/lib/chains/store";
import {
  clmmPools, fetchClmmPool, poolBandPrices, resolveDevicePool,
  type ClmmPoolState, type ClmmConfigFlat,
} from "@/lib/clmm";
import { listMyPools, MY_POOLS_CHANGED, type MyPool } from "@/lib/myPools";
import ClmmPanel from "@/components/ClmmPanel";
import { PairIcon } from "@/components/TokenIcon";
import { MenuSelect } from "@/components/MenuSelect";
import MarketGap from "@/components/MarketGap";
import { usePrice, usePriceStatus } from "@/components/UsdValue";
import { marketRatio } from "@/lib/startPrice.mjs";
import { depositPlan, poolPriceLabel } from "@/lib/clmmReprice.mjs";
import { pairLabel, priceLine } from "@/lib/pairName.mjs";
import { fmtRate } from "@/lib/marketGap.mjs";

function fmtPrice(p: number): string {
  if (!isFinite(p) || p <= 0) return "—";
  return p < 1 ? p.toPrecision(4) : p.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

const PLACEHOLDER: MyPool = { kind: "clmm", pool: "", program: "", mintA: "", mintB: "", symbolA: "", symbolB: "", decimalsA: 0, decimalsB: 0, vaultA: "", vaultB: "", feeBps: 0, tier: "", createdSig: "", createdAt: 0 };

export default function ClmmScreen() {
  const { chain } = useActiveChain();
  const configPools = useMemo(() => (chain ? clmmPools(chain) : []), [chain]);
  const openOn = useFeature("open-pools");

  // Device-local created/found CLMM pools (deduped against config).
  const [deviceOnly, setDeviceOnly] = useState<MyPool[]>([]);
  useEffect(() => {
    const read = () => {
      const configKeys = new Set(configPools.map((p) => p.pool));
      setDeviceOnly(listMyPools().filter((p) => p.kind === "clmm" && !configKeys.has(p.pool)));
    };
    read();
    window.addEventListener(MY_POOLS_CHANGED, read);
    return () => window.removeEventListener(MY_POOLS_CHANGED, read);
  }, [configPools]);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  // An open pool (open-pools on): a pool anyone created, named by its address, looked up in the site's book (listed or not). The range screen is pointed at THAT pool, whoever made it.
  // A pool made on this device that the book does not hold yet is read from the chain (the device entry), shown as "Indexing…".
  const wantLookup = openOn && !!selectedKey && !configPools.some((p) => p.pool === selectedKey);
  const lookup = useClmmLookup(wantLookup && selectedKey ? [selectedKey] : [], wantLookup, true);
  const openRow = lookup.rows.find((r) => r.pool === selectedKey) ?? null;
  // Held by what the pool is, not by the answer's identity: a poll that returns the same pool must not restart the pool's read below.
  const openPools = useMemo(() => (openRow ? [clmmMyPoolOf(openRow) as MyPool] : []), [openRow?.pool, openRow?.decimalsA, openRow?.decimalsB, openRow?.symbolA, openRow?.symbolB]); // eslint-disable-line react-hooks/exhaustive-deps
  // A pool the book does not serve (the operator hid it, it is off the tier table, it was made elsewhere and is not indexed yet) is read from the chain, so Withdraw, Collect and Close
  // stay reachable for any pool a wallet holds a position in. Asked once the book has answered (or failed) without it, and never for a pool this device already holds.
  const wantChain = wantLookup && (lookup.done || lookup.error) && !openRow && !deviceOnly.some((d) => d.pool === selectedKey);
  const chainRead = useOnChainClmm(selectedKey, wantChain);
  const chainPool = chainRead.state === "found" ? chainRead.pool : null;
  // The book never answered (the lookup failed): the pool is read from the chain, but whether it is listed is not known, so it is never called Unlisted.
  const listingUnknown = wantLookup && lookup.error && !lookup.done && !openRow;
  const devicePools = useMemo(() => [...openPools, ...(chainPool && !openPools.some((o) => o.pool === chainPool.pool) ? [chainPool] : []), ...deviceOnly.filter((d) => !openPools.some((o) => o.pool === d.pool) && d.pool !== chainPool?.pool)], [openPools, deviceOnly, chainPool]);
  const isOpenPool = (pool: string) => openPools.some((o) => o.pool === pool) || chainPool?.pool === pool;
  const [unknownPool, setUnknownPool] = useState(false); // the address named a pool this app does not know

  // Deep link: /clmm?pool=<pda> preselects the picker (rows on /pools and the
  // created-pools "provide" chip link here). Read once on mount; keep the URL
  // in sync on manual picks so the view stays shareable.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("pool");
    if (q) setSelectedKey(q);
  }, []);
  const pick = (key: string) => {
    setSelectedKey(key);
    setUnknownPool(false);
    const u = new URL(window.location.href);
    u.searchParams.set("pool", key);
    window.history.replaceState(null, "", u.toString());
  };
  const [resolved, setResolved] = useState<ClmmConfigFlat | null>(null);
  const [resolveErr, setResolveErr] = useState<string | null>(null);
  const [pool, setPool] = useState<ClmmPoolState | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Resolve the selection into a flat pool config: config pools are immediate;
  // device pools read spacing + tick arrays from the chain once.
  const selKey = selectedKey ?? configPools[0]?.pool ?? null;
  // A pool in the address that is neither on this chain's list nor one this device added: say so, and show the first pool instead.
  useEffect(() => {
    if (!selectedKey || !chain) return;
    if (configPools.some((p) => p.pool === selectedKey) || devicePools.some((p) => p.pool === selectedKey)) return;
    if (wantLookup && !lookup.done && !lookup.error) return; // the book has not answered yet: the pool may be an open one
    if (wantChain && chainRead.state !== "none") return; // the chain read is out (or failed and will be tried again): the pool may be one the book does not serve
    setUnknownPool(true);
    setSelectedKey(null);
    const u = new URL(window.location.href);
    u.searchParams.delete("pool");
    window.history.replaceState(null, "", u.toString());
  }, [selectedKey, chain, configPools, devicePools, wantLookup, lookup.done, lookup.error, wantChain, chainRead.state]);
  useEffect(() => {
    let live = true;
    setResolveErr(null);
    setPool(null);
    const cfg = configPools.find((p) => p.pool === selKey);
    if (cfg) { setResolved(cfg); return; }
    const dev = devicePools.find((p) => p.pool === selKey);
    if (!dev || !chain) { setResolved(null); return; }
    setResolved(null);
    // A failed read tries again after 15 s; the first good read clears the note.
    let retry: ReturnType<typeof setTimeout> | undefined;
    const resolveIt = () =>
      resolveDevicePool(chain, dev)
        .then((r) => { if (live) { setResolved(r); setResolveErr(null); } })
        .catch((e) => {
          if (!live) return;
          setResolveErr(readErrorText(e, "This pool"));
          retry = setTimeout(resolveIt, 15_000);
        });
    resolveIt();
    return () => { live = false; if (retry) clearTimeout(retry); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selKey, chain, configPools, devicePools]);

  // A price-range account the panel just made: read the pool's accounts again (no reset, so the panel and its message stay). A configured pool is read too: its arrays are overlaid on the config.
  const [prepared, setPrepared] = useState(0);
  const [configRead, setConfigRead] = useState<ClmmConfigFlat | null>(null);
  useEffect(() => {
    if (prepared === 0 || !chain) return;
    const cfg = configPools.find((p) => p.pool === selKey);
    const dev = devicePools.find((p) => p.pool === selKey);
    const entry: MyPool | null = cfg
      ? { ...PLACEHOLDER, pool: cfg.pool, program: cfg.program, mintA: cfg.mint0, mintB: cfg.mint1, symbolA: cfg.symbol0, symbolB: cfg.symbol1, decimalsA: cfg.decimals0, decimalsB: cfg.decimals1, vaultA: cfg.vault0, vaultB: cfg.vault1, feeBps: cfg.feePips / 100 }
      : dev ?? null;
    if (!entry) return;
    let live = true;
    resolveDevicePool(chain, entry).then((r) => { if (!live) return; if (cfg) setConfigRead({ ...cfg, tickArrays: { ...cfg.tickArrays, ...r.tickArrays } }); else setResolved(r); }).catch(() => {});
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prepared]);

  // The pool the picker names, once its settings are known: config pools at once, device pools after their read.
  const clmm = (configRead && configRead.pool === selKey ? configRead : null) ?? configPools.find((p) => p.pool === selKey) ?? (resolved && resolved.pool === selKey ? resolved : null);

  // A pool that is not configured (made on this device, or an open pool) is reviewed before an add unless it is listed and its tokens are verified: the book's row says so; a pool the
  // book does not hold (not indexed yet) is reviewed as not listed, with its tokens' facts read from /api/token. Withdraw, Collect and Close never ask.
  const isConfigured = configPools.some((p) => p.pool === selKey);
  const selExtra = devicePools.find((p) => p.pool === selKey) ?? null;
  const deviceReview = useClmmEntryReview(selExtra ?? PLACEHOLDER, openOn && !!selExtra && !openRow, listingUnknown);
  const creatorIds = useCreatorIds();
  // The book's first answer is still out: whether the pool is listed is not known yet, so the review waits ("Reading pool…") instead of saying "Not listed."
  const bookPending = wantLookup && !lookup.done && !lookup.error && !openRow;
  const review = !openOn || isConfigured || !selExtra ? undefined : openRow ? (clmmReview(openRow) as OpenReview | undefined) : bookPending ? undefined : deviceReview.review;
  const reviewLoading = openOn && !isConfigured && !!selExtra && !openRow && (bookPending || deviceReview.state === "loading");

  useEffect(() => {
    if (!chain || !clmm) return;
    let live = true;
    setErr(null);
    // Read now, then every 15 s: a good read replaces the pool and clears the error note.
    const read = () =>
      fetchClmmPool(chain, clmm)
        .then((p) => { if (live) { setPool(p); setErr(null); } })
        .catch((e) => { if (live) setErr(readErrorText(e, "This pool")); });
    read();
    const t = setInterval(read, 15_000);
    return () => { live = false; clearInterval(t); };
  }, [chain, clmm]);

  // Market prices of the pair (a hook: read before the early return below).
  const price0 = usePrice(clmm?.mint0)?.price ?? null, price1 = usePrice(clmm?.mint1)?.price ?? null;
  const pricesLoading = usePriceStatus().state === "loading";

  // Chains without a CLMM product: hide the whole surface.
  if (chain && configPools.length === 0 && devicePools.length === 0) {
    return (
      <div className="wrap page">
        <div className="eyebrow">Concentrated liquidity</div>
        <h1>Concentrated pool</h1>
        <p className="sub" style={{ color: "var(--muted)" }}>Concentrated pools are not available on {chain.name}.</p>
      </div>
    );
  }

  const band = chain && clmm ? poolBandPrices(chain, clmm) : { lower: 0, upper: 0 };
  const pair = clmm ? pairLabel(clmm.symbol0, clmm.symbol1) : "—";
  const feePct = clmm ? (clmm.feePips / 10_000).toFixed(2) : "—";
  const sym0 = clmm?.symbol0 ?? "";
  const sym1 = clmm?.symbol1 ?? "";
  const inRange = pool ? pool.liquidity > 0n : false;
  // The same plan the range panel uses: an empty pool whose pair has no market price has no price of its own, so its price row reads as a reference.
  const priceLabel = poolPriceLabel(pool ? depositPlan({ pool, marketRatio: marketRatio(price0, price1), pricesLoading, start: null }).mode : undefined);

  return (
    <div className="wrap page">
      <div className="sc-head">
        <div>
          <h2>Concentrated pool</h2>
        </div>
        <MenuSelect
          className="clmm-picker"
          ariaLabel="Pool"
          testid="clmm-pool-picker"
          optionTestid={(v) => `clmm-pool-option-${v}`}
          align="right"
          value={selKey ?? ""}
          onChange={pick}
          options={[
            ...configPools.map((p) => ({
              value: p.pool,
              text: `${pairLabel(p.symbol0, p.symbol1)} ${(p.feePips / 10_000).toFixed(2)}%`,
              label: <><PairIcon a={{ symbol: p.symbol0, mint: p.mint0 }} b={{ symbol: p.symbol1, mint: p.mint1 }} size={22} /><span>{pairLabel(p.symbol0, p.symbol1)}</span><span className="badge tier">{(p.feePips / 10_000).toFixed(2)}%</span></>,
            })),
            ...devicePools.map((p) => ({
              value: p.pool,
              text: `${pairLabel(p.symbolA, p.symbolB)} ${p.tier}, ${isOpenPool(p.pool) ? "open pool" : "added on this device"}`,
              label: <><PairIcon a={{ symbol: p.symbolA, mint: p.mintA }} b={{ symbol: p.symbolB, mint: p.mintB }} size={22} /><span>{pairLabel(p.symbolA, p.symbolB)}</span><span className="badge tier">{p.tier}</span><span className="badge">{isOpenPool(p.pool) ? "open pool" : "added on this device"}</span></>,
            })),
          ]}
        />
      </div>

      {unknownPool && <div className="note" data-testid="clmm-unknown-pool" style={{ marginBottom: 12 }}>That pool was not found. Showing the first pool of this network.</div>}
      <div className="stage">
        {resolveErr && (
          <div className="note err" data-testid="clmm-resolve-err" style={{ marginBottom: 12 }}>
            {resolveErr}
          </div>
        )}
        {wantChain && chainRead.state === "failed" && (
          <div className="note err" data-testid="clmm-chain-read-failed" style={{ marginBottom: 12 }}>This pool could not be read right now. It will be tried again.</div>
        )}
        {err && !resolveErr && (
          <div className="note err" data-testid="clmm-read-err" style={{ marginBottom: 12 }}>
            {err}
          </div>
        )}
        <div className="action-cols">
          {/* Keyed on the pool it shows: a new pool starts a fresh panel (band, amounts, price) that never holds the last pool's data. */}
          {clmm || !selKey ? (
            <ClmmPanel key={clmm?.pool ?? "none"} cfg={clmm ?? undefined} review={review} reviewLoading={reviewLoading} onRangePrepared={() => setPrepared((n) => n + 1)} />
          ) : (
            <div className="card" data-testid="clmm-panel"><p className="label"><span>Provide a range</span></p><div className="note" style={{ marginTop: 10 }}>Reading this pool…</div></div>
          )}

          <aside className="card ctx-panel" data-testid="clmm-pool-card">
            <span className="eyebrow" style={{ display: "flex", alignItems: "center", gap: 10 }}>
              {clmm && <PairIcon a={{ symbol: clmm.symbol0, mint: clmm.mint0 }} b={{ symbol: clmm.symbol1, mint: clmm.mint1 }} size={24} />}
              Pool · <span style={{ textTransform: "none" }}>{pair}</span>
            </span>
            {openOn && selExtra && (
              <div className="open-marks" data-testid="clmm-open-marks" style={{ marginTop: 8 }}>
                <span className="badge open" data-testid="open-pool-marker">Open pool</span>
                {chainPool && selKey === chainPool.pool && (listingUnknown ? <span className="badge open" data-testid="listing-unknown-badge">Listing unknown</span> : <span className="badge open" data-testid="unlisted-badge">Unlisted</span>)}
                {openRow && !openRow.listed && <Tip text={listingProgress(openRow) ?? undefined} align="start"><span className="badge open" data-testid="unlisted-badge" tabIndex={0}>Unlisted</span></Tip>}
                {!chainPool && indexingState({ row: openRow, done: lookup.done, onChain: pool != null }) === "indexing" && <span className="badge open" data-testid="indexing-badge">Indexing…</span>}
                {openRow && isCreatedBy(openRow, creatorIds) && <CreatedTag />}
                {openRow && <PoolTags a={openRow.tokenA} b={openRow.tokenB} testid="row-tag" />}
              </div>
            )}
            <div className="kv-list">
              <div className="kv-row"><span data-testid="clmm-price-label">{priceLabel}</span><b data-testid="clmm-price">{err ? "unavailable" : pool ? priceLine(sym0, sym1, pool.price, fmtRate) || "—" : "—"}</b></div>
              {pool && !err && <MarketGap symbolA={sym0} symbolB={sym1} bPerA={pool.price} compact />}
              <div className="kv-row"><span>Liquidity at this price</span><b data-testid="clmm-active" className={inRange ? "up" : ""}>{pool ? (inRange ? "Yes" : "None") : "—"}</b></div>
              <div className="kv-row"><span>Fee tier</span><b>{feePct}%</b></div>
              <div className="kv-row"><span>Provider band</span><b data-testid="clmm-band">{fmtPrice(band.lower)} – {fmtPrice(band.upper)}</b></div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
