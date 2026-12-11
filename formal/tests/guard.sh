#!/usr/bin/env bash
# The test of formal/guard.sh and of its place in formal/check.sh: each way to steer the verdict of `lake comparator` through a file Lake reads that is not
# pinned, or to change the modelled Rust without the model, must be refused before the first Lake call, by `formal/guard.sh` and by every part of `formal/check.sh`.
# The ways (the fixtures are in tests/attacks/repo/):
#   LakefileLean    a tracked formal/lakefile.lean, which Lake reads in place of the pinned lakefile.toml (and runs, so a `#eval` in it runs on the CI
#                   machine), here pointing `lean_lib Challenge` at a Shadow/ directory of statements stated as `True`
#   CommittedLake   build output committed under formal/.lake (`git add -f`), which Lake takes as the built challenge when its .trace and .hash match
#   PresentLake     a formal/.lake that is there before the first Lake call (a leftover or a cache restored by the job), though git does not track it
#   PresentLakefile a formal/lakefile.lean that is there but not tracked
#   Symlink         a tracked path that is a symbolic link
#   StrayModule     a tracked .lean module that formal/FILES does not list
#   MissingFile     a file formal/FILES lists that git does not track
#   SourceNamesAnotherPath  a SOURCE file that names a copy of a modelled file
#   ModelledRustChanged     each of the fifteen modelled Rust files changed without SOURCE: refused as a changed source, before anything is fetched
#   VectorsChanged  each of the three vector files changed without PINS
#   TrustedChanged each file formal/TRUSTED lists, changed without TRUSTED: refused as a changed trusted file, before anything is fetched
# Each runs on a throwaway repository of the tracked files, with a `curl` that fails at once, so a check.sh that went on after the guard would
# fail the test at the fetch. Needs only bash, git and tar: no Lean, no network. Run by `formal/check.sh proof-fees`.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd -P)
cd "$ROOT"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/bin"
printf '#!/bin/sh\necho "curl was called: formal/check.sh went on past the guard" >&2\nexit 99\n' > "$scratch/bin/curl"
chmod +x "$scratch/bin/curl"
failed=0
bad() { echo "FAIL: $*" >&2; failed=$((failed + 1)); }
RUST="program/src/curve/fees.rs program/src/curve/constant_product.rs program/src/curve/base.rs program/src/curve/calculator.rs program/src/processor.rs clmm/src/curve/mod.rs clmm/src/curve/tick_math.rs clmm/src/curve/liquidity_math.rs clmm/src/curve/swap_math.rs clmm/src/curve/fee_math.rs clmm/src/engine.rs clmm/src/error.rs clmm/src/instruction.rs clmm/src/processor.rs clmm/src/state.rs"
VECTORS="contracts/test/vectors/lean-fees.json contracts/test/vectors/lean-clmm.json contracts/test/vectors/lean-clmm-state.json"

