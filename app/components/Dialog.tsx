"use client";
// The one dialog frame: a serif title on the left, a square close button with an icon top right (the Rome app's token window), Escape and a click on the dimmed ground close it, and focus goes in and comes back. Every dialog of the app
// (the token and pair pickers, the wallet chooser, the swap confirmation) is this component and only fills the body.
// It renders into document.body: a blurred card (backdrop-filter) would otherwise become the containing block of its fixed overlay and trap it.
import { useEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CloseIcon } from "@/components/Icons";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Dialog({ title, onClose, testid, closeTestid, children, dismissOnGround = true }: {
  title: string; onClose: () => void; testid: string; closeTestid?: string; children: ReactNode; dismissOnGround?: boolean;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const first = panel.current?.querySelector<HTMLElement>("[data-autofocus]");
    (first ?? panel.current)?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); onCloseRef.current(); return; }
      if (e.key !== "Tab" || !panel.current) return;
      // Tab stays inside the window: from the last control it goes to the first, from the first (or the window itself) with Shift to the last.
      const items = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.getClientRects().length > 0);
      if (!items.length) { e.preventDefault(); panel.current.focus(); return; }
      const first = items[0], last = items[items.length - 1], at = document.activeElement;
      if (e.shiftKey && (at === first || at === panel.current || !panel.current.contains(at))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (at === last || !panel.current.contains(at))) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, []);

  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="confirm-modal-overlay" onMouseDown={(e) => { if (dismissOnGround && e.target === e.currentTarget) onClose(); }}>
      <div ref={panel} tabIndex={-1} className="confirm-modal dlg" data-testid={testid} role="dialog" aria-modal="true" aria-label={title}>
        <div className="dlg-head">
          <h3>{title}</h3>
          <button type="button" className="dlg-close" data-testid={closeTestid ?? `${testid}-close`} aria-label="Close" onClick={onClose}><CloseIcon size={16} /></button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}
