// SPDX-License-Identifier: LicenseRef-Rome-Protocol
pragma solidity 0.8.24;

/// The CLMM Swap instruction data layout, written a second time and independently of the router's own
/// encoder (clmm/src/instruction.rs is the source of truth): tag u8 = 7, zero_for_one u8 (0 or 1),
/// amount_in u64 LE, min_amount_out u64 LE, sqrt_price_limit u128 LE; 34 bytes in all.
///
/// `decode` is the program's acceptance rule (tag 7, a 0/1 flag, the little-endian fields), stricter only in length: exactly 34 bytes, which is what the router emits;
/// `encode` writes the bytes one byte at a time, so it shares no code with the router's bit-twiddling
/// byte swap. The halmos checks and the fuzz tests use both; RomeClmmRouterLayoutAnchorTest pins both
/// against the two shared golden vector files, so the layout here cannot drift from the Rust side on those two vectors
/// (it is not shown equal to the Rust decoder on other inputs).
library ClmmSwapLayout {
    uint256 internal constant LENGTH = 34;

    function encode(bool zeroForOne, uint64 amountIn, uint64 minOut, uint128 limit)
        internal
        pure
        returns (bytes memory d)
    {
        d = new bytes(LENGTH);
        d[0] = 0x07;
        d[1] = zeroForOne ? bytes1(0x01) : bytes1(0x00);
        for (uint256 i = 0; i < 8; i++) {
            d[2 + i] = bytes1(uint8(amountIn >> (8 * i)));
            d[10 + i] = bytes1(uint8(minOut >> (8 * i)));
        }
        for (uint256 i = 0; i < 16; i++) {
            d[18 + i] = bytes1(uint8(limit >> (8 * i)));
        }
    }

    /// ok is false when the program would reject the bytes (wrong length, tag or flag).
    function decode(bytes memory d)
        internal
        pure
        returns (bool ok, bool zeroForOne, uint64 amountIn, uint64 minOut, uint128 limit)
    {
        if (d.length != LENGTH || d[0] != 0x07) return (false, false, 0, 0, 0);
        uint8 flag = uint8(d[1]);
        if (flag > 1) return (false, false, 0, 0, 0);
        zeroForOne = flag == 1;
        for (uint256 i = 0; i < 8; i++) {
            amountIn |= uint64(uint8(d[2 + i])) << uint64(8 * i);
            minOut |= uint64(uint8(d[10 + i])) << uint64(8 * i);
        }
        for (uint256 i = 0; i < 16; i++) {
            limit |= uint128(uint8(d[18 + i])) << uint128(8 * i);
        }
        ok = true;
    }

    function equal(bytes memory a, bytes memory b) internal pure returns (bool) {
        if (a.length != b.length) return false;
        for (uint256 i = 0; i < a.length; i++) {
            if (a[i] != b[i]) return false;
        }
        return true;
    }
}
