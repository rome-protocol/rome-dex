"use client";

// One line above the dollar figures of Pools, Positions and Analytics when the oracle prices are old or did not come back.
import { usePriceStatus } from "./UsdValue";
import { relTime } from "@/lib/analyticsView.mjs";

export default function PriceNotice() {
  const { state, updatedAt } = usePriceStatus();
  if (state === "loading" || state === "ok") return null;
  const text = state === "none"
    ? "USD values are not available right now."
    : updatedAt ? `Prices last updated ${relTime(updatedAt, Math.floor(Date.now() / 1000))}.` : "Prices may be out of date.";
  return <div className="note" data-testid="price-notice" style={{ marginBottom: 12 }}>{text}</div>;
}
