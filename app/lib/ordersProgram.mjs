// The chain's orders program id as plain text (chains.yaml `orders.program`), so server code can read it without loading lib/orders.ts,
// which pulls in the wallet code. Throws when the chain has no orders entry: orders are off there.
export function ordersProgramOf(chain) {
  const program = chain?.orders?.program;
  if (!program) throw new Error(`chain ${chain?.chainId ?? "?"} has no orders program in the chains file`);
  return program;
}

/** How far below the market the DCA form's default minimum price sits, in bps (1%). A chain overrides it with `orders.dcaFloorBps`. */
export const DEFAULT_DCA_FLOOR_BPS = 100;

/** The chain's DCA default floor in bps: its own setting, else the default. */
export const dcaFloorBpsOf = (chain) => chain?.orders?.dcaFloorBps ?? DEFAULT_DCA_FLOOR_BPS;
