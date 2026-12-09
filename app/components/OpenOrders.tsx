"use client";

// OpenOrders — the connected wallet's limit + DCA orders, read from the chain
// (ordersOfWallet: every order the wallet owns, not only the ones this browser
// placed) plus this browser's own records for an order the chain read has not
// caught up with. Live state via readOrders. A row is drawn with the pool the
// ORDER names, looked up in the active chain's pools: an order of another
// chain finds no pool here and is not shown with this chain's pair or decimals.
// Open rows can be cancelled (refunds the input escrow); filled rows can be closed (the rent of the order and its escrow
// comes back to the owner who paid it). Dual-lane: the Solana
// wallet's own key, and the EVM wallet's external_auth PDA.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useWallet } from "./WalletContext";
import { useFeature } from "./Features";
import { useActiveChain } from "@/lib/chains/store";
import { pairsOf, evmPdaFor, type Pool } from "@/lib/walletActions";
import { poolOfOrder } from "@/lib/orderDiscover.mjs";
import {
  ordersOfWallet,
  readOrders,
  cancelOrder,
  cancelOrderEvm,
  closeFilledOrder,
  closeFilledOrderEvm,
  OrderStatus,
  type OrderWithPda,
} from "@/lib/orders";
import { priceText } from "@/lib/orderView.mjs";
import { PairIcon } from "@/components/TokenIcon";
import { fmtRaw } from "@/lib/format";
import { toTxStatus } from "@/lib/txerror";
import { explorerUrl } from "@/lib/explorer";
import { ArrowRight, OutIcon } from "@/components/Icons";

interface Row {
  /** DCA when the order has an interval, else a one-shot limit: read from the order itself. */
  kind: "limit" | "dca";
  order: OrderWithPda;
  pool: Pool;
  lane: "sol" | "evm";
}

const STATUS_LABEL: Record<number, string> = {
  [OrderStatus.Open]: "Open",
  [OrderStatus.Filled]: "Filled",
  [OrderStatus.Cancelled]: "Cancelled",
  [OrderStatus.Expired]: "Expired",
};

function statusClass(effective: string): string {
  if (effective === "Open") return "sol";
  if (effective === "Filled") return "up";
  return "tier"; // Cancelled / Expired — muted
}

// Effective status: an Open order past its expiry is really Expired (pending a
// keeper crank), so surface that rather than a stale "Open".
function effectiveStatus(o: OrderWithPda, nowSecs: bigint): string {
  if (o.status === OrderStatus.Open && o.expiryTs > 0n && nowSecs >= o.expiryTs) return "Expired";
  return STATUS_LABEL[o.status] ?? "Open";
}

// Limit price implied by the order: minOutPerTranche / trancheIn, decimal-adjusted.
function impliedPrice(o: OrderWithPda, pool: Pool): string {
  if (o.minOutPerTranche <= 0n || o.trancheIn <= 0n) return "Market";
  const decSrc = o.aToB ? pool.decimalsA : pool.decimalsB;
  const decDst = o.aToB ? pool.decimalsB : pool.decimalsA;
  const P = 10n ** 12n; // display precision: enough digits for small prices (never 0.000000 for a real price)
  const scaled = (o.minOutPerTranche * P * 10n ** BigInt(decSrc)) / (o.trancheIn * 10n ** BigInt(decDst));
  const t = priceText(Number(scaled) / Number(P));
  return t || "Market";
}

