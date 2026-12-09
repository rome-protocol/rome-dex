import { test } from "node:test";
import assert from "node:assert/strict";
import { standardWalletFor, safeWalletIcon, standardWalletIcon } from "./solWalletMatch.mjs";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const SVG = "data:image/svg+xml;base64,PHN2Zy8+";

test("matches each injected wallet to its registered wallet by name", () => {
  const list = [{ name: "Backpack", icon: SVG }, { name: "Phantom", icon: PNG }, { name: "Solflare", icon: SVG }];
  assert.equal(standardWalletFor("phantom", list)?.icon, PNG);
  assert.equal(standardWalletFor("solflare", list)?.name, "Solflare");
  assert.equal(standardWalletFor("backpack", list)?.name, "Backpack");
});

test("matching ignores case and extra words, and skips a wallet that lists no Solana chain", () => {
  const list = [
    { name: "Phantom (Ethereum)", icon: SVG, chains: ["eip155:1"] },
    { name: "PHANTOM", icon: PNG, chains: ["solana:mainnet", "solana:devnet"] },
  ];
  assert.equal(standardWalletFor("phantom", list)?.icon, PNG);
});

test("an unknown id or no registered wallet gives nothing", () => {
  assert.equal(standardWalletFor("ledger", [{ name: "Ledger", icon: SVG }]), undefined);
  assert.equal(standardWalletFor("phantom", []), undefined);
  assert.equal(standardWalletIcon("phantom", []), undefined);
});

test("only a data-URI image is used as an icon", () => {
  assert.equal(safeWalletIcon(PNG), PNG);
  assert.equal(safeWalletIcon(SVG), SVG);
  assert.equal(safeWalletIcon("https://evil.example/x.png"), undefined);
  assert.equal(safeWalletIcon("data:text/html;base64,PGI+"), undefined);
  assert.equal(safeWalletIcon("javascript:alert(1)"), undefined);
  assert.equal(safeWalletIcon(undefined), undefined);
  assert.equal(safeWalletIcon(42), undefined);
});

test("the icon comes from the matching wallet only", () => {
  assert.equal(standardWalletIcon("solflare", [{ name: "Phantom", icon: PNG }, { name: "Solflare", icon: SVG }]), SVG);
  assert.equal(standardWalletIcon("solflare", [{ name: "Solflare", icon: "https://x/y.png" }]), undefined);
});
