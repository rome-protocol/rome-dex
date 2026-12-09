"use client";

// The swap-journey strip — the hero of the swap screen, and a truthful one:
//   • LOOK-AHEAD  — with a live quote it shows exactly what will happen for
//     THIS wallet (the one-time approval step appears only when a real
//     allowance read says that prompt is coming);
//   • LIVE        — during execution each step advances from actual wallet /
//     chain callbacks, never from assumptions;
//   • RECEIPT     — on success the transaction hash lands here; on failure it
//     says plainly that nothing moved.
// With no wallet or no amount it renders nothing — the card stands alone.
// The plan/live/receipt rendering is the shared FlowStrip pieces; only the
// swap's copy + pool-step lane rule live here. No dev telemetry anywhere.

import { useState } from "react";
import { useSwapFlow, type FlowStep, type FlowState } from "./SwapFlow";
import { FlowTag, FlowStepRow, FlowReceipt, type FlowCopy } from "./FlowStrip";
import type { FlowLane } from "@/lib/flowState";
import { ChevronDown } from "@/components/Icons";

export default function LegStrip() {
  const flow = useSwapFlow()?.flow;
  // Nothing to say until there is a plan for THIS wallet and amount — no
  // generic three-step explainer (keep the swap simple).
  if (!flow || !flow.steps) return null;
  return <TrackedJourney flow={flow} />;
}

function TrackedJourney({ flow }: { flow: FlowState }) {
  const prep = Boolean(flow.steps?.some((s) => s.id === "prepare"));
  const copy: FlowCopy = {
    eyebrow: "Your swap · step by step",
    doneVerb: "swapped",
    extraTag: prep ? "includes a one-time account setup" : "includes a one-time approval",
    idleHint: flow.needsApproval
      ? `Two wallet prompts: the ${prep ? "account setup" : "one-time approval"}, then the swap`
      : flow.lane === "sol"
      ? "One quick signature in your wallet"
      : "One confirmation in your wallet",
    prompts: flow.needsApproval ? 2 : 1,
    successHint: "Done.",
  };
  // Before anything runs, one quiet line says what the trade will ask of the
  // wallet; the step list is a click away. Once execution starts (or ends) the
  // steps and the receipt show themselves — that is the part people wait on.
  const [open, setOpen] = useState(false);
  const expanded = open || flow.phase !== "idle";
  return (
    <div className="leg-strip" data-testid="swap-journey" data-expanded={expanded}>
      <div className="leg-head">
        <span className="journey-hint" data-testid="flow-hint">{flow.phase === "idle" ? copy.idleHint : copy.eyebrow}</span>
        {flow.phase === "idle" ? (
          <button type="button" className="journey-toggle" data-testid="flow-details-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? "Hide steps" : "Steps"}<ChevronDown size={14} className={`jt-chev${open ? " up" : ""}`} />
          </button>
        ) : (
          <FlowTag flow={flow} testid="flow" copy={copy} />
        )}
      </div>
      {expanded && (
        <>
          <div className="legs">
            {flow.steps!.map((s, i) => (
              <FlowStepRow key={s.id} step={s} lane={legLane(s, flow)} index={i + 1} last={i === flow.steps!.length - 1} testid="flow" />
            ))}
          </div>
          {/* the head line already says the idle hint */}
          <FlowReceipt flow={flow} testid="flow" copy={{ ...copy, idleHint: "" }} />
        </>
      )}
    </div>
  );
}

/** Wallet-side steps take the lane color; the pool step is always Solana. */
function legLane(step: FlowStep, flow: FlowState): FlowLane {
  if (step.id === "swap") return "sol";
  return flow.lane === "sol" ? "sol" : "evm";
}