export default function OpenOrders() {
  const wallet = useWallet();
  const { chain } = useActiveChain();
  const polish = useFeature("trade-polish");
  // Dual-lane: orders are tracked under their owner key — the Solana or EVM lane
  // pubkey on the Solana lane, the external_auth PDA on the EVM lane. Read both.
  const solOwner = wallet.solana;
  const evmOwner = wallet.evm && chain ? evmPdaFor(wallet.evm, chain.romeEvmProgramId).toBase58() : null;
  const anyWallet = Boolean(solOwner || evmOwner);
  const [rows, setRows] = useState<Row[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [status, setStatus] = useState<{ kind: "err" | "cancelled" | "pending" | "ok" | "confirming"; msg: string; txHash?: string } | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!anyWallet || !chain) { setRows([]); setLoaded(true); return; }
    try {
      setStatus((st) => (st?.kind === "err" ? null : st));
      const sources: { key: string; lane: "sol" | "evm" }[] = [];
      if (solOwner) sources.push({ key: solOwner, lane: "sol" });
      if (evmOwner) sources.push({ key: evmOwner, lane: "evm" });
      const pools = pairsOf(chain, []).flatMap((p) => p.tiers);
      const built: Row[] = [];
      let readFailed = false;
      let partial = false;
      for (const { key, lane } of sources) {
        let pdas: string[];
        try {
          const r = await ordersOfWallet(chain, key);
          pdas = r.pdas;
          if (!r.chainRead) partial = true;
        } catch { readFailed = true; continue; }
        const live = await readOrders(chain, pdas);
        for (const order of live) {
          if (order.owner !== key) continue; // a record of someone else's order is never listed
          const pool = poolOfOrder(order.pool, pools);
          if (!pool) continue; // not a pool of this chain: never drawn with this chain's pair or decimals
          built.push({ kind: order.intervalSecs > 0n ? "dca" : "limit", order, pool, lane });
        }
      }
      if (readFailed && !built.length) setStatus({ kind: "err", msg: "Your orders could not be read from the chain right now. Try again in a moment." });
      else if (partial || readFailed) setStatus({ kind: "err", msg: "Orders placed from another browser could not be read right now. Try again in a moment." });
      setRows(built);
    } catch (e) {
      const { message } = toTxStatus(e);
      setStatus({ kind: "err", msg: message });
    } finally {
      setLoaded(true);
    }
  }, [solOwner, evmOwner, anyWallet, chain]);

  useEffect(() => { setLoaded(false); refresh(); }, [refresh]);

  // Cancel an open order, or close a filled one: the same accounts, the owner signs and pays the transaction.
  async function onCancel(row: Row, close = false) {
    if (!chain) return;
    setCancelling(row.order.pda);
    setStatus({ kind: "pending", msg: close ? "Closing order…" : "Cancelling order…" });
    try {
      const order = { pda: row.order.pda, inputEscrow: row.order.inputEscrow, aToB: row.order.aToB, pool: row.pool };
      if (row.lane === "evm" && wallet.evm) {
        await (close ? closeFilledOrderEvm : cancelOrderEvm)(chain, { eoa: wallet.evm, order });
      } else if (row.lane === "sol" && wallet.solana) {
        await (close ? closeFilledOrder : cancelOrder)(chain, { ownerPubkey: wallet.solana, order });
      } else return;
      setStatus({ kind: "ok", msg: close ? "Order closed and its rent returned to you." : "Order cancelled and your input refunded." });
      await refresh();
    } catch (e) {
      const t = toTxStatus(e);
      if (t.confirming) {
        setStatus({ kind: "confirming", msg: t.message, txHash: t.confirming.txHash });
      } else {
        setStatus({ kind: t.cancelled ? "cancelled" : "err", msg: t.message });
      }
    } finally {
      setCancelling(null);
    }
  }

  const nowSecs = useMemo(() => BigInt(Math.floor(Date.now() / 1000)), []);

  return (
    <div style={{ marginTop: 28 }} data-testid="open-orders">
      {/* trade-polish: this card's one live region, with the status line's own words (order cancelled, or why it stopped) */}
      {polish && <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="open-orders-live">{status && status.kind !== "pending" ? status.msg : ""}</div>}
      <div className="sc-head" style={{ marginBottom: 14 }}>
        <div>
          <h2 style={{ fontSize: 20 }}>Open orders</h2>
        </div>
      </div>

      {status && status.kind !== "pending" && (
        <div className={`note ${status.kind}`} data-testid="open-orders-status" style={{ marginBottom: 12 }}>
          {status.msg}
          {status.kind === "confirming" && status.txHash && chain && <> · <a data-testid="open-orders-tx" href={explorerUrl(status.txHash, chain)} target="_blank" rel="noopener noreferrer">view tx<OutIcon size={12} className="lnk-ico" /></a></>}
        </div>
      )}

      {wallet.ready && !anyWallet ? (
        <div className="card" data-testid="open-orders-connect" style={{ color: "var(--muted)" }}>Connect a wallet to see your open orders.</div>
      ) : !loaded || !wallet.ready ? (
        <div className="card" style={{ color: "var(--muted)" }}>Loading orders…</div>
      ) : rows.length === 0 ? (
        <div className="card" data-testid="open-orders-empty" style={{ color: "var(--muted)" }}>
          No open orders.
        </div>
      ) : (
        <div className="card" style={{ padding: 0, overflowX: "auto" }}>
          <table className="tbl" data-testid="open-orders-table">
            <thead>
              <tr>
                <th>Pair</th>
                <th>Side</th>
                <th>Type</th>
                <th className="th-right">Amount in</th>
                <th className="th-right">Limit price</th>
                <th className="th-right">Filled</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const { order, pool } = row;
                const decSrc = order.aToB ? pool.decimalsA : pool.decimalsB;
                const srcSym = order.aToB ? pool.symbolA : pool.symbolB;
                const dstSym = order.aToB ? pool.symbolB : pool.symbolA;
                const filledPct = order.amountInTotal > 0n
                  ? Number(order.amountInTotal - order.remainingIn) * 100 / Number(order.amountInTotal)
                  : 0;
                const price = impliedPrice(order, pool);
                const eff = effectiveStatus(order, nowSecs);
                const isOpen = order.status === OrderStatus.Open;
                const isFilled = order.status === OrderStatus.Filled;
                return (
                  <tr key={order.pda} data-testid={`order-row-${order.pda}`}>
                    <td>
                      <div className="pair">
                        <PairIcon a={{ symbol: pool.symbolA }} b={{ symbol: pool.symbolB }} />
                        <b>{pool.symbolA} / {pool.symbolB}</b>
                      </div>
                    </td>
                    <td>
                      {/* An order always sells its input token: the label says so, and names the token */}
                      <span style={{ fontWeight: 600 }} data-testid={`order-side-${order.pda}`}>Sell {srcSym}</span>
                      <div style={{ fontSize: 13.5, color: "var(--faint)" }}>{srcSym}<ArrowRight size={12} className="lnk-arrow" /><span className="sr-only"> to </span>{dstSym}</div>
                    </td>
                    <td><span className="badge tier">{row.kind === "dca" ? "DCA" : "Limit"}</span></td>
                    <td className="r-right mono">{fmtRaw(order.amountInTotal, decSrc)} {srcSym}</td>
                    <td className="r-right mono">{price === "Market" ? "Market" : `${price} ${dstSym}`}</td>
                    <td className="r-right mono">{filledPct.toFixed(filledPct > 0 && filledPct < 1 ? 2 : 0)}%</td>
                    <td><span className={`badge ${statusClass(eff)}`} data-testid={`order-status-${order.pda}`}>{eff}</span></td>
                    <td className="r-right">
                      {isOpen && (
                        <button
                          className="btn ghost"
                          data-testid={`order-cancel-${order.pda}`}
                          style={{ padding: "7px 12px", fontSize: 13.5 }}
                          onClick={() => onCancel(row)}
                          disabled={cancelling === order.pda}
                        >
                          {cancelling === order.pda ? "Cancelling…" : "Cancel"}
                        </button>
                      )}
                      {isFilled && (
                        <button
                          className="btn ghost"
                          data-testid={`order-close-${order.pda}`}
                          style={{ padding: "7px 12px", fontSize: 13.5 }}
                          onClick={() => onCancel(row, true)}
                          disabled={cancelling === order.pda}
                        >
                          {cancelling === order.pda ? "Closing…" : "Close"}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
