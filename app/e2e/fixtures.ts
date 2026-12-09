/**
 * fixtures.ts — `test` and `expect` for every spec (import them from here, never from @playwright/test: hermetic-guard.spec.ts checks it).
 * `test` is Playwright's, plus the outside-request guard of hermetic.ts on the context of every test: a request to a host that is not localhost fails the test.
 */
import { test as base, expect } from "@playwright/test";
import { guardContext, HERMETIC } from "./hermetic";

export const test = base.extend({
  context: async ({ context }, use, testInfo) => {
    if (!HERMETIC) return use(context);
    const guard = guardContext(context, testInfo.titlePath.slice(1).join(" > "));
    await use(context);
    await guard.stop();
    if (guard.outside.length) throw new Error(`the page asked a host outside this machine (the stub suite is hermetic): ${guard.detail.join(", ")}`);
  },
});

export { expect };
