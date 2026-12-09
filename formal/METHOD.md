# formal/METHOD.md: the checklist every Lean change here follows

This is the method of `formal/` as it stands after the first three parts (the simple AMM's fees, swap and LP math, and the concentrated-liquidity pool's pure math) and what each next part
(the CLMM state machine, T6) starts from. A pull request that touches `formal/`, a modelled Rust file or a vector file ticks each item, in its body, with the file or the run that shows it.
Whoever approves a change checks the same list and does not approve one that skips an item. Why each item exists is in the last column of the table at the end.

## The checklist

1. **The statements are pinned.** Every theorem is in `Challenge.lean` (or `ChallengeClmm.lean`) with `sorry` as its proof, named in `comparator.json` or `comparator-clmm.json`, and judged by
   `lake comparator --paranoid`. No `sorry`, `admit`, `native_decide` or new axiom; the three standard axioms only. `tests/attacks.sh` keeps a sample of each kind of cheat, and a new kind of
   statement (a new type, a redefined operation) gets a new attack sample that the checker must reject.
2. **Every hypothesis is in plain words in the README.** Each theorem has a row in `formal/README.md` with a "Hypotheses" cell that lists every hypothesis of the statement in `Challenge.lean`,
   one for one (an `∧`, an `→`, a `<` and an index bound each count), or points to a global condition the section states. A row never says more than the statement: no "for every input", no
   "never fails", no "the only refusal" unless the statement says exactly that. `formal/check.sh static` requires the theorem names of the README tables to be the names in the comparator files.
   Every `∃` in a statement is tied to the statement's own inputs or state: its value is fixed by a call on those inputs (`call args = some x` as a conjunct) or by the state the
   statement is about. An `∃` that a free choice can satisfy makes the statement true for nothing, and is a finding; the reader checks this when reading the statement in plain words.
3. **A witness per theorem.** For every theorem that has a hypothesis (an index bound included: one witness meeting it, index 0, serves the theorems that have only that), a `witness_*` theorem is pinned in `Challenge.lean` (and named in the comparator file): a closed statement on concrete values,
   taken from the program's real parameters (the curated tiers, a pool of real size, ticks of a real pair), in which **every** hypothesis of the theorems it names holds at once. It is proven
   by kernel evaluation (`decide +kernel`, or a proven theorem about the model applied to the instance), never `native_decide`. The instances go in `Instances.lean` (trusted), the README lists
   the instance of each witness in one line, and a theorem with no hypothesis says so. Add a witness at the edge as well (dust, minimum fee 1, a wrapped counter) where the edge is a case.
   A hypothesis that no instance can meet is a finding: the theorem is vacuous, and it is fixed before anything else.
   A README row names a witness only when that witness's statement contains every hypothesis of the row's theorem: read the two side by side.
4. **A success theorem has a returns proof.** A theorem of the form "if the call returned, then ..." is paired with a statement that the call does return, with the amounts, on the instance of its
   witness: the witness holds `call args = some value` (or the call mapped to its fields), not only the hypotheses. A refusal theorem is paired with an instance on which the call is refused.
5. **The replay runs the real code.** The Rust side of every vector row runs the real function, or the real handler through the program's own test harness, never a re-implementation of its
   composition in the test. Where the real code cannot be run for a row (a refusal of the token program, a part outside the model), the test says which rows, counts them, and requires the
   expected refusal. A change to a line of a modelled function, a handler included, must fail the replay or a named test. A change the replay cannot observe (for example a zero-amount
   transfer the token program accepts) is listed with the test that catches it, and a line outside the model (the slippage bounds) is listed as outside. The mutation testing item below is how a pull request shows it.
6. **Every operation has vectors for success and refusal, and for every refusal path.** Rows for `0`, `1`, the type maxima, each rounding direction and each fee tier; both results (`some` and `none`)
   in numbers the test checks; `Fees::validate` and every other validator with its edge fractions. A new operation is added to the generator, to the replay and to the operation count the replay checks.
7. **Mutation testing covers the modelled code.** The mutation workflow (`mutants.yml`) runs cargo-mutants on the modelled files with the replay tests (`lean`) and all unit tests (`all`) as the test command.
   It is not a required check: it runs on a manual dispatch, weekly and when the workflow file changes, and a missed mutant does not fail its job. So a pull request that changes a modelled file or
   a replay meets this item by dispatching it on its branch (`gh workflow run mutants.yml --ref <branch>`) and putting the run link and its list of missed mutants in the body, each with its answer:
   shown equivalent (no input can change a result) with the reason written down, or a vector or a test that catches it. No unexplained miss. Whoever approves the change reads that list; nothing else enforces it.
   Its scope is the modelled files of `program/` and `clmm/src/curve/` (the files `RomeDexFees/SOURCE` and `RomeDexClmm/SOURCE` name). A new modelled function is added to the workflow's scope in the same pull request, the workflow file being the job of the pull request that owns it.
