import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The per-chain switch as the server applies it: a "preparing" chain is neither
// listed by readChains nor resolvable by resolveChain.
const chain = (id, extra = "") => `  - chainId: "${id}"
    name: C${id}
    evmRpc: https://evm/
    solanaRpc: https://sol/
    explorerBase: https://x/tx
    romeEvmProgramId: RPT1
    dex: { dexProgram: P1, tiers: [] }
${extra}`;

test("readChains lists only live chains and resolveChain throws for a preparing one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "chains-server-test-"));
  const file = join(dir, "chains.yaml");
  writeFileSync(file, `chains:\n${chain("200010")}${chain("210000", "    status: preparing\n")}`);
  const prev = process.env.CHAINS_CONFIG_FILE;
  process.env.CHAINS_CONFIG_FILE = file;
  try {
    const { readChains, resolveChain } = await import("./server.mjs");
    assert.deepEqual(readChains().map((c) => c.chainId), ["200010"]);
    assert.equal(resolveChain("200010").chainId, "200010");
    assert.throws(() => resolveChain("210000"), /unknown chain/);
  } finally {
    if (prev === undefined) delete process.env.CHAINS_CONFIG_FILE; else process.env.CHAINS_CONFIG_FILE = prev;
    rmSync(dir, { recursive: true });
  }
});

test("readChains drops a CLMM pool with a bad address and counts it in the metrics, per chain", async (t) => {
  t.mock.method(console, "warn", () => {});
  const dir = mkdtempSync(join(tmpdir(), "chains-server-test-"));
  const file = join(dir, "chains.yaml");
  writeFileSync(file, `chains:\n${chain("200011", "    clmm: { program: PC, pools: [{ pool: BAD, vault0: BAD, vault1: BAD }] }\n")}`);
  const prev = process.env.CHAINS_CONFIG_FILE;
  process.env.CHAINS_CONFIG_FILE = file;
  try {
    const { readChains } = await import("./server.mjs?bad-keys");
    const { renderMetrics } = await import("../server/appMetrics.mjs");
    assert.deepEqual(readChains()[0].clmm.pools, []);
    assert.ok(renderMetrics().includes('rome_dex_config_entries_dropped{chain="200011"} 1'));
  } finally {
    if (prev === undefined) delete process.env.CHAINS_CONFIG_FILE; else process.env.CHAINS_CONFIG_FILE = prev;
    rmSync(dir, { recursive: true });
  }
});
