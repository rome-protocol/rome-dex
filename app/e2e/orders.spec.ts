/**
 * orders.spec.ts — Limit / DCA orders.
 *
 * Two halves, both run by the Playwright suite:
 *   1. Pure-logic unit tests for lib/orders.ts — placeData byte layout (mirrors
 *      the on-chain orders test) + parseOrder roundtrip (mirrors the keeper's
 *      offsets). No browser (same style as txerror/explorer specs).
 *   2. Browser render/gate tests — the Market/Limit/DCA tabs, the Solana-lane
 *      gate note when no Solana wallet is connected, and the open-orders empty
 *      state. No on-chain tx is submitted (wallet-only app, no keys in CI).
 */
import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";
import { Keypair, PublicKey } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, NATIVE_MINT, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import type { Pool } from "../lib/walletActions";
import {
  cancelOrderIxs,
  closeFilledOrderIxs,
  placeOrderIxs,
  placeData,
  cancelData,
  closeFilledData,
  parseOrder,
  orderPda,
  ownerAta,
  escrowFor,
  ORDER_LEN,
  ordersProgramKey,
} from "../lib/orders";
import type { ChainConfig } from "../lib/chains/types";

// The program id comes from a chain's `orders` entry (chains.yaml); the unit tests below use one of their own.
const ORDERS_PROGRAM = new PublicKey("ordWTztCBW7fpoq6eLHQBp2aeoB17CAbmAx6FjtfQ7C");

// Regression: the EVM-lane order owner is an off-curve external_auth PDA, so
// deriving its ATA must NOT throw TokenOwnerOffCurveError (the empty-error-box
// place-order failure). ownerAta must allow off-curve owners.
test("ownerAta accepts an off-curve (PDA) owner — the EVM external_auth case", () => {
  const [offCurvePda] = orderPda(new PublicKey("11111111111111111111111111111111"), 1n, ORDERS_PROGRAM);
  const mint = new PublicKey("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU");
  expect(() => ownerAta(mint, offCurvePda)).not.toThrow();
});

// ── 1. lib/orders.ts — pure logic ────────────────────────────────────────────

test.describe("placeData — byte layout mirrors the on-chain instruction", () => {
  test("packs every field at the right offset (tag 0)", () => {
    const data = placeData({
      nonce: 42n,
      bump: 254,
      aToB: true,
      amountInTotal: 100_000n,
      trancheIn: 25_000n,
      minOutPerTranche: 7n,
      intervalSecs: 3_600n,
      expiryTs: 1_800_000_000n,
      keeperFeeBps: 10,
    });
    // 1 + 8 + 1 + 1 + 8 + 8 + 8 + 8 + 8 + 2 = 53 bytes.
    expect(data.length).toBe(53);
    expect(data[0]).toBe(0); // Place tag
    expect(data.readBigUInt64LE(1)).toBe(42n); // nonce
    expect(data[9]).toBe(254); // bump
    expect(data[10]).toBe(1); // aToB = true
    expect(data.readBigUInt64LE(11)).toBe(100_000n); // amountInTotal
    expect(data.readBigUInt64LE(19)).toBe(25_000n); // trancheIn
    expect(data.readBigUInt64LE(27)).toBe(7n); // minOutPerTranche
    expect(data.readBigUInt64LE(35)).toBe(3_600n); // intervalSecs
    expect(data.readBigInt64LE(43)).toBe(1_800_000_000n); // expiryTs (i64)
    expect(data.readUInt16LE(51)).toBe(10); // keeperFeeBps (u16)
  });

  test("aToB=false encodes 0", () => {
    const data = placeData({
      nonce: 1n, bump: 255, aToB: false, amountInTotal: 1n, trancheIn: 1n,
      minOutPerTranche: 0n, intervalSecs: 0n, expiryTs: 0n, keeperFeeBps: 0,
    });
    expect(data[10]).toBe(0);
  });

  test("cancelData is the single-byte tag 2", () => {
    const c = cancelData();
    expect(c.length).toBe(1);
    expect(c[0]).toBe(2);
  });
});

test("closeFilledData is the single-byte tag 4", () => {
  const c = closeFilledData();
  expect(c.length).toBe(1);
  expect(c[0]).toBe(4);
});

