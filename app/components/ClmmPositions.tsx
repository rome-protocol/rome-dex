"use client";

// ClmmPositions — the /positions view of concentrated positions. Reads the
// device's band index (lib/clmmPositions) across the chain's configured pools,
// verifies each band on-chain, and renders only what exists.
// Management (collect/withdraw/close) lives on /clmm — this section links there.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { PublicKey } from "@solana/web3.js";
import { useWallet } from "./WalletContext";
import { useActiveChain } from "@/lib/chains/store";
import { clmmPools, fetchClmmPool, resolveDevicePool, type ClmmConfigFlat, type ClmmPoolState } from "@/lib/clmm";
import { useFeature } from "./Features";
import { fetchClmmLookup } from "@/lib/useOpenClmm";
import { readOnChainClmm } from "@/lib/useOnChainClmm";
import { extraPositionPools } from "@/lib/openClmmPositions.mjs";
import { listMyPools, type MyPool } from "@/lib/myPools";
import { usePriceMap } from "./UsdValue";
import { usdOf, approxUsd, sumUsd } from "@/lib/usd.mjs";
import { trackedBands, discoverBands, discoveredPools, type Band } from "@/lib/clmmPositions";
import { readPosition } from "@/lib/clmm-actions";
import { evmPdaFor } from "@/lib/walletActions";
import { tickToPrice, getAmountsForLiquidity, type ClmmPosition } from "@/lib/clmm-quote";
import { fmtRaw } from "@/lib/format";
import { ArrowRight } from "@/components/Icons";
import { pairLabel } from "@/lib/pairName.mjs";

interface Row { cfg: ClmmConfigFlat; band: Band; state: ClmmPosition; live: ClmmPoolState | null; /** a pool beyond the chain's configured ones (an open pool) */ extra?: boolean }

// A pool beyond the configured ones, resolved once (its spacing never changes): the same read a pool made on this device gets.
const resolved = new Map<string, Promise<ClmmConfigFlat>>();
function resolveExtra(chain: NonNullable<ReturnType<typeof useActiveChain>["chain"]>, entry: MyPool): Promise<ClmmConfigFlat> {
  const key = `${chain.chainId}|${entry.pool}`;
  let p = resolved.get(key);
  if (!p) { p = resolveDevicePool(chain, entry); resolved.set(key, p); p.catch(() => resolved.delete(key)); }
  return p;
}

// A pool the book does not serve (hidden, off the tier table, not indexed yet), read from the chain once per page load of the chain: a good read is kept (a pool's mints, vaults and fee never change).
const onChain = new Map<string, MyPool>();
async function chainPool(chain: NonNullable<ReturnType<typeof useActiveChain>["chain"]>, pool: string): Promise<MyPool | null> {
  const key = `${chain.chainId}|${pool}`;
  const kept = onChain.get(key);
  if (kept) return kept;
  const out = await readOnChainClmm(chain, pool); // throws when the read fails
  if (out.pool) onChain.set(key, out.pool);
  return out.pool;
}

function fmtPrice(p: number): string {
  if (!isFinite(p) || p <= 0) return "—";
  return p < 1 ? p.toPrecision(4) : p.toLocaleString(undefined, { maximumFractionDigits: 4 });
}

/** What a position holds at the pool's price now, and its dollar value (null when a token has no price). */
function holdsOf(r: Row, prices: Record<string, number | null>) {
  if (!r.live || r.state.liquidity <= 0n) return null;
  const [h0, h1] = getAmountsForLiquidity(r.live.sqrtPrice, r.live.currentTick, r.band.lower, r.band.upper, r.state.liquidity, false);
  return { h0, h1, usd: sumUsd(usdOf(prices[r.cfg.symbol0] ?? null, h0, r.cfg.decimals0), usdOf(prices[r.cfg.symbol1] ?? null, h1, r.cfg.decimals1)) };
}

