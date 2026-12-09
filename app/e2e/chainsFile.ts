// The chains the stub e2e suite runs on: app/chains.yaml (the live chains) plus lib/fixtures/fixture-chains.yaml (a fixture chain that is never served).
// playwright.config.ts points CHAINS_CONFIG_FILE at the written file, so the dev stub, the app server and the specs that read pool addresses all see the same list.
import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";

const APP = path.join(__dirname, "..");
const REPO_CHAINS = path.join(APP, "chains.yaml");
const EXTRA_CHAINS = path.join(APP, "lib", "fixtures", "fixture-chains.yaml");

type Doc = { chains: { chainId: string; dex: { tiers: { pairId: string; tier: string; swapState: string; mintA: string; mintB: string }[] } }[] };

/** Writes chains.yaml + the fixture chains to .hermetic/chains.yaml and returns its path. The default chain (the first) is unchanged; the fixture chains follow it, the order the specs were written against (Hadrian, Esquiline, Martius). */
export function writeE2eChains(): string {
  const live = yaml.load(fs.readFileSync(REPO_CHAINS, "utf8")) as Doc;
  const extra = yaml.load(fs.readFileSync(EXTRA_CHAINS, "utf8")) as Doc;
  const ids = new Set(live.chains.map((c) => c.chainId));
  const clash = extra.chains.filter((c) => ids.has(c.chainId)).map((c) => c.chainId);
  if (clash.length) throw new Error(`lib/fixtures/fixture-chains.yaml repeats a chain of chains.yaml: ${clash.join(", ")}`);
  const out = path.join(APP, ".hermetic", "chains.yaml");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, yaml.dump({ chains: [live.chains[0], ...extra.chains, ...live.chains.slice(1)] }, { lineWidth: -1 }));
  return out;
}

/** The chains the running suite sees: the file the config set, else the repo's chains.yaml. */
export function e2eChains(): Doc["chains"] {
  return (yaml.load(fs.readFileSync(process.env.CHAINS_CONFIG_FILE || REPO_CHAINS, "utf8")) as Doc).chains;
}