// CloseFilled takes the accounts of Cancel: the filled order's rent goes back to the owner who paid it.
test.describe("closeFilledOrderIxs — the rent of a filled order comes back to the owner", () => {
  const key = (n: number) => new PublicKey(Buffer.alloc(32, n));
  const owner = Keypair.generate().publicKey, usdc = key(8);
  const order = (aToB: boolean) => ({ pda: key(11).toBase58(), inputEscrow: key(12).toBase58(), aToB, pool: { mintA: usdc, mintB: NATIVE_MINT } as Pool });

  test("same accounts as Cancel, tag 4, the owner's refund account ensured first", () => {
    const close = closeFilledOrderIxs(owner.toBase58(), order(true), ORDERS_PROGRAM);
    const cancel = cancelOrderIxs(owner.toBase58(), order(true), ORDERS_PROGRAM);
    expect(close).toHaveLength(2);
    expect(close[1].programId.equals(ORDERS_PROGRAM)).toBe(true);
    expect([...close[1].data]).toEqual([4]);
    expect([...cancel[1].data]).toEqual([2]);
    expect(close[1].keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual(cancel[1].keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]));
    expect(close[1].keys[1].pubkey.equals(owner)).toBe(true); // the rent goes to the owner
  });
});

// The keeper never pays an owner's token-account rent: the owner's output account is made in the owner's own Place transaction.
test.describe("placeOrderIxs — the owner makes the output account", () => {
  const key = (n: number) => new PublicKey(Buffer.alloc(32, n));
  const owner = Keypair.generate().publicKey, usdc = key(8);
  const base = { amountInTotal: 100n, trancheIn: 100n, minOutPerTranche: 1n, intervalSecs: 0n, expiryTs: 1_800_000_000n };
  const isCreateAta = (i: { programId: PublicKey }) => i.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID);

  test("a token output: the escrow and the owner's output ATA are created (owner pays), then Place", () => {
    const pool = { mintA: usdc, mintB: key(9), swapState: key(10) } as Pool;
    const { ixs, pda } = placeOrderIxs(owner, ORDERS_PROGRAM, 5n, { ...base, pool, aToB: true }, []);
    expect(ixs).toHaveLength(3);
    expect(ixs.slice(0, 2).every(isCreateAta)).toBe(true);
    expect(ixs[0].keys[1].pubkey.equals(escrowFor(usdc, pda))).toBe(true);
    expect(ixs[1].keys[0].pubkey.equals(owner)).toBe(true); // payer
    expect(ixs[1].keys[1].pubkey.equals(ownerAta(key(9), owner))).toBe(true);
    expect(ixs[2].programId.equals(ORDERS_PROGRAM)).toBe(true);
    expect(ixs[2].keys[4].pubkey.equals(ownerAta(key(9), owner))).toBe(true); // recorded as the order's output account
  });

  test("a SOL output creates no wSOL account: a Solana wallet holding SOL as lamports is paid plain SOL, the keeper pays no rent", () => {
    const pool = { mintA: usdc, mintB: NATIVE_MINT, swapState: key(10) } as Pool;
    const { ixs } = placeOrderIxs(owner, ORDERS_PROGRAM, 5n, { ...base, pool, aToB: true }, []);
    expect(ixs).toHaveLength(2);
    expect(isCreateAta(ixs[0])).toBe(true); // the escrow only
    expect(ixs[1].programId.equals(ORDERS_PROGRAM)).toBe(true);
  });
});

