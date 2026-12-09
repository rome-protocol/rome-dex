// `npm run dev:stub`: the stub Solana RPC plus `next dev`, with SOLANA_RPC_PAID and every chain's solanaRpc pointing at the stub, so
// nothing local reads from Helius or the in-house node. DEV_PORT (default 3200) is the app port; STUB_PORT (default: any free port) the stub's.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { startStub, stubChainsYaml } from "./solana-stub.mjs";

const devPort = String(Number(process.env.DEV_PORT) || 3200);
const server = await startStub({ port: Number(process.env.STUB_PORT) || 0 });
const url = `http://127.0.0.1:${server.address().port}`;
const chainsFile = path.join(os.tmpdir(), `rome-dex-stub-chains-${devPort}.yaml`);
fs.writeFileSync(chainsFile, stubChainsYaml(url));
console.log(`[dev-stub] Solana stub on ${url}; app on port ${devPort}`);

// Nothing the server does may leave this machine: scripts/offline-guard.mjs is preloaded into the dev server (and every process it starts) and makes a request to any
// other host throw. E2E_OUTSIDE_LOG (set by the e2e config) collects what it refused, for the run's teardown to fail on; it starts empty here.
const guard = pathToFileURL(path.resolve(path.dirname(new URL(import.meta.url).pathname), "offline-guard.mjs")).href;
const outsideLog = process.env.E2E_OUTSIDE_LOG;
if (outsideLog) { fs.mkdirSync(path.dirname(outsideLog), { recursive: true }); fs.writeFileSync(outsideLog, ""); }
const next = spawn(process.execPath, [path.resolve("node_modules/next/dist/bin/next"), "dev", "-p", devPort], {
  stdio: "inherit",
  env: { ...process.env, SOLANA_RPC_PAID: url, CHAINS_CONFIG_FILE: chainsFile, E2E_OFFLINE_GUARD: "1", NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --import=${guard}`.trim() },
});
const stop = (code) => { server.close(); fs.rmSync(chainsFile, { force: true }); process.exit(code ?? 0); };
next.on("exit", (code) => stop(code));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { next.kill(sig); setTimeout(() => stop(0), 2000).unref(); });
