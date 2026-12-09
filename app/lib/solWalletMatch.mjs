// solWalletMatch.mjs — pairing an injected Solana wallet with the wallet the
// same extension registered in the Wallet Standard registry, by name. The
// registry carries the wallet's own logo, so the chooser shows the real icon.

const NAME = { phantom: /phantom/i, solflare: /solflare/i, backpack: /backpack/i };

// The Wallet Standard says an icon is a data URI image. Anything else (a remote address, markup) is ignored.
const IMAGE = /^data:image\/(?:svg\+xml|png|webp|gif|jpeg);base64,[A-Za-z0-9+/=]+$/;

/** The registered wallet that belongs to the injected wallet `id` (matched by name), or undefined.
 *  A wallet that lists its chains must list a Solana one. */
export function standardWalletFor(id, wallets) {
  const re = NAME[id];
  if (!re) return undefined;
  return wallets.find((w) => re.test(w.name) && (!Array.isArray(w.chains) || w.chains.some((c) => String(c).startsWith("solana:"))));
}

/** The icon when it is a safe data-URI image, else undefined (the chooser then shows its dot). */
export function safeWalletIcon(icon) {
  return typeof icon === "string" && icon.length < 200_000 && IMAGE.test(icon) ? icon : undefined;
}

/** The logo the registry holds for the injected wallet `id`, or undefined. */
export function standardWalletIcon(id, wallets) {
  return safeWalletIcon(standardWalletFor(id, wallets)?.icon);
}
