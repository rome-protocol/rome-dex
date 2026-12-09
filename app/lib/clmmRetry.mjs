// clmmRetry.mjs: a CLMM swap prepared from a quote can fail with InvalidTickArraySequence (clmm custom error 5) when a tick array
// the swap now needs was created after the quote was read (clmm/README.md, "One cost of that rule"). Re-read, re-quote and rebuild once.
import { failedProgramFromLogs } from "./solErrors.mjs";

const INVALID_TICK_ARRAY_SEQUENCE = 5;
const FAILED = /Program (\S+) failed: custom program error: 0x([0-9a-fA-F]+)/;
const BARE = /custom program error: 0x([0-9a-fA-F]+)/;
// The EVM lane: the Rome proxy reports a failed CPI through its emulator, as in `Failure(Custom(5)) [program <id>]`.
const MOLLUSK = /Failure\(Custom\((\d+)\)\)\s*\[program (\w+)/;
// The Solana lane, a landed failure: waitForLanding throws `transaction failed: {"InstructionError":[i,{"Custom":5}]}`, with no program named.
const LANDED = /"InstructionError":\[\d+,\{"Custom":(\d+)\}\]/;

/** True when `e` (a simulation, an estimate or a send failure) is error 5 of the CLMM program. A bare code with no program named counts (the Solana lane's landed failure names none): the retry is bounded to one, and a landed failure moved nothing.
 *  On the EVM lane only a failure the proxy reports before the swap lands carries the code; a TxFailedError after landing carries none and is not retried. */
export function isInvalidTickArraySequence(e, clmmProgram) {
  const f = failedProgramFromLogs(e?.simulation?.logs);
  if (f) return f.programId === clmmProgram && f.code === INVALID_TICK_ARRAY_SEQUENCE;
  const text = `${e?.message ?? ""}\n${e?.detail ?? ""}`;
  const m = text.match(FAILED);
  if (m) return m[1] === clmmProgram && parseInt(m[2], 16) === INVALID_TICK_ARRAY_SEQUENCE;
  const mo = text.match(MOLLUSK);
  if (mo) return mo[2] === clmmProgram && Number(mo[1]) === INVALID_TICK_ARRAY_SEQUENCE;
  const b = text.match(BARE);
  if (b) return parseInt(b[1], 16) === INVALID_TICK_ARRAY_SEQUENCE;
  const l = text.match(LANDED);
  return !!l && Number(l[1]) === INVALID_TICK_ARRAY_SEQUENCE;
}

/** prepare() reads the pool and arrays and returns the quote plus what send needs ({ amountOut, ... }); send(prepared) sends it.
 *  On error 5 it prepares and sends once more, keeping `minOut`; a new quote below it stops with the slippage text and sends nothing. */
export async function sendWithTickArrayRetry({ clmmProgram, minOut, prepare, send }) {
  try {
    return await send(await prepare());
  } catch (e) {
    if (!isInvalidTickArraySequence(e, clmmProgram)) throw e;
  }
  const again = await prepare();
  if (again.amountOut < minOut) throw new Error("GUIDE: The price moved past your slippage limit while the swap was rebuilt, so it was not sent again. Refresh the page or change the amount for a new quote.");
  return send(again);
}