// Cancel refunds the input escrow to the owner's source account. An order that sold SOL gets wSOL back: the close (last) turns it, the dust and the rent into plain SOL.
test.describe("cancelOrderIxs — the wSOL close", () => {
  const key = (n: number) => new PublicKey(Buffer.alloc(32, n));
  const owner = Keypair.generate().publicKey, usdc = key(8); // a Solana wallet is on the curve
  const pool = { mintA: usdc, mintB: NATIVE_MINT } as Pool;
  const order = (aToB: boolean) => ({ pda: key(11).toBase58(), inputEscrow: key(12).toBase58(), aToB, pool });
  const isClose = (i: { programId: PublicKey; data: Buffer }) => i.programId.equals(TOKEN_PROGRAM_ID) && i.data.length === 1 && i.data[0] === 9;

  test("an order that sold SOL: ensure, cancel, then CloseAccount last (destination and authority: the owner)", () => {
    const ixs = cancelOrderIxs(owner.toBase58(), order(false), ORDERS_PROGRAM); // aToB=false sells mintB = SOL
    expect(ixs).toHaveLength(3);
    expect(ixs[1].programId.equals(ORDERS_PROGRAM)).toBe(true);
    expect(isClose(ixs[2])).toBe(true);
    expect(ixs[2].keys[1].pubkey.equals(owner)).toBe(true);
    expect(ixs[2].keys[2].pubkey.equals(owner)).toBe(true);
    expect(ixs[2].keys[2].isSigner).toBe(true);
    expect(ixs.filter(isClose)).toHaveLength(1);
  });

  test("an order that sold USDC: no close", () => {
    const ixs = cancelOrderIxs(owner.toBase58(), order(true), ORDERS_PROGRAM);
    expect(ixs).toHaveLength(2);
    expect(ixs.some(isClose)).toBe(false);
  });
});

test.describe("parseOrder — 230-byte account roundtrip (mirrors the keeper)", () => {
  test("reads every field back at the right offset", () => {
    const owner = new PublicKey(Buffer.alloc(32, 3));
    const pool = new PublicKey(Buffer.alloc(32, 5));
    const inEsc = new PublicKey(Buffer.alloc(32, 7));
    const outEsc = new PublicKey(Buffer.alloc(32, 9));
    const dstAta = new PublicKey(Buffer.alloc(32, 11));

    const buf = Buffer.alloc(ORDER_LEN);
    buf[0] = 1; // isInitialized
    buf[1] = 253; // bump
    buf[2] = 0; // status = Open
    owner.toBuffer().copy(buf, 3);
    pool.toBuffer().copy(buf, 35);
    inEsc.toBuffer().copy(buf, 67);
    outEsc.toBuffer().copy(buf, 99);
    dstAta.toBuffer().copy(buf, 131);
    buf.writeBigUInt64LE(123_456_789n, 163); // nonce
    buf[171] = 1; // aToB
    buf.writeBigUInt64LE(1_000_000n, 172); // amountInTotal
    buf.writeBigUInt64LE(750_000n, 180); // remainingIn
    buf.writeBigUInt64LE(250_000n, 188); // trancheIn
    buf.writeBigUInt64LE(42n, 196); // minOutPerTranche
    buf.writeBigUInt64LE(3_600n, 204); // intervalSecs
    buf.writeBigInt64LE(1_700_000_000n, 212); // lastExecTs
    buf.writeBigInt64LE(1_800_000_000n, 220); // expiryTs
    buf.writeUInt16LE(10, 228); // keeperFeeBps

    const o = parseOrder(buf);
    expect(o.isInitialized).toBe(true);
    expect(o.bump).toBe(253);
    expect(o.status).toBe(0);
    expect(o.owner).toBe(owner.toBase58());
    expect(o.pool).toBe(pool.toBase58());
    expect(o.inputEscrow).toBe(inEsc.toBase58());
    expect(o.outputEscrow).toBe(outEsc.toBase58());
    expect(o.dstAta).toBe(dstAta.toBase58());
    expect(o.nonce).toBe(123_456_789n);
    expect(o.aToB).toBe(true);
    expect(o.amountInTotal).toBe(1_000_000n);
    expect(o.remainingIn).toBe(750_000n);
    expect(o.trancheIn).toBe(250_000n);
    expect(o.minOutPerTranche).toBe(42n);
    expect(o.intervalSecs).toBe(3_600n);
    expect(o.lastExecTs).toBe(1_700_000_000n);
    expect(o.expiryTs).toBe(1_800_000_000n);
    expect(o.keeperFeeBps).toBe(10);
  });
});

