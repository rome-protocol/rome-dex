// The app's one token service and the rules the three token routes share (/api/tokens, /api/token, /api/token/logo).
// The registry is read when credentials are set (REGISTRY_GITHUB_APP_ID + REGISTRY_GITHUB_APP_PRIVATE_KEY, or REGISTRY_AUTH_TOKEN for a
// local run; REGISTRY_RAW_BASE the raw-file base URL of the registry, REGISTRY_REF the branch, "main" by default). Without them the service reads each token's own on-chain metadata only.
// Nothing here logs a token or an upstream address.
import { createRateLimiter, clientKey } from "./rateLimit.mjs";
import { createRegistrySource } from "./registry.mjs";
import { registryAuthFromEnv } from "./registryAuth.mjs";
import { createTokenService, LOGO_LIMIT } from "./tokenService.mjs";
import { isVerifiedSource, lookalikeOf } from "../priceByMint.mjs";

/** The identity read costs an on-chain read for a mint nobody asked about before: a page asks for the list once, so this is generous. */
export const IDENTITY_LIMIT = { max: 120, windowMs: 60_000 };

const KEY = Symbol.for("rome-dex.token-service");

function build() {
  let registry = null;
  try {
    const auth = registryAuthFromEnv(process.env);
    if (auth) registry = createRegistrySource({ ref: process.env.REGISTRY_REF, auth });
  } catch (e) {
    // A misconfigured App key must not take the page down: the token marks fall back to on-chain metadata. The reason names the setting, never the key.
    console.warn(`token registry disabled: ${e instanceof Error ? e.message : "bad registry credentials"}`);
  }
  return {
    service: createTokenService({
      registry,
      log: (event, fields) => console.warn(`token service: ${event}`, fields ?? {}),
    }),
    logoLimit: createRateLimiter(LOGO_LIMIT),
    identityLimit: createRateLimiter(IDENTITY_LIMIT),
  };
}

/** @returns {{ service: ReturnType<typeof createTokenService>, logoLimit: (key: string) => boolean, identityLimit: (key: string) => boolean }} */
export const tokenApi = () => (globalThis[KEY] ??= build());

/** The client a request counts under: the address nginx added to X-Forwarded-For (the last one), else "unknown". */
export function requestClient(req) {
  const xff = req.headers.get("x-forwarded-for");
  const last = xff ? xff.split(",").pop()?.trim() : "";
  return clientKey(last || "unknown");
}

/** The status a failure maps to: 404 not a token, 503 nobody answered, 500 anything else. */
export const failureStatus = (e) => (e?.code === "not-a-token" ? 404 : e?.code === "unavailable" ? 503 : 500);

/** The body of /api/token: today's five fields; with the open-pools switch on also `verified` (the registry or Jupiter names it). The internal baseSymbol is never served. */
export function identityBody(id, withVerified, configured = new Map()) {
  const body = { mint: id.mint, symbol: id.symbol, name: id.name, source: id.source, logo: id.logo };
  // lookalikeOf: the configured mint whose symbol this token carries on another mint, from the token's OWN symbol (the display symbol carries the suffix): the indexer's rule.
  return withVerified ? { ...body, verified: isVerifiedSource(id.source), lookalikeOf: lookalikeOf(id.baseSymbol ?? id.symbol, id.mint, configured) } : body;
}

/** The identities of the tokens in `list` (the chain's configured tokens, from lib/knownTokens). A token that cannot be read keeps its configured symbol and has no logo: the list never fails.
 *  `withVerified` (the open-pools switch is on): each says `verified: true`, the config itself having named it. */
export async function configuredIdentities(chain, list, service, withVerified = false) {
  return Promise.all(list.map(async (t) => {
    const extra = withVerified ? { verified: true } : {};
    try {
      const id = await service.identity(chain, t.mint);
      // A configured token keeps its configured symbol unless the registry names it.
      return { mint: t.mint, symbol: id.source === "registry" ? id.symbol : t.symbol, name: id.name, logo: id.logo, ...extra };
    } catch {
      return { mint: t.mint, symbol: t.symbol, name: "", logo: false, ...extra };
    }
  }));
}
