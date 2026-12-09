// Runs once when the server starts (`next start` and `next dev`). It starts the pool snapshot loops so the first page
// view finds a snapshot already there, and /api/health can tell a stale snapshot from a missing one. Only in the
// Node.js runtime: the loops use timers and the Solana client. The Node-only code lives in instrumentation-node.ts and
// is imported inside this `if` so the edge build never compiles it (an early `return` is not enough: `next dev` then
// fails every page on `node:fs`).
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startSnapshotsAtBoot, startIndexerLagAtBoot } = await import("./instrumentation-node");
    await startSnapshotsAtBoot();
    await startIndexerLagAtBoot();
  }
}