/** `onValue` gets the dollar value of all the concentrated positions (null while a price is missing), `onCount` their number, for the page's header. */
export default function ClmmPositions({ onValue, onCount }: { onValue?: (usd: number | null) => void; onCount?: (n: number) => void } = {}) {
  const prices = usePriceMap();
  const wallet = useWallet();
  const { chain } = useActiveChain();
  const pools = useMemo(() => (chain ? clmmPools(chain) : []), [chain]);
  const openOn = useFeature("open-pools");

  const ownerKey = useMemo(() => {
    if (wallet.evm && chain) return evmPdaFor(wallet.evm, chain.romeEvmProgramId).toBase58();
    if (wallet.solana) { try { return new PublicKey(wallet.solana).toBase58(); } catch { return null; } }
    return null;
  }, [wallet.evm, wallet.solana, chain]);

  const [rows, setRows] = useState<Row[]>([]);
  const [readFailed, setReadFailed] = useState(false);
  const load = useCallback(async () => {
    if (!ownerKey || !chain || pools.length === 0) { setRows([]); return; }
    const owner = new PublicKey(ownerKey);
    await discoverBands(chain.chainId, ownerKey);
    const out: Row[] = [];
    let failed = false; // something could not be read: the note is shown
    let bandFailed = false; // a position of a pool we hold could not be read: the last list stands
    // With open pools on, a position in ANY pool the wallet holds counts, not only the chain's configured ones: the pools the chain read found beyond the configured ones
    // (and this device's own) are named by the site's book and read like a pool made on this device (their settings and tick arrays come from the chain, once).
    let all: ClmmConfigFlat[] = pools;
    if (openOn) {
      const configured = pools.map((p) => p.pool);
      const discovered = discoveredPools(chain.chainId, ownerKey).filter((p) => !configured.includes(p));
      const book = discovered.length > 0 ? await fetchClmmLookup(chain.chainId, discovered) : [];
      if (book === null) failed = true; // not "no position": the list is kept and says so
      const { pools: named, missing } = extraPositionPools({ configured, discovered, device: listMyPools(), book: book ?? [] });
      // A pool the book does not name (hidden, off the tier table, not indexed yet) is read from the chain: its positions are listed too, with Manage.
      const read = await Promise.all(missing.map((m) => chainPool(chain, m).catch(() => { failed = true; return null; })));
      const extras = [...named, ...read.filter((p): p is MyPool => p !== null)];
      const resolved = await Promise.all(extras.map((e) => resolveExtra(chain, e as MyPool).catch(() => null)));
      all = [...pools, ...resolved.filter((c): c is ClmmConfigFlat => c !== null)];
      if (resolved.some((c) => c === null)) failed = true;
    }
    for (const cfg of all) {
      const bands = trackedBands(ownerKey, cfg.pool);
      // The pool's price, read once per pool that has a band: it turns liquidity into tokens and dollars.
      const live = bands.length ? await fetchClmmPool(chain, cfg).catch(() => null) : null;
      for (const band of bands) {
        try {
          const st = await readPosition(chain, owner, band.lower, band.upper, cfg);
          if (st && st.isInitialized) out.push({ cfg, band, state: st, live, extra: !pools.some((p) => p.pool === cfg.pool) });
        } catch { failed = true; bandFailed = true; }
      }
    }
    // A failed read is not "no position": say so. A position that could not be read keeps the last list; a pool that could not be named keeps only the other pools' last rows, and
    // everything that was read now is shown (the wallet's positions in the configured pools never vanish because the book was down).
    setReadFailed(failed);
    if (!bandFailed) {
      setRows((prev) => (failed ? [...out, ...prev.filter((r) => r.extra && !out.some((o) => o.cfg.pool === r.cfg.pool && o.band.lower === r.band.lower && o.band.upper === r.band.upper))] : out));
    }
  }, [ownerKey, chain, pools, openOn]);
  // A new wallet: drop the last wallet's rows before the first read.
  useEffect(() => { setRows([]); setReadFailed(false); }, [ownerKey]);
  useEffect(() => { load(); }, [load]);
  // Read again only after a failed read, so the failure note clears on its own.
  const [readRetry, setReadRetry] = useState(0);
  useEffect(() => {
    if (!readFailed) return;
    const t = setTimeout(() => { load(); setReadRetry((n) => n + 1); }, 20_000);
    return () => clearTimeout(t);
  }, [readFailed, readRetry, load]);

  useEffect(() => {
    if (!onValue) return;
    const vals = rows.map((r) => holdsOf(r, prices)?.usd ?? (r.state.liquidity > 0n ? null : 0));
    onValue(rows.length === 0 ? 0 : sumUsd(...vals));
  }, [rows, prices, onValue]);

  useEffect(() => { onCount?.(rows.length); }, [rows.length, onCount]);

  const readFailedNote = ownerKey && readFailed
    ? <div className="note" data-testid="clmm-positions-read-failed" style={{ marginTop: 28 }}>Your concentrated positions could not be read right now{rows.length > 0 ? ", so the list below may be out of date" : ""}. It will refresh on its own.</div>
    : null;
  if (!ownerKey || rows.length === 0) return readFailedNote;

  return (
    <>
    {readFailedNote}
    <section style={{ marginTop: 28 }} data-testid="clmm-positions-section">
      <div className="rowhead">
        <span className="side">Concentrated positions</span>
      </div>
      {rows.map((row) => {
        const { cfg, band, state } = row;
        const holds = holdsOf(row, prices);
        // What Collect would pay now: the fees earned so far, not only the figure the program has credited.
        const fee0 = state.earned0 ?? state.tokensOwed0, fee1 = state.earned1 ?? state.tokensOwed1;
        const owed = fee0 > 0n || fee1 > 0n;
        return (
          <div key={`${cfg.pool}:${band.lower}:${band.upper}`} className="route" style={{ marginTop: 8 }}
            data-testid={`clmm-portfolio-${band.lower}-${band.upper}`}>
            <div className="r"><span>Pool</span><b>{pairLabel(cfg.symbol0, cfg.symbol1)} · {(cfg.feePips / 10_000).toFixed(2)}%{row.extra && <span className="badge open" data-testid="clmm-portfolio-open" style={{ marginLeft: 8 }}>Open pool</span>}</b></div>
            {holds && <div className="r"><span>Holds</span><b data-testid="clmm-portfolio-holds">≈ {fmtRaw(holds.h0, cfg.decimals0)} {cfg.symbol0} + {fmtRaw(holds.h1, cfg.decimals1)} {cfg.symbol1}{holds.usd != null ? ` (${approxUsd(holds.usd)})` : ""}</b></div>}
            <div className="r"><span>Band</span><b>{fmtPrice(tickToPrice(band.lower, cfg.decimals0, cfg.decimals1))} – {fmtPrice(tickToPrice(band.upper, cfg.decimals0, cfg.decimals1))} {cfg.symbol1}/{cfg.symbol0}</b></div>
            {owed && <div className="r"><span>Uncollected fees</span><b>{fmtRaw(fee0, cfg.decimals0)} {cfg.symbol0} + {fmtRaw(fee1, cfg.decimals1)} {cfg.symbol1}</b></div>}
            <div className="r"><span /><Link href={`/clmm?pool=${cfg.pool}`} data-testid="clmm-portfolio-manage" className="liq-link">Manage<ArrowRight size={13} className="lnk-arrow" /></Link></div>
          </div>
        );
      })}
    </section>
    </>
  );
}
