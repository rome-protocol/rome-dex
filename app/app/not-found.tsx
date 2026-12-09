import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Page not found" };

// Any unknown address, and a page that is switched off (Farms): the app's own page, in the app's colours, with the way back.
export default function NotFound() {
  return (
    <div className="wrap page" data-testid="not-found">
      <div className="card an-state" style={{ textAlign: "center", padding: "40px 20px" }}>
        <b style={{ fontSize: 20 }}>Page not found</b>
        <p>There is nothing at this address.</p>
        <Link href="/" className="btn" data-testid="not-found-home" style={{ marginTop: 10, display: "inline-flex" }}>Go to Swap</Link>
      </div>
    </div>
  );
}
