/**
 * look-shots.spec.ts — screenshots of the look for the browser walk: theme on (light and dark) and theme off. Runs only when LOOK_SHOTS names a directory:
 *   LOOK_SHOTS=/some/dir E2E_BASE_URL=http://localhost:3281 npx playwright test e2e/look-shots.spec.ts --workers=1
 * Writes <dir>/<screen>-<width>-theme-<light|dark|off>.png for every route (/, /pools, /pools/30, /analytics, /clmm, /farms, /positions), the open
 * token picker and the open settings popover, at 1440 and 390 px.
 */
import { test } from "./fixtures";
import { setup } from "./lookMocks";
import { pickChain } from "./helpers";

const DIR = process.env.LOOK_SHOTS;
const SIZES = [[1440, 900], [390, 844]] as const;

test.describe("look screenshots", () => {
  test.skip(!DIR, "set LOOK_SHOTS to a directory");
  for (const mode of ["light", "dark", "off"] as const) {
    for (const [w, h] of SIZES) {
      test(`${mode} ${w}`, async ({ page }) => {
        await setup(page, mode);
        await page.setViewportSize({ width: w, height: h });
        const shot = async (name: string) => { await page.waitForTimeout(500); await page.screenshot({ path: `${DIR}/${name}-${w}-theme-${mode}.png` }); };
        await page.goto("/");
        await page.getByTestId("swap-card").waitFor();
        await page.getByTestId("token-out").filter({ hasText: "SOL" }).waitFor();
        if (mode !== "off") await page.getByTestId("lead-facts").and(page.locator("[data-ready=true]")).waitFor({ timeout: 20_000 });
        await shot("swap");
        await page.getByTestId("swap-settings-toggle").click();
        await page.getByTestId("swap-settings-popover").waitFor();
        await shot("settings-popover");
        await page.goto("/pools");
        await page.getByTestId("pool-row").first().waitFor();
        await page.getByTestId("pools-tvl").and(page.locator(":not(:text-is('—'))")).waitFor();
        await shot("pools");
        const href = await page.getByTestId("pool-row").first().getByRole("link", { name: /\// }).getAttribute("href");
        await page.goto(href!);
        await page.locator(".kv").waitFor();
        await shot("pool30");
        for (const route of ["analytics", "clmm", "farms", "positions"]) {
          await page.goto(`/${route}`);
          await page.waitForLoadState("networkidle");
          await shot(route);
        }
        await page.goto("/");
        await pickChain(page, "121212");
        await page.getByTestId("token-out").click();
        await page.getByTestId("token-picker").waitFor();
        await shot("token-picker");
      });
    }
  }
});
