"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import PriceNotice from "@/components/PriceNotice";
import { pairLabel } from "@/lib/pairName.mjs";
import { useAnalytics } from "@/lib/useAnalytics";
import { useActiveChain } from "@/lib/chains/store";
import { explorerUrl } from "@/lib/explorer";
import { fmtUsd, figStyle } from "@/lib/format";
import { actionHref, actionLegs, dayLabel, describeAction, laneMark, noTradesYet, pairSymbols, relTime, shownActions, tvlChart } from "@/lib/analyticsView.mjs";
import { AreaChartData, BarsChartData } from "@/components/Charts";
import { PairIcon, TokenIcon } from "@/components/TokenIcon";
import type { AnalyticsResult, RecentAction } from "@/lib/analytics";
import { OutIcon, AlertIcon } from "@/components/Icons";
import { Tip } from "@/components/Tooltip";

function Axis({ from, to }: { from: string; to: string }) {
  return <div className="ch-axis"><span>{from}</span><span>{to}</span></div>;
}

function Stat({ label, volume, fees }: { label: string; volume: number; fees: number }) {
  return (
    <div className="win-stat">
      <div className="eyebrow">{label}</div>
      <div className="big" style={figStyle(fmtUsd(volume))}>{fmtUsd(volume)}</div>
      <div className="win-sub">Volume</div>
      <div className="win-fees num">{fmtUsd(fees)}</div>
      <div className="win-sub">LP fees</div>
    </div>
  );
}

// What an action moved, with a token mark beside each amount: "[mark] 10 USDC → [mark] 0.054 SOL".
function ActionWhat({ a }: { a: RecentAction }) {
  const w = actionLegs(a);
  if (!w) return null;
  return (
    <span className="act-what num">
      <Tip text={describeAction(a)} align="start" focusable>
      <span>
      {w.lead && <>{w.lead} </>}
      {w.legs.map((l, i) => (
        <span key={i}>
          {i > 0 && <span className="act-sep"> {w.sep} </span>}
          <span className="act-leg"><TokenIcon symbol={l.symbol} size={18} />{l.text} {l.symbol}</span>
        </span>
      ))}
      </span>
      </Tip>
    </span>
  );
}

function ActivityRow({ a, now, link, marked }: { a: RecentAction; now: number; link: string; marked: boolean }) {
  const syms = pairSymbols(a.pair);
  const mark = marked ? laneMark(a.lane) : null; // the wallet type, when the answer counts every pool
  return (
    <li className="act-row" data-testid="activity-row">
      <time className="act-time" dateTime={new Date(a.time * 1000).toISOString()}>
        <Tip text={new Date(a.time * 1000).toLocaleString()} align="start" focusable>{relTime(a.time, now)}</Tip>
      </time>
      <span className="act-pool">{syms && <PairIcon a={{ symbol: syms[0] }} b={{ symbol: syms[1] }} size={22} />}<Link href={actionHref(a)} data-testid="activity-pool">{syms ? pairLabel(syms[0], syms[1]) : a.pair}</Link> <span className="badge tier">{a.tier}</span></span>
      <ActionWhat a={a} />
      <span className="act-usd num" data-testid="activity-usd">{a.usdValue == null ? "—" : fmtUsd(a.usdValue)}</span>
      <span className="act-wallet num">{mark && <span className={`badge ${mark.cls} act-lane`} data-testid="activity-lane" data-lane={a.lane}>{mark.label}</span>}<span>{a.trader}</span></span>
      <a className="act-link" href={link} target="_blank" rel="noreferrer" aria-label="View transaction">View<OutIcon size={12} className="lnk-ico" /></a>
    </li>
  );
}

const ACTIVITY_FIRST = 20; // the latest actions shown first; "Show more" reveals the rest the API returns (up to 50)

function Activity({ data }: { data: AnalyticsResult }) {
  const { chain } = useActiveChain();
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 30_000);
    return () => clearInterval(id);
  }, []);
  const all = shownActions(data.recent) as RecentAction[];
  const [more, setMore] = useState(false);
  const listRef = useRef<HTMLUListElement>(null);
  // Show more removes its own button: put focus on the first newly shown row's link so a keyboard user lands on the new rows.
  useEffect(() => {
    if (more) listRef.current?.querySelectorAll<HTMLAnchorElement>("a.act-link")[ACTIVITY_FIRST]?.focus();
  }, [more]);
  const rows = more ? all : all.slice(0, ACTIVITY_FIRST);
  const linkOf = (a: RecentAction) => {
    if (!chain) return "#";
    // An EVM-wallet action opens its EVM transaction on the chain's explorer, a Solana-wallet action its Solana signature.
    const id = a.lane === "evm" && a.evmTxHash ? a.evmTxHash : a.signature;
    return explorerUrl(id, chain);
  };
  return (
    <div className="card chartcard">
      <div className="eyebrow">Recent activity</div>
      {rows.length === 0 ? (
        <div className="an-empty" style={{ padding: "24px 0" }}>No recent activity.</div>
      ) : (
        <div className={data.allPools === true ? "act-wrap with-lane" : "act-wrap"}>
        <div className="act-head" data-testid="activity-head" aria-hidden="true">
          <span>When</span><span>Pool</span><span>Trade</span><span className="act-usd">Value</span><span>Wallet</span><span></span>
        </div>
        <ul className="act-list" data-testid="activity-list" ref={listRef}>
          {rows.map((a, i) => <ActivityRow key={`${a.signature}-${i}`} a={a} now={now} link={linkOf(a)} marked={data.allPools === true} />)}
        </ul>
        </div>
      )}
      {!more && all.length > ACTIVITY_FIRST && (
        <button className="btn ghost act-more" data-testid="activity-more" onClick={() => setMore(true)}>Show more</button>
      )}
    </div>
  );
}

