"use client";
// A small "?" that opens a short note under it (tap or Enter, again to close): the place for a field's explanation, so the form itself stays free of paragraphs.
// Built from the app's own chip and note styles; `testid` marks the note, `${testid}-toggle` the button.
import { useId, useState, type ReactNode } from "react";

export default function HelpBalloon({ label, testid, children }: { label: string; testid: string; children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="chip" data-testid={`${testid}-toggle`} aria-label={label} aria-expanded={open} aria-controls={open ? id : undefined}
        style={{ minWidth: 22, height: 22, padding: "0 7px", lineHeight: 1, fontSize: 12 }} onClick={() => setOpen((o) => !o)}>?</button>
      {open && <div id={id} className="note" role="note" data-testid={testid} style={{ flexBasis: "100%", marginTop: 4, maxHeight: "none" }}>{children}</div>}
    </>
  );
}
