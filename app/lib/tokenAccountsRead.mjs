// tokenAccountsRead.mjs: the ONE definition of the token-accounts read the Positions page makes (a wallet's classic SPL token accounts: mint, owner, amount) and the /rpc relay
// accepts (lib/server/rpcRoute.mjs tokenAccountsRefusal). The browser builds its request from here and the relay checks against the same constants, so they cannot drift.

export const CLASSIC_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/** The one slice a token-accounts read may ask for: mint (32) + owner (32) + amount (8) of each account, which keeps the answer about a fifth of the parsed one. */
export const TOKEN_ACCOUNT_SLICE = Object.freeze({ offset: 0, length: 72 });

/** The params of getTokenAccountsByOwner for `owner`: classic token program, base64, the 72-byte slice, confirmed. */
export const tokenAccountsParams = (owner) => [owner, { programId: CLASSIC_TOKEN_PROGRAM }, { encoding: "base64", dataSlice: { ...TOKEN_ACCOUNT_SLICE }, commitment: "confirmed" }];
