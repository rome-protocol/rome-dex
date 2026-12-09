"use client";

// Canvas charts (no chart library — deps stay minimal). Every series is REAL
// on-chain data passed in by the parent (indexed daily volume / cumulative
// volume). Ported drawing style from the approved mockup.

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { hoverIndex, tipLeft } from "@/lib/chartHover.mjs";

type Draw = (ctx: CanvasRenderingContext2D, w: number, h: number) => void;

// A canvas cannot use var(): read the colour of a custom property (theme.css gives each chart colour its value for the theme on screen).
function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}
// A series colour may be given as var(--name); the drawing needs the colour itself (it adds an alpha to the hex).
const resolveColor = (c: string) => { const m = /^var\((--[\w-]+)\)$/.exec(c); return m ? cssVar(m[1], "#B45CE6") : c; };

// Counts up each time the page's theme changes, so a canvas drawn in the old colours draws again.
function useThemeTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const mo = new MutationObserver(() => setTick((t) => t + 1));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-rome-theme"] });
    return () => mo.disconnect();
  }, []);
  return tick;
}

// True while the Rome theme is on (the page then draws gridlines and solid bars; off, the charts are drawn as they always were).
const themed = () => document.documentElement.hasAttribute("data-rome-theme");
function drawGrid(x: CanvasRenderingContext2D, w: number, h: number, pad: number) {
  x.strokeStyle = cssVar("--chart-grid", "rgba(255,255,255,.06)"); x.lineWidth = 1;
  for (const f of [0.25, 0.5, 0.75]) { const y = Math.round(pad + (h - pad * 2) * f) + 0.5; x.beginPath(); x.moveTo(pad, y); x.lineTo(w - pad, y); x.stroke(); }
}

function useCanvas(draw: Draw, deps: unknown[]) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const theme = useThemeTick();
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const render = () => {
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const rect = cv.getBoundingClientRect();
      if (rect.width === 0) return;
      cv.width = rect.width * dpr;
      cv.height = rect.height * dpr;
      const ctx = cv.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, rect.width, rect.height);
      draw(ctx, rect.width, rect.height);
    };
    render();
    window.addEventListener("resize", render);
    return () => window.removeEventListener("resize", render);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, theme]);
  return ref;
}

// Normalize a series so a flat/all-zero array still renders a baseline.
function norm(data: number[]): { d: number[]; max: number; min: number } {
  const d = data.length ? data : [0];
  const max = Math.max(...d), min = Math.min(...d);
  return { d, max, min };
}

// A series is "empty" (nothing to chart yet) if it has no points or every
// point is zero — drawing a flat line at 0 in that case reads as real data.
export function isEmptySeries(data: number[]): boolean {
  return data.length === 0 || data.every((v) => v === 0);
}

// Centered muted message for an empty chart — honest, not a misleading line.
function drawEmpty(x: CanvasRenderingContext2D, w: number, h: number, label: string) {
  x.fillStyle = cssVar("--chart-ink", "rgba(255,255,255,0.35)");
  x.font = "12px ui-sans-serif, system-ui, sans-serif";
  x.textAlign = "center";
  x.textBaseline = "middle";
  x.fillText(label, w / 2, h / 2);
}

// Hover (and touch-drag) over a chart names the point under the pointer: its day and value.
interface Hover { i: number; w: number }
function useHover(n: number, kind: "area" | "bars", pad: number) {
  const [hover, setHover] = useState<Hover | null>(null);
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const i = hoverIndex(e.clientX - r.left, r.width, n, pad, kind);
    setHover(i < 0 ? null : { i, w: r.width });
  };
  const handlers = { onPointerMove: move, onPointerDown: move, onPointerLeave: () => setHover(null), onPointerCancel: () => setHover(null) };
  return { hover, handlers };
}

