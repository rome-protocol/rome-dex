"use client";
// The token picker window, in the shape of the Rome app's: a title, a close icon, a search box
// that takes a symbol, a name or a pasted address, and a list of rows, each with the token's logo, symbol, name and short address (and
// the balance where the form shows balances). Used by every screen that chooses a token: the swap card's pills, Limit, DCA, Create pool,
// Create concentrated pool and Find a pool. A pasted address that is not in the list is read through `onPasteAddress` (the token's
// identity read), and the answer shows as one more row, or as a plain refusal.
// Every picker also has favorites (a star on each row; starred tokens are chips at the top), a short Recent list (what was picked last,
// with Clear), both kept in this browser only (lib/pickerPrefs.mjs), and a clear button in the search box.
import { useEffect, useRef, useState } from "react";
import { Dialog } from "@/components/Dialog";
import { TokenIcon } from "@/components/TokenIcon";
import { TokenTag } from "@/components/TokenTag";
import { labelSymbol } from "@/lib/tokenLabel.mjs";
import { AlertIcon, CheckIcon, ChevronDown, CloseIcon, SearchIcon } from "@/components/Icons";
import { lookupIdentity, useTokenIdentity } from "@/lib/tokenIdentity";
import { useActiveChain } from "@/lib/chains/store";
import { knownTokens } from "@/lib/knownTokens";
import { filterTokens, looksPasted } from "@/lib/tokenSearch.mjs";
import { shortMint } from "@/lib/tokenMeta.mjs";
import { clearRecent, emptyPrefs, loadPrefs, pushRecent, savePrefs, toggleFavorite } from "@/lib/pickerPrefs.mjs";

/** `verified` and `lookalikeOf` are said only while the open-pools switch is on (lib/tokenLabel.mjs): a token with `verified: false`, or a look-alike, carries a tag. */
export interface PickerToken { mint: string; symbol: string; name?: string; decimals?: number | null; verified?: boolean; lookalikeOf?: string | null }
export type PasteResult = { ok: true; token: PickerToken } | { ok: false; text: string; retry: boolean };

const TYPING_PAUSE_MS = 300;

/** The browser's storage, or null where it is blocked (reading the property itself can throw). */
function browserStorage(): Storage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
}

const StarIcon = ({ on }: { on: boolean }) => (
  <svg className="ico" width={18} height={18} viewBox="0 0 24 24" fill={on ? "currentColor" : "none"} stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="m12 3.2 2.7 5.5 6.1.9-4.4 4.3 1 6.1L12 17.1l-5.4 2.9 1-6.1L3.2 9.6l6.1-.9z" />
  </svg>
);

