"use client";
// The swap's settings: one chip next to the market (the Rome app's Slippage chip) opening a small popover with the slippage
// (0.1 / 0.5 / 1 / Custom) and, with an EVM wallet, the priority fee (Normal / Fast / Custom, gwei only inside Custom).
import { useEffect, useRef, useState } from "react";
import { cleanAmountInput } from "@/lib/swapView.mjs";
import { slippageBpsFromText, slippagePct } from "@/lib/quoteGuard.mjs";
import { ChevronDown, SettingsIcon } from "@/components/Icons";

export type TipPreset = "normal" | "fast" | "custom";
export type SlipPreset = "0.1" | "0.5" | "1" | "custom";
export const SLIP_PRESETS: SlipPreset[] = ["0.1", "0.5", "1", "custom"];

/** The slippage in basis points for a preset (Custom: the typed percentage; the default 0.5% while it is empty or out of range). */
export function slipBpsOf(preset: SlipPreset, custom: string): number {
  if (preset === "custom") return slippageBpsFromText(custom) ?? 50;
  return Math.round(Number(preset) * 100);
}

export interface TipProps {
  preset: TipPreset; onPreset: (p: TipPreset) => void; custom: string; onCustom: (v: string) => void; networkGwei: number | null;
}

export function SwapSettings({ slipPreset, onSlipPreset, slipCustom, onSlipCustom, tip, openTick }: {
  slipPreset: SlipPreset; onSlipPreset: (p: SlipPreset) => void; slipCustom: string; onSlipCustom: (v: string) => void;
  /** Only with an EVM wallet: the Solana lane prices its priority fee itself. */
  tip?: TipProps;
  /** Opens the popover each time it changes (the "Change" link beside a swap that stopped on the price). */
  openTick?: number;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef(false);
  const fromChange = useRef(false);
  useEffect(() => {
    if (!openTick) return;
    fromChange.current = true;
    const pressed = pop.current?.querySelector<HTMLElement>('[data-testid^="slippage-"][aria-pressed="true"]');
    if (pressed) pressed.focus(); // already open: move focus now
    else focusOnOpen.current = true;
    setOpen(true);
    root.current?.scrollIntoView({ block: "nearest" });
  }, [openTick]);
  // Opened by the "Change" link: keyboard focus moves into the popover onto the slippage that is set (the chip button stays where it was for a plain click).
  useEffect(() => {
    if (!open) { fromChange.current = false; return; }
    if (!focusOnOpen.current) return;
    focusOnOpen.current = false;
    pop.current?.querySelector<HTMLElement>('[data-testid^="slippage-"][aria-pressed="true"]')?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const inside = !!pop.current?.contains(document.activeElement);
      setOpen(false);
      // Opened by "Change": focus goes back to the settings control instead of dropping to the page top.
      if (inside && fromChange.current) root.current?.querySelector<HTMLButtonElement>('[data-testid="swap-settings-toggle"]')?.focus();
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onPointer); document.removeEventListener("keydown", onKey); };
  }, [open]);
  const bps = slipBpsOf(slipPreset, slipCustom);
  const customBad = slipPreset === "custom" && slippageBpsFromText(slipCustom) == null;
  const tipWord = tip && tip.preset !== "normal" ? ` · ${tip.preset === "fast" ? "Fast" : "Custom fee"}` : "";
  return (
    <div data-testid="swap-settings" className="pf" ref={root}>
      <button type="button" data-testid="swap-settings-toggle" className="pf-chip" aria-expanded={open} aria-haspopup="true" aria-label="Swap settings" onClick={() => setOpen((o) => !o)}>
        <SettingsIcon size={14} />
        <span className="mono" data-testid="swap-settings-value">{slippagePct(bps)}% slippage{tipWord}</span>
        <ChevronDown size={14} className="pf-chev" />
      </button>
      {open && (
        <div className="pf-pop" data-testid="swap-settings-popover" ref={pop}>
          <div className="side">Slippage</div>
          <div className="seg-ctrl" role="group" aria-label="Slippage">
            {SLIP_PRESETS.map((p) => (
              <button key={p} type="button" data-testid={`slippage-${p}`} className={`seg${slipPreset === p ? " on" : ""}`} aria-pressed={slipPreset === p} onClick={() => onSlipPreset(p)}>
                {p === "custom" ? "custom" : `${p}%`}
              </button>
            ))}
          </div>
          {slipPreset === "custom" && (
            <label className="pf-custom">
              <input data-testid="slippage-custom-input" inputMode="decimal" placeholder="0.5" aria-label="Slippage in percent" value={slipCustom} onChange={(e) => onSlipCustom(cleanAmountInput(slipCustom, e.target.value, 2))} />
              <span className="side mono">%</span>
            </label>
          )}
          <div className="pf-help" data-testid="slippage-help" style={bps > 500 && !customBad ? { color: "var(--warn)" } : undefined}>
            {customBad ? "Enter a number from 0.01 to 50. Until then 0.5% is used."
              : bps > 500 ? "High slippage: you may get much less than the price you see."
              : "Stops the swap if the price moves against you by more than this."}
          </div>
          {tip && (
            <div data-testid="priority-fee" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="side">Priority fee</div>
              <div className="seg-ctrl" role="group" aria-label="Priority fee">
                {(["normal", "fast", "custom"] as TipPreset[]).map((p) => (
                  <button key={p} type="button" data-testid={`priority-${p}`} className={`seg${tip.preset === p ? " on" : ""}`} aria-pressed={tip.preset === p} onClick={() => tip.onPreset(p)}>
                    {p}
                  </button>
                ))}
              </div>
              {tip.preset === "custom" && (
                <label className="pf-custom">
                  <input data-testid="priority-custom-input" inputMode="decimal" placeholder="1.5" aria-label="Tip in gwei" value={tip.custom} onChange={(e) => tip.onCustom(cleanAmountInput(tip.custom, e.target.value, 9))} />
                  <span className="side mono">gwei</span>
                </label>
              )}
              <div className="pf-help">Fast goes first when the network is busy.</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
