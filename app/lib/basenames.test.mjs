import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { dirname, join, parse } from "node:path";
import { fileURLToPath } from "node:url";

// Next/webpack resolves an extensionless import by trying .js, .mjs, .tsx, .ts in
// that order, so a .ts next to a .mjs with the same basename silently loads the .mjs.
test("no lib/ file has two versions with the same basename (.ts/.tsx/.js/.mjs)", () => {
  const root = dirname(fileURLToPath(import.meta.url));
  const seen = new Map();
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) { walk(join(dir, e.name)); continue; }
      const { dir: d, name, ext } = parse(join(dir, e.name));
      if (![".ts", ".tsx", ".js", ".mjs"].includes(ext) || /\.test$|\.d$/.test(name)) continue;
      const key = join(d, name);
      seen.set(key, [...(seen.get(key) ?? []), ext]);
    }
  };
  walk(root);
  const clashes = [...seen].filter(([, exts]) => exts.length > 1).map(([k, exts]) => `${k} ${exts}`);
  assert.deepEqual(clashes, []);
});
