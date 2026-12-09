// SPDX-License-Identifier: LicenseRef-Rome-Protocol
pragma solidity 0.8.24;

import {RomeClmmRouter} from "../src/RomeClmmRouter.sol";
import {StatefulCpiFixture, MockCpi} from "./StatefulCpiFixture.sol";

interface IVmProof {
    function prank(address) external;
    function deal(address, uint256) external;
    function assume(bool) external;
}

/// halmos cheatcodes. A plain forge run never calls them (only check_* functions do).
interface ISvm {
    function createBytes(uint256 byteSize, string calldata name) external returns (bytes memory);
}

interface IProofHelper {
    function ata(address user, bytes32 mint) external view returns (bytes32);
    function pda(address user) external view returns (bytes32);
}

/// The helper precompile as MockHelper models it (ata and pda are distinct keccak values per input,
/// so two users never share an account), plus a record of every create_ata call: who it was for and
/// which mint. ata and pda are view calls, so the router cannot make a state-changing call through
/// them; create_ata is the only recorded one.
contract SpyHelper {
    address[] public createdUser;
    bytes32[] public createdMint;

    function ata(address user, bytes32 mint) external pure returns (bytes32) {
        return keccak256(abi.encode("ata", user, mint));
    }

    function pda(address user) external pure returns (bytes32) {
        return keccak256(abi.encode("pda", user));
    }

    function create_ata(address user, bytes32 mint) external {
        createdUser.push(user);
        createdMint.push(mint);
    }

    function createdCount() external view returns (uint256) {
        return createdUser.length;
    }
}

/// A stand-in for either precompile (etched in place of MockCpi or SpyHelper) that reverts with a marker on
/// ANY call. A swap that reaches it surfaces the marker as its own revert data (the router bubbles the
/// revert of an external call), so "the router reverted with its own error" proves the router never got as
/// far as the precompile: a spy's record is rolled back by the revert and cannot show that.
contract RevertingPrecompile {
    error PrecompileReached();

    fallback() external {
        revert PrecompileReached();
    }
}

