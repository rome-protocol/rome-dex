"use client";
// The tag a token that is not verified carries, "Unverified" or "Look-alike" (lib/tokenLabel.mjs): in the token picker, the market list and under the swap card's token pill.
// Nothing when the token is verified or the answer does not say (the open-pools switch is off).
import { tokenTag, LOOKALIKE } from "@/lib/tokenLabel.mjs";

export interface TagFacts { verified?: boolean; lookalikeOf?: string | null }

export function TokenTag({ facts, testid = "token-tag" }: { facts?: TagFacts | null; testid?: string }) {
  const tag = tokenTag(facts);
  if (!tag) return null;
  return <span className={`ttag${tag === LOOKALIKE ? " ttag-look" : ""}`} data-testid={testid}>{tag}</span>;
}
