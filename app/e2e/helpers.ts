/**
 * helpers.ts — shared test utilities for the rome-dex e2e suite.
 */
import { type Page, type Route } from "@playwright/test";

export const ROUTES = [
  { path: "/", name: "Swap" },
  { path: "/pools", name: "Pools" },
  { path: "/pools/30", name: "Pool detail (0.30%)" },
  { path: "/clmm", name: "CLMM" },
  { path: "/positions", name: "Positions" },
  { path: "/farms", name: "Farms" },
  { path: "/analytics", name: "Analytics" },
] as const;

export const PAGE_TITLE = "Rome DEX";

// App origin under test (host:port) — kept in sync with playwright baseURL so
// the console-error filter can tell OUR errors from external CDN noise.
const APP_ORIGIN = (process.env.E2E_BASE_URL ?? "http://localhost:3200").replace(/^https?:\/\//, "");

/**
 * Attach a console/exception guard to a page and return an accessor for the
 * collected *application* errors.
 *
 * Strict on uncaught JS exceptions (pageerror) — those are always real bugs.
 * Filters out environmental resource-load noise that is not an app defect:
 *   • the dev-server favicon 404 (no icon asset is shipped)
 *   • external CDN failures (Google Fonts) — anything not served by our origin
 * App-origin failures (e.g. a 500 from /api/*) are NOT filtered, so a broken
 * route or API still fails the test.
 */
export function collectErrors(page: Page): () => string[] {
  const errors: string[] = [];
  const analytics503: string[] = []; // console lines for a failed /api/analytics 503, until a response body shows each is the noDatabase answer
  let noDatabase503 = 0; // how many 503 answers from /api/analytics carried noDatabase === true
  const isAnalytics503 = (text: string, url: string) => /^https?:\/\//.test(url) && url.includes(APP_ORIGIN) && new URL(url).pathname.startsWith("/api/analytics") && /status of 503/.test(text);
  const isEnvNoise = (text: string, url: string): boolean => {
    if (url.includes("favicon")) return true;
    // /api/analytics answers 503 when this instance has no indexer database behind it (the local stub): see isNoDatabase503 below. The browser logs
    // that failed request as a console error whose text carries no address, so it is held apart by URL and only dropped once the 503 body is
    // read and says noDatabase === true (the test app/lib/useAnalytics.ts applies). Any other failed request, or any other 503, still counts.
    if (isAnalytics503(text, url)) { analytics503.push(text); return true; }
    // Font decode / preload warnings occasionally surface as errors.
    if (/fonts\.(googleapis|gstatic)/.test(text)) return true;
    // Only a REAL external network origin (http/https not our server) is noise
    // — e.g. a CDN font. Do NOT filter `webpack-internal://` or empty-url
    // errors: those are OUR bundled code (React warnings like "Maximum update
    // depth", app throws), which a "no console errors" guard MUST catch.
    // (This filter previously masked all bundled React errors — a real gap.)
    if (/^https?:\/\//.test(url) && !url.includes(APP_ORIGIN)) return true;
    return false;
  };

  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    const url = msg.location()?.url ?? "";
    if (isEnvNoise(msg.text(), url)) return;
    errors.push(msg.text());
  });
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  page.on("response", (res) => {
    if (res.status() !== 503 || !new URL(res.url()).pathname.startsWith("/api/analytics")) return;
    res.json().then((d) => { if (d?.noDatabase === true) noDatabase503++; }).catch(() => {});
  });

  // A 503 from /api/analytics whose body does not say noDatabase (a database that cannot be read) stays in the list and fails the test.
  return () => [...errors, ...analytics503.slice(noDatabase503)];
}

/**
 * Connect a wallet of `kind` through the ONE nav control: open the chooser and
 * pick the first wallet of that kind. When the browser has exactly one wallet
 * in total the app connects it directly (no chooser) — handled too.
 */
/** When SCREEN_SHOTS is set: a screenshot of the page in each of the three looks (theme switch off = today's look, on + light, on + dark), at
 *  1280 px and at 390 px (phone), as <dir>/<id>-{off,light,dark}.png and <id>-{off,light,dark}-phone.png. The server runs with the theme
 *  switch on (E2E_THEME=on); each look sets the same root attributes the Theme provider sets (lib/theme.mjs), so the CSS is the real one. */