test.describe("orderPda — deterministic PDA seeds", () => {
  test("same owner+nonce → same PDA; different nonce → different PDA", () => {
    const owner = new PublicKey(Buffer.alloc(32, 3));
    const [a] = orderPda(owner, 1n, ORDERS_PROGRAM);
    const [b] = orderPda(owner, 1n, ORDERS_PROGRAM);
    const [c] = orderPda(owner, 2n, ORDERS_PROGRAM);
    expect(a.toBase58()).toBe(b.toBase58());
    expect(a.toBase58()).not.toBe(c.toBase58());
    // PDA is off-curve and owned by the orders program's seed space.
    expect(PublicKey.isOnCurve(a.toBytes())).toBe(false);
    // The PDA depends on the program: another chain's orders program gives another PDA.
    expect(orderPda(owner, 1n, new PublicKey(Buffer.alloc(32, 9)))[0].toBase58()).not.toBe(a.toBase58());
  });
});

test("ordersProgramKey is the chain's orders.program; a chain without one throws", () => {
  const chain = { chainId: "1", orders: { program: ORDERS_PROGRAM.toBase58(), dexProgram: "x" } } as ChainConfig;
  expect(ordersProgramKey(chain).equals(ORDERS_PROGRAM)).toBe(true);
  expect(() => ordersProgramKey({ chainId: "2" } as ChainConfig)).toThrow(/no orders program/);
});

// ── 2. Browser — tabs, gate, empty state ─────────────────────────────────────

test.describe("Swap surface — Market / Limit / DCA tabs", () => {
  test("all three tabs render; Limit + DCA show the orders form", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("order-tabs")).toBeVisible();
    await expect(page.getByTestId("order-tab-market")).toBeVisible();
    await expect(page.getByTestId("order-tab-limit")).toBeVisible();
    await expect(page.getByTestId("order-tab-dca")).toBeVisible();

    // Market is the default → SwapPanel, no orders form.
    await expect(page.getByTestId("swap-panel")).toBeVisible();
    await expect(page.getByTestId("orders-form")).toHaveCount(0);

    // Limit tab → orders form with amount + price fields.
    await page.getByTestId("order-tab-limit").click();
    await expect(page.getByTestId("orders-form")).toBeVisible();
    await expect(page.getByTestId("orders-amount")).toBeVisible();
    await expect(page.getByTestId("orders-price")).toBeVisible();
    await expect(page.getByTestId("swap-panel")).toHaveCount(0);

    // DCA tab → schedule fields (tranches + interval).
    await page.getByTestId("order-tab-dca").click();
    await expect(page.getByTestId("orders-form")).toBeVisible();
    await expect(page.getByTestId("orders-tranches")).toBeVisible();
    await expect(page.getByTestId("orders-interval")).toBeVisible();
  });

  test("no wallet → no explainer notes; the CTA is the connect control", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("order-tab-limit").click();
    await expect(page.getByTestId("orders-connect-note")).toHaveCount(0);
    await expect(page.getByTestId("orders-evm-note")).toHaveCount(0);
    await expect(page.getByTestId("orders-form")).not.toContainText(/fills automatically|EVM or Solana/i);
    const cta = page.getByTestId("orders-place-btn");
    await expect(cta).toHaveText("Connect wallet");
    await cta.click();
    await expect(page.getByTestId("wallet-chooser")).toBeVisible();
  });
});

// A chain whose chains.yaml entry has no `orders` has no orders: the card is Market only and Positions has no open-orders table.
async function servedWithoutOrders(page: Page) {
  await page.route("**/api/chains", async (route) => {
    const res = await route.fetch();
    const chains = (await res.json()) as { orders?: unknown }[];
    for (const c of chains) delete c.orders;
    await route.fulfill({ response: res, json: chains });
  });
}

test.describe("A chain with no orders entry", () => {
  test("the swap card is Market only", async ({ page }) => {
    await servedWithoutOrders(page);
    await page.goto("/");
    await expect(page.getByTestId("swap-panel")).toBeVisible();
    await expect(page.getByTestId("order-tabs")).toHaveCount(0);
  });

  test("Positions has no open-orders table", async ({ page }) => {
    await servedWithoutOrders(page);
    await page.goto("/positions");
    await expect(page.getByTestId("open-orders")).toHaveCount(0);
  });
});

test.describe("Open orders — Positions screen", () => {
  test("with no wallet it asks to connect one", async ({ page }) => {
    await page.goto("/positions");
    await expect(page.getByTestId("open-orders")).toBeVisible();
    const ask = page.getByTestId("open-orders-connect");
    await expect(ask).toBeVisible();
    await expect(ask).toContainText("Connect a wallet to see your open orders.");
  });
});
