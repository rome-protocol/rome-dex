// base58.mjs: base58 to bytes, for Solana instruction data and addresses.

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const B58MAP = new Map([...B58].map((c, i) => [c, i]));

/** Base58 to bytes. Leading "1" characters are leading zero bytes. Returns null for text that is not base58. */
export function b58decode(str) {
  if (typeof str !== "string" || str.length === 0) return null;
  const bytes = []; // little endian
  for (const ch of str) {
    const v = B58MAP.get(ch);
    if (v === undefined) return null;
    let carry = v;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  let zeros = 0;
  while (zeros < str.length && str[zeros] === "1") zeros++;
  return Uint8Array.from([...new Array(zeros).fill(0), ...bytes.reverse()]);
}
