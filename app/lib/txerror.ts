// txerror.ts — turn raw wallet/RPC errors into safe, human status.
// Two jobs: (1) detect a user-cancelled wallet prompt so we show a calm
// "cancelled" rather than a scary error; (2) extract a short reason from the
// giant ethers/RPC/mollusk error blobs so the UI never renders a wall of JSON.

import { isStillConfirming, isFailedOnChain, CONFIRMING_TEXT, SETUP_CONFIRMING_TEXT, failedText } from "./txWait.mjs";
import { isGasEstimateError, redactRpcUrls } from "./gasEstimate.mjs";
import { isRpcReadError } from "./rpcRead.mjs";
import { isTxExpired, EXPIRED_MESSAGE } from "./solConfirm.mjs";
import { failureText, notSentText } from "./swapErrors.mjs";
import { solanaErrorText } from "./solErrors.mjs";

export type TxAction = "swap" | "deposit" | "withdrawal" | "creation";

export interface TxStatusInfo {
  cancelled: boolean;
  message: string;
  /** Set when the transaction WAS sent but we stopped waiting: it may still
   *  land, so the screen must link it and never say it failed. */
  confirming?: { txHash: string };
}

// EVM wallet (EIP-1193) user-rejection: code 4001; ethers v6: "ACTION_REJECTED".
// Solana wallets: throw with "User rejected"/"rejected the request".
function isUserCancel(e: unknown): boolean {
  const any = e as { code?: unknown; message?: unknown } | null;
  const code = any?.code;
  if (code === 4001 || code === "ACTION_REJECTED") return true;
  const msg = String(any?.message ?? e ?? "");
  return /user rejected|user denied|rejected the request|request rejected|user cancel/i.test(msg);
}

