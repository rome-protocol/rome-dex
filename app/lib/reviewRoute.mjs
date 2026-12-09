// reviewRoute.mjs: the route a swap review is for. When the person opens the review the card pins {market, direction, fee tier, pool}; the review
// closes and nothing is sent if any of the four differs later (the market left the book, was hidden, or the switch went off, and the card fell back to
// the chain's default market), and the send path checks the pin again right before it signs.

/** The pin of a route: one string, so two routes are the same route only when all four parts are equal. */
export const routeKey = ({ pairId, dir, tier, swapState }) => [pairId ?? "", dir ?? "", tier ?? "", swapState ?? ""].join("|");

/** The route may be sent: it is the pinned one now, and it is the one the send was built from. `pin` is null when no review was opened. */
export const routeMayBeSent = (pin, built, now) => pin != null && pin.key === built && pin.key === now;

/** What the screen says when the pinned route is gone; the market's name is the one the person reviewed. */
export const routeLeftText = (label) => `${label} left the list. Nothing was sent.`;
