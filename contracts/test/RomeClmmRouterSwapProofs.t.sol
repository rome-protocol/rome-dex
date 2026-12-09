// SPDX-License-Identifier: LicenseRef-Rome-Protocol
pragma solidity 0.8.24;

import {RomeClmmRouter} from "../src/RomeClmmRouter.sol";
import {StatefulCpiFixture, MockCpi} from "./StatefulCpiFixture.sol";
import {RouterProofBase, SpyHelper} from "./RouterProofBase.sol";
import {ClmmSwapLayout} from "./ClmmSwapLayout.sol";

/// Symbolic proofs of RomeClmmRouter.swap (halmos: every check_* function, symbolic inputs within the stated
/// assumptions) and, in the same file, a fuzz twin of each (forge: every testFuzz_* function, sampled inputs). The
/// property bodies are shared, so the fuzz run exercises the proof's own set-up and assertions on samples.
///
/// Properties (plain words in contracts/test/README.md, "Router proofs"):
///   P1 custody-less, P2 minimum output, P3 account binding, P4 instruction layout.
/// Assumptions: the CPI and helper precompiles behave as MockCpi and SpyHelper model them (Rome's
/// precompile is out of scope); the caller is not the router itself; the registered row is any row
/// registerPool accepts (a pool id other than zero). The proofs of a swap that proceeds (P1 custody-less swap,
/// P2, P3 account binding, P4) run under a symbolic admin state (RouterProofBase.Adm: any pauser, any pending
/// owner, frozen or not, owner changed or not, router not paused) with that one row in the registry, plus a
/// second live row at a symbolic key in the P1 swap proof; the guard proof and the value proof start from the
/// deployed state.
contract RomeClmmRouterSwapProofs is RouterProofBase {
    function setUp() public {
        _setupRouter();
    }

    // ───────────────────────── shared property bodies ─────────────────────────

    /// P2/P4 on a swap that succeeds: the router returns exactly delivered, and the CPI carries
    /// the exact layout with the caller's minOut.
    function _propDataLayout(S memory s, Adm memory ad, bytes32[] memory t) internal {
        pvm.assume(s.aft >= s.bef && s.aft - s.bef >= s.minOut);
        (bool ok, bytes memory ret) = _runSwap(s, ad, t);
        assert(ok);
        assert(abi.decode(ret, (uint64)) == s.aft - s.bef);
        assert(cpi.recordedCount() == 1);
        assert(cpi.recordedProgramId(0) == router.CLMM_PROGRAM());
        bytes memory data = cpi.recordedData(0);
        // the bytes the CLMM program would parse out of the data are exactly the inputs
        (bool dok, bool zfo, uint64 amtIn, uint64 minOut, uint128 lim) = ClmmSwapLayout.decode(data);
        assert(dok);
        assert(zfo == s.zfo);
        assert(amtIn == s.amtIn);
        assert(minOut == s.minOut);
        assert(lim == s.lim);
        // and the bytes equal the reference encoding, byte for byte
        assert(ClmmSwapLayout.equal(data, ClmmSwapLayout.encode(s.zfo, s.amtIn, s.minOut, s.lim)));
    }

    /// Slot idx of the one CPI is the caller's ATA for mint: writable, not a signer, never the ATA for the same
    /// mint of one symbolic other address, never the router's ATA for either registered mint, never the router's PDA.
    function _assertUserAta(uint256 idx, S memory s, bytes32 mint, address other) internal view {
        _assertMeta(idx, _ata(s.user, mint), false, true);
        bytes32 key = cpi.recordedAccountAt(0, idx).pubkey;
        assert(key != _ata(other, mint));
        _assertNotRouterAccount(key, s.m0, s.m1);
    }

    function _assertNotRouterAccount(bytes32 key, bytes32 m0, bytes32 m1) internal view {
        assert(key != _ata(address(router), m0) && key != _ata(address(router), m1));
        assert(key != _pda(address(router)));
    }

    /// P3 and P1 (Solana side): the metas of the one CPI. Slots 0, 4 and 5 are exactly the registered row's
    /// accounts (whatever the owner registered, the router PDA included: a registered row is the owner's
    /// choice, and the CLMM program checks pool and vaults against the real pool, A3); slots 2 and 3 are
    /// the caller's ATAs, never the router PDA or the router's ATA for either registered mint.
    function _propAccountBinding(S memory s, Adm memory ad, bytes32[] memory t, address other) internal {
        pvm.assume(s.aft >= s.bef && s.aft - s.bef >= s.minOut);
        pvm.assume(other != s.user && other != address(router));
        (bool ok,) = _runSwap(s, ad, t);
        assert(ok);
        assert(cpi.recordedAccountsCount(0) == 7 + t.length);

        // [0] pool: the registered pool PDA, writable (slots 0, 4 and 5 are exactly the registered row's
        // accounts, whatever the owner registered)
        _assertMeta(0, s.id, false, true);
        // [1] authority: the ROUTER's own PDA (never the caller's), the one signer
        _assertMeta(1, _pda(address(router)), true, false);
        assert(_pda(address(router)) != _pda(s.user));
        // [2] source and [3] destination: the CALLER's ATAs for the registered mints, writable
        _assertUserAta(2, s, _srcMint(s), other);
        _assertUserAta(3, s, _dstMint(s), other);
        // [4] [5] the registered vaults in fixed order, writable
        _assertMeta(4, s.v0, false, true);
        _assertMeta(5, s.v1, false, true);
        // [6] the SPL token program, read-only
        _assertMeta(6, TOKEN_PROGRAM, false, false);
        // [7..] the caller's tick arrays, in order, writable, never a signer
        for (uint256 i = 0; i < t.length; i++) {
            _assertMeta(7 + i, t[i], false, true);
        }
        // exactly one signer in the whole list (index 1)
        for (uint256 i = 0; i < 7 + t.length; i++) {
            assert(cpi.recordedAccountAt(0, i).is_signer == (i == 1));
        }
    }

    function _assertMeta(uint256 idx, bytes32 key, bool signer, bool writable) internal view {
        MockCpi.AccountMeta memory m = cpi.recordedAccountAt(0, idx);
        assert(m.pubkey == key && m.is_signer == signer && m.is_writable == writable);
    }

    /// P1: a swap that succeeds leaves the router's ETH balance, its whole state, its registry (the swapped row as it was,
    /// and one other row, live or empty as the proof chooses, as it was) and the helper's create_ata record
    /// in the shape "one call, for the caller, for the destination mint". The registry holds the swapped row
    /// and at most this one other row; a third row is not enumerated (README, Limits).
    function _propCustodyless(
        S memory s, Adm memory ad, bytes32[] memory t, uint96 bal0, bytes32 other, bool otherLive, bytes32[4] memory ow
    ) internal {
        pvm.assume(s.aft >= s.bef && s.aft - s.bef >= s.minOut);
        pvm.assume(other != s.id);
        pvm.assume(!otherLive || other != bytes32(0));
        pvm.deal(address(router), bal0);
        _assumeScenario(s);
        _registerS(s);
        if (otherLive) _register(other, ow[0], ow[1], ow[2], ow[3]);
        _adminState(ad);
        _deliver(s);
        address ownerBefore = router.owner();
        address pendingBefore = router.pendingOwner();
        bool frozenBefore = router.frozen();
        address pauserBefore = router.pauser();
        bool pausedBefore = router.paused();
        (bool ok,) = _swap(s, t);
        assert(ok);
        assert(address(router).balance == bal0);
        assert(router.owner() == ownerBefore);
        assert(router.pendingOwner() == pendingBefore);
        assert(router.frozen() == frozenBefore);
        assert(router.pauser() == pauserBefore);
        assert(router.paused() == pausedBefore);
        (bytes32 p0, bytes32 p1, bytes32 p2, bytes32 p3, bytes32 p4) = router.pools(s.id);
        assert(p0 == s.id && p1 == s.v0 && p2 == s.v1 && p3 == s.m0 && p4 == s.m1);
        // the other row is as it was: still empty (a row keyed off the pool id would show here), or still the
        // same live row (a swap that deletes or edits another live row would show here)
        (p0, p1, p2, p3, p4) = router.pools(other);
        if (otherLive) {
            assert(p0 == other && p1 == ow[0] && p2 == ow[1] && p3 == ow[2] && p4 == ow[3]);
        } else {
            assert(p0 == 0 && p1 == 0 && p2 == 0 && p3 == 0 && p4 == 0);
        }
        assert(router.CLMM_PROGRAM() == CLMM);
        // the only account the router provisions is the caller's own destination ATA
        assert(spy.createdCount() == 1);
        assert(spy.createdUser(0) == s.user);
        assert(spy.createdMint(0) == _dstMint(s));
        // one CPI, no more
        assert(cpi.recordedCount() == 1);
    }

    /// P2: for ANY amount the precompile leaves in the destination ATA, a swap either reverts or
    /// returns out = after - before >= minOut; it reverts whenever after - before < minOut
    /// (including after < before), and succeeds whenever after >= before and the difference
    /// is at least minOut.
    function _propSlippage(S memory s, Adm memory ad, bytes32[] memory t) internal {
        (bool ok, bytes memory ret) = _runSwap(s, ad, t);
        bool enough = s.aft >= s.bef && s.aft - s.bef >= s.minOut;
        assert(ok == enough);
        if (ok) {
            uint64 out = abi.decode(ret, (uint64));
            assert(out == s.aft - s.bef);
            assert(out >= s.minOut);
        } else if (s.aft >= s.bef) {
            // below the minimum: the router's own error, not some other failure
            assert(keccak256(ret) == keccak256(abi.encodeWithSelector(RomeClmmRouter.OutBelowMinimum.selector)));
        } else {
            // the amount went down: the subtraction reverts with the arithmetic panic (0x11)
            assert(keccak256(ret) == keccak256(abi.encodeWithSignature("Panic(uint256)", 0x11)));
        }
    }

    /// P3: the caller-chosen part of the account list is bounded and the pool must be registered: 0 or
    /// 4 tick arrays (the enumerated lengths; 5 and more meet the same comparison) revert NoTickArrays; a pool id with no registered row reverts UnknownPool;
    /// neither reaches the helper or the CPI. Both precompiles are replaced by RevertingPrecompile first,
    /// so a router that called either before its own check would revert with the marker, not with its own
    /// error (the exact revert data is asserted).
    function _propInputGuards(S memory s, bytes32 other, uint8 n, bytes32 t) internal {
        pvm.assume(n == 0 || n == 4);
        pvm.assume(other != s.id && other != bytes32(0));
        _assumeScenario(s);
        _registerS(s);
        _expectRevert(s, _ticksN(n, t), RomeClmmRouter.NoTickArrays.selector);
        // a pool id that was never registered
        _expectRevert(_withId(s, other), _ticksN(1, t), RomeClmmRouter.UnknownPool.selector);
    }

    function _withId(S memory s, bytes32 id) internal pure returns (S memory c) {
        c = s;
        c.id = id;
    }

    /// The swap against RevertingPrecompile stand-ins reverts with exactly err.
    function _expectRevert(S memory s, bytes32[] memory t, bytes4 err) internal {
        _etchReverting();
        (bool ok, bytes memory ret) = _swap(s, t);
        assert(!ok && keccak256(ret) == keccak256(abi.encodeWithSelector(err)));
    }

    /// P1: no value is accepted and no call changes the router's balance: a call carrying value
    /// reverts, for every selector and every argument of calldata of the length given (196 bytes in the
    /// symbolic check; the router has no receive, fallback or payable function).
    function _propNoValue(bytes memory cd, uint96 value) internal {
        pvm.assume(value > 0);
        pvm.deal(address(this), value);
        uint256 before_ = address(router).balance;
        (bool ok,) = address(router).call{value: value}(cd);
        assert(!ok);
        assert(address(router).balance == before_);
    }

    // ───────────────────────── halmos: symbolic proofs ─────────────────────────

    function check_P4_data_layout(
        S memory s, Adm memory ad, T memory k
    ) public {
        pvm.assume(k.n >= 1 && k.n <= 3);
        _propDataLayout(s, ad, _tk(k));
    }

    function check_P3_account_binding(
        S memory s, Adm memory ad, address other, T memory k
    ) public {
        pvm.assume(k.n >= 1 && k.n <= 3);
        _propAccountBinding(
            s, ad, _tk(k), other
        );
    }

    function check_P1_custodyless_swap(
        S memory s, Adm memory ad, uint96 bal0, bytes32 otherRow, bool otherLive, bytes32 ow0, bytes32 ow1, bytes32 ow2,
        bytes32 ow3, T memory k
    ) public {
        pvm.assume(k.n >= 1 && k.n <= 3);
        _propCustodyless(
            s, ad, _tk(k), bal0, otherRow, otherLive, [ow0, ow1, ow2, ow3]
        );
    }

    function check_P2_slippage(
        S memory s, Adm memory ad, T memory k
    ) public {
        pvm.assume(k.n >= 1 && k.n <= 3);
        _propSlippage(s, ad, _tk(k));
    }

    function check_P3_input_guards(S memory s, bytes32 other, uint8 n, bytes32 t) public {
        _propInputGuards(s, other, n, t);
    }

    /// Any selector and any arguments in 196 bytes of calldata (the widest function, registerPool, takes 196):
    /// calls carrying value revert. The swap selector with a symbolic dynamic-array block fails in
    /// the non-payable guard before any array is read, so it is covered too.
    function check_P1_no_value_accepted(uint96 value) public {
        _propNoValue(svmBytes(196, "cd"), value);
    }

    // ───────────────────────── forge: fuzz twins ─────────────────────────

    function testFuzz_P4_data_layout(
        S memory s, Adm memory ad, T memory k
    ) public {
        k.n = uint8(k.n % 3) + 1;
        _propDataLayout(s, ad, _tk(k));
    }

    function testFuzz_P3_account_binding(
        S memory s, Adm memory ad, address other, T memory k
    ) public {
        k.n = uint8(k.n % 3) + 1;
        _propAccountBinding(
            s, ad, _tk(k), other
        );
    }

    function testFuzz_P1_custodyless_swap(
        S memory s, Adm memory ad, uint96 bal0, bytes32 otherRow, bool otherLive, bytes32 ow0, bytes32 ow1, bytes32 ow2,
        bytes32 ow3, T memory k
    ) public {
        k.n = uint8(k.n % 3) + 1;
        _propCustodyless(
            s, ad, _tk(k), bal0, otherRow, otherLive, [ow0, ow1, ow2, ow3]
        );
    }

    function testFuzz_P2_slippage(
        S memory s, Adm memory ad, T memory k
    ) public {
        k.n = uint8(k.n % 3) + 1;
        _propSlippage(s, ad, _tk(k));
    }

    function testFuzz_P3_input_guards(S memory s, bytes32 other, uint8 n, bytes32 t) public {
        n = n % 2 == 0 ? 0 : 4;
        _propInputGuards(s, other, n, t);
    }

    function testFuzz_P1_no_value_accepted(bytes4 sel, bytes calldata rest, uint96 value) public {
        _propNoValue(abi.encodePacked(sel, rest), value);
    }
}
