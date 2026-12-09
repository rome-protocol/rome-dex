#!/usr/bin/env bash
# The check of formal/, in parts that CI runs from separate jobs on separate machines (a CI job per part). Every part starts the same way, before anything is installed and before
# the first Lake call: guard.sh requires formal/ to hold the files of formal/FILES and nothing else (no lakefile.lean, no .lake, no symbolic link), then the files
# of formal/TRUSTED, the SHA-256 of each modelled Rust file (formal/RomeDexFees/SOURCE) and of the vector file (formal/PINS) are checked, then the pinned tools are
# installed.
#   formal/check.sh static   only that start: git, bash and a SHA-256 tool, no Lean and no network. It fails when a modelled Rust file changed (program/src/curve/
#                            {fees,constant_product,base,calculator}.rs, program/src/processor.rs, clmm/src/curve/{mod,tick_math,liquidity_math,swap_math,fee_math}.rs) without SOURCE,
#                            which means without the model, the proofs and the vectors having been looked at again.
#   formal/check.sh proof-fees   the start, then installs the pinned Lean release, then judges the proofs of the simple AMM with `lake comparator` (comparator.json): every theorem of
#                            RomeDexFees/Challenge.lean is proven in RomeDexFees/Proofs.lean with the same statement as a kernel term, on no axiom but propext,
#                            Classical.choice and Quot.sound, and accepted by Lean's kernel and the other checkers the release bundles (--paranoid). Nothing of
#                            Proofs.lean is built or loaded before that verdict, and then only inside the comparator's sandbox. After it: the checkers' tests
#                            (tests/guard.sh, tests/attacks.sh). Needs bwrap (bubblewrap) on PATH, with user namespaces allowed.
#   formal/check.sh proof-clmm   the same start and install, then the same judgement for the concentrated-liquidity math: every theorem of RomeDexClmm/Challenge.lean is proven
#                            in RomeDexClmm/Proofs.lean (comparator-clmm.json). It runs no proof of the other library and none of the checkers' tests.
#   formal/check.sh vectors  the start, then builds the specs (no proof) and requires contracts/test/vectors/lean-fees.json and lean-clmm.json to be what the models make.
#                            It builds and runs files outside TRUSTED (Vectors.lean of each library) and gives no verdict on the proofs.
#   There is no part that runs two of these together, and no part that gives two verdicts: the build of a Proofs.lean (which the pull request controls) writes
#   formal/.lake, and Lake takes build output there as built when its .trace and .hash files match, so a second verdict on the same machine could take outputs the first
#   build planted (a challenge of weakened statements) for its own. Likewise Vectors.lean runs outside the sandbox, and on one machine it could replace the installed
#   Lean tools or comparator.json for the verdict that follows. CI runs `proof-fees`, `proof-clmm` and `vectors` as three jobs, each on a fresh machine.
# This script, guard.sh, tests/guard.sh, tests/attacks.sh and the other files formal/TRUSTED lists decide the verdict, and TRUSTED pins them: a change to any of
# them is a visible change to TRUSTED. FORMAL_CLEAN=1 removes formal/.lake (output of an earlier run) before the guard.
# Linux x86_64; needs curl, zstd and git. FORMAL_TOOLS sets where the Lean release goes (default ~/.cache/rome-dex-formal).
set -euo pipefail
PART=${1:-}
case $PART in static | proof-fees | proof-clmm | vectors) ;; *) echo "usage: formal/check.sh static|proof-fees|proof-clmm|vectors (each part on its own machine in CI; there is no combined part)" >&2; exit 64 ;; esac
ROOT=$(cd "$(dirname "$0")/.." && pwd)
fail() { echo "FAIL: $*" >&2; exit 1; }
sha256() { if command -v sha256sum > /dev/null 2>&1; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }
# Before anything else, and before the first Lake call: Lake reads a lakefile.lean in place of the pinned lakefile.toml and trusts build output under
# formal/.lake, and neither is pinned. formal/guard.sh requires the files of formal/FILES and nothing else (formal/README.md).
if [ "${FORMAL_CLEAN:-}" = 1 ]; then rm -rf "$ROOT/formal/.lake"; fi
"$ROOT/formal/guard.sh" clean
pin() { sed -n "s/^$1=//p" "$ROOT/formal/PINS"; }
tool() { sed -n "s/^$1=//p" "$ROOT/formal/TOOLS"; }
# TRUSTED, the modelled Rust and the vector files first: the files below that run code of this repository, and the files they read, must be the pinned ones before
# anything is installed or fetched. A change to a trusted file is a visible change to TRUSTED, which whoever approves the change reads (formal/README.md).
(
  cd "$ROOT"
  sha256 -c formal/TRUSTED > /dev/null || fail "a trusted file changed: read it, then update formal/TRUSTED (formal/README.md)"
  sha256 -c formal/RomeDexFees/SOURCE > /dev/null || fail "a modelled Rust file changed (formal/RomeDexFees/SOURCE): follow the change in the model (Spec.lean), the proofs and the vectors, then update SOURCE (formal/README.md)"
  sha256 -c formal/RomeDexClmm/SOURCE > /dev/null || fail "a modelled Rust file changed (formal/RomeDexClmm/SOURCE): follow the change in the model (Spec.lean), the proofs and the vectors, then update SOURCE (formal/README.md)"
  [ "$(sha256 contracts/test/vectors/lean-fees.json | cut -d' ' -f1)" = "$(pin LEAN_FEES_VECTORS_SHA256)" ] || fail "contracts/test/vectors/lean-fees.json is not the file formal/PINS pins"
  [ "$(sha256 contracts/test/vectors/lean-clmm.json | cut -d' ' -f1)" = "$(pin LEAN_CLMM_VECTORS_SHA256)" ] || fail "contracts/test/vectors/lean-clmm.json is not the file formal/PINS pins"
)
# The theorem names of the README tables are the theorems the comparator files pin (witnesses included): a README that names a theorem that is not pinned, or leaves a pinned one out, is stale.
readme_names=$(sed -n 's/^| `\([a-z0-9_]*\)`[^|]*|.*/\1/p' "$ROOT/formal/README.md" | sort -u)
pinned_names=$(sed -n 's/^ *"RomeDex[A-Za-z]*\.Proof\.\([a-z0-9_]*\)",\{0,1\}$/\1/p' "$ROOT/formal/comparator.json" "$ROOT/formal/comparator-clmm.json" | sort -u)
[ -n "$pinned_names" ] || fail "no theorem name read from formal/comparator.json and formal/comparator-clmm.json"
[ "$readme_names" = "$pinned_names" ] || fail "the theorem names of formal/README.md differ from the comparator files: $(diff <(echo "$readme_names") <(echo "$pinned_names") | sed -n 2,6p | tr '\n' ' ')"
if [ "$PART" = static ]; then echo "formal: the guard, TRUSTED, SOURCE and PINS agree"; exit 0; fi

