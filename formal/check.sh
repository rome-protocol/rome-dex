#!/usr/bin/env bash
# The check of formal/, in parts that CI runs from separate jobs on separate machines (a CI job per part). Every part starts the same way, before anything is installed and before
# the first Lake call: guard.sh requires formal/ to hold the files of formal/FILES and nothing else (no lakefile.lean, no .lake, no symbolic link), then the files
# of formal/TRUSTED, the SHA-256 of each modelled Rust file (formal/RomeDexFees/SOURCE) and of the vector file (formal/PINS) are checked, then the pinned tools are
# installed.
#   formal/check.sh static   only that start: git, bash and a SHA-256 tool, no Lean and no network. It fails when a modelled Rust file changed (program/src/curve/
#                            {fees,constant_product,base,calculator}.rs, program/src/processor.rs, clmm/src/curve/{mod,tick_math,liquidity_math,swap_math,fee_math}.rs, clmm/src/{engine,error,instruction,processor,state}.rs) without SOURCE,
#                            which means without the model, the proofs and the vectors having been looked at again.
#   formal/check.sh proof-fees   the start, then installs the pinned Lean release, then judges the proofs of the simple AMM with `lake comparator` (comparator.json): every theorem of
#                            RomeDexFees/Challenge.lean is proven in RomeDexFees/Proofs.lean with the same statement as a kernel term, on no axiom but propext,
#                            Classical.choice and Quot.sound, and accepted by Lean's kernel and the other checkers the release bundles (--paranoid). Nothing of
#                            Proofs.lean is built or loaded before that verdict, and then only inside the comparator's sandbox. After it: the checkers' tests
#                            (tests/guard.sh, tests/attacks.sh). Needs bwrap (bubblewrap) on PATH, with user namespaces allowed.
#   formal/check.sh proof-clmm   the same start and install, then the same judgement for the concentrated-liquidity math: every theorem of RomeDexClmm/Challenge.lean is proven
#                            in RomeDexClmm/Proofs.lean (comparator-clmm.json). It runs no proof of the other library and none of the checkers' tests.
#   formal/check.sh vectors  the start, then FIRST builds the mutants of the state machine (RomeDexClmmState/Mutants.lean, pinned in TRUSTED: copies of the model with a past bug put back, each with a counterexample the kernel checks), which builds only TRUSTED files (Mutants, Instances and Spec of the state machine, Spec of the curve), failing on a `sorry` in the build and on any axiom beyond propext, Classical.choice and Quot.sound in a counterexample (`#print axioms` of each); only after that verdict does it build the specs (no proof) and require contracts/test/vectors/lean-fees.json, lean-clmm.json and lean-clmm-state.json to be what the models make. When a file differs, what the model makes is kept in $FORMAL_GENERATED (default: the temporary directory), for a contributor who does not run Lean locally.
#                            The mutant verdict is given before any file outside TRUSTED (Vectors.lean of each library) is built or run on the machine, so no Vectors.lean can touch it; the vector comparisons that follow run those files and give no verdict on the proofs.
#   formal/check.sh proof-clmm-state   the same start and install, then the same judgement for the state machine: every theorem of RomeDexClmmState/Challenge.lean (the statements about reachable states, and the
#                            witnesses) is proven in RomeDexClmmState/Proofs.lean (comparator-clmm-state.json), on no axiom but the three, accepted by every kernel the release bundles. It is a job of its own, like the others.
#   There is no part that runs two of these together, and no part that gives two verdicts: the build of a Proofs.lean (which the pull request controls) writes
#   formal/.lake, and Lake takes build output there as built when its .trace and .hash files match, so a second verdict on the same machine could take outputs the first
#   build planted (a challenge of weakened statements) for its own. Likewise Vectors.lean runs outside the sandbox, and on one machine it could replace the installed
#   Lean tools or comparator.json for the verdict that follows. CI runs `proof-fees`, `proof-clmm`, `proof-clmm-state` and `vectors` as four jobs, each on a fresh machine.
# This script, guard.sh, tests/guard.sh, tests/attacks.sh and the other files formal/TRUSTED lists decide the verdict, and TRUSTED pins them: a change to any of
# them is a visible change to TRUSTED. FORMAL_CLEAN=1 removes formal/.lake (output of an earlier run) before the guard.
# Linux x86_64; needs curl, zstd and git. FORMAL_TOOLS sets where the Lean release goes (default ~/.cache/rome-dex-formal).
set -euo pipefail
PART=${1:-}
case $PART in static | proof-fees | proof-clmm | proof-clmm-state | vectors) ;; *) echo "usage: formal/check.sh static|proof-fees|proof-clmm|proof-clmm-state|vectors (each part on its own machine in CI; there is no combined part)" >&2; exit 64 ;; esac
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
  sha256 -c formal/RomeDexClmmState/SOURCE > /dev/null || fail "a modelled Rust file changed (formal/RomeDexClmmState/SOURCE): follow the change in the model (Spec.lean), the proofs and the vectors, then update SOURCE (formal/README.md)"
  [ "$(sha256 contracts/test/vectors/lean-fees.json | cut -d' ' -f1)" = "$(pin LEAN_FEES_VECTORS_SHA256)" ] || fail "contracts/test/vectors/lean-fees.json is not the file formal/PINS pins"
  [ "$(sha256 contracts/test/vectors/lean-clmm.json | cut -d' ' -f1)" = "$(pin LEAN_CLMM_VECTORS_SHA256)" ] || fail "contracts/test/vectors/lean-clmm.json is not the file formal/PINS pins"
  [ "$(sha256 contracts/test/vectors/lean-clmm-state.json | cut -d' ' -f1)" = "$(pin LEAN_CLMM_STATE_VECTORS_SHA256)" ] || fail "contracts/test/vectors/lean-clmm-state.json is not the file formal/PINS pins"
)
# The theorem names of the README tables are the theorems the comparator files pin (witnesses included): a README that names a theorem that is not pinned, or leaves a pinned one out, is stale.
readme_names=$(sed -n 's/^| `\([a-z0-9_]*\)`[^|]*|.*/\1/p' "$ROOT/formal/README.md" | sort -u)
pinned_names=$(sed -n 's/^ *"RomeDex[A-Za-z]*\.Proof\.\([a-z0-9_]*\)",\{0,1\}$/\1/p' "$ROOT/formal/comparator.json" "$ROOT/formal/comparator-clmm.json" "$ROOT/formal/comparator-clmm-state.json" | sort -u)
[ -n "$pinned_names" ] || fail "no theorem name read from formal/comparator.json, formal/comparator-clmm.json and formal/comparator-clmm-state.json"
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
  # First, before any file outside TRUSTED is built or run: the mutants build only TRUSTED files (RomeDexClmmState/Mutants.lean, Instances.lean and Spec.lean, RomeDexClmm/Spec.lean), and
  # `#print axioms` of each counterexample is read in a Lean process that no Vectors.lean has run before on this machine. Vectors.lean (not in TRUSTED) runs only after this verdict is given.
  GEN=${FORMAL_GENERATED:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}}
  mkdir -p "$GEN"
  echo "== build the mutants of the state machine (copies of the model with a past bug, each with a counterexample the kernel checks)"
  lake build RomeDexClmmState.Mutants 2>&1 | tee "$GEN/mutants-build.log"
  if grep -q "sorry" "$GEN/mutants-build.log"; then fail "RomeDexClmmState/Mutants.lean builds with a sorry: a counterexample must be a proof the kernel checks"; fi
  # Each counterexample rests on propext, Classical.choice and Quot.sound at most (a `sorry` is `sorryAx`, `native_decide` is `Lean.ofReduceBool`): `#print axioms` of each, read from a file outside formal/.
  mutant_theorems="over_credit_instance over_credit_open_then_close_false over_credit_modify_conserves_false over_credit_fees_owed_false over_credit_vault_instance over_credit_vault_covers_false over_credit_vault_exact_false zero_step_tick_is_crossed_tick zero_step_liquidity_off_on_instance zero_step_reachable_liquidity_false zero_step_swap_result zero_step_crosses_exactly_false walk_past_limit_instance walk_past_limit_has_its_arrays_false walk_past_limit_ignores_false walk_past_limit_refused walk_past_limit_prefix_false missing_deposit_instance missing_deposit_payouts_false missing_deposit_exact_false missing_deposit_exit_instance missing_deposit_exit_false missing_deposit_swap_instance missing_deposit_swap_only_arrays_false missing_deposit_swap_succeeds_false missing_deposit_swap_needed_false no_bit_false reseed_false no_bounds_false credit_none_false ignores_limit_false no_flip_false double_credit_false twice_false price_off_false pays_nothing_false credit_without_debit_false wipes_others_false eager_walk_instance eager_walk_prefix_false eager_engine_instance eager_engine_bound_false"
  { echo "import RomeDexClmmState.Mutants"; for t in $mutant_theorems; do echo "#print axioms RomeDexClmmState.Mutants.$t"; done; } > "$GEN/mutant-axioms.lean"
  lake env lean "$GEN/mutant-axioms.lean" > "$GEN/mutant-axioms.txt"
  flat=$(tr '\n' ' ' < "$GEN/mutant-axioms.txt" | sed 's/  */ /g')
  for t in $mutant_theorems; do
    entry=$(sed -n "s/.*'RomeDexClmmState\.Mutants\.$t' \(does not depend on any axioms\|depends on axioms: \[[^]]*\]\).*/\1/p" <<< "$flat")
    [ -n "$entry" ] || fail "no axiom line for the mutant theorem $t in $GEN/mutant-axioms.txt"
    [ "$entry" = "does not depend on any axioms" ] && continue
    extra=$(sed 's/^depends on axioms: \[\(.*\)\]$/\1/' <<< "$entry" | tr ',' '\n' | sed 's/^ *//; s/ *$//' | grep -vxE 'propext|Classical\.choice|Quot\.sound' || true)
    [ -z "$extra" ] || fail "the mutant theorem $t rests on an axiom beyond the three standard ones: $extra"
  done
  echo "formal: the mutants are built, every counterexample is checked and rests on no axiom beyond the three standard ones"
  echo "== build the spec (no proof) and make the vectors"
  lake build RomeDexFees.Spec
  lake env lean --run RomeDexFees/Vectors.lean | cmp - "$ROOT/contracts/test/vectors/lean-fees.json" || fail "contracts/test/vectors/lean-fees.json is not what the model makes"
  echo "formal: the vector file is what the model makes"
  echo "== build the concentrated-liquidity spec (no proof) and make its vectors"
  lake build RomeDexClmm.Spec
  lake env lean --run RomeDexClmm/Vectors.lean | cmp - "$ROOT/contracts/test/vectors/lean-clmm.json" || fail "contracts/test/vectors/lean-clmm.json is not what the model makes"
  echo "formal: the concentrated-liquidity vector file is what the model makes"
  echo "== build the state machine spec (no proof) and make its vectors"
  lake build RomeDexClmmState.Spec
  lake env lean --run RomeDexClmmState/Vectors.lean > "$GEN/lean-clmm-state.json"
  cmp "$GEN/lean-clmm-state.json" "$ROOT/contracts/test/vectors/lean-clmm-state.json" || fail "contracts/test/vectors/lean-clmm-state.json is not what the model makes (what it makes is $GEN/lean-clmm-state.json)"
  echo "formal: the state machine vector file is what the model makes"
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
if [ "$PART" = proof-clmm-state ]; then
  echo "== lake comparator: the proofs about the state machine against the pinned statements (comparator-clmm-state.json), replayed by every kernel the release bundles"
  lake comparator --paranoid --config comparator-clmm-state.json
  echo "formal: the proof check of the state machine passed"
  exit 0
fi
echo "== lake comparator: the proofs against the pinned statements (comparator.json), replayed by every kernel the release bundles"
lake comparator --paranoid --config comparator.json
echo "== the guard's test: every attack on the files Lake reads is refused before the first Lake call"
tests/guard.sh
echo "== the checker's test: every sample in tests/attacks/ is rejected"
tests/attacks.sh
echo "formal: the proof checks passed"
