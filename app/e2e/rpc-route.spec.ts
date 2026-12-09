// The browser's Solana calls go to the site's own /rpc and to no other Solana host.
import { test, expect } from "./fixtures";
import { connectWallet } from "./helpers";

test.describe("browser Solana RPC", () => {
  test("/api/chains serves solanaRpc as /rpc and never a node address", async ({ request }) => {
    const chains = await (await request.get("/api/chains", { maxRetries: 3 })).json();
    expect(chains.length).toBeGreaterThan(0);
    for (const c of chains) expect(c.solanaRpc).toBe("/rpc");
  });

  test("every JSON-RPC call the pages make goes to the same-origin /rpc", async ({ page, baseURL }) => {
    const origin = new URL(baseURL!).origin;
    const rpcCalls: string[] = [];
    const elsewhere: string[] = [];
    page.on("request", (req) => {
      if (req.method() !== "POST" || !(req.postData() ?? "").includes('"jsonrpc"')) return;
      const u = new URL(req.url());
      if (u.origin === origin && u.pathname === "/rpc") rpcCalls.push(req.url());
      else elsewhere.push(req.url());
    });
    // Pool and farm state reaches the screens from the site's own snapshot, so a page with no wallet makes no Solana call.
    // What the browser still reads from Solana is the connected wallet's own balances and positions: connect a Solana wallet first.
    await page.addInitScript(() => {
      const provider = { isPhantom: true, publicKey: null, connect: async () => ({ publicKey: { toString: () => "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" } }), disconnect: async () => {}, signTransaction: async (tx: unknown) => tx };
      const w = window as unknown as Record<string, unknown>;
      w.phantom = { solana: provider };
      w.solana = provider;
    });
    await page.goto("/pools");
    await connectWallet(page, "solana");
    for (const path of ["/pools", "/clmm", "/farms"]) {
      await page.goto(path);
      await page.waitForLoadState("networkidle").catch(() => {});
    }
    expect(rpcCalls.length, "the pages read Solana through /rpc").toBeGreaterThan(0);
    expect(elsewhere, "no JSON-RPC call to another host").toEqual([]);
    // The chain id rides along so the server answers from that chain's node.
    for (const url of rpcCalls) expect(new URL(url).searchParams.get("chain")).toBeTruthy();
  });

  test("/rpc refuses what the app never sends", async ({ request }) => {
    const post = (data: unknown) => request.post("/rpc", { data });
    const denied = await (await post({ jsonrpc: "2.0", id: 41, method: "getProgramAccounts", params: [] })).json();
    expect(denied.id).toBe(41);
    expect(denied.error).toBeTruthy();
    const batch = await post([{ jsonrpc: "2.0", id: 1, method: "getBalance", params: [] }]);
    expect(batch.status()).toBe(400);
    expect((await request.get("/rpc")).status()).toBe(405);
  });
});
