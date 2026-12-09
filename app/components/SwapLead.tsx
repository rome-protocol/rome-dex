"use client";

// Above the swap card while the theme is on: the headline and one short line of facts, figure first ("$50.6K pools · $7.35M 24h vol · 6 pairs").
// The facts come from the Pools tiles' own totals (lib/usePoolsSummary.ts), so the two screens agree; they stay hidden until every figure has loaded.
// What qualifies a figure (simple pools only, pools left out of the total) is a tooltip on that figure. With the theme off nothing renders.
import { useTheme } from "./Theme";
import { Tip } from "./Tooltip";
import { usePoolsSummary } from "@/lib/usePoolsSummary";
import { leadFacts } from "@/lib/leadFacts.mjs";
import { fmtUsd } from "@/lib/format";

export default function SwapLead() {
  const { on } = useTheme();
  return on ? <Lead /> : null;
}

function Lead() {
  const s = usePoolsSummary();
  const f = leadFacts(s);
  return (
    <div className="lead" data-testid="swap-lead">
      <h1 className="lead-title">One market. Any wallet.</h1>
      {/* The line is laid out before the figures arrive, with stand-in text of the same shape, and only hidden: the card below keeps its place
          when the real figures replace it. */}
      <div className="lead-facts" data-testid="lead-facts" data-ready={f ? "true" : "false"} aria-hidden={!f}>
        <Tip text={f?.unpricedNote} align="start" cue focusable><b data-testid="lead-tvl">{f ? fmtUsd(f.tvl) : "$00.00M"}</b> <span className="lf-w" data-testid="lead-tvl-word">pools</span>{f?.partial && <span className="tvl-partial-chip" data-testid="lead-tvl-partial">partial</span>}</Tip>
        <i aria-hidden>{" · "}</i>
        <Tip text={f?.volumeNote} align="start" cue focusable><b data-testid="lead-volume">{f ? fmtUsd(f.volume) : "$00.00M"}</b> <span className="lf-w">24h vol</span></Tip>
        <i aria-hidden>{" · "}</i>
        <span><b data-testid="lead-pairs">{f ? f.pairs : "00"}</b> <span className="lf-w">{f ? f.pairsLabel : "pairs"}</span></span>
      </div>
    </div>
  );
}
