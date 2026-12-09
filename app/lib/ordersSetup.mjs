// The setup steps an EVM-lane order placement needs first, as a pure function of what the chain read says (lib/orders.ts reads, this decides).
// Order: fund a cold account, create the input escrow, create the owner's output account when it is missing.
// The keeper never pays an owner's token-account rent, so every fill finds the output account made by the owner at placement.
// For SOL it is the owner's wSOL account: an EVM user's SOL is wSOL there, and the orders program pays an existing account as wSOL
// and plain lamports only when none exists, which this lane could not see.
export function evmOrderSetupSteps({ pdaLamports, floor, inEscrowExists, dstAtaExists }) {
  const steps = [];
  if (pdaLamports < floor) steps.push("fund");
  if (!inEscrowExists) steps.push("escrow");
  if (!dstAtaExists) steps.push("dstAta");
  return steps;
}
