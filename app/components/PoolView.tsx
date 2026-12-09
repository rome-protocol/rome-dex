"use client";

import { useCallback, useEffect, useState } from "react";
import UsdValue from "./UsdValue";
import { Tip } from "./Tooltip";
import { useActiveChain } from "@/lib/chains/store";
import { poolForTier, poolSymbols } from "@/lib/walletActions";

type PoolData = {
  reserveA: string; reserveB: string; lpSupply: string;
  feesAccruedA: string; feesAccruedB: string;
  decimalsA: number; decimalsB: number; available: boolean;
  symbolA?: string; symbolB?: string;
};

function fmtRaw(raw: string | undefined, dec: number, maxFrac = 4): string {
  if (!raw) return "—";
  try {
    const n = BigInt(raw);
    const base = 10n ** BigInt(dec);
    const whole = n / base;
    const frac = (n % base).toString().padStart(dec, "0").slice(0, maxFrac).replace(/0+$/, "");
    return frac ? `${whole}.${frac}` : `${whole}`;
  } catch { return "—"; }
}

export default function PoolView() {
  const { chain, chainId } = useActiveChain();
  const [data, setData] = useState<PoolData | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/state?chain=${encodeURIComponent(chainId)}`, { cache: "no-store" });
      setData(await r.json());
    } catch {}
  }, [chainId]);

  useEffect(() => {
    load();
    const id = setInterval(load, 15_000);
    return () => clearInterval(id);
  }, [load]);

  const syms = chain ? poolSymbols(chain) : { A: "A", B: "B" };
  const defaultPool = chain ? poolForTier(chain, null, null, []) : null; // the pool /api/state answers for: its mints are what the USD values follow
  const symA = data?.symbolA ?? syms.A;
  const symB = data?.symbolB ?? syms.B;

  return (
    <div className="card dark interactive" data-testid="pool-card">
      <p className="label">
        <span>Pool · {symA.length <= 2 ? `Token ${symA}` : symA} / {symB.length <= 2 ? `Token ${symB}` : symB} · 0.30%</span>
      </p>

      <div className="pool-stat-grid">
        <div className="pool-stat-cell">
          <div className="k">Reserve {symA}</div>
          <div className="v" data-testid="reserve-a">{fmtRaw(data?.reserveA, data?.decimalsA ?? 6)}<small> {symA}</small></div>
          <div style={{ fontSize: 13.5, color: "var(--fg3)" }}>
            <UsdValue mint={defaultPool?.mintA.toBase58()} rawAmount={data?.reserveA} decimals={data?.decimalsA ?? 6} />
          </div>
        </div>
        <div className="pool-stat-cell">
          <div className="k">Reserve {symB}</div>
          <div className="v" data-testid="reserve-b">{fmtRaw(data?.reserveB, data?.decimalsB ?? 9)}<small> {symB}</small></div>
          <div style={{ fontSize: 13.5, color: "var(--fg3)" }}>
            <UsdValue mint={defaultPool?.mintB.toBase58()} rawAmount={data?.reserveB} decimals={data?.decimalsB ?? 9} />
          </div>
        </div>
        <div className="pool-stat-cell">
          <div className="k">LP supply</div>
          <div className="v" data-testid="lp-supply"><Tip text="includes 1,000 permanently locked units" cue><span>{fmtRaw(data?.lpSupply, 6)}<small> LP</small></span></Tip></div>
        </div>
        <div className="pool-stat-cell">
          <div className="k">Fees accrued {symA}</div>
          <div className="v" data-testid="fees-accrued-a" style={{ color: "var(--up-text, #5fcc8a)" }}>
            {fmtRaw(data?.feesAccruedA, data?.decimalsA ?? 6)}<small> {symA}</small>
          </div>
        </div>
        <div className="pool-stat-cell">
          <div className="k">Fees accrued {symB}</div>
          <div className="v" data-testid="fees-accrued-b" style={{ color: "var(--up-text, #5fcc8a)" }}>
            {fmtRaw(data?.feesAccruedB, data?.decimalsB ?? 9)}<small> {symB}</small>
          </div>
        </div>
      </div>
    </div>
  );
}
