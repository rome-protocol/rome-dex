"use client";
// The chips of a pool row or page: ONE per kind however many tokens carry it (a pool of two unverified tokens has one "Unverified"), with a tooltip that names the
// token(s). "Look-alike" is its own chip. Nothing when no token is tagged or the answer does not say (lib/tokenLabel.mjs poolTags).
// "Created by you": the pool's served creator is the connected wallet's identity (lib/creatorMatch.mjs); the chip shows on every open-pool row and on the pool's page.
import { Tip } from "@/components/Tooltip";
import { poolTags } from "@/lib/tokenLabel.mjs";
import type { TagFacts } from "@/components/TokenTag";

type Facts = (TagFacts & { symbol?: string }) | null | undefined;

export function PoolTags({ a, b, testid }: { a: Facts; b: Facts; testid: string }) {
  return (
    <>
      {poolTags(a, b).map((t) => (
        <Tip key={t.tag} text={t.tip} align="start">
          <span className={`ttag${t.look ? " ttag-look" : ""}`} tabIndex={0} data-testid={`${testid}-${t.look ? "lookalike" : "unverified"}`}>{t.tag}</span>
        </Tip>
      ))}
    </>
  );
}

export function CreatedTag({ testid = "created-by-you" }: { testid?: string }) {
  return <span className="ttag ttag-mine" data-testid={testid}>Created by you</span>;
}
