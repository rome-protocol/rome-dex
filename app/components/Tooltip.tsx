"use client";
// The one tooltip of the app, in place of the browser's own title="" balloon: it shows on hover and on keyboard focus, is read by screen
// readers through aria-describedby (set on the control the tip belongs to: the single element inside, or the wrapper itself when the
// wrapper is what takes focus), and follows the app's look. `text` empty or undefined draws no tooltip at all, but the children keep the same
// wrapper, so the spacing around a figure is the same with or without a note. `cue` marks a figure that carries a note with a faint dotted underline.
import { cloneElement, isValidElement, useId, useState, type ReactElement, type ReactNode } from "react";

export function Tip({ text, children, align = "center", block = false, focusable = false, cue = false }: {
  text?: string | null; children: ReactNode; align?: "center" | "start" | "end"; block?: boolean; focusable?: boolean; cue?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  if (!text) return <span className={`tip${block ? " tip-block" : ""}`}>{children}</span>;
  // The trigger is the one plain element inside, unless the wrapper takes focus itself (or there is no single element to point at).
  const inner = !focusable && isValidElement(children) && typeof children.type === "string" ? (children as ReactElement<Record<string, unknown>>) : null;
  const describedBy = open ? id : undefined;
  return (
    <span className={`tip${block ? " tip-block" : ""}${cue ? " tip-cue" : ""}`} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }}
      aria-describedby={inner ? undefined : describedBy} tabIndex={focusable ? 0 : undefined}>
      {inner ? cloneElement(inner, { "aria-describedby": describedBy ?? inner.props["aria-describedby"] }) : children}
      {open && <span id={id} role="tooltip" className={`tip-bubble tip-${align}`} data-testid="tooltip">{text}</span>}
    </span>
  );
}
