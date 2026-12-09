/**
 * createRpcOpen.ts — answers the site's /rpc relay for the older create-form specs: no pool exists at any address, the wallet
 * holds plenty of every token and SOL. The create forms READ the chain (an existing pool, balances), so a spec that wants the
 * button to read "Create pool" has to answer those reads itself, or it races a live pool (USDC/SOL 0.30% exists on Hadrian).
 * `settled(method)` resolves once the page has been answered for that method at least once.
 */
import type { Page } from "@playwright/test";

export async function mockOpenRpc(page: Page) {
  const seen = new Set<string>();
  const waiters = new Map<string, (() => void)[]>();
  const note = (m: string) => { seen.add(m); for (const w of waiters.get(m) ?? []) w(); waiters.delete(m); };
  await page.route((url) => url.pathname === "/rpc", async (route) => {
    const body = JSON.parse(route.request().postData() ?? "{}") as { id: number; method: string; params: unknown[] };
    const ok = (result: unknown) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    let r: Promise<void>;
    switch (body.method) {
      case "getBalance": r = ok({ context: { slot: 1 }, value: 100_000_000_000 }); break;
      case "getTokenAccountBalance": r = ok({ context: { slot: 1 }, value: { amount: "1000000000000", decimals: 6, uiAmount: 1_000_000, uiAmountString: "1000000" } }); break;
      case "getMultipleAccounts": r = ok({ context: { slot: 1 }, value: (body.params[0] as string[]).map(() => null) }); break;
      case "getAccountInfo": r = ok({ context: { slot: 1 }, value: null }); break;
      case "getMinimumBalanceForRentExemption": r = ok(Math.round((Number(body.params[0]) + 128) * 6960)); break; // the rent of each account the concentrated create makes
      default: r = ok(null);
    }
    await r;
    note(body.method);
  });
  return {
    settled: (method: string) => (seen.has(method) ? Promise.resolve() : new Promise<void>((res) => waiters.set(method, [...(waiters.get(method) ?? []), res]))),
  };
}
