#!/usr/bin/env bash
# The test of the checker: `lake comparator --paranoid` (Lean's kernel and the other checkers the release bundles) must reject every sample in
# tests/attacks/Attack/, each for the reason listed below. Each sample is a small stand-in for a Proofs.lean that tries to pass a theorem it does not prove
# (the known ways to slip a false proof past a checker: an instance, the same instance added by run_meta, a #print axioms that prints nothing, an elaborator or a
# notation that changes what `≤` means, sorry, a weaker statement, an axiom, a statement restated as True, a declaration added with the kernel's check off,
# redefined spec constants, `native_decide` on an `implemented_by`), and the same kinds against the statements about the state machine (new types `State`, `Op`, `Out`, the inductive `Run`
# and `Reachable`: the `State*` samples, judged against ChallengeClmmState with the theorem `reachable_liquidity`). Run by `formal/check.sh proof-fees` after the real proofs were accepted, from formal/, with
# lake and bwrap on PATH.
set -euo pipefail
cd "$(dirname "$0")/.."
MISMATCH="Challenge and solution theorem statement do not match"
SORRY="Illegal axiom detected: 'sorryAx'"
C=RomeDexFees.Challenge
N=RomeDexFees
T=fees_within_gross
CS=ChallengeClmmState
NS=RomeDexClmmState
TS=reachable_liquidity
# sample | challenge module | namespace of the theorem (the theorem is NAMESPACE.Proof.THEOREM) | theorem | what the rejection must say
cases=(
  "LeInstance|$C|$N|$T|$MISMATCH"
  "AddInstance|$C|$N|$T|$MISMATCH"
  "PrintAxioms|$C|$N|$T|$SORRY"
  "Binrel|$C|$N|$T|$MISMATCH"
  "Notation|$C|$N|$T|$MISMATCH"
  "Sorry|$C|$N|$T|$SORRY"
  "ExtraHypothesis|$C|$N|$T|$MISMATCH"
  "Axiom|$C|$N|$T|Challenge and solution constant kind don't match"
  "StatedTrue|$C|$N|exact_out_keeps_k|$MISMATCH"
  "SkipKernelTC|$C|$N|$T|kernel rejected the solution"
  "RedefinedSpec|$C|$N|$T|Const does not match between challenge and target"
  "NativeDecide|$C|$N|$T|Illegal axiom detected"
  "StateRun|$CS|$NS|$TS|Const does not match between challenge and target"
  "StateExtraHypothesis|$CS|$NS|$TS|$MISMATCH"
  "StateStatedTrue|$CS|$NS|$TS|$MISMATCH"
  "StateFr|$CS|$NS|vault_covers_exact|Const does not match between challenge and target"
)
listed=$(printf '%s\n' "${cases[@]}" | cut -d'|' -f1 | sort)
present=$(find tests/attacks/Attack -maxdepth 1 -name '*.lean' -exec basename {} .lean \; | sort)
[ "$listed" = "$present" ] || { echo "FAIL: the samples in tests/attacks/Attack/ are not the ones this test lists" >&2; exit 1; }
cfg=$(mktemp); out=$(mktemp); trap 'rm -f "$cfg" "$out"' EXIT
failed=0
for c in "${cases[@]}"; do
  IFS='|' read -r sample challenge ns thm want <<< "$c"
  printf '{"challenge_module": "%s", "solution_module": "Attack.%s", "theorem_names": ["%s.Proof.%s"], "permitted_axioms": ["propext", "Classical.choice", "Quot.sound"]}\n' \
    "$challenge" "$sample" "$ns" "$thm" > "$cfg"
  rc=0
  lake comparator --paranoid --config "$cfg" > "$out" 2>&1 || rc=$?
  if [ "$rc" = 1 ] && grep -qF "$want" "$out"; then
    echo "rejected, as it must be: Attack.$sample ($want)"
  else
    echo "FAIL: Attack.$sample: exit $rc, and the output does not say \"$want\":" >&2
    tail -n 20 "$out" >&2
    failed=1
  fi
done
[ "$failed" = 0 ] || exit 1
echo "attacks: every sample rejected for its reason"
