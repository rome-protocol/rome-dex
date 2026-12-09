/**
 * Fee figure when the site snapshot is a swap behind the position's checkpoint (e.g. right after the person's own Collect):
 * nothing is earned yet, so no "Uncollected fees" row and no absurd amount. Stub server, mock wallet; nothing is signed or sent.
 */
import { type Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { Keypair, PublicKey } from "@solana/web3.js";
import { connectWallet } from "./helpers";
import { injectSolWallet } from "./testWallets";

const G = 10n ** 21n; // fee growth (Q64.64 per unit of liquidity) in the snapshot
const D = 10n ** 15n; // growth from one swap after the snapshot
const L = 10n ** 9n;
const LOWER = -14720, UPPER = -13440; // around the stub price (tick -14080), both in the -16896 tick array
const i32 = (v: number) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
const u128 = (b: Buffer, o: number, v: bigint) => { b.writeBigUInt64LE(v & 0xffffffffffffffffn, o); b.writeBigUInt64LE(v >> 64n, o + 8); };

async function setup(page: Page) {
  const chains = (await (await page.request.get("/api/chains", { maxRetries: 3 })).json()) as { chainId: string; clmm: { program: string; pools: { pool: string; symbol1: string }[] } }[];
  const c = chains.find((x) => x.chainId === "200010")!;
  const pool = c.clmm.pools.find((p) => p.symbol1 === "USDC")!.pool;
  const kp = Keypair.generate();
  const [pda, bump] = PublicKey.findProgramAddressSync([Buffer.from("position"), new PublicKey(pool).toBuffer(), kp.publicKey.toBuffer(), i32(LOWER), i32(UPPER)], new PublicKey(c.clmm.program));
  const b = Buffer.alloc(138);
  b[0] = 1; b[1] = bump;
  new PublicKey(pool).toBuffer().copy(b, 2); kp.publicKey.toBuffer().copy(b, 34);
  b.writeInt32LE(LOWER, 66); b.writeInt32LE(UPPER, 70);
  u128(b, 74, L); u128(b, 90, G + D); u128(b, 106, 0n); // checkpoint set by the person's own Collect, after the swap
  // The snapshot: the stub's pool with fee growth G (the swap after it is not in it yet).
  await page.route((url) => url.pathname === "/api/clmm", async (route) => {
    const res = await route.fetch({ maxRetries: 3 });
    const body = (await res.json()) as { pools: { pool: string; state: { feeGrowthGlobal0: string } | null }[] };
    for (const p of body.pools) if (p.pool === pool && p.state) p.state.feeGrowthGlobal0 = G.toString();
    await route.fulfill({ json: body });
  });
  await page.route((url) => url.pathname === "/api/clmm-positions", (route) => route.fulfill({ json: { bands: [{ pool, lower: LOWER, upper: UPPER }] } }));
  await page.route((url) => url.pathname === "/rpc", async (route) => {
    const req = route.request().postDataJSON() as { method?: string; id?: number; params?: unknown[] } | null;
    if (req?.method === "getAccountInfo" && String(req.params?.[0]) === pda.toBase58()) {
      return route.fulfill({ json: { jsonrpc: "2.0", id: req.id ?? 1, result: { context: { slot: 1 }, value: { data: [b.toString("base64"), "base64"], executable: false, lamports: 1_600_000, owner: c.clmm.program, rentEpoch: 0 } } } });
    }
    return route.fallback(); // tick arrays, balances: the stub
  });
  await injectSolWallet(page, kp);
}

test("range screen: fee figure after the person's own Collect, with the snapshot one swap behind", async ({ page }) => {
  await setup(page);
  await page.goto("/clmm");
  await connectWallet(page, "solana");
  const card = page.getByTestId(`clmm-pos-${LOWER}-${UPPER}`);
  await expect(card).toBeVisible({ timeout: 25_000 });
  // True earned is 0, so there should be no "Uncollected fees" row and the close review should be just the holdings.
  await expect(card).not.toContainText("Uncollected fees");
  await expect(card).not.toContainText("18,446,744");
});

test("Positions: the same position", async ({ page }) => {
  await setup(page);
  await page.goto("/positions");
  await connectWallet(page, "solana");
  const row = page.getByTestId(`clmm-portfolio-${LOWER}-${UPPER}`);
  await expect(row).toBeVisible({ timeout: 25_000 });
  await expect(row).not.toContainText("Uncollected fees");
  await expect(row).not.toContainText("18,446,744");
});
