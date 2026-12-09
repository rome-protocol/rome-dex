import type { Metadata, Viewport } from "next";
import "./globals.css";
import "./ui.css";
import "./theme.css";
import "./picker.css";
import Providers from "@/components/Providers";
import { THEME_INIT } from "@/lib/theme.mjs";

// The DEX's public host, for the link card's absolute image address (Next writes localhost into og:image without it).
// Baked in at build time. CI builds one image for every DEX host (no build args), so every host's link card names the devnet host, which serves the same card file.
const HOST = process.env.NEXT_PUBLIC_DEX_HOST?.trim() || "dex.devnet.romeprotocol.xyz";
const DESCRIPTION = "Swap and provide liquidity on Rome Protocol. Connect any wallet.";
// One card image serves every page (the website's colosseum and ROME card, 1200x630, the file the rewards app uses), so no og:url.
const CARD = { url: "/rome-card.jpg", width: 1200, height: 630, alt: "Rome DEX" };

export const metadata: Metadata = {
  metadataBase: new URL(`https://${HOST}`),
  // Each page names itself ("Pools · Rome DEX") through its own layout; the swap page is plain "Rome DEX".
  title: { default: "Rome DEX", template: "%s · Rome DEX" },
  description: DESCRIPTION,
  openGraph: { type: "website", title: "Rome DEX", description: DESCRIPTION, images: [CARD] },
  twitter: { card: "summary_large_image", title: "Rome DEX", description: DESCRIPTION, images: [{ url: CARD.url, alt: CARD.alt }] },
  // The same icons as the Rome app: the purple Rome mark as SVG and the 180 px iPhone icon (public/favicon.ico stays for browsers that fetch it by default).
  icons: {
    icon: [{ url: "/icon.svg", type: "image/svg+xml" }],
    apple: "/apple-touch-icon.png",
  },
  manifest: "/manifest.webmanifest",
  appleWebApp: { capable: true, title: "Rome DEX", statusBarStyle: "black" },
};

// The tint of the phone's address bar: the app's own dark ground.
export const viewport: Viewport = { themeColor: "#130117" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // suppressHydrationWarning: with the "theme" switch on, the head script sets attributes on <html> before React runs.
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Applies the remembered theme before the first paint, only if an earlier visit saw the "theme" switch on. Does nothing otherwise. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
      </head>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
