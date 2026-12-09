// poolsAnswer.mjs — how the app reads the server's /api/pools answer.
// The server answers {ok:true,pools:[...]} when it has data, and may answer
// HTTP 503 {ok:false,error} before its first data, or 500 on failure. Anything
// that is not a clean ok:true with a pools list is an error, and the next clean
// answer clears it.

/** `status` = HTTP status; `body` = parsed JSON or null (unparseable). */
export function interpretPoolsAnswer(status, body) {
  if (status === 200 && body && body.ok !== false && Array.isArray(body.pools)) {
    return { ok: true, pools: body.pools };
  }
  // The server's own error text is never shown: it can be any thrown message. One fixed sentence per state.
  if (status === 503) return { ok: false, error: "Pool data is not ready yet. Trying again shortly." };
  return { ok: false, error: "Pool data is not available right now." };
}

/** Next hook state after an answer. Pools keep the last good list on an error;
 *  a good answer replaces the list and clears the error. */
export function nextPoolsState(prev, answer) {
  return answer.ok
    ? { pools: answer.pools, error: null }
    : { pools: prev.pools, error: answer.error };
}

/** The sentence above the pools table: ours, never the server's. With a list already on screen it says the list may be old. */
export function poolsErrorText(hasPools, error) {
  if (!hasPools) return error;
  return /reach the network/i.test(error) ? `Pools may be out of date. ${error}` : "Pools may be out of date. Trying again shortly.";
}
