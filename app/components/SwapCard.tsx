"use client";

// SwapCard — the swap surface's tab switcher: Market | Limit | DCA.
//   • Market → the existing SwapPanel, dual-lane.
//   • Limit / DCA → OrdersForm, native keeper-filled orders (Solana lane;
//     EVM-lane placement is gated with an honest note inside the form).
// Market is the default so the swap panel renders immediately on load.
// The market (pair) and the direction live here, so the three tabs share them, and they sit in the address bar
// (?pair=…&dir=BtoA): a reload or a shared link opens the same market. Amounts stay per form.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import SwapPanel from "./SwapPanel";
import OrdersForm from "./OrdersForm";
import { useFeature } from "./Features";
import { useActiveChain } from "@/lib/chains/store";
import { pairsOf, defaultPairId } from "@/lib/walletActions";
import { useOpenBook } from "@/lib/useOpenBook";
import { marketFromSearch, searchForMarket } from "@/lib/swapUrl.mjs";
import { browserStorage, savedTradePrefs, saveTradePrefs } from "@/lib/tradePrefs.mjs";

type Tab = "market" | "limit" | "dca";
export type Dir = "AtoB" | "BtoA";
export interface MarketProps { pairId: string; dir: Dir; onMarket: (pairId: string, dir: Dir) => void }

const TABS: { id: Tab; label: string }[] = [
  { id: "market", label: "Market" },
  { id: "limit", label: "Limit" },
  { id: "dca", label: "DCA" },
];

export default function SwapCard() {
  const { chain } = useActiveChain();
  const [chosen, setTab] = useState<Tab>("market");
  const orders = useFeature("orders") && (!chain || !!chain.orders); // a chain known to have no orders entry has none
  const tab = orders ? chosen : "market"; // with the orders switch off (or no orders on the chain) the card is Market only
  // trade-polish switch: the tab is remembered per Rome chain in this browser (a saved Limit or DCA with orders off just shows Market).
  const polish = useFeature("trade-polish");
  const chainKey = chain?.chainId;
  // A tab the person pressed before the switch and the chain were known stays, and is saved for the chain once it is known; later chain changes load that chain's tab.
  const looked = useRef(false), earlyPick = useRef(false);
  const chosenNow = useRef(chosen);
  chosenNow.current = chosen;
  useEffect(() => {
    if (!polish || !chainKey) return;
    const skip = !looked.current && earlyPick.current;
    looked.current = true;
    if (skip) saveTradePrefs(browserStorage(), chainKey, { tab: chosenNow.current });
    const saved = skip ? null : savedTradePrefs(browserStorage(), chainKey).tab;
    if (saved) setTab(saved as Tab); // a chain with no saved tab keeps the tab that is open
  }, [polish, chainKey]);
  const pickTab = (t: Tab) => {
    if (!looked.current) earlyPick.current = true;
    setTab(t);
    if (polish && chainKey) saveTradePrefs(browserStorage(), chainKey, { tab: t });
  };
  const { tradeable } = useOpenBook(); // the open pools of the pool book (empty while the open-pools switch is off for this wallet)
  const pairs = useMemo(() => (chain ? pairsOf(chain, tradeable) : []), [chain, tradeable]);
  const defaultId = chain ? defaultPairId(chain) : "";
  const [market, setMarket] = useState<{ pairId: string; dir: Dir }>({ pairId: "", dir: "AtoB" });
  const fromUrl = useRef(false);
  // The first time the chain's markets are known: take the market from the address, else the chain's default.
  useEffect(() => {
    if (!pairs.length || fromUrl.current) return;
    fromUrl.current = true;
    const m = marketFromSearch(window.location.search, pairs);
    setMarket(m ? { pairId: m.pairId, dir: m.dir as Dir } : { pairId: defaultId, dir: "AtoB" });
  }, [pairs, defaultId]);
  // A market of another chain falls back to this chain's default.
  const valid = pairs.some((p) => p.pairId === market.pairId);
  const pairId = valid ? market.pairId : defaultId;
  const dir = valid ? market.dir : "AtoB";
  // Limit and DCA fill against the chain's configured pools only: on an open market they open on the chain's default market.
  const onOpenMarket = pairs.find((p) => p.pairId === pairId)?.source === "open";
  const ordersMarket = onOpenMarket ? { pairId: defaultId, dir: "AtoB" as Dir } : { pairId, dir };
  useEffect(() => {
    if (!fromUrl.current || !pairId) return;
    const search = searchForMarket(window.location.search, { pairId, dir }, defaultId);
    const next = `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`;
    if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) window.history.replaceState(window.history.state, "", next);
  }, [pairId, dir, defaultId]);
  const onMarket = useCallback((id: string, d: Dir) => setMarket({ pairId: id, dir: d }), []);

  return (
    <div data-testid="swap-card">
      {orders && <div className="seg" style={{ width: "100%", marginBottom: 12 }} data-testid="order-tabs">
        {TABS.map((t) => (
          <button
            key={t.id}
            data-testid={`order-tab-${t.id}`}
            aria-selected={tab === t.id}
            style={{ flex: 1 }}
            onClick={() => pickTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>}
      {tab === "market" ? <SwapPanel pairId={pairId} dir={dir} onMarket={onMarket} /> : <OrdersForm kind={tab} pairId={ordersMarket.pairId} dir={ordersMarket.dir} onMarket={onMarket} />}
    </div>
  );
}
