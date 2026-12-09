"use client";
// A long amount shrinks so the whole number stays in its box: the font size is set from the box's own width (ui.css reads --amt-size on
// [data-fit] inputs). Measured again when the text or the window changes.
import { useLayoutEffect, type RefObject } from "react";
import { amountFontSize } from "@/lib/swapView.mjs";

export function useFitAmount(ref: RefObject<HTMLInputElement | null>, text: string): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const apply = () => el.style.setProperty("--amt-size", `${amountFontSize(text, el.clientWidth - 2)}px`);
    apply();
    window.addEventListener("resize", apply);
    return () => window.removeEventListener("resize", apply);
  }, [ref, text]);
}