// Pull a human reason out of the noisy blob. Prefers an on-chain revert reason,
// then a mollusk failure code, then a JSON-RPC message, else a short generic.
function extractReason(e: unknown): string {
  const raw = typeof e === "string" ? e : (e as { message?: string })?.message ?? String(e);

  // A precompile the EVM lane called doesn't implement the method — a lane
  // capability gap, not a user mistake. Recommend the lane that can do it.
  if (/unimplemented[\s\S]*method is not supported by \w*Program/i.test(raw)) {
    return "This action isn't available from an EVM wallet yet. Nothing moved. Try it with a Solana wallet.";
  }

  // On-chain program failure surfaced by the proxy, e.g.
  // "mollusk error: Failure(InvalidAccountData) [program 6uGAEN…]" or Failure(Custom(1)).
  const mollusk = raw.match(/Failure\((?:Custom\((\d+)\)|([A-Za-z0-9]+))\)/);
  if (mollusk) return `On-chain check failed: ${humanizeMollusk(mollusk[1] != null ? `Custom${mollusk[1]}` : mollusk[2])}`;

  const reverted = raw.match(/execution reverted:?\s*([^"'{}\n]+?)(?:["'{]|$)/i);
  if (reverted && reverted[1].trim() && !/SimulateTransactionError/i.test(reverted[1])) {
    return `Reverted: ${reverted[1].trim().slice(0, 140)}`;
  }

  // Nested JSON-RPC message
  const rpcMsg = raw.match(/"message"\s*:\s*"([^"]+)"/);
  if (rpcMsg) return trimReason(rpcMsg[1]);

  const short = (e as { shortMessage?: string })?.shortMessage;
  if (short) return trimReason(short);

  return trimReason(raw);
}

function humanizeMollusk(code: string): string {
  const map: Record<string, string> = {
    InvalidAccountData: "an account isn't set up yet, so try again",
    ExceededSlippage: "price moved past your slippage limit",
    // SwapError::AlreadyInUse — a create aimed at a pool that already exists.
    // Refused before any asset moves; nothing was transferred.
    Custom0: "this pool already exists — add liquidity to it instead (use Find a pool)",
    Custom1: "not enough token balance (or the price moved out of range)",
    Custom4: "insufficient balance or allowance",
    // SwapError::EmptySupply — a zero starting amount on one side.
    Custom6: "both starting amounts must be above zero",
    // SwapError::PoolCreationNotConfigured / PoolCreationRestricted
    // (program/src/error.rs) — the two named CreatePool refusals.
    Custom37: "pool creation isn't configured yet on this chain",
    Custom38: "pool creation is currently restricted to the chain admin",
    // SwapError::VaultMintMismatch / SourceMintMismatch.
    Custom44: "a vault at this pool's address holds a different token — this address can't be used",
    Custom45: "the account paying the starting amount holds a different token",
    // SwapError::VaultNotCanonical / UnsupportedMintExtension / FeeTierMismatch
    // — the remaining named CreatePool refusals.
    Custom46: "a vault at this pool's address is not the canonical one — this address can't be used",
    Custom47: "one of these tokens uses a token feature this DEX doesn't support",
    Custom48: "this fee tier isn't one this DEX offers, or its fee split is wrong — refresh the app and pick 0.05%, 0.30% or 1.00%",
    Custom49: "this would remove the pool's last liquidity. Leave a small amount in the pool",
    // SwapError::UnsortedMints — the app sorts the pair itself, so this only shows for a hand-built create.
    Custom50: "the two tokens must be in the pool's order (lower address first)",
    // SwapError::CreateFeeAboveMax — the live fee is above the one the person was shown.
    Custom51: "the pool creation fee changed. Check the fee and try again",
  };
  return map[code] ?? code;
}

function trimReason(s: string): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > 160 ? one.slice(0, 157) + "…" : one;
}

/** The one helper components call in a catch: safe, short, cancel-aware.
 *  `setupLanded` = how many setup transactions (token account, approval) already landed before this
 *  failure: the text then says so instead of claiming nothing happened. */
export function toTxStatus(e: unknown, opts: { setupLanded?: number; action?: TxAction } = {}): TxStatusInfo {
  const setupLanded = opts.setupLanded ?? 0;
  const action = opts.action ?? "swap";
  const r = toTxStatusRaw(e, setupLanded, action);
  // Whatever the network said, an RPC address or key never reaches the screen.
  const message = redactRpcUrls(r.message);
  // A still-confirming notice already tells its own story; every other failure after setup gets the setup sentence.
  if (r.confirming || setupLanded === 0) return { ...r, message };
  return { ...r, message: failureText({ base: message, cancelled: r.cancelled, setupLanded, action }) };
}

function toTxStatusRaw(e: unknown, setupLanded = 0, action: TxAction = "swap"): TxStatusInfo {
  if (isUserCancel(e)) return { cancelled: true, message: "Transaction cancelled. No changes made." };
  // The wallet added the network but stayed on its old one (walletActions ensureEvmNetwork): nothing was sent.
  if ((e as { code?: unknown } | null)?.code === "WRONG_NETWORK") return { cancelled: false, message: `${(e as Error).message} No changes made.` };
  // Sent, but not confirmed within the wait: not a failure.
  if (isStillConfirming(e)) {
    const setup = (e as { setup?: boolean }).setup === true;
    return {
      cancelled: false,
      message: setup ? SETUP_CONFIRMING_TEXT : CONFIRMING_TEXT,
      confirming: { txHash: (e as { txHash: string }).txHash },
    };
  }
  // Solana: the blockhash passed and the transaction never landed. It cannot land any more.
  if (isTxExpired(e)) return { cancelled: false, message: EXPIRED_MESSAGE };
  // A read failed before the main transaction was sent (a setup step may have landed; setupLanded says so).
  if (isRpcReadError(e)) {
    return { cancelled: false, message: setupLanded > 0 ? `${notSentText(action)} because the network could not be read. Try again in a moment.` : "The network could not be read, so nothing was sent. Try again in a moment." };
  }
  // Always log the raw error so the true cause is in the console even when we
  // can only surface a short, generic message to the UI.
  if (typeof console !== "undefined") console.error("[rome-dex] tx error:", redactRpcUrls(String((e as { message?: string })?.message ?? e)), (e as { code?: unknown })?.code);
  // GUIDE: a deliberate pre-flight stop with a recommended action — nothing was
  // submitted. Surface the guidance verbatim, never as a scary revert.
  const rawMsg = typeof e === "string" ? e : ((e as { message?: string })?.message ?? "");
  const guide = rawMsg.match(/GUIDE:\s*([\s\S]+)/);
  if (guide) return { cancelled: false, message: guide[1].replace(/\s+/g, " ").trim() };
  // The cost estimate failed, so nothing was sent.
  if (isGasEstimateError(e)) {
    const detail = (e as { detail?: string }).detail ?? "";
    const why = detail ? extractReason(detail) : "";
    const lead = setupLanded > 0 ? notSentText(action) : "Nothing was sent";
    return { cancelled: false, message: `${lead}: the network could not estimate this transaction${why ? ` (${why})` : ""}. Refresh and try again.` };
  }
  // The network ran it and it did not go through. Checked before extractReason:
  // ethers' own error text carries a detail block that the reason regexes
  // would pick up as if it were a revert reason.
  if (isFailedOnChain(e)) {
    return { cancelled: false, message: failedText((e as { reason?: string | null }).reason ?? "") };
  }
  // A Solana-lane failure (the network's program error codes, the wallet's balance refusal): a plain sentence.
  // The raw text is already in the console (logged above), never on the screen.
  const sol = solanaErrorText({ ...(e as { simulation?: { logs?: string[]; err?: unknown } })?.simulation, message: rawMsg });
  if (sol) return { cancelled: false, message: sol };
  const reason = extractReason(e);
  if (reason && reason.trim()) return { cancelled: false, message: reason };
  // Never render an empty box (standing rule). Some wallet/RPC errors carry an
  // empty message; fall back to the error's name/type + a console pointer.
  const name = (e as { name?: string } | null)?.name;
  return {
    cancelled: false,
    message: `Something went wrong${name && name !== "Error" ? ` (${name})` : ""}. See the browser console for details.`,
  };
}