/// Shared set-up for the symbolic proofs (halmos check_* functions) and their fuzz twins (forge
/// testFuzz_* functions): the real RomeClmmRouter, MockCpi at the CPI precompile address, SpyHelper at
/// the helper address. The precompile is assumed to behave as MockCpi and SpyHelper model it; Rome's
/// own precompile is out of scope (contracts/test/README.md, "Router proofs").
abstract contract RouterProofBase is StatefulCpiFixture {
    IVmProof constant pvm = IVmProof(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);
    bytes32 constant CLMM = bytes32(uint256(0xC1));
    uint16 constant AMOUNT_OFFSET = 64;
    /// TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA
    bytes32 constant TOKEN_PROGRAM =
        0x06ddf6e1d765a193d9cbe146ceeb79ac1cb485ed5f5b37913a8cf5857eff00a9;

    RomeClmmRouter router;
    SpyHelper spy;

    /// One symbolic swap: who calls, which pool row is registered, and what the swap is asked to do.
    /// bef and aft are the destination ATA's token amount before and after the CPI (what the mock
    /// precompile delivers).
    struct S {
        address user;
        bytes32 id;
        bytes32 v0;
        bytes32 v1;
        bytes32 m0;
        bytes32 m1;
        bool zfo;
        uint64 amtIn;
        uint64 minOut;
        uint128 lim;
        uint64 bef;
        uint64 aft;
    }

    /// The admin state a swap runs under. A swap proof registers its one row, then builds this state with
    /// the router's own admin functions, so each proof that uses it runs from a symbolic state and not only
    /// from the freshly deployed one: the pauser is pa, the pending owner is po, the registry is frozen when doFreeze
    /// is set, and when accept is set po has accepted (so the owner is po, not the deployer). paused stays
    /// false here (a pause then unpause leaves the very same storage); paused swaps are P5a.
    struct Adm {
        address pa;
        address po;
        bool doFreeze;
        bool accept;
    }

    /// 1 to 3 tick arrays as one argument (n of them used; the other pubkeys are ignored).
    struct T {
        uint8 n;
        bytes32 a;
        bytes32 b;
        bytes32 c;
    }

    function _tk(T memory k) internal pure returns (bytes32[] memory) {
        return _ticks(k.n, k.a, k.b, k.c);
    }

    function svmBytes(uint256 n, string memory name) internal returns (bytes memory) {
        return ISvm(0xF3993A62377BCd56AE39D773740A5390411E8BC9).createBytes(n, name);
    }

    function _setupRouter() internal {
        _setupStatefulCpi();
        svm.etch(HELPER_ADDR, address(new SpyHelper()).code);
        spy = SpyHelper(HELPER_ADDR);
        router = new RomeClmmRouter(CLMM);
    }

    /// Replace both precompiles by RevertingPrecompile (see there). After this the spy records can no longer
    /// be read: a check that calls it asserts on the exact revert data instead.
    function _etchReverting() internal {
        svm.etch(CPI_ADDR, address(new RevertingPrecompile()).code);
        svm.etch(HELPER_ADDR, address(new RevertingPrecompile()).code);
    }

    function _ata(address user, bytes32 mint) internal view returns (bytes32) {
        return IProofHelper(HELPER_ADDR).ata(user, mint);
    }

    function _pda(address user) internal view returns (bytes32) {
        return IProofHelper(HELPER_ADDR).pda(user);
    }

    /// 1 to 3 tick arrays (the router accepts no other count). n is clamped by the caller's assume.
    function _ticks(uint8 n, bytes32 a, bytes32 b, bytes32 c) internal pure returns (bytes32[] memory t) {
        if (n == 1) {
            t = new bytes32[](1);
            t[0] = a;
        } else if (n == 2) {
            t = new bytes32[](2);
            t[0] = a;
            t[1] = b;
        } else {
            t = new bytes32[](3);
            t[0] = a;
            t[1] = b;
            t[2] = c;
        }
    }

    /// n tick arrays (all the same pubkey: the pause check never looks at them).
    function _ticksN(uint8 n, bytes32 a) internal pure returns (bytes32[] memory t) {
        // concrete sizes only: a symbolic memory allocation is not something halmos can model
        if (n == 0) {
            t = new bytes32[](0);
        } else if (n == 1) {
            t = new bytes32[](1);
            t[0] = a;
        } else if (n == 2) {
            t = new bytes32[](2);
            t[0] = a;
            t[1] = a;
        } else if (n == 3) {
            t = new bytes32[](3);
            t[0] = a;
            t[1] = a;
            t[2] = a;
        } else {
            t = new bytes32[](4);
            t[0] = a;
            t[1] = a;
            t[2] = a;
            t[3] = a;
        }
    }

    function _register(bytes32 id, bytes32 v0, bytes32 v1, bytes32 m0, bytes32 m1) internal {
        bytes32[5] memory a = [id, v0, v1, m0, m1];
        router.registerPool(id, a);
    }

    function _registerS(S memory s) internal {
        _register(s.id, s.v0, s.v1, s.m0, s.m1);
    }

    function _dstMint(S memory s) internal pure returns (bytes32) {
        return s.zfo ? s.m1 : s.m0;
    }

    function _srcMint(S memory s) internal pure returns (bytes32) {
        return s.zfo ? s.m0 : s.m1;
    }

    /// Seeds the destination ATA's amount to bef and queues the one effect that moves it to aft.
    function _deliver(S memory s) internal {
        bytes32 dst = _ata(s.user, _dstMint(s));
        cpi.set(dst, AMOUNT_OFFSET, s.bef);
        MockCpi.Effect[] memory e = new MockCpi.Effect[](1);
        e[0] = MockCpi.Effect({acct: dst, offset: AMOUNT_OFFSET, delta: int256(uint256(s.aft)) - int256(uint256(s.bef))});
        cpi.queueBatch(e);
    }

    function _swap(S memory s, bytes32[] memory t) internal returns (bool ok, bytes memory ret) {
        pvm.prank(s.user);
        (ok, ret) =
            address(router).call(abi.encodeCall(RomeClmmRouter.swap, (s.id, s.zfo, s.amtIn, s.minOut, s.lim, t)));
    }

    /// Build the admin state ad (see Adm). The caller is the deployer, who is the owner until accept.
    function _adminState(Adm memory ad) internal {
        router.setPauser(ad.pa);
        router.transferOwnership(ad.po);
        if (ad.doFreeze) router.freeze();
        if (ad.accept && ad.po != address(0)) {
            pvm.prank(ad.po);
            router.acceptOwnership();
        }
    }

    /// Register the row, build the admin state, arrange the delivery.
    function _setupSwap(S memory s, Adm memory ad) internal {
        _assumeScenario(s);
        _registerS(s);
        _adminState(ad);
        _deliver(s);
    }

    /// Set up (see _setupSwap), then run the swap as s.user.
    function _runSwap(S memory s, Adm memory ad, bytes32[] memory t) internal returns (bool ok, bytes memory ret) {
        _setupSwap(s, ad);
        (ok, ret) = _swap(s, t);
    }

    /// Scenario preconditions: a real pool id, and a caller that is not the router itself (the router
    /// makes no call into itself, so msg.sender is never its own address).
    function _assumeScenario(S memory s) internal {
        pvm.assume(s.id != bytes32(0));
        pvm.assume(s.user != address(router));
    }

    function _s(
        address user,
        bytes32 id,
        bytes32 v0,
        bytes32 v1,
        bytes32 m0,
        bytes32 m1,
        bool zfo,
        uint64 amtIn,
        uint64 minOut,
        uint128 lim,
        uint64 bef,
        uint64 aft
    ) internal pure returns (S memory) {
        return S(user, id, v0, v1, m0, m1, zfo, amtIn, minOut, lim, bef, aft);
    }
}
