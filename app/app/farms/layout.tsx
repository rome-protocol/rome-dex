import type { Metadata } from "next";
import type { ReactNode } from "react";
import { FeatureGate } from "@/components/Features";

export const metadata: Metadata = { title: "Farms" };

export default function Layout({ children }: { children: ReactNode }) {
  return <FeatureGate name="farm">{children}</FeatureGate>;
}
