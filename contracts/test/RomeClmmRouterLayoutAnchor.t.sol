// SPDX-License-Identifier: LicenseRef-Rome-Protocol
pragma solidity 0.8.24;

import {ClmmSwapLayout} from "./ClmmSwapLayout.sol";

interface IVmAnchor {
    function readFile(string calldata) external view returns (string memory);
    function parseBytes(string calldata) external pure returns (bytes memory);
}

/// Ties the independent layout the symbolic proofs use (ClmmSwapLayout) to the same hand-authored golden
/// vector files the Rust program tests assert against (contracts/test/vectors/clmm_swap_*.hex). The
/// halmos proof then says "the router's bytes equal ClmmSwapLayout for every successful swap"; this test says
/// "ClmmSwapLayout agrees with the two shared golden vectors" (one per direction), so the layout is anchored to the
/// Rust side's file at those two points; it does not show the layout equals the Rust decoder on other inputs.
contract RomeClmmRouterLayoutAnchorTest {
    IVmAnchor constant vm = IVmAnchor(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);

    function _vector(string memory name) internal view returns (bytes memory) {
        return vm.parseBytes(vm.readFile(string.concat("test/vectors/", name)));
    }

    function test_layout_matches_golden_zero_for_one() public view {
        bytes memory golden = _vector("clmm_swap_zero_for_one.hex");
        (bool ok, bool zfo, uint64 amountIn, uint64 minOut, uint128 limit) = ClmmSwapLayout.decode(golden);
        require(ok, "golden vector rejected by the layout");
        require(zfo, "direction");
        require(amountIn == 0x0102030405060708, "amount_in");
        require(minOut == 0x1112131415161718, "min_amount_out");
        require(limit == 0x2122232425262728292a2b2c2d2e2f30, "sqrt_price_limit");
        require(ClmmSwapLayout.equal(golden, ClmmSwapLayout.encode(true, amountIn, minOut, limit)), "encode");
    }

    function test_layout_matches_golden_one_for_zero() public view {
        bytes memory golden = _vector("clmm_swap_one_for_zero.hex");
        (bool ok, bool zfo, uint64 amountIn, uint64 minOut, uint128 limit) = ClmmSwapLayout.decode(golden);
        require(ok, "golden vector rejected by the layout");
        require(!zfo, "direction");
        require(amountIn == 0x3132333435363738, "amount_in");
        require(minOut == 0x4142434445464748, "min_amount_out");
        require(limit == 0x5152535455565758595a5b5c5d5e5f60, "sqrt_price_limit");
        require(ClmmSwapLayout.equal(golden, ClmmSwapLayout.encode(false, amountIn, minOut, limit)), "encode");
    }

    /// The decoder refuses what the program refuses: a wrong tag, a wrong length, a flag above 1.
    function test_layout_rejects_what_the_program_rejects() public pure {
        bytes memory good = ClmmSwapLayout.encode(true, 1, 2, 3);
        (bool ok,,,,) = ClmmSwapLayout.decode(good);
        require(ok, "good");
        bytes memory bad = ClmmSwapLayout.encode(true, 1, 2, 3);
        bad[0] = 0x06;
        (ok,,,,) = ClmmSwapLayout.decode(bad);
        require(!ok, "tag");
        bad = ClmmSwapLayout.encode(true, 1, 2, 3);
        bad[1] = 0x02;
        (ok,,,,) = ClmmSwapLayout.decode(bad);
        require(!ok, "flag");
        (ok,,,,) = ClmmSwapLayout.decode(new bytes(33));
        require(!ok, "length");
    }
}
