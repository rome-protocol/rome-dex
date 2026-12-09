// After the last test: fails the run when either guard (e2e/hermetic.ts for the browser, scripts/offline-guard.mjs for the server) refused a request, and says what each
// side saw. A clean run prints "0 outside requests".
import fs from "node:fs";
import { HERMETIC, OUTSIDE_LOG } from "./hermetic";

export default async function globalTeardown() {
  if (!HERMETIC) return;
  const lines = fs.existsSync(OUTSIDE_LOG) ? fs.readFileSync(OUTSIDE_LOG, "utf8").split("\n").filter(Boolean) : [];
  const seen = lines.map((l) => JSON.parse(l) as { side: string; url: string; test?: string; kind?: string });
  const unique = [...new Set(seen.map((e) => `${e.side}${e.kind ? ` ${e.kind}` : ""} ${e.url}${e.test ? `   (${e.test})` : ""}`))];
  const n = (side: string) => seen.filter((e) => e.side === side).length;
  console.log(`[hermetic] ${seen.length} outside requests (browser ${n("browser")}, server ${n("server")})`);
  if (unique.length) throw new Error(`[hermetic] the stub suite reached outside this machine:\n${unique.map((u) => `  ${u}`).join("\n")}`);
}