fresh() { # a throwaway repository: the tracked files of formal/ and the files SOURCE and PINS name, nothing else
  rm -rf "$scratch/repo" "$scratch/tools"; mkdir "$scratch/repo"
  # shellcheck disable=SC2086
  git ls-files -z formal $RUST $VECTORS | tar --null -T - -cf - | tar -xf - -C "$scratch/repo"
  git -C "$scratch/repo" init -q
  git -C "$scratch/repo" add -f .
}
# run CMD...: runs a command in the throwaway repository, prints its output to $scratch/out, returns its exit code
# FORMAL_CLEAN is unset: a developer who runs check.sh with it set would otherwise have the throwaway repository cleaned, and the test would not see the refusal
run() { (cd "$scratch/repo" && env -u FORMAL_CLEAN PATH="$scratch/bin:$PATH" FORMAL_TOOLS="$scratch/tools" "$@") > "$scratch/out" 2>&1; }
# check_parts NAME REASON: check.sh proof-fees, proof-clmm, proof-clmm-state and vectors must each exit 1 and say REASON, before anything is fetched
check_parts() {
  local name=$1 want=$2 rc part
  for part in proof-fees proof-clmm proof-clmm-state vectors; do
    rc=0; run formal/check.sh "$part" || rc=$?
    if [ "$rc" = 1 ] && grep -qF "$want" "$scratch/out" && [ ! -e "$scratch/tools" ]; then :; else
      bad "$name: check.sh $part: exit $rc, and the output does not say \"$want\" before anything is fetched: $(tail -n 3 "$scratch/out")"
    fi
  done
}
# refused NAME TRACKED REASON: guard.sh clean, check.sh proof-fees, proof-clmm, proof-clmm-state and vectors must each exit 1 and say REASON, and guard.sh tracked must refuse too when
# TRACKED is yes (what git tracks is wrong), and accept when it is no (only what is present is wrong)
refused() {
  local name=$1 tracked=$2 want=$3 rc before=$failed
  rc=0; run formal/guard.sh clean || rc=$?
  if [ "$rc" = 1 ] && grep -qF "$want" "$scratch/out"; then :; else bad "$name: guard.sh clean: exit $rc, and the output does not say \"$want\": $(tail -n 3 "$scratch/out")"; fi
  rc=0; run formal/guard.sh tracked || rc=$?
  if [ "$tracked" = yes ]; then
    if [ "$rc" = 1 ] && grep -qF "$want" "$scratch/out"; then :; else bad "$name: guard.sh tracked: exit $rc, and the output does not say \"$want\": $(tail -n 3 "$scratch/out")"; fi
  else
    [ "$rc" = 0 ] || bad "$name: guard.sh tracked must accept what git tracks here, but exit $rc: $(tail -n 3 "$scratch/out")"
  fi
  check_parts "$name" "$want"
  [ "$failed" != "$before" ] || echo "refused, as it must be: $name ($want)"
}
# refused_by_check NAME REASON: what guard.sh accepts, and check.sh refuses before anything is fetched
refused_by_check() {
  local name=$1 want=$2 rc before=$failed
  rc=0; run formal/guard.sh clean || rc=$?
  [ "$rc" = 0 ] || bad "$name: guard.sh clean must accept it, but exit $rc: $(tail -n 3 "$scratch/out")"
  rc=0; run formal/check.sh static || rc=$?
  if [ "$rc" = 1 ] && grep -qF "$want" "$scratch/out"; then :; else bad "$name: check.sh static: exit $rc, and the output does not say \"$want\": $(tail -n 3 "$scratch/out")"; fi
  check_parts "$name" "$want"
  [ "$failed" != "$before" ] || echo "refused, as it must be: $name ($want)"
}

# The control: the files git tracks pass, in both modes and in the static part, and the files TRUSTED pins are the ones of the throwaway.
fresh
rc=0; run formal/guard.sh clean || rc=$?; [ "$rc" = 0 ] || bad "control: guard.sh clean refuses the tracked files: $(tail -n 3 "$scratch/out")"
rc=0; run formal/guard.sh tracked || rc=$?; [ "$rc" = 0 ] || bad "control: guard.sh tracked refuses the tracked files: $(tail -n 3 "$scratch/out")"
rc=0; run formal/check.sh static || rc=$?; [ "$rc" = 0 ] || bad "control: check.sh static refuses the tracked files: $(tail -n 3 "$scratch/out")"

fresh
cp formal/tests/attacks/repo/ShadowLakefile.txt "$scratch/repo/formal/lakefile.lean"
mkdir "$scratch/repo/formal/Shadow"; cp formal/tests/attacks/repo/ShadowChallenge.txt "$scratch/repo/formal/Shadow/Challenge.lean"
git -C "$scratch/repo" add -f formal
refused LakefileLean yes "a lakefile.lean"

