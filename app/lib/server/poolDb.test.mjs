import { test } from "node:test";
import assert from "node:assert/strict";
import { createDbAccountReader } from "./poolDb.mjs";
import { SnapshotUnavailableError, chainPoolKeys } from "./poolSnapshot.mjs";
import { normalizeChains } from "../chains/core.mjs";

const fake = (rows, seen = []) => async (text, params) => { seen.push({ text, params }); return { rows }; };

test("answers in key order with the bytes and when each was read; one query for all keys", async () => {
  const seen = [];
  const read = createDbAccountReader(fake([
    { address: "B", data: Buffer.from([2]), read_at: 2000 },
    { address: "A", data: Buffer.from([1, 1]), read_at: 1000 },
  ], seen));
  const got = await read(["A", "B"]);
  assert.deepEqual(got.map((g) => [[...g.data], g.readAt]), [[[1, 1], 1000], [[2], 2000]]);
  assert.equal(seen.length, 1);
  assert.match(seen[0].text, /FROM pool_accounts WHERE address = ANY\(\$1::text\[\]\)/);
  assert.deepEqual(seen[0].params, [["A", "B"]]);
});

test("a row with NULL data is an account that does not exist: data null, readAt kept", async () => {
  const read = createDbAccountReader(fake([{ address: "A", data: null, read_at: "1500" }]));
  assert.deepEqual(await read(["A"]), [{ data: null, readAt: 1500 }]);
});

test("a key with no row is a SnapshotUnavailableError; a query error is thrown as it is", async () => {
  const read = createDbAccountReader(fake([{ address: "A", data: Buffer.from([1]), read_at: 1 }]));
  await assert.rejects(read(["A", "B"]), (e) => e instanceof SnapshotUnavailableError && e.message === "Pool data is not in the database yet. Try again in a moment.");
  const down = createDbAccountReader(async () => { throw new Error("connection refused"); });
  await assert.rejects(down(["A"]), /connection refused/);
});

test("a bad CLMM address in the chains file does not make the chain's read refuse: the site asks only for keys the indexer reads", async (t) => {
  t.mock.method(console, "warn", () => {});
  const K = ["So11111111111111111111111111111111111111112", "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", "Bi3veaLpRmVwtkDE7ERWsPkfZEPydZcr3x7dTRDmuUHw", "2krxPtrJCAghMFFn8roLm7cUxXHG242k7bgVHZBwPSvK"];
  const [chain] = normalizeChains({ chains: [{
    chainId: "1", name: "X", evmRpc: "e", solanaRpc: "s", explorerBase: "x", romeEvmProgramId: "R",
    dex: { dexProgram: "D", tiers: [{ swapState: K[0], vaultA: K[1], vaultB: K[2], poolMint: K[3] }] },
    clmm: { program: "P", router: "0x1", pools: [{ pool: "BAD", vault0: K[1], vault1: K[2] }] },
  }] });
  const rows = K.map((address) => ({ address, data: Buffer.from([1]), read_at: 5 })); // the indexer never wrote a row for "BAD"
  const got = await createDbAccountReader(fake(rows))(chainPoolKeys(chain));
  assert.equal(got.length, 4);
});

test("optional keys (an open pool's accounts): a key with no row is null, not a failure; a key not named optional still fails", async () => {
  const read = createDbAccountReader(fake([{ address: "A", data: Buffer.from([1]), read_at: 7 }]));
  const got = await read(["A", "B"], { optional: new Set(["B"]) });
  assert.deepEqual([...got[0].data], [1]);
  assert.equal(got[1], null);
  await assert.rejects(read(["A", "C"], { optional: new Set(["B"]) }), (e) => e instanceof SnapshotUnavailableError);
});
