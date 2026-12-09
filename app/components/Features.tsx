"use client";

// Feature switches on the client: the provider reads /api/env once, useFeature(name) answers for the connected wallet
// (EVM address or Solana public key), and <FeatureGate> makes a route the not-found page while its feature is off.
// This decides what the page shows. It is not access control.

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { notFound } from "next/navigation";
import { FEATURES, hashWallet, isOn, readServed } from "@/lib/features.mjs";
import { useWallet } from "./WalletContext";

export type FeatureName = (typeof FEATURES)[number]["name"];
type Served = Record<string, "on" | "off" | { wallets: string[] }>;

const Ctx = createContext<Served | null>(null);

export function FeaturesProvider({ children }: { children: ReactNode }) {
  const [served, setServed] = useState<Served | null>(null);
  useEffect(() => {
    let live = true;
    fetch("/api/env", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((env) => { if (live) setServed(readServed(env?.features) as Served); }); // a bad answer turns every feature off; it never stops the page
    return () => { live = false; };
  }, []);
  return <Ctx.Provider value={served}>{children}</Ctx.Provider>;
}

/** "pending" until /api/env has answered, and while a wallet-list feature still waits for the wallet or the hash of its address. */
export function useFeatureStatus(name: FeatureName): "on" | "off" | "pending" {
  const served = useContext(Ctx);
  const { active, ready } = useWallet();
  const state = served?.[name];
  const address = active?.address;
  const needsHash = typeof state === "object" && !!address;
  const [hashed, setHashed] = useState<{ address: string; hash: string }>();
  useEffect(() => {
    if (!needsHash || !address) return;
    let live = true;
    hashWallet(address).then((hash) => { if (live) setHashed({ address, hash }); }, () => undefined);
    return () => { live = false; };
  }, [needsHash, address]);
  if (!served) return "pending";
  const hash = hashed && hashed.address === address ? hashed.hash : undefined;
  if (isOn(state, hash)) return "on";
  return typeof state === "object" && (!ready || (needsHash && hash === undefined)) ? "pending" : "off";
}

/** Whether a feature is on for the connected wallet. Not on (off or still pending) counts as off. */
export const useFeature = (name: FeatureName): boolean => useFeatureStatus(name) === "on";

/** A route behind a switch: nothing while pending, the not-found page when off. */
export function FeatureGate({ name, children }: { name: FeatureName; children: ReactNode }) {
  const status = useFeatureStatus(name);
  if (status === "pending") return null;
  if (status === "off") notFound();
  return <>{children}</>;
}