fresh
d=$scratch/repo/formal/.lake/build/lib/lean/RomeDexFees; mkdir -p "$d" "$scratch/repo/formal/.lake/build/ir/RomeDexFees"
for f in Challenge.olean Challenge.ilean Challenge.trace Challenge.olean.hash Challenge.ilean.hash; do echo "x" > "$d/$f"; done
for f in Challenge.c Challenge.c.hash; do echo "x" > "$scratch/repo/formal/.lake/build/ir/RomeDexFees/$f"; done
git -C "$scratch/repo" add -f formal
refused CommittedLake yes "build output under formal/.lake"

fresh
mkdir -p "$scratch/repo/formal/.lake/build"; echo x > "$scratch/repo/formal/.lake/build/leftover"
refused PresentLake no "formal/.lake exists"

fresh
cp formal/tests/attacks/repo/ShadowLakefile.txt "$scratch/repo/formal/lakefile.lean"
refused PresentLakefile no "a lakefile.lean"

fresh
rm "$scratch/repo/formal/Solution.lean"; ln -s RomeDexFees/Spec.lean "$scratch/repo/formal/Solution.lean"
git -C "$scratch/repo" add -f formal
refused Symlink yes "a symbolic link"

fresh
echo "-- an extra module" > "$scratch/repo/formal/RomeDexFees/Extra.lean"
git -C "$scratch/repo" add -f formal
refused StrayModule yes "is tracked but is not in formal/FILES"

fresh
git -C "$scratch/repo" rm -q -f formal/RomeDexFees/Vectors.lean
refused MissingFile yes "is in formal/FILES but git does not track it"

fresh
sed 's#program/src/curve/fees\.rs#program/src/curve/fees_modelled.rs#' formal/RomeDexFees/SOURCE > "$scratch/repo/formal/RomeDexFees/SOURCE"
refused SourceNamesAnotherPath yes "formal/RomeDexFees/SOURCE must name"

fresh
sed 's#clmm/src/curve/tick_math\.rs#clmm/src/curve/tick_math_modelled.rs#' formal/RomeDexClmm/SOURCE > "$scratch/repo/formal/RomeDexClmm/SOURCE"
refused ClmmSourceNamesAnotherPath yes "formal/RomeDexClmm/SOURCE must name"

fresh
sed 's#clmm/src/engine\.rs#clmm/src/engine_modelled.rs#' formal/RomeDexClmmState/SOURCE > "$scratch/repo/formal/RomeDexClmmState/SOURCE"
refused ClmmStateSourceNamesAnotherPath yes "formal/RomeDexClmmState/SOURCE must name"

for f in $RUST; do
  fresh
  printf '\n' >> "$scratch/repo/$f"
  refused_by_check "ModelledRustChanged $f" "a modelled Rust file changed"
done

for f in $VECTORS; do
  fresh
  printf '\n' >> "$scratch/repo/$f"
  refused_by_check "VectorsChanged $f" "is not the file formal/PINS pins"
done

# Every file TRUSTED lists must be one of the throwaway's, and a change to it must be refused as a changed trusted file.
trusted_files=$(sed 's/^[0-9a-f]*  //' formal/TRUSTED)
for f in formal/check.sh formal/guard.sh formal/tests/guard.sh formal/tests/attacks.sh formal/TOOLS formal/lakefile.toml formal/comparator.json formal/Challenge.lean \
  formal/RomeDexFees/Spec.lean formal/RomeDexFees/Challenge.lean formal/FILES formal/comparator-clmm.json formal/ChallengeClmm.lean formal/SolutionClmm.lean \
  formal/RomeDexClmm/Spec.lean formal/RomeDexClmm/Challenge.lean formal/RomeDexClmmState/Spec.lean; do
  grep -qxF "$f" <<< "$trusted_files" || bad "TrustedChanged: formal/TRUSTED does not list $f"
done
for f in $trusted_files; do
  fresh
  printf '\n' >> "$scratch/repo/$f"
  refused_by_check "TrustedChanged $f" "a trusted file changed"
done

[ "$failed" = 0 ] || exit 1
echo "guard: every attack on the files Lake reads is refused before the first Lake call"
