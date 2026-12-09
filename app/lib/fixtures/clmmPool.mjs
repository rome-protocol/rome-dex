// A CLMM Pool account the way clmm/src/state.rs packs it, for tests (not a test file: the CI glob is *.test.mjs).
import { PublicKey } from "@solana/web3.js";
import { CLMM_POOL_LEN, clmmPoolAddress, clmmVaults } from "../clmmOpen.mjs";

export const CLMM = "cLMnFFfMWiY2112VJ57PjBmYRZkSBLxPnpd7DuzMS5i";
export const A = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
export const B = "So11111111111111111111111111111111111111112";
export const [M0, M1] = Buffer.compare(new PublicKey(A).toBuffer(), new PublicKey(B).toBuffer()) < 0 ? [A, B] : [B, A];
const k = (b58) => new PublicKey(b58).toBytes();

/** A Pool account the way clmm/src/state.rs packs it (378 bytes). */
export function poolBytes({ mint0 = M0, mint1 = M1, feePips = 3000, spacing = 64, vault0, vault1, init = 1, len = CLMM_POOL_LEN } = {}) {
  const pool = clmmPoolAddress(CLMM, mint0, mint1, feePips);
  const v = clmmVaults(pool, mint0, mint1);
  const b = new Uint8Array(len);
  b[0] = init; b[1] = 255;
  b.set(k(mint0), 2); b.set(k(mint1), 34); b.set(k(vault0 ?? v.vault0), 66); b.set(k(vault1 ?? v.vault1), 98);
  const dv = new DataView(b.buffer);
  dv.setUint32(130, feePips, true); dv.setUint16(134, spacing, true);
  return { address: pool, data: b };
}

