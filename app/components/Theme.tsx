"use client";

// The Rome app's Light / System / Dark choice (its theme toggle and the account menu's Theme row), behind the "theme" feature switch.
// Off: nothing is applied and no control is shown. On: the choice is kept in localStorage, applied to the root element, and the
// head script (lib/theme.mjs THEME_INIT) applies it before the first paint of the next visit.

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { THEME_KEY, THEME_ON_KEY, applyTheme, clearTheme, parseChoice, resolveTheme, serializeChoice } from "@/lib/theme.mjs";
import { useFeatureStatus } from "./Features";
import { MonitorIcon, MoonIcon, SunIcon } from "./Icons";

type Choice = "light" | "system" | "dark";
interface Ctx { on: boolean; choice: Choice; setChoice: (c: Choice) => void }
const ThemeCtx = createContext<Ctx>({ on: false, choice: "system", setChoice: () => undefined });
export const useTheme = () => useContext(ThemeCtx);

const read = (key: string): string | null => { try { return window.localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string | null) => { try { if (value === null) window.localStorage.removeItem(key); else window.localStorage.setItem(key, value); } catch { /* storage blocked: the choice lasts until the page closes */ } };

export function ThemeProvider({ children }: { children: ReactNode }) {
  const status = useFeatureStatus("theme");
  const on = status === "on";
  const [choice, setChoiceState] = useState<Choice>("system");
  const loaded = useRef(false);

  // The remembered choice, read once on the client.
  useEffect(() => { setChoiceState(parseChoice(read(THEME_KEY)) as Choice); loaded.current = true; }, []);

  // Apply while the switch is on (and follow the computer while the choice is "system"); take everything off once it is known to be off.
  useEffect(() => {
    const root = document.documentElement;
    if (status === "off") { clearTheme(root); write(THEME_ON_KEY, null); return; }
    if (!on) return; // still waiting for the switch: keep whatever the head script painted
    write(THEME_ON_KEY, "1");
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyTheme(root, resolveTheme(choice, media.matches));
    apply();
    if (choice !== "system") return;
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [status, on, choice]);

  const setChoice = useCallback((c: Choice) => { setChoiceState(c); write(THEME_KEY, serializeChoice(c)); }, []);
  return <ThemeCtx.Provider value={{ on, choice, setChoice }}>{children}</ThemeCtx.Provider>;
}

const OPTIONS: { id: Choice; label: string; icon: ReactNode }[] = [
  { id: "light", label: "Light", icon: <SunIcon /> },
  { id: "system", label: "System", icon: <MonitorIcon /> },
  { id: "dark", label: "Dark", icon: <MoonIcon /> },
];

/** The three-way choice, in the shape of the Rome app's account-menu Theme row. */
export function ThemeChoice() {
  const { choice, setChoice } = useTheme();
  return (
    <div className="theme-choice" role="group" aria-label="Theme" data-testid="theme-choice">
      {OPTIONS.map((o) => (
        <button key={o.id} type="button" aria-pressed={choice === o.id} data-testid={`theme-${o.id}`} onClick={() => setChoice(o.id)}>
          {o.icon}{o.label}
        </button>
      ))}
    </div>
  );
}

/** The Theme block inside a menu: a small heading and the choice. Nothing while the switch is off. */
export function ThemeRow() {
  const { on } = useTheme();
  if (!on) return null;
  return (
    <div className="theme-row" data-testid="theme-row">
      <span className="eyebrow">Theme</span>
      <ThemeChoice />
    </div>
  );
}

/** Before a wallet is connected the account menu is not there, so the choice has its own small button beside Connect wallet. */
export function ThemeButton() {
  const { on, choice } = useTheme();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: MouseEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); root.current?.querySelector<HTMLElement>("button")?.focus(); } };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onPointer); document.removeEventListener("keydown", onKey); };
  }, [open]);
  if (!on) return null;
  const Icon = choice === "light" ? SunIcon : choice === "dark" ? MoonIcon : MonitorIcon;
  return (
    <div className="account-root theme-btn-root" ref={root}>
      <button type="button" className="menu-btn theme-btn" data-testid="theme-button" aria-haspopup="true" aria-expanded={open} aria-label="Theme" onClick={() => setOpen((o) => !o)}>
        <Icon size={17} />
      </button>
      {open && <div className="account-menu theme-pop" data-testid="theme-pop"><ThemeRow /></div>}
    </div>
  );
}
