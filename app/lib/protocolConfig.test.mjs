import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { decodeProtocolConfig, createFeeDue, createConfigFromAccount, PROTOCOL_CONFIG_LEN, PROTOCOL_CONFIG_LEN_V1 } from "./protocolConfig.mjs";

// The Rust-generated golden vector: admin 0x09.., pending 0x08.., treasury 0x07.., mode 0, fee 1,000,000,000.
const golden = Buffer.from(fs.readFileSync(new URL("../../contracts/test/vectors/dex_protocol_config.hex", import.meta.url), "utf8").trim().slice(2), "hex");

test("the golden vector is 106 bytes and decodes with the fee", () => {
  assert.equal(golden.length, PROTOCOL_CONFIG_LEN);
  const c = decodeProtocolConfig(golden);
  assert.equal(c.isInitialized, true);
  assert.deepEqual([...c.admin], Array(32).fill(9));
  assert.deepEqual([...c.treasury], Array(32).fill(7));
  assert.equal(c.poolCreationMode, 0);
  assert.equal(c.createFeeLamports, 1_000_000_000n);
});

test("a 98-byte account reads fee 0 and the same head", () => {
  const v1 = golden.subarray(0, PROTOCOL_CONFIG_LEN_V1);
  const c = decodeProtocolConfig(v1);
  assert.equal(c.createFeeLamports, 0n);
  assert.deepEqual([...c.admin], Array(32).fill(9));
  assert.equal(c.isInitialized, true);
});

test("data shorter than the head is not a config", () => {
  assert.equal(decodeProtocolConfig(golden.subarray(0, 97)), null);
  assert.equal(decodeProtocolConfig(null), null);
});

test("an uninitialized (zeroed) account is not initialized", () => {
  assert.equal(decodeProtocolConfig(Buffer.alloc(106)).isInitialized, false);
});

test("the fee reads little-endian across all 8 bytes", () => {
  const d = Buffer.from(golden);
  d.writeBigUInt64LE(0x0102030405060708n, 98);
  assert.equal(decodeProtocolConfig(d).createFeeLamports, 0x0102030405060708n);
});

test("createFeeDue: 0 when the fee is 0 or the payer is the admin", () => {
  const admin = new Uint8Array(32).fill(9), other = new Uint8Array(32).fill(1);
  assert.equal(createFeeDue({ feeLamports: 1_000_000_000n, payer: other, admin }), 1_000_000_000n);
  assert.equal(createFeeDue({ feeLamports: 1_000_000_000n, payer: admin, admin }), 0n);
  assert.equal(createFeeDue({ feeLamports: 0n, payer: other, admin }), 0n);
});

test("createConfigFromAccount: absent, foreign-owned and uninitialized configs carry no fee", () => {
  const program = new Uint8Array(32).fill(5);
  assert.deepEqual(createConfigFromAccount(null, program), { feeLamports: 0n, admin: null });
  assert.deepEqual(createConfigFromAccount({ owner: new Uint8Array(32).fill(6), data: golden }, program), { feeLamports: 0n, admin: null });
  assert.deepEqual(createConfigFromAccount({ owner: program, data: Buffer.alloc(106) }, program), { feeLamports: 0n, admin: null });
  const live = createConfigFromAccount({ owner: program, data: golden }, program);
  assert.equal(live.feeLamports, 1_000_000_000n);
  assert.deepEqual([...live.admin], Array(32).fill(9));
});
