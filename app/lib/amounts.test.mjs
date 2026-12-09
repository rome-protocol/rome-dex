import { test } from "node:test";
import assert from "node:assert/strict";
import { parseHuman, fmtPlain, fmtShort, fmtSig } from "./amounts.mjs";

test("parseHuman: plain, decimals, and grouping commas", () => {
  assert.equal(parseHuman("1", 6), 1_000_000n);
  assert.equal(parseHuman("0.5", 9), 500_000_000n);
  assert.equal(parseHuman(".5", 6), 500_000n);
  assert.equal(parseHuman("5.", 6), 5_000_000n);
  assert.equal(parseHuman("1,234.5", 6), 1_234_500_000n);
  assert.equal(parseHuman("1,234,567", 0), 1_234_567n);
  assert.equal(parseHuman(" 1 000 ", 6), 1_000_000_000n);
});

test("parseHuman: too many decimals are cut, junk and empty are null", () => {
  assert.equal(parseHuman("0.1234567", 6), 123_456n);
  assert.equal(parseHuman("", 6), null);
  assert.equal(parseHuman(".", 6), null);
  assert.equal(parseHuman("abc", 6), null);
  assert.equal(parseHuman("1.2.3", 6), null);
  assert.equal(parseHuman("-1", 6), null);
  assert.equal(parseHuman(undefined, 6), null);
});

test("fmtPlain: no commas at 1,000 and above, every decimal, trailing zeros trimmed", () => {
  assert.equal(fmtPlain(1_234_567_890n, 6), "1234.56789");
  assert.equal(fmtPlain(5_000_000_000n, 6), "5000");
  assert.equal(fmtPlain(1_000_000_000_000_000n, 9), "1000000");
  assert.equal(fmtPlain(123_456_789n, 9), "0.123456789");
  assert.equal(fmtPlain(1n, 9), "0.000000001");
});

test("fmtPlain: zero, zero decimals, strings, bad input", () => {
  assert.equal(fmtPlain(0n, 6), "0");
  assert.equal(fmtPlain(0n, 9), "0");
  assert.equal(fmtPlain(42n, 0), "42");
  assert.equal(fmtPlain("1500000", 6), "1.5");
  assert.equal(fmtPlain("", 6), "");
  assert.equal(fmtPlain(null, 6), "");
  assert.equal(fmtPlain("x", 6), "");
});

test("fmtPlain then parseHuman is the identity at any size and decimals (Max at >= 1,000 and 9 decimals)", () => {
  for (const dec of [0, 6, 9, 18]) {
    for (const raw of [0n, 1n, 999n, 1_000n * 10n ** BigInt(dec), 123_456_789_123_456_789n]) {
      assert.equal(parseHuman(fmtPlain(raw, dec), dec), raw, `${raw} @${dec}`);
    }
  }
});

test("fmtShort: floors a balance and rounds a cost up, ungrouped", () => {
  assert.equal(fmtShort(1_234_567_891n, 9, 6, "down"), "1.234567");
  assert.equal(fmtShort(1_234_567_891n, 9, 6, "up"), "1.234568");
  assert.equal(fmtShort(1_000_000_000n, 9, 6, "up"), "1");
  assert.equal(fmtShort(1n, 18, 6, "up"), "0.000001");
  assert.equal(fmtShort(1n, 18, 6, "down"), "0");
  assert.equal(fmtShort(5_000_000_000n, 6), "5000");
  assert.equal(fmtShort(null, 6), "—");
});

test("fmtSig: at most 6 significant digits, rounded down", () => {
  assert.equal(fmtSig(626_578_036n, 9), "0.626578");
  assert.equal(fmtSig(1_999_992n, 9), "0.00199999");
  assert.equal(fmtSig(5n, 9), "0.000000005");
  assert.equal(fmtSig(12_345_678_901n, 9), "12.3456");
  assert.equal(fmtSig(123_456_789_000_000n, 9), "123456");
  assert.equal(fmtSig(2_000_000n, 6), "2");
  assert.equal(fmtSig(0n, 6), "0");
  assert.equal(fmtSig(null, 6), "");
});

test("fmtSig round up: an amount that will be taken never shows less than it is", () => {
  assert.equal(fmtSig(2_123_457n, 6, 6, "up"), "2.12346"); // 2.123457 -> 2.12346, never 2.12345
  assert.equal(fmtSig(2_123_450n, 6, 6, "up"), "2.12345"); // nothing cut: unchanged
  assert.equal(fmtSig(626_578_036n, 9, 6, "up"), "0.626579");
  assert.equal(fmtSig(999_999_999n, 9, 6, "up"), "1");
  assert.equal(fmtSig(21_550_502_741n, 6, 6, "up"), "21550.6"); // whole digits are never cut
  assert.equal(fmtSig(50_000_001n, 9, 6, "up"), "0.0500001"); // zeros inside the cut keep their place: never 0.06
  assert.equal(fmtSig(1_000_001n, 6, 6, "up"), "1.00001"); // never 2
  assert.equal(fmtSig(100_000_000_001n, 9, 6, "up"), "100.001"); // never 101
});

test("fmtSig: a small output of the inline trade never reads 0 (71,931 raw of a 9-decimal token)", () => {
  assert.equal(fmtSig(71_931n, 9), "0.000071931");
  assert.equal(fmtSig(35_965n, 9), "0.000035965"); // the 0.5% slippage minimum
  assert.equal(fmtSig(1n, 9), "0.000000001");
});