const TIP_W = 112;
function Tip({ x, w, label, value }: { x: number; w: number; label?: string; value: string }) {
  return (
    <div data-testid="chart-tip" role="status" style={{
      position: "absolute", top: 0, left: tipLeft(x, TIP_W, w), width: TIP_W, pointerEvents: "none", textAlign: "center",
      background: "var(--tip-bg, var(--panel-3, #2a1233))", border: "1px solid var(--tip-line, var(--line))", borderRadius: 8, padding: "4px 6px", fontSize: 12, lineHeight: 1.35, zIndex: 2,
    }}>
      {label && <div style={{ color: "var(--muted)" }}>{label}</div>}
      <b className="num">{value}</b>
    </div>
  );
}

const WRAP: CSSProperties = { position: "relative", touchAction: "pan-y" };

// Where a value sits on the area chart: shared by the drawing and the hover marker.
const AREA_PAD = 6;
function areaScale(data: number[], w: number, h: number) {
  const { d, max, min: lo } = norm(data);
  const min = Math.min(0, lo); // the axis starts at zero so a small change draws as a small change
  const span = (max - min) || 1;
  const dTop = max + span * 0.15; // headroom so the peak isn't glued to the top edge
  const X = (i: number) => AREA_PAD + (d.length === 1 ? 0.5 : i / (d.length - 1)) * (w - AREA_PAD * 2);
  const Y = (v: number) => h - AREA_PAD - ((v - min) / ((dTop - min) || 1)) * (h - AREA_PAD * 2);
  return { d, X, Y };
}

export function AreaChartData({ data, color: colorIn, height = 220, emptyLabel = "No activity yet", labels, format }: { data: number[]; color: string; height?: number; emptyLabel?: string; labels?: string[]; format: (v: number) => string }) {
  const { hover, handlers } = useHover(data.length, "area", AREA_PAD);
  const ref = useCanvas(
    (x, w, h) => {
      if (isEmptySeries(data)) { drawEmpty(x, w, h, emptyLabel); return; }
      const { d, X, Y } = areaScale(data, w, h);
      const pad = AREA_PAD;
      const color = resolveColor(colorIn);
      if (themed()) drawGrid(x, w, h, pad);
      // faint baseline so a mostly-flat series still reads as a chart with an axis
      x.strokeStyle = cssVar("--chart-grid", "rgba(255,255,255,.06)"); x.lineWidth = 1;
      x.beginPath(); x.moveTo(pad, h - pad); x.lineTo(w - pad, h - pad); x.stroke();
      const g = x.createLinearGradient(0, 0, 0, h);
      const fill = themed() ? cssVar("--chart-a-fill", color) : color; g.addColorStop(0, fill + (themed() ? cssVar("--chart-a-fill-alpha", "66") : "44")); g.addColorStop(1, fill + "00"); // Rome theme: the area is the brand purple itself, the line a lighter one on dark
      x.beginPath();
      d.forEach((v, i) => { const px = X(i), py = Y(v); i ? x.lineTo(px, py) : x.moveTo(px, py); });
      x.lineTo(X(d.length - 1), h - pad); x.lineTo(X(0), h - pad); x.closePath();
      x.fillStyle = g; x.fill();
      x.beginPath();
      d.forEach((v, i) => { const px = X(i), py = Y(v); i ? x.lineTo(px, py) : x.moveTo(px, py); });
      x.strokeStyle = color; x.lineWidth = 2; x.stroke();
      const lx = X(d.length - 1), ly = Y(d[d.length - 1]);
      x.beginPath(); x.arc(lx, ly, 3.5, 0, 7); x.fillStyle = color; x.fill();
    },
    [JSON.stringify(data), colorIn],
  );
  const live = hover && !isEmptySeries(data) ? hover : null;
  const sc = live ? areaScale(data, live.w, height) : null;
  return (
    <div style={{ ...WRAP, marginTop: 8 }} data-testid="area-chart" {...handlers}>
      <canvas ref={ref} style={{ width: "100%", height, display: "block" }} />
      {live && sc && (
        <>
          <div aria-hidden style={{ position: "absolute", top: 0, bottom: 0, left: sc.X(live.i), width: 1, background: "var(--chart-cursor)", pointerEvents: "none" }} />
          <div aria-hidden style={{ position: "absolute", left: sc.X(live.i) - 4, top: sc.Y(sc.d[live.i]) - 4, width: 8, height: 8, borderRadius: 4, background: colorIn, pointerEvents: "none" }} />
          <Tip x={sc.X(live.i)} w={live.w} label={labels?.[live.i]} value={format(data[live.i])} />
        </>
      )}
    </div>
  );
}

