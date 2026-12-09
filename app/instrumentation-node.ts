// Node.js-only half of instrumentation.ts: starts the pool snapshot loops at boot.
export async function startSnapshotsAtBoot() {
  try {
    const { startAllSnapshots } = await import("./lib/chain");
    startAllSnapshots();
  } catch (e) {
    // A broken chain file must not stop the server: /api/health reports the missing snapshot.
    const { safeErrorMessage } = await import("./lib/server/solanaRpc.mjs");
    console.error(`[pool-snapshot] could not start: ${safeErrorMessage(e)}`);
  }
}

/** Starts the indexer-lag watcher so /api/metrics has a lag to report. Does nothing without ROME_DEX_DATABASE_URL. */
export async function startIndexerLagAtBoot() {
  try {
    (await import("./lib/server/indexerLag.mjs")).startIndexerLagWatcher();
  } catch (e) {
    const { safeErrorMessage } = await import("./lib/server/solanaRpc.mjs");
    console.error(`[indexer-lag] could not start: ${safeErrorMessage(e)}`);
  }
}
