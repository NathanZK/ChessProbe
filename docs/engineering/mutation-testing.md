# Opt-in Mutation Testing with PIT

This guide documents the opt-in PIT (Pitest) mutation testing integration for ChessProbe's backend Kotlin codebase. Mutation testing evaluates unit test effectiveness by introducing synthetic faults (mutants) into compiled bytecode and checking whether existing tests fail (kill the mutant).

PIT runs on demand locally and weekly in a separate workflow. It is completely isolated from default build and test lifecycles (`./gradlew test`, `./gradlew check`, `./gradlew build`) and is never run in PR CI (`ci.yml`, `journey-tests.yml`) (see [Scheduled Weekly Runs and Drift Tracking](#scheduled-weekly-runs-and-drift-tracking)).

---

## 1. Quickstart & CLI Execution

Mutation testing is executed on demand using the `pitest` Gradle task. Target classes and test suites are configured via project properties (`-Ppitest.targetClasses` and `-Ppitest.targetTests`).

### Running one shard of the weekly scope

The weekly run mutates the files `config/mutation-scope.json` assigns to each backend shard, with the tests `config/mutation-shards.json` selects for it. To run one shard locally:

```bash
mapfile -t args < <(node scripts/mutation-plan.mjs gradle-args backend backend-service-training)
cd backend && ./gradlew pitest -Ppitest.threads=8 "${args[@]}"
```

(In zsh use `args=("${(@f)$(node scripts/mutation-plan.mjs gradle-args backend backend-service-training)}")`.) Shard ids are listed in `config/mutation-shards.json`.

### Default Execution (quick local run)

Without properties, `./gradlew pitest` runs the two pilot classes, which finishes in about two minutes and is only a smoke test of the setup:

```bash
./gradlew pitest
```

This defaults to:
- `targetClasses`: `com.chessprobe.service.AdaptivePuzzleSchedulingPolicy*`, `com.chessprobe.service.EvaluationLossPolicy*`
- `targetTests`: `com.chessprobe.service.AdaptivePuzzleSchedulingPolicyTest*`, `com.chessprobe.service.EvaluationLossPolicyTest*`

### Parameterized Targeting

To evaluate another candidate class and its corresponding unit test suite, supply both properties:

```bash
./gradlew pitest \
  -Ppitest.targetClasses="com.chessprobe.service.MyService*" \
  -Ppitest.targetTests="com.chessprobe.service.MyServiceTest*"
```

Multiple comma-separated patterns can be supplied:

```bash
./gradlew pitest \
  -Ppitest.targetClasses="com.chessprobe.service.PolicyA*,com.chessprobe.service.PolicyB*" \
  -Ppitest.targetTests="com.chessprobe.service.PolicyATest*,com.chessprobe.service.PolicyBTest*"
```

> [!IMPORTANT]
> **Mandatory Quoting in macOS zsh**:
> Always wrap property values containing wildcards (`*`) in double quotes (e.g., `-Ppitest.targetClasses="..."`). In shells where glob expansion is enabled by default (such as zsh on macOS), unquoted wildcards cause the shell to attempt filename expansion before Gradle starts, failing immediately with `zsh: no matches found`.

### Fail-Safe Property Validation

To prevent silent test mismatches (e.g., executing a targeted class against unrelated default tests), the build enforces a strict paired-property contract at configuration time:
- **Blank Normalization**: Blank or whitespace-only property values are normalized to absent.
- **Both Omitted or Blank**: If neither property is supplied, or if both are blank/whitespace-only, both default to the two pilot classes and their tests.
- **Both Supplied**: If both properties are supplied with non-blank values, both are parsed (comma-delimited, trimmed) and used explicitly. Explicit non-blank inputs that contain no usable patterns (such as comma-only `","`) fail fast with:
  ```text
  'pitest.targetClasses' was provided but contains no usable target patterns.
  ```
- **Partially Supplied**: If exactly one property is supplied (one provided and one omitted, or one valid and one blank/whitespace-only), Gradle fails fast with an `InvalidUserDataException`:
  ```text
  Both 'pitest.targetClasses' and 'pitest.targetTests' must be specified together, but only one was provided.
  ```

---

## 2. Reports and Maintenance

### Report Locations

PIT generates human-readable HTML reports and structured XML summaries:
- **HTML Summary**: `build/reports/pitest/index.html`
- **XML Report**: `build/reports/pitest/mutations.xml`

PIT's minion JVM does not inherit the `Test` task's environment (the plugin has no environment option), so `build.gradle.kts` passes `-Dspring.datasource.password` to it. Without that, Spring slice tests fail "without mutation" on the datasource password guard and PIT aborts as soon as `targetTests` reaches them.

Because `timestampedReports` is disabled (`false`), reports are written directly to this directory rather than in timestamped subfolders.

### Stale-Report Cleanup

When switching between different target classes or packages, previous reports under `build/reports/pitest/` may retain stale subdirectories for previously mutated packages. To ensure clean reports when switching targets:

```bash
# Option A: Remove the PIT reports directory directly
rm -rf build/reports/pitest/

# Option B: Run a clean build
./gradlew clean
```

### Durable Audit Index

Historical mutation testing audit results across assessed candidate classes and test suites are documented and indexed in [docs/engineering/audit/index.md](audit/index.md).

### Scheduled Weekly Runs and Drift Tracking

`.github/workflows/nightly-quality.yml` runs PIT and Stryker every Sunday at 02:00 UTC and on manual `workflow_dispatch`. It never runs on pull requests.

- **Shards**: a `plan` job reads `config/mutation-shards.json` and starts one `backend-shard` job per backend shard and one `frontend-shard` job per frontend shard (`fail-fast: false`). Each shard job uploads a small artifact (`mutation-shard-<id>`: `shard.json` with the shard's result, its report, the files it measured). A `report` job then merges them.
- **Completeness**: the `plan` job also publishes the list of expected shard ids. `scripts/mutation-aggregate.mjs` fails the run when an expected shard has no artifact (cancelled, timed out, never started), ended in anything but success, uploaded no report, produced no mutants, measured a different file list than `config/mutation-scope.json` assigns it, or overlaps another shard, and when an unexpected shard appears. The files of such shards are listed as "not reached". The `report` job fails with the aggregate, so a run with a lost shard is red, never a smaller green run.
- **Dispatch inputs** (all optional; blank runs every shard): `shards` selects shard ids; `backend_target_classes` with `backend_target_tests` (together) and `frontend_mutate` run custom targets as the shards `custom-backend` and `custom-frontend`. Any input makes the run **partial**: the report says so, the per-file manifest checks are skipped, and it never becomes a baseline.
- **Artifacts**: `mutation-shard-<id>` (30 days), and from the `report` job `mutation-run-report` (merged `mutation.json` / `mutations.xml`, `aggregate.json`, `drift.json`, `drift.md`; 90 days) and `mutation-survivors` (this run's survivor list; only a complete, trustworthy, full run uploads it). HTML reports are not uploaded: the job summary lists every unkilled mutant by file and line.
- **Accounting**: mutants PIT creates in code Kotlin inlines into a production class are removed from the merged report and from every count, and the summary states how many were dropped: those whose source file is not a repository file (stdlib `Comparisons.kt`, `_Collections.kt`) and those on a line past the end of the class's own file (inline functions such as `require` or `check`; 525 of the 622 in the first full backend run).
- **Drift** (`scripts/mutation-drift.mjs`, tests: `node --test scripts/*.test.mjs`): compares this run's unkilled mutants (survived or no coverage, so untested new code is caught too) with the `mutation-survivors` artifact of the most recent completed scheduled run on `main` and with `config/verified-equivalents.json`. The job summary opens with a scope table, one row per stack, then the scope manifest (measured, excluded and deferred files and lines, and the files that are measured but not reached by any test), a per-subsystem table, the shard results, and the run-completeness verdict. It then shows the change per stack since the baseline, flags a changed file list (the denominator moved: that stack is not diffed and this run replaces its baseline), lists unkilled mutants by file and line, newly introduced unkilled mutants, newly killed mutants, and the ledger status, and links tracker #550. Mutants are matched by file/class, method, mutator and replacement, not line number. The first run, with no baseline, only records one.
- **Completeness gates** (`mutation-drift.mjs` exits 1 and the `report` job fails, after writing the summary and without producing a new baseline): a stack with no report, zero evaluated mutants, runner errors (PIT `RUN_ERROR`/`MEMORY_ERROR`, Stryker `RuntimeError`) above 2 % of the judged mutants, unproven timeouts above 5 %, any production file that matches no rule in `config/mutation-scope.json`, a measured file that produced no judged mutants (unless the manifest says `expectNoMutants`) or whose mutants no test reaches (unless it says `expectUnreached`), a file whose flag no longer holds, and any problem the aggregation found.
- **Timeouts under runner contention**: the drift report ignores `TIMED_OUT`/`Timeout` mutants, so a slow shared runner cannot create drift; the score does not: a timeout counts as detected only when proven. Stryker's `timeoutFactor` is 3 in `frontend/stryker.config.mjs` (default 1.5). Mutants on hook lines that run on every render are covered by hundreds of UI tests, and on a shared CI runner their mutant runs take well over 1.5× the uncontended dry run. In the threshold gate, a Stryker `Timeout` whose reason is "Hit limit reached" counts as a proven timeout, and an exact-`mutantId` ledger entry proves any other. A timeout without proof is scored as not detected (it sits in the denominator) and fails the run only above 5 % of the judged mutants, because a ledger entry per contention timeout does not scale to a broad run. The scope table and the gate use the same formula. Stryker mutants `Ignored` because their mutator is listed in `excludedMutations` need no ledger proof: excluding the mutator is the decision. Mutants ignored for any other reason (for example a `// Stryker disable` comment) still need a verified-equivalent entry.

---

## 3. Runtime Expectations

PIT runs every test that covers a mutant until one fails, so a *surviving* mutant costs the sum of the runtimes of all its covering tests, and a mutant that hangs costs a timeout plus a minion restart. Two things dominate: how many mutants a shard has, and which tests cover them. A test that waits on wall-clock timeouts (the continuation coordinator tests wait on a Stockfish future) or that boots a Spring context or a Postgres container makes every mutant it covers expensive.

Measured locally (10-core Mac, 8 PIT threads, 2026-12-11) for the eight backend shards of `config/mutation-shards.json`:

| Shard | Mutants | Time |
|---|---|---|
| backend-service-clustering | 499 | 6 min 40 s |
| backend-service-weakness | 586 | 3 min 07 s |
| backend-similarity | 1,023 | 2 min 01 s |
| backend-edge | 1,248 | 2 min 12 s |
| backend-service-analysis | 1,126 | 1 min 36 s |
| backend-service-import | 1,149 | 0 min 45 s |
| backend-service-training | 590 | 0 min 33 s |
| backend-service-similarity | 500 | 0 min 19 s |

That is about 17 minutes for 6,721 generated mutants; 622 of them are dropped as inlined code (below), leaving 6,099 counted: 3,461 killed, 65 timed out, 1,085 survived, 1,488 no coverage, a score of 56.75 %. A GitHub runner has 4 vCPUs, so expect roughly three times longer per shard (about 20 minutes for the slowest, about an hour of runner time in total), far inside the 240-minute shard timeout. The shards run in parallel, so the wall-clock time of the backend side is that of the slowest shard. No Docker or Postgres is needed.

Selecting the whole suite for every shard is not viable: a probe with all 149 non-Spring test classes made about 1,100 mutants in 33 minutes, and an earlier probe with all 1,005 test classes aborted on 82 tests that fail without mutation and then timed out. That is why each shard runs only the tests of its own subsystem.

---

---

## 4. Evidence-Based Mutant Interpretation Taxonomy

Do **not** evaluate mutation testing results by chasing an arbitrary percentage score (e.g., "must achieve 80% mutation coverage"). Surviving mutants must be inspected qualitatively based on the specific mutation and intended behavior.

ChessProbe classifies mutants into the following structured taxonomy:

### 1. Actionable test gaps (Defects to Fix)
- **Description**: The mutant altered business logic or return values, but the test suite passed because of vacuous, weak, or missing assertions.
- **Example from pilot (#544)**: `EmptyObjectReturnValsMutator` mutated `policy.order(...)` to return `emptyList()`. The test asserted that `first.map { it.positionId } == second.map { it.positionId }`. Because both lists were empty `[]`, the assertion passed vacuously despite 100% line coverage.
- **Action**: Strengthen assertions to assert explicit, concrete expected candidate outputs or state transitions.

### 2. Heuristic and numerical variations (Preserve Directional Invariants)
- **Description**: Mutators alter arithmetic constants, decay coefficients, priority weights, or decay time constants (e.g., `MathMutator` swapping `* 0.5` to `/ 0.5`).
- **Guideline**: Tests often intentionally verify directional properties (e.g., `assertTrue(recentWeight > oldWeight)`) rather than coupling to brittle floating-point values.
- **Action**: Do **not** introduce brittle assertions pinning floating-point constants merely to kill mutants, as doing so impedes future formula tuning.

### 3. Kotlin-generated or inlined bytecode artifacts (Benign Surviving Mutants)
- **Description**: Synthetic bytecode transformations injected by the Kotlin compiler or standard library inlines.
- **Example from pilot (#544)**: In inlined `events.count { it.type == FAILED }`, PIT mutates `CollectionsKt.throwCountOverflow`, which checks if iteration count exceeds `Int.MAX_VALUE` (2.1 billion items). Normal unit tests with 10–20 events can never exercise this branch.
- **Action**: Acknowledge as benign compiler noise; do not contrive artificial tests or alter production code to reach them.

### 4. Unexecuted branches (Inspect Scenario Coverage)
- **Description**: Legitimate code branches not reached by existing test inputs (e.g., secondary comparison branches in stdlib `maxOfOrNull` when test fixtures supply only single-element lists).
- **Action**: Inspect whether the branch represents an unexercised practical scenario worth testing. If it represents a real application scenario, add a multi-item test case; do not automatically dismiss surviving branches without inspecting them.

### 5. Possible equivalent mutants (Benign Unkillable Mutants)
- **Description**: Code transformations that are syntactically different but produce semantically identical observable outcomes (e.g., replacing `<` with `<=` when the boundary value is impossible or yields identical branch results).
- **Action**: Cannot be killed by valid tests without violating black-box contract principles; accept as unkillable.

### Strict Score Policy
- **No minimum score threshold**: No mutation coverage threshold is mandated or enforced in ChessProbe.
- **No brittle over-assertion**: Never introduce brittle assertions or modify production application code solely to raise mutation scores.

---

## 5. Scope Policy and Boundaries

The scheduled run's target is substantially all meaningful backend production logic, not a hand-picked list. `config/mutation-scope.json` classifies every production file under `backend/src/main/kotlin` and `frontend/src` (rules, first match wins):
- **measured**: mutated by a shard (`shard`), reported under a `subsystem`.
- **excluded**: never mutated; the rule carries the reason.
- **deferred**: not measured yet; the run reports how many files and lines.

A file that matches no rule fails the run. Do not exclude a file because it is poorly tested or hard to test: that is what the run exists to show. Two flags on measured rules make the manifest self-checking instead of a list of assumptions: `expectNoMutants` (the file holds no mutable code, such as an enum; the run fails if it starts to) and `expectUnreached` (no test of the shard reaches the file; the run fails when one does, so the flag cannot go stale).

### The backend scope

All 204 production files are classified. 185 are measured (23,824 lines), 19 are excluded (`repository/**`, `ChessProbeApplication.kt`). Measured files fall into:
- 136 files reached by the unit and slice tests of their shard;
- 29 files that are mutated but reached by no unit or slice test (`expectUnreached`): 708 mutants counted as no coverage, listed in every run's summary. Their behaviour is exercised only by Postgres-backed integration tests, which no shard runs, or by no test at all;
- 20 files without mutable code (`expectNoMutants`).

The shards group files by subsystem: `service/*` top-level files by area (import, analysis, training), `service/similarity`, `service/clustering` with `continuation`, `service/weakness` with `auth`, `similarity/**`, and an edge shard for `controller`, `web`, `dto`, `domain` and `config`.

### Legitimate exclusions

- `repository/**`: Spring Data interfaces whose behaviour is SQL and JPQL in `@Query` strings, which PIT cannot mutate, so a score would be false confidence. The report states that SQL and JPQL are unmeasured.
- Application bootstrap.
- Test code, benchmarks and test support.

### Test selection

Tests are classified by `scripts/mutation-plan.mjs`: `unit` (no Spring), `slice` (`@WebMvcTest`), `integration` (boots the application context or a Postgres container, directly or through a base class), decided per class, not per file (a file can hold a unit class and a Spring class). Integration tests are never run under PIT: PIT forks several minion JVMs, and each would start its own container and Spring context, and a hung minion never runs the container's shutdown hook. Each service and similarity shard runs the unit and slice tests of its own package (`includeTests`), because PIT reruns every covering test for a surviving mutant. The edge shard (`controller`, `web`, `dto`, `domain`, `config`) runs every unit and slice test: entities, DTOs and configuration are used by tests in every package, and without them 47 of those files looked unreached. The planner (`node scripts/mutation-plan.mjs check-tests`, run by the `plan` job) fails when a unit or slice test is selected by no shard and is not listed with a reason in `unselectedTests` (benchmark tooling and thread-timing tests). Tests that fail without mutation abort the run; never set `skipFailingTests`, which would drop them silently. Do not widen `includeTests` to package-crossing or end-to-end tests without measuring the shard again.

### Known limits

- 29 files (708 mutants) are reached by no unit or slice test. Measuring the ones that only integration tests reach needs one shared Postgres for all minions and is not done.
- PIT does not mutate SQL or JPQL.
- A mutant killed only by an integration test shows as survived or no coverage here.
- Pull-request CI never runs mutation testing.

## 6. Troubleshooting

| Symptom | Cause | Resolution |
|---|---|---|
| `zsh: no matches found: -Ppitest.targetClasses=...*` | macOS zsh expanded the wildcard before passing arguments to Gradle. | Wrap the property value in quotes: `-Ppitest.targetClasses="..."`. |
| `Both 'pitest.targetClasses' and 'pitest.targetTests' must be specified together...` | Exactly one property was supplied, or one property was valid while the other was blank/omitted. | Ensure both properties are supplied together with valid pattern strings, or omit both to use defaults. |
| `'pitest.targetClasses' was provided but contains no usable target patterns.` | The property was supplied with non-blank characters (such as commas only `","`) that yielded no usable patterns after parsing. | Provide valid, non-blank class patterns. |
| `No mutations found` | 1. Typo in `targetClasses` pattern.<br>2. Candidate class contains no mutable bytecode (e.g. interfaces, Kotlin data classes with only auto-generated getters/equals/hashCode). | Verify class path spelling and ensure the target class contains executable calculation logic. |
| Tests run but 0 mutants killed | Test filter `targetTests` did not match any test classes, or tests do not exercise the target class. | Check that `targetTests` pattern matches the fully qualified test class name. |
| Stale package folders in HTML report | Previous runs under different target packages were preserved in `build/reports/pitest/`. | Run `rm -rf build/reports/pitest/` or `./gradlew clean` before running against a new package. |
