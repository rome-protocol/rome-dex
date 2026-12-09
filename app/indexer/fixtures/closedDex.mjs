// The pools of the closed dex (Fv2Lgke...): the captured transactions in fixtures/hadrian-dotx-* ran on it, and no chain config names it any more.
// The pool set is the fixture chain's (lib/fixtures/fixture-chains.yaml) with that program; the Rome EVM programs come from the live chains of the same cluster, as in production.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "js-yaml";
import { normalizeChains, servedChains } from "../../lib/chains/core.mjs";
import { buildPools } from "../pools.mjs";

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (file) => load(fs.readFileSync(path.join(app, file), "utf8")).chains;

export const CLOSED_DEX = "Fv2LgkewH9114T6Gg99ERq8TxMVj2MGPRC73dJ4AKb1A";

export function closedDexPools() {
  const fixtureChains = read("lib/fixtures/fixture-chains.yaml");
  for (const c of fixtureChains) { c.dex.dexProgram = CLOSED_DEX; for (const t of c.dex.tiers) t.program = CLOSED_DEX; }
  return buildPools(servedChains(normalizeChains({ chains: [...read("chains.yaml"), ...fixtureChains] }))).filter((p) => p.program === CLOSED_DEX);
}