8. **The source and the vectors are pinned.** A modelled Rust file changed in any way (a comment included) gets its new SHA-256 in `RomeDexFees/SOURCE` or `RomeDexClmm/SOURCE` only after the
   diff is read and the model, the proofs and the vectors are shown still to match; a comment-only change says so in the commit. The vector file's SHA-256 is in `PINS`, and `check.sh vectors`
   requires it to be what the model writes. Trusted files (`Spec.lean`, `Challenge.lean`, `Instances.lean`, the scripts) are in `TRUSTED` with their SHA-256.
9. **Public claims match the pinned statements exactly.** The README, `public/README.md`, posts and the site say what the statements say and no more: with the hypotheses, and "returned" where the theorem
   is about a returned call. A claim is checked by reading the row of the README and the statement it points to. A new public claim in the same change as the proof is not allowed to run ahead of it.
   The pull request body carries a claim-to-check table: every claim it, the README or a comment makes, next to the theorem, test or run that shows it and the assumptions it needs;
   a claim with no row is narrowed or removed before review.
10. **The model is held to the code on what the model cannot prove.** What is trusted (the hand models of code outside the repository, the model of an integer type, the token program's behaviour) is listed in the README
    with the test that replays it against the real crate or program. A helper from a crate is replayed against the real crate, as `checked_ceil_div` is.
11. **The new work reads the neighbouring project's findings first.** Before a merge, read the new issues and pull requests of `percolator-lean`, of the tool it uses (`lean-svm`) and of its client (`percolator-cli`, where the bounty rounds' findings are filed) since the
    'Read up to' of the last row of the table below (the last issue and pull request number read in each project), decide for each whether it applies here, and record what was adopted and what was not, with the reason. This is a read of public issue titles and bodies, with
    no code taken without its licence being read.
12. **Heavy runs happen in CI.** `lake`, `lake comparator`, the mutation runs and the replays run in the CI workflows, not on a laptop. The pull request is green on
    `proof-fees`, `proof-clmm`, `vectors`, `replay` and `replay-clmm`, and the public export dry run (no push) passes.

## What T6 adds on top (from the comparison with the neighbouring project)

T6 is the state machine of the CLMM (positions, ticks, the bitmap, crossings). The items above hold, and these are added, because the failures that matter there are of a different kind: a true theorem whose
hypothesis is false where it matters.

- State each guarantee for a position from its own opening, not from pool creation; prove the invariant from initialisation and preserve it through every instruction; no hypothesis of an induction
  step that is not derived from the invariant, or listed as trusted with the range where it holds.
- Map every model field to one code field and replay stateful sequences, comparing every field after every step: a downward cross that lands exactly on a tick, a step that moves nothing, the 16-crossing
  cap, the edges of the tick-array window. Model the code's real limits, not idealised ones.
- The account lifecycle (a close path that zeroes the account, a re-initialise path that writes every field) stays outside Lean; check it by reading each path.

## Record of the neighbouring project's findings adopted

| Source | Read up to | Adopted | Not adopted, and why |
|---|---|---|---|
| the comparison with percolator-lean (checks 1 to 4, 9 to 11) | percolator-lean issues 21 to 46; lean-svm issues 3, 4 and 32 | the plain-words hypothesis cell of every README row; a witness per theorem with hypotheses and the amounts each call returns on it; the replay of the real handlers; `Fees::validate` vectors; mutation testing of the replay with every miss answered; the static check that the README names equal the comparator names | check 4's "two distinct non-default values per output field" (the vector file has thousands of rows over every field; the mutation run is the measure) |
| the new findings of the three projects | percolator-lean issue and pull request 51; lean-svm 48; percolator-cli 136 | the untied-existential check (the fourth point of percolator-lean issue 50: a statement whose `∃` is not tied to the real state or inputs passed that project's hygiene check), added to the plain-words hypothesis rule of the checklist; every `∃` in both `Challenge.lean` files is already bound by a call on the statement's inputs | percolator-lean 47 to 49 and 51, and percolator-cli 136: fixes to that project's own modules (perp margin, insurance, rewards, vault matcher, price feed writer), with no counterpart in the DEX; percolator-cli 134 and 135 (a README claim that did not match the program, and its docs): already covered by the public-claims rule of the checklist; lean-svm 43 and 45 to 48 (compiler soundness, register allocation, lookup tables, a Token-2022 example): this repository does not compile Lean to Solana bytecode, so they are read for the watch on that route, not adopted |