const BARS_PAD = 4;

export function BarsChartData({ data, color: colorIn, height = 150, emptyLabel = "No activity yet", labels, format }: { data: number[]; color: string; height?: number; emptyLabel?: string; labels?: string[]; format: (v: number) => string }) {
  const { hover, handlers } = useHover(data.length, "bars", BARS_PAD);
  const ref = useCanvas(
    (x, w, h) => {
      if (isEmptySeries(data)) { drawEmpty(x, w, h, emptyLabel); return; }
      const { d, max } = norm(data);
      const color = resolveColor(colorIn);
      const pad = BARS_PAD, bw = (w - pad * 2) / d.length;
      const th = themed();
      if (th) { drawGrid(x, w, h, pad); x.strokeStyle = cssVar("--chart-cursor", "rgba(255,255,255,.25)"); x.beginPath(); x.moveTo(pad, h - pad + 0.5); x.lineTo(w - pad, h - pad + 0.5); x.stroke(); }
      const latest = th ? cssVar("--chart-a", color) : color;
      const edge = th ? cssVar("--chart-b-edge", "") : ""; // light theme: pale bars on white need an edge to reach 3:1
      d.forEach((v, i) => {
        const frac = max > 0 ? v / max : 0;
        // every day gets a faint 2px floor so the whole window reads as a chart,
        // not an empty box with a couple of bars stranded on the right edge.
        const bh = frac > 0 ? Math.max(3, frac * (h - pad * 2)) : 2;
        // Rome theme: every day is the solid series colour (a faded bar would not reach 3:1 on white) and the latest day takes the other chart colour.
        x.fillStyle = v === 0 ? color + "2E" : i === d.length - 1 ? latest : th ? color : color + "99";
        x.fillRect(pad + i * bw + 1, h - pad - bh, Math.max(1, bw - 2), bh);
        if (edge && v !== 0 && i !== d.length - 1) { x.strokeStyle = edge; x.lineWidth = 1; x.strokeRect(pad + i * bw + 1.5, h - pad - bh + 0.5, Math.max(1, bw - 3), bh - 1); }
      });
    },
    [JSON.stringify(data), colorIn],
  );
  const live = hover && !isEmptySeries(data) ? hover : null;
  const bw = live ? (live.w - BARS_PAD * 2) / data.length : 0;
  return (
    <div style={{ ...WRAP, marginTop: 12 }} data-testid="bars-chart" {...handlers}>
      <canvas ref={ref} style={{ width: "100%", height, display: "block" }} />
      {live && (
        <>
          <div aria-hidden style={{ position: "absolute", top: 0, bottom: 0, left: BARS_PAD + live.i * bw, width: bw, background: "var(--chart-cursor-bar)", pointerEvents: "none" }} />
          <Tip x={BARS_PAD + (live.i + 0.5) * bw} w={live.w} label={labels?.[live.i]} value={format(data[live.i])} />
        </>
      )}
    </div>
  );
}

export function SparklineData({ data }: { data: number[] }) {
  const ref = useCanvas(
    (x, w, h) => {
      const { d, max, min } = norm(data);
      const up = d.length > 1 ? d[d.length - 1] >= d[0] : true;
      const col = up ? cssVar("--chart-up", "#21C08A") : cssVar("--chart-down", "#F0616A");
      const X = (i: number) => (d.length === 1 ? 0.5 : i / (d.length - 1)) * w;
      const Y = (v: number) => h - 2 - ((v - min) / (max - min || 1)) * (h - 4);
      x.beginPath();
      d.forEach((v, i) => { const px = X(i), py = Y(v); i ? x.lineTo(px, py) : x.moveTo(px, py); });
      x.strokeStyle = col; x.lineWidth = 1.5; x.stroke();
    },
    [JSON.stringify(data)],
  );
  return <canvas ref={ref} className="spark" />;
}
