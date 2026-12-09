// SPDX-License-Identifier: LicenseRef-Rome-Protocol
pragma solidity 0.8.24;

import {RomeClmmRouter} from "../src/RomeClmmRouter.sol";
import {StatefulCpiFixture, MockCpi} from "./StatefulCpiFixture.sol";

interface IVmJson {
    function readFile(string calldata) external view returns (string memory);
    function parseJsonUint(string calldata, string calldata) external pure returns (uint256);
    function parseJsonBool(string calldata, string calldata) external pure returns (bool);
    function parseJsonBytes(string calldata, string calldata) external pure returns (bytes memory);
    function parseJsonBytes32(string calldata, string calldata) external pure returns (bytes32);
    function parseJsonBytes32Array(string calldata, string calldata) external pure returns (bytes32[] memory);
}

interface IHelperView {
    function ata(address user, bytes32 mint) external view returns (bytes32);
    function pda(address user) external view returns (bytes32);
}

/// The router's CLMM swap emits the instruction the direct path sends.
///
/// lane-equivalence-clmm-swap.json holds, per row, the instruction the app builds for an EVM wallet that calls the CPI precompile itself
/// (decoded from the calldata it sends): the CLMM program's data bytes and its tick arrays. The router must emit, for the same pool, direction,
/// amounts and tick arrays, the same data bytes and the same accounts in the same order with the same flags: the pool, the signer (the router's
/// own PDA instead of the user's, since the user grants it an allowance), the user's source and destination accounts, both vaults, the token
/// program and the tick arrays. A mismatch is a real encoding difference between the two ways in, whichever side is wrong.
contract RomeClmmRouterLaneEquivalenceTest is StatefulCpiFixture {
    IVmJson constant jvm = IVmJson(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);
    bytes32 constant CLMM_PROGRAM = bytes32(uint256(0xC1));
    bytes32 constant SPL_PROGRAM_ID = 0x06ddf6e1d765a193d9cbe146ceeb79ac1cb485ed5f5b37913a8cf5857eff00a9;
    uint16 constant TOKEN_AMOUNT_OFFSET = 64;

    RomeClmmRouter router;

    function setUp() public {
        _setupStatefulCpi();
        router = new RomeClmmRouter(CLMM_PROGRAM);
    }

    function _key(uint256 row, string memory field) internal pure returns (string memory) {
        return string.concat(".rows[", _str(row), "].", field);
    }

    function _str(uint256 v) internal pure returns (string memory) {
        if (v == 0) return "0";
        uint256 n = v;
        uint256 len;
        while (n != 0) { len++; n /= 10; }
        bytes memory b = new bytes(len);
        while (v != 0) { b[--len] = bytes1(uint8(48 + (v % 10))); v /= 10; }
        return string(b);
    }

    function test_router_emits_the_direct_paths_instruction() public {
        string memory json = jvm.readFile("test/vectors/lane-equivalence-clmm-swap.json");
        uint256 count = jvm.parseJsonUint(json, ".count");
        require(count >= 8, "the vector file holds the cases");
        bool sawOne;
        bool sawThree;
        for (uint256 i = 0; i < count; i++) {
            _replay(json, i);
        }
        // The rows read one, two and three tick arrays.
        for (uint256 i = 0; i < count; i++) {
            uint256 n = jvm.parseJsonBytes32Array(json, _key(i, "tickArrays")).length;
            if (n == 1) sawOne = true;
            if (n == 3) sawThree = true;
        }
        require(sawOne && sawThree, "the rows cover one and three tick arrays");
    }

    function _replay(string memory json, uint256 i) internal {
        bytes32 pool = jvm.parseJsonBytes32(json, _key(i, "pool"));
        bytes32 vault0 = jvm.parseJsonBytes32(json, _key(i, "vault0"));
        bytes32 vault1 = jvm.parseJsonBytes32(json, _key(i, "vault1"));
        bytes32 mint0 = jvm.parseJsonBytes32(json, _key(i, "mint0"));
        bytes32 mint1 = jvm.parseJsonBytes32(json, _key(i, "mint1"));
        bool zeroForOne = jvm.parseJsonBool(json, _key(i, "zeroForOne"));
        uint64 amountIn = uint64(jvm.parseJsonUint(json, _key(i, "amountIn")));
        uint64 minOut = uint64(jvm.parseJsonUint(json, _key(i, "minOut")));
        uint128 limit = uint128(jvm.parseJsonUint(json, _key(i, "sqrtPriceLimit")));
        bytes32[] memory arrays = jvm.parseJsonBytes32Array(json, _key(i, "tickArrays"));
        bytes memory data = jvm.parseJsonBytes(json, _key(i, "data"));

        bytes32[5] memory a = [pool, vault0, vault1, mint0, mint1];
        (bytes32 known,,,,) = router.pools(pool);
        if (known == 0) router.registerPool(pool, a);

        (bytes32 srcMint, bytes32 dstMint) = zeroForOne ? (mint0, mint1) : (mint1, mint0);
        bytes32 dstAta = IHelperView(HELPER_ADDR).ata(address(this), dstMint);
        // The router reverts when less than minOut arrives: queue exactly that credit so the swap goes through at the boundary.
        MockCpi.Effect[] memory effects = new MockCpi.Effect[](1);
        effects[0] = MockCpi.Effect({acct: dstAta, offset: TOKEN_AMOUNT_OFFSET, delta: int256(uint256(minOut))});
        cpi.queueBatch(effects);

        uint256 call = cpi.recordedCount();
        router.swap(pool, zeroForOne, amountIn, minOut, limit, arrays);

        require(cpi.recordedProgramId(call) == CLMM_PROGRAM, "program");
        require(keccak256(cpi.recordedData(call)) == keccak256(data), "the router's data bytes differ from the direct path's");
        require(cpi.recordedAccountsCount(call) == 7 + arrays.length, "account count");
        _meta(call, 0, pool, false, true);
        _meta(call, 1, IHelperView(HELPER_ADDR).pda(address(router)), true, false);
        _meta(call, 2, IHelperView(HELPER_ADDR).ata(address(this), srcMint), false, true);
        _meta(call, 3, dstAta, false, true);
        _meta(call, 4, vault0, false, true);
        _meta(call, 5, vault1, false, true);
        _meta(call, 6, SPL_PROGRAM_ID, false, false);
        for (uint256 k = 0; k < arrays.length; k++) {
            _meta(call, 7 + k, arrays[k], false, true);
        }
    }

    function _meta(uint256 call, uint256 idx, bytes32 key, bool signer, bool writable) internal view {
        MockCpi.AccountMeta memory m = cpi.recordedAccountAt(call, idx);
        require(m.pubkey == key, "account");
        require(m.is_signer == signer, "signer flag");
        require(m.is_writable == writable, "writable flag");
    }
}
