"use client";
// A choice from a short list, in the Rome app's menu shape (the chain picker): a button that shows the choice and a chevron, and opens
// a styled list of menu items under it. Never the browser's own <select> (which opens the operating system's list).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, CheckIcon } from "@/components/Icons";

export interface MenuOption { value: string; label: ReactNode; /** Plain words of the item, for the screen reader. */ text: string; disabled?: boolean }

export function MenuSelect({ options, value, onChange, ariaLabel, testid, optionTestid, className = "", align = "left", placeholder = "Select" }: {
  options: MenuOption[]; value: string; onChange: (v: string) => void; ariaLabel: string; testid: string;
  optionTestid?: (v: string) => string; className?: string; align?: "left" | "right"; placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const selected = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); root.current?.querySelector<HTMLElement>("button[aria-haspopup]")?.focus(); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const items = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]:not(:disabled)') ?? [])];
        if (!items.length) return;
        e.preventDefault();
        const at = items.indexOf(document.activeElement as HTMLElement);
        items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
      }
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onPointer); document.removeEventListener("keydown", onKey); };
  }, [open]);

  return (
    <div className={`msel ${className}`.trim()} ref={root}>
      <button type="button" className="msel-btn" data-testid={testid} aria-haspopup="menu" aria-expanded={open} aria-label={`${ariaLabel}: ${selected?.text ?? placeholder}`} onClick={() => setOpen((o) => !o)}>
        <span className="msel-val">{selected ? selected.label : placeholder}</span>
        <ChevronDown size={14} className="msel-chev" />
      </button>
      {open && (
        <div role="menu" aria-label={ariaLabel} className={`msel-list msel-${align}`} data-testid={`${testid}-menu`}>
          {options.map((o) => (
            <button key={o.value} type="button" role="menuitemradio" aria-checked={o.value === value} disabled={o.disabled} className="msel-item"
              data-testid={optionTestid?.(o.value) ?? `${testid}-option-${o.value}`}
              onClick={() => { setOpen(false); if (o.value !== value) onChange(o.value); }}>
              <span className="msel-item-label">{o.label}</span>
              {o.value === value && <CheckIcon size={14} className="msel-tick" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
