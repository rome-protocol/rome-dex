// SPDX-License-Identifier: LicenseRef-Rome-Protocol
pragma solidity 0.8.24;

import {RomeClmmRouter} from "../src/RomeClmmRouter.sol";
import {RouterProofBase} from "./RouterProofBase.sol";

/// Symbolic proofs (halmos check_* functions) of the router's pause and admin surface, with a fuzz
/// twin (forge testFuzz_*) for the checks that do not take open calldata.
///
///   P5a paused swaps revert (and an unpause restores them: the pause check is not vacuous);
///   P5b access: who may call which admin function (from the deployed state, the deployer as owner);
///   P5c frame: each admin function changes exactly the fields it names and nothing else in the router's fields
///       and the registry rows at two keys (the one the call names, one other that may be a second live row);
///   P5d for ANY calldata other than a swap, from ANY caller, in the prior states of A4 (the deployer as owner, up to
///       two live rows), for calldata of 4, 36 or 196 bytes: who can change which field, no router balance change, no CPI,
///       no helper call: the list of what an admin can and cannot do (contracts/test/README.md, "Router proofs").
/// The prior state holds at most two live rows (at id and at other) and the owner is the deployer; a third live row
/// and an owner changed before the calls are not enumerated (README, Limits).
/// Assumption: the CPI and helper precompiles behave as MockCpi and SpyHelper model them.
contract RomeClmmRouterAdminProofs is RouterProofBase {
    function setUp() public {
        _setupRouter();
    }

    // ───────────────────────── state snapshots ─────────────────────────

    /// Everything an admin function could touch, plus the registry row for two pool ids (the one a
    /// check acts on and one it does not) and the router's ETH balance.
    struct Snap {
        address owner;
        address pendingOwner;
        bool frozen;
        address pauser;
        bool paused;
        bytes32 clmm;
        bytes32[5] rowA;
        bytes32[5] rowO;
        uint256 bal;
    }

    function _row(bytes32 id) internal view returns (bytes32[5] memory r) {
        (r[0], r[1], r[2], r[3], r[4]) = router.pools(id);
    }

    function _snap(bytes32 a, bytes32 o) internal view returns (Snap memory s) {
        s.owner = router.owner();
        s.pendingOwner = router.pendingOwner();
        s.frozen = router.frozen();
        s.pauser = router.pauser();
        s.paused = router.paused();
        s.clmm = router.CLMM_PROGRAM();
        s.rowA = _row(a);
        s.rowO = _row(o);
        s.bal = address(router).balance;
    }

    function _rowEq(bytes32[5] memory x, bytes32[5] memory y) internal pure returns (bool) {
        for (uint256 i = 0; i < 5; i++) {
            if (x[i] != y[i]) return false;
        }
        return true;
    }

    function _eq(Snap memory x, Snap memory y) internal pure returns (bool) {
        return x.owner == y.owner && x.pendingOwner == y.pendingOwner && x.frozen == y.frozen
            && x.pauser == y.pauser && x.paused == y.paused && x.clmm == y.clmm && _rowEq(x.rowA, y.rowA)
            && _rowEq(x.rowO, y.rowO) && x.bal == y.bal;
    }

    /// Nothing escaped the router: no CPI, no helper call (so no token moved and no ATA created).
    function _noSideEffects() internal view returns (bool) {
        return cpi.recordedCount() == 0 && spy.createdCount() == 0;
    }

    function _as(address who, bytes memory cd) internal returns (bool ok, bytes memory ret) {
        pvm.prank(who);
        (ok, ret) = address(router).call(cd);
    }

    function _err(bytes4 sel) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(sel);
    }

    /// A second row of the registry: when live, it is registered at the key `other` with the symbolic
    /// accounts w0..w3 (so the registry holds two live rows when the row at id is live too).
    struct Oth {
        bool live;
        bytes32 w0;
        bytes32 w1;
        bytes32 w2;
        bytes32 w3;
    }

    /// Prior state, built by the owner (this contract, which is therefore always the owner here: no
    /// acceptOwnership in the set-up): a pauser, a pending owner, optionally a registered row at id,
    /// optionally a second live row at other, optionally paused, optionally frozen.
    function _prior(
        address pa, address po, bool preReg, bytes32 id, bytes32[4] memory w, bytes32 other, Oth memory o,
        bool doPause, bool doFreeze
    ) internal {
        pvm.assume(!o.live || (other != bytes32(0) && other != id));
        router.setPauser(pa);
        router.transferOwnership(po);
        if (preReg) _register(id, w[0], w[1], w[2], w[3]);
        if (o.live) _register(other, o.w0, o.w1, o.w2, o.w3);
        if (doPause) router.pause();
        if (doFreeze) router.freeze();
    }

    // ───────────────────────── P5a: pause ─────────────────────────

    /// While paused (from the deployed state), a swap reverts for every pool id (registered or not), every direction, amount,
    /// minimum, limit, and 0 to 4 tick arrays; with 1 to 3 arrays the error is Paused (it is raised
    /// before the registry lookup, before create_ata and before the CPI). The swap runs twice: first
    /// against the spies, which see that nothing was recorded, then against RevertingPrecompile
    /// stand-ins, where a router that reached either precompile before its pause check would
    /// revert with the marker and not with Paused (the spies' records alone would not show that:
    /// a revert rolls them back).
    function _propPausedSwap(S memory s, uint8 n, bytes32 t, address pa, uint8 pausedBy, bool reg) internal {
        pvm.assume(n <= 4);
        pvm.assume(pa != address(0));
        if (reg) {
            pvm.assume(s.id != bytes32(0));
            _registerS(s);
        }
        if (pausedBy == 0) {
            router.pause();
        } else {
            router.setPauser(pa);
            pvm.prank(pa);
            router.pause();
        }
        assert(router.paused());
        _deliver(s);
        bytes32[] memory ticks = _ticksN(n, t);
        _pausedSwapReverts(s, ticks);
        assert(_noSideEffects());
        _etchReverting();
        _pausedSwapReverts(s, ticks);
    }

    /// The swap reverts, with Paused when the tick-array count lets it get that far (1 to 3).
    function _pausedSwapReverts(S memory s, bytes32[] memory ticks) internal {
        (bool ok, bytes memory ret) = _swap(s, ticks);
        assert(!ok);
        if (ticks.length >= 1 && ticks.length <= 3) {
            assert(keccak256(ret) == keccak256(_err(RomeClmmRouter.Paused.selector)));
        }
    }

    /// The pause is the only thing stopping the swap: the same swap goes through once the owner
    /// unpauses, with a delivery at or above the minimum, from any admin state (RouterProofBase.Adm).
    function _propUnpauseRestores(S memory s, Adm memory ad, bytes32[] memory t) internal {
        pvm.assume(s.aft >= s.bef && s.aft - s.bef >= s.minOut);
        _assumeScenario(s);
        _registerS(s);
        _adminState(ad);
        address owner = router.owner();
        pvm.prank(owner);
        router.pause();
        _deliver(s);
        (bool ok,) = _swap(s, t);
        assert(!ok);
        pvm.prank(owner);
        router.unpause();
        (ok,) = _swap(s, t);
        assert(ok);
    }

    // ───────────────────────── P5b: access ─────────────────────────

    /// From the deployed state (the deployer is the owner), every owner-only function reverts NotOwner for any other
    /// caller, and changes nothing.
    function _propOwnerOnlyDenied(address c, bytes32 id, bytes32[4] memory w, address p, bytes32 other) internal {
        pvm.assume(c != address(this));
        pvm.assume(id != bytes32(0) && other != id);
        Snap memory pre = _snap(id, other);
        bytes memory notOwner = _err(RomeClmmRouter.NotOwner.selector);
        bytes32[5] memory a = [id, w[0], w[1], w[2], w[3]];
        bool ok;
        bytes memory ret;
        (ok, ret) = _as(c, abi.encodeCall(RomeClmmRouter.registerPool, (id, a)));
        assert(!ok && keccak256(ret) == keccak256(notOwner));
        (ok, ret) = _as(c, abi.encodeCall(RomeClmmRouter.unregisterPool, (id)));
        assert(!ok && keccak256(ret) == keccak256(notOwner));
        (ok, ret) = _as(c, abi.encodeCall(RomeClmmRouter.freeze, ()));
        assert(!ok && keccak256(ret) == keccak256(notOwner));
        (ok, ret) = _as(c, abi.encodeCall(RomeClmmRouter.unpause, ()));
        assert(!ok && keccak256(ret) == keccak256(notOwner));
        (ok, ret) = _as(c, abi.encodeCall(RomeClmmRouter.setPauser, (p)));
        assert(!ok && keccak256(ret) == keccak256(notOwner));
        (ok, ret) = _as(c, abi.encodeCall(RomeClmmRouter.transferOwnership, (p)));
        assert(!ok && keccak256(ret) == keccak256(notOwner));
        assert(_eq(pre, _snap(id, other)));
    }

    /// pause: owner or pauser only. A pauser can never unpause.
    function _propPauseAccess(address c, address pa, bool prePaused) internal {
        pvm.assume(c != address(this) && c != pa);
        router.setPauser(pa);
        if (prePaused) router.pause();
        (bool ok, bytes memory ret) = _as(c, abi.encodeCall(RomeClmmRouter.pause, ()));
        assert(!ok && keccak256(ret) == keccak256(_err(RomeClmmRouter.NotPauser.selector)));
        assert(router.paused() == prePaused);
        // the pauser (when it is a real address) cannot unpause
        pvm.assume(pa != address(0) && pa != address(this));
        (ok, ret) = _as(pa, abi.encodeCall(RomeClmmRouter.unpause, ()));
        assert(!ok && keccak256(ret) == keccak256(_err(RomeClmmRouter.NotOwner.selector)));
        assert(router.paused() == prePaused);
    }

    /// acceptOwnership: only the pending owner.
    function _propAcceptDenied(address c, address po) internal {
        pvm.assume(c != po);
        router.transferOwnership(po);
        (bool ok, bytes memory ret) = _as(c, abi.encodeCall(RomeClmmRouter.acceptOwnership, ()));
        assert(!ok && keccak256(ret) == keccak256(_err(RomeClmmRouter.NotPendingOwner.selector)));
        assert(router.owner() == address(this) && router.pendingOwner() == po);
    }

    // ───────────────────────── P5c: frames ─────────────────────────

    function _propRegisterFrame(
        bytes32 id, bytes32 a0, bytes32[4] memory w, bytes32[4] memory old, bytes32 other,
        address pa, address po, bool preReg, bool doPause, bool doFreeze, Oth memory o
    ) internal {
        pvm.assume(id != bytes32(0) && other != id);
        _prior(pa, po, preReg, id, old, other, o, doPause, doFreeze);
        Snap memory pre = _snap(id, other);
        bytes32[5] memory a = [a0, w[0], w[1], w[2], w[3]];
        (bool ok,) = _as(address(this), abi.encodeCall(RomeClmmRouter.registerPool, (id, a)));
        Snap memory post = _snap(id, other);
        // succeeds exactly when unfrozen, the row is new and a[0] == id
        assert(ok == (!doFreeze && !preReg && a0 == id));
        if (ok) pre.rowA = a;
        assert(_eq(pre, post));
    }

    function _propUnregisterFrame(
        bytes32 id, bytes32[4] memory old, bytes32 other, address pa, address po, bool preReg, bool doPause,
        bool doFreeze, Oth memory o
    ) internal {
        pvm.assume(id != bytes32(0) && other != id);
        _prior(pa, po, preReg, id, old, other, o, doPause, doFreeze);
        Snap memory pre = _snap(id, other);
        (bool ok,) = _as(address(this), abi.encodeCall(RomeClmmRouter.unregisterPool, (id)));
        Snap memory post = _snap(id, other);
        assert(ok == (!doFreeze && preReg));
        if (ok) pre.rowA = [bytes32(0), 0, 0, 0, 0];
        assert(_eq(pre, post));
    }

    /// One owner call to each of freeze, pause, unpause, setPauser, transferOwnership: the named field
    /// moves, every other field is as it was.
    function _propSimpleFrames(
        bytes32 id, bytes32 other, address pa, address po, address np, address nq, bool preReg, bytes32[4] memory w,
        bool doPause, bool doFreeze, Oth memory o
    ) internal {
        pvm.assume(id != bytes32(0) && other != id);
        _prior(pa, po, preReg, id, w, other, o, doPause, doFreeze);
        Snap memory pre = _snap(id, other);
        bool ok;

        (ok,) = _as(address(this), abi.encodeCall(RomeClmmRouter.setPauser, (np)));
        assert(ok);
        pre.pauser = np;
        assert(_eq(pre, _snap(id, other)));

        (ok,) = _as(address(this), abi.encodeCall(RomeClmmRouter.transferOwnership, (nq)));
        assert(ok);
        pre.pendingOwner = nq;
        assert(_eq(pre, _snap(id, other)));

        (ok,) = _as(address(this), abi.encodeCall(RomeClmmRouter.pause, ()));
        assert(ok);
        pre.paused = true;
        assert(_eq(pre, _snap(id, other)));

        (ok,) = _as(address(this), abi.encodeCall(RomeClmmRouter.unpause, ()));
        assert(ok);
        pre.paused = false;
        assert(_eq(pre, _snap(id, other)));

        (ok,) = _as(address(this), abi.encodeCall(RomeClmmRouter.freeze, ()));
        assert(ok);
        pre.frozen = true;
        assert(_eq(pre, _snap(id, other)));
    }

    /// The pauser's pause changes paused and nothing else, and succeeds whether or not the router is frozen
    /// (freeze ends registry edits, not the kill switch).
    function _propPauserFrame(
        bytes32 id, bytes32 other, address pa, address po, bool preReg, bytes32[4] memory w, bool doPause, bool doFreeze,
        Oth memory o
    ) internal {
        pvm.assume(id != bytes32(0) && other != id);
        pvm.assume(pa != address(0));
        _prior(pa, po, preReg, id, w, other, o, doPause, doFreeze);
        Snap memory pre = _snap(id, other);
        (bool ok,) = _as(pa, abi.encodeCall(RomeClmmRouter.pause, ()));
        assert(ok);
        pre.paused = true;
        assert(_eq(pre, _snap(id, other)));
    }

    /// acceptOwnership by the pending owner: owner := pending, pending := 0, nothing else.
    function _propAcceptFrame(
        bytes32 id, bytes32 other, address pa, address po, bool preReg, bytes32[4] memory w, bool doPause, bool doFreeze,
        Oth memory o
    ) internal {
        pvm.assume(id != bytes32(0) && other != id);
        pvm.assume(po != address(0));
        _prior(pa, po, preReg, id, w, other, o, doPause, doFreeze);
        Snap memory pre = _snap(id, other);
        (bool ok,) = _as(po, abi.encodeCall(RomeClmmRouter.acceptOwnership, ()));
        assert(ok);
        pre.owner = po;
        pre.pendingOwner = address(0);
        assert(_eq(pre, _snap(id, other)));
    }

    // ───────────────────────── P5d: any call ─────────────────────────

    /// A change of the row stored at key (pre to post) is allowed only for the unfrozen owner (mayWrite), only
    /// when the call's id argument (the word at cd[4:36]) is that key, and only as the call says: a row added
    /// by registerPool equals the call's five accounts, a row removed by unregisterPool is all zero.
    function _rowChangeOk(
        bytes32[5] memory pre, bytes32[5] memory post, bytes32 key, bytes memory cd, bytes4 sel, bool mayWrite
    ) internal pure {
        if (_rowEq(pre, post)) return;
        assert(mayWrite && cd.length >= 36);
        bytes32 idArg;
        assembly ("memory-safe") {
            idArg := mload(add(cd, 36))
        }
        assert(idArg == key);
        if (pre[0] == bytes32(0)) {
            // added
            assert(sel == RomeClmmRouter.registerPool.selector && cd.length >= 196 && post[0] == key);
            bytes32[5] memory a;
            assembly ("memory-safe") {
                mstore(a, mload(add(cd, 68)))
                mstore(add(a, 32), mload(add(cd, 100)))
                mstore(add(a, 64), mload(add(cd, 132)))
                mstore(add(a, 96), mload(add(cd, 164)))
                mstore(add(a, 128), mload(add(cd, 196)))
            }
            assert(_rowEq(post, a));
        } else {
            // removed
            assert(sel == RomeClmmRouter.unregisterPool.selector);
            assert(_rowEq(post, [bytes32(0), 0, 0, 0, 0]));
        }
    }

    /// ANY calldata (open selector, open arguments) of the given kind, from ANY caller, in the prior states of A4
    /// (the deployer as owner, up to two live rows): for every field, who can have changed it.
    /// Canonical swap calls are covered by the swap proofs (a successful swap changes no field and neither
    /// observed row, P1); non-canonical swap calldata is not enumerated (README, Limits). The selector is
    /// assumed not to be swap here.
    function _propAnyCall(
        address caller, bytes32 id, bytes32 other, address pa, address po, bool preReg, bool doPause,
        bool doFreeze, bytes32[4] memory w, uint96 bal0, bytes memory cd, Oth memory o
    ) internal {
        pvm.assume(id != bytes32(0) && other != id);
        bytes4 sel = bytes4(cd);
        pvm.assume(sel != RomeClmmRouter.swap.selector);
        _prior(pa, po, preReg, id, w, other, o, doPause, doFreeze);
        pvm.deal(address(router), bal0);
        Snap memory pre = _snap(id, other);
        (bool ok,) = _as(caller, cd);
        Snap memory post = _snap(id, other);

        // no call of any kind reaches the precompiles, moves value or touches the invoked program
        assert(_noSideEffects());
        assert(post.bal == pre.bal);
        assert(post.clmm == pre.clmm);
        if (!ok) {
            assert(_eq(pre, post));
            return;
        }
        bool isOwner = caller == pre.owner;
        // the registry: a live row is never edited in place; a row changes only by registerPool (added)
        // or unregisterPool (removed), by the unfrozen owner, and only the row whose key is the call's
        // id argument (cd[4:36]); a registered row is exactly the call's accounts
        _rowChangeOk(pre.rowA, post.rowA, id, cd, sel, isOwner && !pre.frozen);
        _rowChangeOk(pre.rowO, post.rowO, other, cd, sel, isOwner && !pre.frozen);
        // freeze is one way
        if (pre.frozen) assert(post.frozen);
        if (!pre.frozen && post.frozen) assert(isOwner && sel == RomeClmmRouter.freeze.selector);
        // pause: owner or pauser pauses; only the owner unpauses
        if (!pre.paused && post.paused) {
            assert(sel == RomeClmmRouter.pause.selector && (caller == pre.pauser || isOwner));
        }
        if (pre.paused && !post.paused) assert(sel == RomeClmmRouter.unpause.selector && isOwner);
        // pauser rotation: owner only
        if (post.pauser != pre.pauser) assert(sel == RomeClmmRouter.setPauser.selector && isOwner);
        // ownership: two steps
        if (post.owner != pre.owner) {
            assert(sel == RomeClmmRouter.acceptOwnership.selector && caller == pre.pendingOwner);
            assert(post.owner == pre.pendingOwner && post.pendingOwner == address(0));
        }
        // the pending owner moves by transferOwnership (owner) or is cleared by acceptOwnership (the
        // pending owner; when the pending owner is the current owner the owner field itself stays)
        if (post.pendingOwner != pre.pendingOwner) {
            bool nominated = sel == RomeClmmRouter.transferOwnership.selector && isOwner;
            bool accepted = sel == RomeClmmRouter.acceptOwnership.selector && caller == pre.pendingOwner
                && post.pendingOwner == address(0);
            assert(nominated || accepted);
        }
        // a caller that is neither owner, pauser nor pending owner can change nothing
        if (!isOwner && caller != pre.pauser && caller != pre.pendingOwner) assert(_eq(pre, post));
    }

    // ───────────────────────── halmos ─────────────────────────

    function check_P5a_paused_swap_reverts(S memory s, uint8 n, bytes32 t0, address pa, uint8 pausedBy, bool reg) public {
        pvm.assume(pausedBy <= 1);
        _propPausedSwap(s, n, t0, pa, pausedBy, reg);
    }

    function check_P5a_unpause_restores_swap(
        S memory s, Adm memory ad, T memory k
    ) public {
        pvm.assume(k.n >= 1 && k.n <= 3);
        _propUnpauseRestores(s, ad, _tk(k));
    }

    function check_P5b_owner_only_denied(address c, bytes32 id, bytes32 w0, bytes32 w1, bytes32 w2, bytes32 w3, address p, bytes32 other) public {
        _propOwnerOnlyDenied(c, id, [w0, w1, w2, w3], p, other);
    }

    function check_P5b_pause_access(address c, address pa, bool prePaused) public {
        _propPauseAccess(c, pa, prePaused);
    }

    function check_P5b_accept_denied(address c, address po) public {
        _propAcceptDenied(c, po);
    }

    function check_P5c_registerPool_frame(
        bytes32 id, bytes32 a0, bytes32 w0, bytes32 w1, bytes32 w2, bytes32 w3, bytes32 o0, bytes32 o1, bytes32 o2,
        bytes32 o3, bytes32 other, address pa, address po, bool preReg, bool doPause, bool doFreeze, Oth memory x
    ) public {
        _propRegisterFrame(id, a0, [w0, w1, w2, w3], [o0, o1, o2, o3], other, pa, po, preReg, doPause, doFreeze, x);
    }

    function check_P5c_unregisterPool_frame(
        bytes32 id, bytes32 o0, bytes32 o1, bytes32 o2, bytes32 o3, bytes32 other, address pa, address po,
        bool preReg, bool doPause, bool doFreeze, Oth memory x
    ) public {
        _propUnregisterFrame(id, [o0, o1, o2, o3], other, pa, po, preReg, doPause, doFreeze, x);
    }

    function check_P5c_simple_frames(
        bytes32 id, bytes32 other, address pa, address po, address np, address nq, bool preReg, bytes32 w0, bytes32 w1,
        bytes32 w2, bytes32 w3, bool doPause, bool doFreeze, Oth memory x
    ) public {
        _propSimpleFrames(id, other, pa, po, np, nq, preReg, [w0, w1, w2, w3], doPause, doFreeze, x);
    }

    function check_P5c_pauser_frame(
        bytes32 id, bytes32 other, address pa, address po, bool preReg, bytes32 w0, bytes32 w1, bytes32 w2, bytes32 w3,
        bool doPause, bool doFreeze, Oth memory x
    ) public {
        _propPauserFrame(id, other, pa, po, preReg, [w0, w1, w2, w3], doPause, doFreeze, x);
    }

    function check_P5c_accept_frame(
        bytes32 id, bytes32 other, address pa, address po, bool preReg, bytes32 w0, bytes32 w1, bytes32 w2, bytes32 w3,
        bool doPause, bool doFreeze, Oth memory x
    ) public {
        _propAcceptFrame(id, other, pa, po, preReg, [w0, w1, w2, w3], doPause, doFreeze, x);
    }

    /// P5d at calldata length 4 (the no-argument functions; the others revert), 36 (one argument)
    /// and 196 (registerPool, the widest). A function reads only the head it needs and ignores
    /// trailing bytes, so 196 bytes cover every non-swap function's success path.
    function check_P5d_any_call_4(
        address caller, bytes32 id, bytes32 other, address pa, address po, bool preReg, bool doPause, bool doFreeze,
        bytes32 w0, bytes32 w1, bytes32 w2, bytes32 w3, uint96 bal0, Oth memory x
    ) public {
        _propAnyCall(caller, id, other, pa, po, preReg, doPause, doFreeze, [w0, w1, w2, w3], bal0, svmBytes(4, "cd"), x);
    }

    function check_P5d_any_call_36(
        address caller, bytes32 id, bytes32 other, address pa, address po, bool preReg, bool doPause, bool doFreeze,
        bytes32 w0, bytes32 w1, bytes32 w2, bytes32 w3, uint96 bal0, Oth memory x
    ) public {
        _propAnyCall(caller, id, other, pa, po, preReg, doPause, doFreeze, [w0, w1, w2, w3], bal0, svmBytes(36, "cd"), x);
    }

    function check_P5d_any_call_196(
        address caller, bytes32 id, bytes32 other, address pa, address po, bool preReg, bool doPause, bool doFreeze,
        bytes32 w0, bytes32 w1, bytes32 w2, bytes32 w3, uint96 bal0, Oth memory x
    ) public {
        _propAnyCall(caller, id, other, pa, po, preReg, doPause, doFreeze, [w0, w1, w2, w3], bal0, svmBytes(196, "cd"), x);
    }

    // ───────────────────────── forge: fuzz twins ─────────────────────────

    function testFuzz_P5a_paused_swap_reverts(S memory s, uint8 n, bytes32 t0, address pa, uint8 pausedBy, bool reg) public {
        pausedBy = pausedBy % 2;
        n = n % 5;
        _propPausedSwap(s, n, t0, pa, pausedBy, reg);
    }

    function testFuzz_P5a_unpause_restores_swap(
        S memory s, Adm memory ad, T memory k
    ) public {
        k.n = uint8(k.n % 3) + 1;
        _propUnpauseRestores(s, ad, _tk(k));
    }

    function testFuzz_P5b_owner_only_denied(address c, bytes32 id, bytes32 w0, bytes32 w1, bytes32 w2, bytes32 w3, address p, bytes32 other) public {
        _propOwnerOnlyDenied(c, id, [w0, w1, w2, w3], p, other);
    }

    function testFuzz_P5b_pause_access(address c, address pa, bool prePaused) public {
        _propPauseAccess(c, pa, prePaused);
    }

    function testFuzz_P5b_accept_denied(address c, address po) public {
        _propAcceptDenied(c, po);
    }

    function testFuzz_P5c_registerPool_frame(
        bytes32 id, bytes32 a0, bytes32 w0, bytes32 w1, bytes32 w2, bytes32 w3, bytes32 o0, bytes32 o1, bytes32 o2,
        bytes32 o3, bytes32 other, address pa, address po, bool preReg, bool doPause, bool doFreeze, Oth memory x, bool idMatches
    ) public {
        if (idMatches) a0 = id;
        _propRegisterFrame(id, a0, [w0, w1, w2, w3], [o0, o1, o2, o3], other, pa, po, preReg, doPause, doFreeze, x);
    }

    function testFuzz_P5c_unregisterPool_frame(
        bytes32 id, bytes32 o0, bytes32 o1, bytes32 o2, bytes32 o3, bytes32 other, address pa, address po,
        bool preReg, bool doPause, bool doFreeze, Oth memory x
    ) public {
        _propUnregisterFrame(id, [o0, o1, o2, o3], other, pa, po, preReg, doPause, doFreeze, x);
    }

    function testFuzz_P5c_simple_frames(
        bytes32 id, bytes32 other, address pa, address po, address np, address nq, bool preReg, bytes32 w0, bytes32 w1,
        bytes32 w2, bytes32 w3, bool doPause, bool doFreeze, Oth memory x
    ) public {
        _propSimpleFrames(id, other, pa, po, np, nq, preReg, [w0, w1, w2, w3], doPause, doFreeze, x);
    }

    function testFuzz_P5c_pauser_frame(
        bytes32 id, bytes32 other, address pa, address po, bool preReg, bytes32 w0, bytes32 w1, bytes32 w2, bytes32 w3,
        bool doPause, bool doFreeze, Oth memory x
    ) public {
        _propPauserFrame(id, other, pa, po, preReg, [w0, w1, w2, w3], doPause, doFreeze, x);
    }

    function testFuzz_P5c_accept_frame(
        bytes32 id, bytes32 other, address pa, address po, bool preReg, bytes32 w0, bytes32 w1, bytes32 w2, bytes32 w3,
        bool doPause, bool doFreeze, Oth memory x
    ) public {
        _propAcceptFrame(id, other, pa, po, preReg, [w0, w1, w2, w3], doPause, doFreeze, x);
    }

    /// Fuzz twin of P5d: the selector is drawn from the router's functions (and sometimes a random
    /// one), the caller from the roles that matter (owner, pauser, pending owner, anyone).
    function testFuzz_P5d_any_call(
        uint8 pick, uint8 who, address anyone, bytes32 id, bytes32 other, address pa, address po, bool preReg,
        bool doPause, bool doFreeze, bytes32 w0, bytes32 w1, bytes32 w2, bytes32 w3, uint96 bal0, bytes32 arg0, bytes32 arg1, Oth memory x
    ) public {
        bytes4[9] memory sels = [
            RomeClmmRouter.registerPool.selector,
            RomeClmmRouter.unregisterPool.selector,
            RomeClmmRouter.freeze.selector,
            RomeClmmRouter.pause.selector,
            RomeClmmRouter.unpause.selector,
            RomeClmmRouter.setPauser.selector,
            RomeClmmRouter.transferOwnership.selector,
            RomeClmmRouter.acceptOwnership.selector,
            bytes4(keccak256(abi.encode(arg0)))
        ];
        bytes4 sel = sels[pick % 9];
        address caller = [address(this), pa, po, anyone][who % 4];
        bytes memory cd;
        if (sel == RomeClmmRouter.registerPool.selector) {
            // an honest-shaped call half of the time (a[0] == id), so the success branch is reached
            bytes32[5] memory a = [arg1 == bytes32(0) ? id : arg0, w0, w1, w2, w3];
            cd = abi.encodeCall(RomeClmmRouter.registerPool, (arg0 == bytes32(0) ? id : arg0, a));
        } else if (sel == RomeClmmRouter.unregisterPool.selector) {
            cd = abi.encodeCall(RomeClmmRouter.unregisterPool, (arg0 == bytes32(0) ? id : arg0));
        } else if (sel == RomeClmmRouter.setPauser.selector || sel == RomeClmmRouter.transferOwnership.selector) {
            cd = abi.encodePacked(sel, bytes32(uint256(uint160(address(uint160(uint256(arg0)))))));
        } else {
            cd = abi.encodePacked(sel, arg0, arg1);
        }
        // pad to 196 like the symbolic check
        bytes memory padded = new bytes(196);
        for (uint256 i = 0; i < 196 && i < cd.length; i++) padded[i] = cd[i];
        _propAnyCall(caller, id, other, pa, po, preReg, doPause, doFreeze, [w0, w1, w2, w3], bal0, padded, x);
    }
}