TOOLS=${FORMAL_TOOLS:-$HOME/.cache/rome-dex-formal}
mkdir -p "$TOOLS"
UA='Rome Protocol rome@romeprotocol.com'
fetch() { # url sha256 file
  [ -f "$3" ] || { curl -fsSL -A "$UA" -o "$3.part" "$1"; mv "$3.part" "$3"; }
  echo "$2  $3" | sha256sum -c --quiet - || { rm -f "$3"; fail "$3 is not the pinned file"; }
}
LEAN=$(tool FORMAL_LEAN_VERSION)
[ "$(cat "$ROOT/formal/lean-toolchain")" = "leanprover/lean4:v$LEAN" ] || fail "formal/lean-toolchain is not Lean $LEAN"
if [ ! -x "$TOOLS/lean-$LEAN/bin/lake" ]; then
  fetch "https://github.com/leanprover/lean4/releases/download/v$LEAN/lean-$LEAN-linux.tar.zst" "$(tool FORMAL_LEAN_LINUX_AMD64_SHA256)" "$TOOLS/lean.tar.zst"
  mkdir -p "$TOOLS/lean-$LEAN" && tar --zstd -xf "$TOOLS/lean.tar.zst" -C "$TOOLS/lean-$LEAN" --strip-components=1 && rm "$TOOLS/lean.tar.zst"
fi
export PATH=$TOOLS/lean-$LEAN/bin:$PATH
# The checker is `lake comparator` of this Lean release, with its exporter and kernel checkers: the commit is pinned too.
grep -q "commit $(tool FORMAL_LEAN_COMMIT)" <(lean --version) || fail "the installed Lean is not FORMAL_LEAN_COMMIT: $(lean --version)"

cd "$ROOT/formal"
[ ! -e .lake ] || fail "formal/.lake exists before the first Lake call"

if [ "$PART" = vectors ]; then
  echo "== build the spec (no proof) and make the vectors"
  lake build RomeDexFees.Spec
  lake env lean --run RomeDexFees/Vectors.lean | cmp - "$ROOT/contracts/test/vectors/lean-fees.json" || fail "contracts/test/vectors/lean-fees.json is not what the model makes"
  echo "formal: the vector file is what the model makes"
  echo "== build the concentrated-liquidity spec (no proof) and make its vectors"
  lake build RomeDexClmm.Spec
  lake env lean --run RomeDexClmm/Vectors.lean | cmp - "$ROOT/contracts/test/vectors/lean-clmm.json" || fail "contracts/test/vectors/lean-clmm.json is not what the model makes"
  echo "formal: the concentrated-liquidity vector file is what the model makes"
  exit 0
fi

# The verdict of one library: the build of Challenge, then of Solution (that library's Proofs.lean), each in the sandbox, and the comparison of the two exports outside it.
# Before this point no file of the repository is built or run, and the vector part (Vectors.lean, outside TRUSTED) has never run on this machine; and this is the only
# verdict this machine gives, so what an earlier build wrote under formal/.lake cannot be what this one takes as built.
if [ "$PART" = proof-clmm ]; then
  echo "== lake comparator: the proofs of the concentrated-liquidity math against the pinned statements (comparator-clmm.json), replayed by every kernel the release bundles"
  lake comparator --paranoid --config comparator-clmm.json
  echo "formal: the proof check of the concentrated-liquidity math passed"
  exit 0
fi
echo "== lake comparator: the proofs against the pinned statements (comparator.json), replayed by every kernel the release bundles"
lake comparator --paranoid --config comparator.json
echo "== the guard's test: every attack on the files Lake reads is refused before the first Lake call"
tests/guard.sh
echo "== the checker's test: every sample in tests/attacks/ is rejected"
tests/attacks.sh
echo "formal: the proof checks passed"
