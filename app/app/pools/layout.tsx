import type { Metadata } from "next";
import type { ReactNode } from "react";

// A title set here replaces the root template for the pages below, so this one carries a template too ("Pool · Rome DEX" on a pool page); the root template still dresses this page's own default.
export const metadata: Metadata = { title: { default: "Pools", template: "%s · Rome DEX" } };

export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
