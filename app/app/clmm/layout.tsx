import type { Metadata } from "next";
import type { ReactNode } from "react";
import { FeatureGate } from "@/components/Features";

export const metadata: Metadata = { title: "Concentrated liquidity" };

export default function Layout({ children }: { children: ReactNode }) {
  return <FeatureGate name="clmm">{children}</FeatureGate>;
}