export default function AnalyticsScreen() {
  const { data, error, unavailable, retry } = useAnalytics();

  let body;
  if (!data && !error) {
    body = (
      <div className="card an-state" data-testid="analytics-loading" aria-busy="true" aria-label="Loading analytics">
        <div className="an-skel" style={{ width: "30%" }} /><div className="an-skel" style={{ height: 120, marginTop: 14 }} /><div className="an-skel" style={{ width: "60%", marginTop: 14 }} />
      </div>
    );
  } else if (!data && unavailable) {
    body = (
      <div className="card an-state" data-testid="analytics-unavailable">
        <b>Analytics is not available on this network yet.</b>
      </div>
    );
  } else if (data && noTradesYet(data)) {
    body = (
      <div className="card an-state" data-testid="no-trades">
        <b>No trades yet</b>
      </div>
    );
  } else if (!data) {
    body = (
      <div className="card an-state" data-testid="analytics-error">
        <b style={{ color: "var(--down)" }}><AlertIcon size={16} className="an-ico" /> Analytics could not be loaded right now.</b>
        <p>Your funds are not affected.</p>
        <button className="btn ghost" data-testid="analytics-retry" style={{ marginTop: 6 }} onClick={retry}>Try again</button>
      </div>
    );
  } else {
    const t = data.totals;
    // End the chart on the headline figure; a pool whose TVL could not be read gives a dash, never a zero or a drop to zero.
    const { tvl, headline: liveTvl, values: tvlValues } = tvlChart(data);
    // The tile counts the concentrated pools too (the same figure as the Pools page). Without allPools the chart has no history for them and stays on simple pools.
    const concentrated = data.allPools ? 0 : t.concentratedTvlUsd ?? 0;
    // Daily bars cover the TVL chart's days; with no TVL chart, at least 7 bars.
    const firstDay = data.dailyTvlUsd.findIndex((v) => v != null);
    const barsFrom = tvl ? tvl.start : Math.min(Math.max(firstDay, 0), 23);
    // A network with trades but no USD prices: the dollar totals are unknown, not zero.
    const priced = t.swapCount === 0 || t.volumeUsdAll > 0;
    const usd = (v: number) => (priced ? v : NaN);
    body = (
      <>
        <div className="chartcard card">
          <div className="eyebrow">TVL</div>
          <div className="big" data-testid="tvl-now" style={figStyle(liveTvl == null ? "—" : fmtUsd(liveTvl))}>{liveTvl == null ? "—" : fmtUsd(liveTvl)}</div>
          {liveTvl != null && t.tvlPartial && <div className="win-sub"><span className="tvl-partial-chip" data-testid="tvl-partial">partial</span> A pool with an unpriced token counts its priced side only; a concentrated pool with one counts nothing</div>}
          {tvl && (
            <>
              <AreaChartData data={tvlValues} color="var(--chart-a)" emptyLabel="No liquidity added yet" labels={(tvlValues as number[]).map((_, i) => dayLabel(data.generatedAt, tvl.start + i))} format={fmtUsd} />
              <Axis from={dayLabel(data.generatedAt, tvl.start)} to="Today" />
              {concentrated > 0 && <div className="win-sub" data-testid="tvl-chart-note">Chart: simple pools</div>}
            </>
          )}
        </div>

        <div className="chartcard card">
          <div className="win-grid">
            <Stat label="24 hours" volume={usd(t.volumeUsd24h)} fees={usd(t.feesUsd24h)} />
            <Stat label="7 days" volume={usd(t.volumeUsd7d)} fees={usd(t.feesUsd7d)} />
            <Stat label="30 days" volume={usd(t.volumeUsd30d)} fees={usd(t.feesUsd30d)} />
          </div>
          <div className="eyebrow" style={{ marginTop: 26 }}>Daily volume</div>
          <BarsChartData data={data.dailyVolumeUsd.slice(barsFrom)} color="var(--chart-b)" emptyLabel={priced ? "No trades in the last 30 days" : "No USD prices on this network yet"} labels={data.dailyVolumeUsd.slice(barsFrom).map((_, i) => dayLabel(data.generatedAt, barsFrom + i))} format={fmtUsd} />
          <Axis from={dayLabel(data.generatedAt, barsFrom)} to="Today" />
        </div>

        <Activity data={data} />
      </>
    );
  }

  return (
    <div className="wrap page">
      <div className="sc-head">
        <div>
          <h2>Analytics</h2>
        </div>
      </div>
      <PriceNotice />
      <div className="an-stack">{body}</div>
    </div>
  );
}