export async function lookShot(page: Page, id: string): Promise<void> {
  const dir = process.env.SCREEN_SHOTS;
  if (!dir) return;
  await page.addStyleTag({ content: "*{animation:none!important;transition:none!important}" });
  for (const look of ["off", "light", "dark"] as const) {
    await page.evaluate((l) => {
      const root = document.documentElement;
      if (l === "off") {
        root.removeAttribute("data-rome-theme"); root.removeAttribute("data-theme"); root.classList.remove("dark"); root.style.colorScheme = "";
      } else {
        root.setAttribute("data-rome-theme", l); root.setAttribute("data-theme", l); root.classList.toggle("dark", l === "dark"); root.style.colorScheme = l;
      }
    }, look);
    for (const [w, h, suffix] of [[1280, 900, ""], [390, 844, "-phone"]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${dir}/${id}-${look}${suffix}.png`, fullPage: true });
    }
  }
  await page.setViewportSize({ width: 1280, height: 720 });
}

/** These specs mock the pool at made-up rates, so the live oracle's dollar values would put a (true) "you lose half" warning on every
 *  trade. With no price the card has only the pool's own price impact to go on, which is what these specs are about. */
export async function noOraclePrices(page: Page): Promise<void> {
  await page.route((url) => url.pathname === "/api/price", (route) => route.fulfill({ json: { prices: {} } }));
}

export async function connectWallet(page: Page, kind: "evm" | "solana"): Promise<void> {
  await page.getByTestId("connect-wallet").click();
  // Wallet detection (EIP-6963 announcements) takes a moment: wait for EITHER
  // the chooser (several wallets) or the account (one wallet, connected directly).
  const chooser = page.getByTestId("wallet-chooser");
  const account = page.getByTestId("wallet-account");
  await chooser.or(account).first().waitFor({ timeout: 10_000 });
  if (await chooser.isVisible()) {
    await page.locator(`[data-testid^="wallet-option-${kind}-"]`).first().click();
  }
  await account.waitFor({ timeout: 10_000 });
}

/** Clicks the create button of the concentrated form; with open-pools on a review stands between the button and the send, and this confirms it. */
export async function clickCreateClmm(page: Page): Promise<void> {
  await page.getByTestId("create-clmm-btn").click();
  const confirm = page.getByTestId("create-confirm");
  if (await confirm.waitFor({ state: "visible", timeout: 1500 }).then(() => true, () => false)) await confirm.click();
}

/** Open the token picker window of the chip `testid` (the app has no native <select>: every token choice is this window). */
export async function openTokenPicker(page: Page, testid: string): Promise<void> {
  await page.getByTestId(testid).click();
  await page.getByTestId("token-search").waitFor();
}

/** Choose the token with `symbol` in the picker window opened from the chip `testid`. */
export async function pickToken(page: Page, testid: string, symbol: string): Promise<void> {
  await openTokenPicker(page, testid);
  await page.getByTestId(`token-row-${symbol}`).click();
}

/** Paste `address` into the picker window and choose the row it finds (a listed token, or the one read from the chain). Leaves the window open when the read is refused. */
export async function pasteToken(page: Page, testid: string, address: string): Promise<void> {
  if (!(await page.getByTestId("token-search").isVisible())) await openTokenPicker(page, testid);
  await page.getByTestId("token-search").fill(address);
  const row = page.locator('[data-testid^="token-row-"]').first();
  await row.or(page.getByTestId("token-paste-error")).first().waitFor();
  if (await row.isVisible()) await row.click();
}

/** Choose a chain in the header's chain menu. */
export async function pickChain(page: Page, chainId: string): Promise<void> {
  await page.getByTestId("chain-switcher").click();
  await page.getByTestId(`chain-option-${chainId}`).click();
}

/**
 * Method-aware mock of the chain's EVM RPC (the endpoint the app asks for the
 * gas estimate, fee fields and, after a send, the transaction receipt; the
 * wallet itself is mocked separately and is never asked for the receipt). With
 * `estimate: "fail"` the estimate call answers a JSON-RPC error, which the app
 * must show as an error without sending anything. `receipt` picks what the
 * chain says about the sent transaction: "ok" (went through, the default),
 * "failed" (status 0x0) or "none" (no receipt ever). `gasBalanceWei` is what eth_getBalance
 * answers (the swap checks the wallet can pay for every transaction before the first prompt);
 * default 10 gas tokens. `baseFeeWei` is the latest block's base fee (default 1000 wei).
 */
export async function mockEvmRpc(page: Page, opts: EvmRpcOpts = {}): Promise<void> {
  await page.route(isRomeHost, evmRpcHandler(opts));
}

/** A request to one of Rome's chain hosts (the chains' EVM RPC), or to an example host the fixture chains use. */
export const isRomeHost = (url: URL): boolean => url.hostname.endsWith("romeprotocol.xyz") || url.hostname === "esquiline.example";

export interface EvmRpcOpts { estimate?: "ok" | "fail"; receipt?: "ok" | "failed" | "none"; gasBalanceWei?: bigint; baseFeeWei?: bigint; unknown?: "fallback" | "error" }

/** The route handler behind `mockEvmRpc`. `unknown: "error"` answers a method it does not mock with a JSON-RPC error instead of passing the request on. */
export function evmRpcHandler(opts: EvmRpcOpts = {}): (route: Route) => Promise<void> {
  return async (route) => {
    const req = route.request();
    if (req.method() !== "POST") return route.fallback();
    const body = req.postDataJSON() as { method?: string; id?: number; params?: unknown[] } | null;
    const id = body?.id ?? 1;
    switch (body?.method) {
      case "eth_estimateGas":
        return route.fulfill({
          json: opts.estimate === "fail"
            ? { jsonrpc: "2.0", id, error: { code: -32000, message: "execution reverted: pool is paused" } }
            : { jsonrpc: "2.0", id, result: "0x186a0" },
        });
      case "eth_getBalance": return route.fulfill({ json: { jsonrpc: "2.0", id, result: "0x" + (opts.gasBalanceWei ?? 10n * 10n ** 18n).toString(16) } });
      case "eth_getBlockByNumber": return route.fulfill({ json: { jsonrpc: "2.0", id, result: { baseFeePerGas: "0x" + (opts.baseFeeWei ?? 1000n).toString(16) } } });
      case "eth_maxPriorityFeePerGas": return route.fulfill({ json: { jsonrpc: "2.0", id, result: "0x0" } });
      case "eth_getTransactionReceipt": {
        if (opts.receipt === "none") return route.fulfill({ json: { jsonrpc: "2.0", id, result: null } });
        return route.fulfill({
          json: {
            jsonrpc: "2.0", id,
            result: {
              status: opts.receipt === "failed" ? "0x0" : "0x1", transactionHash: body?.params?.[0], transactionIndex: "0x0",
              blockNumber: "0x10", blockHash: "0x" + "22".repeat(32), from: "0x1111222233334444555566667777888899990000",
              to: "0x" + "33".repeat(20), cumulativeGasUsed: "0x5208", gasUsed: "0x5208", logs: [],
              logsBloom: "0x" + "00".repeat(256), type: "0x2", effectiveGasPrice: "0x0", contractAddress: null,
            },
          },
        });
      }
      default:
        return opts.unknown === "error"
          ? route.fulfill({ json: { jsonrpc: "2.0", id, error: { code: -32601, message: `not mocked: ${body?.method}` } } })
          : route.fallback();
    }
  };
}

/** A classic token account as one getMultipleAccounts answers it. The LP balance read takes the amount from it (the LP ATA and the pool's creation account are read together). */
export function tokenAccountInfo(amount: string | bigint) {
  const data = Buffer.alloc(165);
  data.writeBigUInt64LE(BigInt(amount), 64);
  return { data: [data.toString("base64"), "base64"], executable: false, lamports: 2_039_280, owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", rentEpoch: 0, space: 165 };
}

/**
 * Waits until React has hydrated the element with this test id. `page.goto` returns at `load`, and `next dev` hydrates the page seconds later on a
 * loaded runner: a click or key press in that gap reaches server-rendered markup with no handler and does nothing.
 */
export async function hydrated(page: Page, testId: string): Promise<void> {
  await page.waitForFunction((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    return !!el && Object.keys(el).some((k) => k.startsWith("__reactProps$"));
  }, testId, { timeout: 30_000 });
}

/**
 * Loads every font face the page declares and waits for the layout to settle on them. A face is requested only when text that uses it is first laid
 * out (the facts strip's bold and mono figures), so `document.fonts.ready` alone can answer before a face has started; a line that is measured
 * on the fallback font and again on the real one differs by a couple of pixels.
 */
export async function fontsSettled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await Promise.all([...document.fonts].map((f) => f.load().catch(() => undefined)));
    await document.fonts.ready;
    await new Promise<void>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok())));
  });
}