export function TokenPickerModal({ title = "Select token", tokens, selectedMint, onPick, onClose, onPasteAddress, balances, testid = "token-picker" }: {
  title?: string; tokens: PickerToken[]; selectedMint?: string; onPick: (t: PickerToken) => void; onClose: () => void;
  onPasteAddress?: (address: string) => Promise<PasteResult>;
  /** The balance text of a mint (already formatted), for the forms that show balances. */
  balances?: Record<string, string>; testid?: string;
}) {
  const { chainId } = useTokenIdentity({});
  const { chain } = useActiveChain();
  const [query, setQuery] = useState("");
  const [paste, setPaste] = useState<{ addr: string; state: "reading" | "done"; result?: PasteResult } | null>(null);
  const seq = useRef(0);
  const [retry, setRetry] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);

  // Favorites and recent, from this browser's storage (one key per Rome chain). A mint the chain does not know is dropped.
  type Prefs = { favorites: string[]; recent: string[] };
  const [prefs, setPrefs] = useState<Prefs>(emptyPrefs);
  // The prune checks the chain's whole token set (the DAMM tiers and the CLMM pools), not this picker's own list: every picker shares one
  // key per chain, so a picker that shows fewer tokens must not delete what the others saved.
  const knownKey = [...new Set([...(chain ? knownTokens(chain).map((t) => t.mint) : []), ...tokens.map((t) => t.mint)])].join(",");
  useEffect(() => {
    setPrefs(loadPrefs(browserStorage(), chainId, knownKey ? knownKey.split(",") : undefined));
  }, [chainId, knownKey]);
  const changePrefs = (next: typeof prefs) => { setPrefs(next); savePrefs(browserStorage(), chainId, next); };

  // lookupIdentity reads the shared store; useTokenIdentity above re-renders this component whenever the store changes.
  const named = tokens.map((t) => ({ ...t, name: t.name || (chainId ? lookupIdentity(chainId, { mint: t.mint })?.name : "") || "" }));
  const shown: PickerToken[] = filterTokens(named, query);

  const byMint = (mints: string[]) => mints.flatMap((m) => { const t = named.find((n) => n.mint === m); return t ? [t] : []; });
  const favTokens = byMint(prefs.favorites);
  const recentTokens = byMint(prefs.recent);
  // Picking records the token as recent (a pasted token the list does not carry is not recorded).
  const choose = (t: PickerToken) => {
    if (named.some((n) => n.mint === t.mint)) changePrefs(pushRecent(prefs, t.mint));
    onPick(t);
  };

  const q = query.trim();
  // A typed address is read once the person pauses (a pasted one arrives whole): no read per key, and no "nothing matches" mid-word.
  const [settled, setSettled] = useState("");
  useEffect(() => { const t = setTimeout(() => setSettled(q), TYPING_PAUSE_MS); return () => clearTimeout(t); }, [q]);
  const paused = settled === q;
  const pasted = onPasteAddress && paused && looksPasted(q) && !named.some((t) => t.mint === q) ? q : null;
  useEffect(() => {
    if (!pasted || !onPasteAddress) { seq.current++; setPaste(null); return; }
    const id = ++seq.current;
    setPaste({ addr: pasted, state: "reading" });
    void onPasteAddress(pasted).then((result) => { if (id === seq.current) setPaste({ addr: pasted, state: "done", result }); });
    // onPasteAddress is a fresh closure on every render of the caller; the address and the retry counter are what start a read
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pasted, retry]);

  // A row is the pick button and, beside it (never inside it), the favorite star: the star does not pick the row.
  const row = (t: PickerToken, tid: string, starrable = true) => {
    const fav = prefs.favorites.includes(t.mint);
    return (
      <div key={tid} className="trow-wrap" role="listitem" data-selected={t.mint === selectedMint}>
        <button type="button" className="trow" data-testid={tid} aria-pressed={t.mint === selectedMint} onClick={() => choose(t)}>
          <TokenIcon symbol={t.symbol} mint={t.mint} size={34} />
          <span className="trow-id">
            <span className="trow-sym">{labelSymbol(t.symbol, t.mint, t.lookalikeOf)}<TokenTag facts={t} testid={`token-tag-${t.symbol}`} /></span>
            <span className="trow-name">{t.name && t.name !== t.symbol ? t.name : " "}</span>
          </span>
          <span className="trow-end">
            {balances?.[t.mint] != null && <span className="trow-bal mono" data-testid={`${tid}-balance`}>{balances[t.mint]}</span>}
            <span className="trow-addr mono">{shortMint(t.mint)}</span>
          </span>
          {t.mint === selectedMint && <CheckIcon size={16} className="trow-tick" />}
        </button>
        {starrable && (
          <button type="button" className="tstar" data-testid={`token-star-${t.symbol}`} aria-pressed={fav} aria-label={fav ? "Remove from favorites" : "Add to favorites"}
            onClick={() => changePrefs(toggleFavorite(prefs, t.mint))}><StarIcon on={fav} /></button>
        )}
      </div>
    );
  };
  const chip = (t: PickerToken, kind: "fav" | "recent") => (
    <button key={t.mint} type="button" className="tchip" data-testid={`token-${kind}-${t.symbol}`} onClick={() => choose(t)}>
      <TokenIcon symbol={t.symbol} mint={t.mint} size={20} /><span>{t.symbol}</span>
    </button>
  );

  const pastedResult = paste?.state === "done" ? paste.result : undefined;
  return (
    <Dialog title={title} onClose={onClose} testid={testid} closeTestid={`${testid}-close`}>
      <label className="tsearch">
        <SearchIcon size={16} />
        <input ref={searchRef} data-testid="token-search" data-autofocus aria-label="Search tokens" autoComplete="off" spellCheck={false}
          placeholder={onPasteAddress ? "Name, symbol or address" : "Name or symbol"}
          value={query} onChange={(e) => setQuery(e.target.value)} />
        {query && <button type="button" className="tsearch-x" data-testid="token-search-clear" aria-label="Clear search" onClick={() => { setQuery(""); searchRef.current?.focus(); }}><CloseIcon size={14} /></button>}
      </label>
      {!q && favTokens.length > 0 && (
        <div className="tquick" data-testid="token-favorites" role="group" aria-label="Favorites">
          <div className="tchips">{favTokens.map((t) => chip(t, "fav"))}</div>
        </div>
      )}
      {!q && recentTokens.length > 0 && (
        <div className="tquick" data-testid="token-recent" role="group" aria-label="Recent">
          <div className="tquick-head">
            <span className="tquick-label">Recent</span>
            <button type="button" className="tquick-clear" data-testid="token-recent-clear" onClick={() => { changePrefs(clearRecent(prefs)); searchRef.current?.focus(); }}>Clear</button>
          </div>
          <div className="tchips">{recentTokens.map((t) => chip(t, "recent"))}</div>
        </div>
      )}
      <div className="tlist" data-testid="token-list" role="list">
        {shown.map((t) => row(t, `token-row-${t.symbol}`))}
        {paste?.state === "reading" && <div className="tnote" data-testid="token-reading" role="status">Reading the token…</div>}
        {pastedResult?.ok && row(pastedResult.token, "token-row-pasted", false)}
        {pastedResult && !pastedResult.ok && (
          <div className="tnote tnote-bad" data-testid="token-paste-error" role="alert">
            <AlertIcon size={16} />
            <span>{pastedResult.text}{pastedResult.retry && <> <button type="button" className="chip" data-testid="token-paste-retry" onClick={() => setRetry((n) => n + 1)}>Try again</button></>}</span>
          </div>
        )}
        {!shown.length && !pasted && paused && <div className="tnote" data-testid="token-empty">{onPasteAddress ? "No token matches. Paste its address to add it." : "No token matches that."}</div>}
      </div>
    </Dialog>
  );
}

/** The token chip beside an amount box or in a form: the mark, the symbol and a chevron. It opens the picker. Before a token is chosen, "Select token". */
export function TokenButton({ token, onClick, testid, ariaLabel, disabled = false, block = false, label }: {
  token: { symbol: string; mint: string } | null; onClick: () => void; testid: string; ariaLabel: string; disabled?: boolean; block?: boolean;
  /** What the chip says instead of the symbol (a test pool's "Token A"). */ label?: string;
}) {
  const has = !!token?.symbol;
  return (
    <button type="button" className={`tbtn${has ? "" : " tbtn-empty"}${block ? " tbtn-block" : ""}`} data-testid={testid} aria-label={has ? `${ariaLabel}: ${token!.symbol}` : ariaLabel}
      aria-haspopup="dialog" disabled={disabled} onClick={onClick}>
      {has ? <><TokenIcon symbol={token!.symbol} mint={token!.mint} size={26} /><span className="tbtn-sym">{label ?? token!.symbol}</span></> : <span className="tbtn-sym">Select token</span>}
      <ChevronDown size={14} className="tbtn-chev" />
    </button>
  );
}
