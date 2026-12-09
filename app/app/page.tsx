"use client";

import SwapCard from "@/components/SwapCard";
import SwapLead from "@/components/SwapLead";
import { SwapFlowProvider } from "@/components/SwapFlow";
import { useFeatureStatus } from "@/components/Features";

// The swap screen is the card, nothing else (keep it
// simple, like Orca). What the trade will do — signatures, approval, receipt —
// shows INSIDE the card once there is a quote (LegStrip, inline).
export default function SwapScreen() {
  const swap = useFeatureStatus("swap");
  if (swap === "pending") return <div className="wrap page" />;
  if (swap === "off") return <div className="wrap page"><p className="sub" data-testid="swap-closed">Trading is not open yet.</p></div>;
  return (
    <div className="wrap page">
      <SwapFlowProvider>
        <div className="swap-stage">
          <SwapLead />
          <SwapCard />
        </div>
      </SwapFlowProvider>
    </div>
  );
}
