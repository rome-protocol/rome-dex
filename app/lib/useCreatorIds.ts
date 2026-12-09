"use client";

// The identities the connected wallet creates pools under (lib/creatorMatch.mjs): its Solana address, or the Rome PDA of its EVM address. Empty with no wallet.
import { useMemo } from "react";
import { useWallet } from "@/components/WalletContext";
import { useActiveChain } from "@/lib/chains/store";
import { walletCreatorIds } from "./creatorMatch.mjs";

export function useCreatorIds(): string[] {
  const wallet = useWallet();
  const { chain } = useActiveChain();
  const program = chain?.romeEvmProgramId;
  return useMemo(() => walletCreatorIds({ solana: wallet.solana, evm: wallet.evm, romeEvmProgramId: program }) as string[], [wallet.solana, wallet.evm, program]);
}
