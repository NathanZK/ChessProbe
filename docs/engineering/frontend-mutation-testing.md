# Opt-in Mutation Testing with StrykerJS

This guide documents the opt-in StrykerJS mutation testing integration for ChessProbe's Next.js/TypeScript frontend codebase (`frontend/`). Mutation testing evaluates unit test effectiveness by introducing synthetic faults (mutants) into source TypeScript code and checking whether existing Vitest suites fail (kill the mutant).

StrykerJS runs on demand locally and weekly in a separate workflow (see [Scheduled Weekly Runs and Drift Tracking](mutation-testing.md#scheduled-weekly-runs-and-drift-tracking)). It is completely isolated from default build and test lifecycles (`npm test`, `npm run lint`, `npx tsc --noEmit`, `npm run build`) and is never run in PR CI.

---

## 1. Quickstart & CLI Execution

Mutation testing is executed on demand using npm scripts within the `frontend/` directory.

### Running one shard of the weekly scope

The weekly run mutates the files `config/mutation-scope.json` assigns to each frontend shard (`config/mutation-shards.json`). To run one shard locally:

```bash
cd frontend
MUTATION_TIER=$(node ../scripts/mutation-plan.mjs tier frontend frontend-utils) \
  npm run test:mutation -- --mutate="$(node ../scripts/mutation-plan.mjs files frontend frontend-utils)" --reporters json,clear-text
```

### Default Execution

Without `--mutate`, `npm run test:mutation` mutates **every** production file under `src/` (about 17,000 mutants, hours of runtime). Pass `--mutate` with one file or a shard's file list for a local run.

### Parameterized Targeting

To evaluate another candidate utility file or subset, supply the `--mutate` argument:

```bash
cd frontend
npm run test:mutation -- --mutate="src/utils/urlUtils.ts"
```

Multiple comma-separated or glob patterns can be supplied:

```bash
cd frontend
npm run test:mutation -- --mutate="src/utils/urlUtils.ts,src/utils/chessGame.ts"
```

> [!IMPORTANT]
> **Mandatory Quoting in macOS zsh**:
> Always wrap `--mutate` values containing glob wildcards (`*`) in double quotes (e.g. `--mutate="src/utils/*.ts"`). In shells where glob expansion is enabled by default (such as zsh on macOS), unquoted wildcards cause the shell to attempt filename expansion before npm or Stryker starts.

### Exit Code and Tool Behavior

- **Exit Code 0 (Completed Run)**: Stryker exits with code `0` on any completed mutation run regardless of score, because `thresholds.break = null` is configured.
- **Exit Code 1 (Configuration / Empty Target Error)**: If `--mutate` matches no files or no tests are found for the mutated files, Stryker logs an actionable warning and exits with code `1` (`ConfigError: No tests were executed. Stryker will exit prematurely. Please check your configuration.`).
- **Exit Code Non-Zero (Crash / Test Failure in Baseline)**: If initial dry-run tests fail before mutation or an unhandled exception occurs, Stryker terminates with a non-zero exit code.

---

## 2. Reports and Maintenance

### Report Locations

Stryker generates human-readable HTML reports and structured JSON summaries:
- **HTML Summary**: `frontend/reports/mutation/mutation.html` (interactive web bundle)
- **JSON Report**: `frontend/reports/mutation/mutation.json` (Mutation Testing Elements JSON schema)

### Git Hygiene and Ephemeral Artifacts

- **Storage Destination**: All transient reports are written to `frontend/reports/` and working directories under `frontend/.stryker-tmp/`.
- **Git Hygiene**: Both `frontend/reports/` and `frontend/.stryker-tmp/` are ignored in `.gitignore`. Never commit raw report bundles into git.
- **Clean Survival**: Reports are preserved locally until manually removed or overwritten. To clean report artifacts:
  ```bash
  rm -rf frontend/reports frontend/.stryker-tmp
  ```

### Durable Audit Index

Historical mutation testing audit results across candidate files and test suites are documented and indexed in [docs/engineering/audit/index.md](audit/index.md).

---

## 3. Runtime Expectations

Stryker runs a mutant against the tests that cover it (`coverageAnalysis: 'perTest'`), several mutants at once in separate Vitest runners. Mutants on lines every render executes are covered by hundreds of UI tests, so they are the slow ones.

**Verified locally** (10-core Mac, 8 Stryker workers, 2026-12-11):
- Dry run over all 111 production files: 16,913 mutants generated with every mutator on, 1,178 tests, 1 minute 6 seconds.
- Shard `frontend-services` (3 files, `src/services/api.ts` and two small ones): 1,669 mutants in 15 minutes 38 seconds (about 0.6 s per mutant). Its report was lost to a shell mistake, so its counts come from Stryker's progress output.
- Four small files of `src/utils` as a custom target: 190 mutants in 2 minutes 14 seconds, with a complete `mutation.json` that went through the aggregation and the scope checks.
- `frontend-utils` was started and abandoned at 698 of 2,785 mutants after 9 minutes, with Stryker projecting about 1 hour 23 minutes.

**Not run, estimated only:** the other shards (`hooks`, `components-a` to `-d`, `utils`) have not been executed end to end. Their mutant counts come from the dry run and are between about 2,000 and 3,650 each (`utils` 2,811, `hooks` 3,188, the largest components shard 3,647). On a GitHub runner (4 vCPUs, 3 Stryker workers) the earlier five-file run took 37 to 52 minutes for about 1,000 judged mutants, which is 2 to 3 seconds per mutant. That puts a shard at roughly 1.5 to 3 hours, against the 350-minute shard timeout, and about 17 runner-hours per week in total. These numbers are unverified until the first scheduled run: its summary lists the minutes per shard. If a shard comes close to the timeout, split it by editing the file rules in `config/mutation-scope.json` and `config/mutation-shards.json`.

---

## 4. Evidence-Based Mutant Interpretation Taxonomy

Do **not** evaluate mutation testing results by chasing an arbitrary percentage score (e.g. "must achieve 80% mutation coverage"). Surviving mutants must be inspected qualitatively based on the specific mutation and intended behavior.

ChessProbe classifies frontend mutants into the following structured taxonomy:

### 1. Actionable test gaps (Defects to Fix)
- **Description**: The mutant altered business logic or validation checks, but the test suite passed because of missing assertions, incomplete input boundaries, or missing scenarios.
- **Example from baseline**: Line 155 in `positionImport.ts` (`visibleText -= char` survived). If comments or variation branches fail to properly exclude character text, assertions did not catch the missing concatenation.
- **Action**: Add concrete regression tests exercising the uncovered scenario in subsequent remediation issues.

### 2. Heuristic and numerical variations (Preserve Directional Invariants)
- **Description**: Mutators alter regex anchors, string prefixes, or default boundary constants where tests intentionally assert higher-level contracts.
- **Action**: Do not introduce brittle over-assertions pinning internal regex structure solely to kill mutants.

### 3. TypeScript/Babel/Bundler synthetic artifacts (Benign Noise)
- **Description**: Transpiled or optional-chaining / nullish-coalescing guard branches where TypeScript types guarantee non-null values at runtime (e.g. `!platformGameId || typeof platformGameId !== 'string'`).
- **Action**: Acknowledge as defensive guards; do not contrive artificial tests or remove defensive type guards.

### 4. Unexecuted branches (Inspect Scenario Coverage)
- **Description**: Legitimate code branches not reached by existing test inputs (e.g. `url.pathname.startsWith('/game/computer/')` in `urlUtils.ts` when test fixtures only supply `live` and `daily` games).
- **Action**: Inspect whether the branch represents an unexercised practical scenario worth testing. If so, file a targeted issue or add test coverage.

### 5. Possible equivalent mutants (Benign Unkillable Mutants)
- **Description**: Code transformations that are syntactically different but produce semantically identical observable outcomes (e.g. `pathParts.length !== 3 || false` when earlier validation already bounds array length).
- **Action**: Cannot be killed without violating black-box contract principles; accept as unkillable.

### Strict Score Policy
- **No minimum score threshold**: No mutation coverage threshold is mandated or enforced in ChessProbe frontend.
- **No brittle over-assertion**: Never introduce brittle assertions or modify production application code solely to raise mutation scores.

---

## 5. Scope Policy and Boundaries

The scheduled run's target is substantially all frontend production logic: `utils`, `hooks`, `services`, `components`, `app`, and the demo-mode code. Scope is declared in `config/mutation-scope.json` (rules, first match wins): each production file is **measured** (with a shard and a subsystem), **excluded** with a reason, or **deferred**. A file matching no rule fails the run, and so does a measured file that produced no judged mutants or whose mutants no test reaches, unless its rule says `expectNoMutants` or `expectUnreached` (see [Scope policy](mutation-testing.md#5-scope-policy-and-boundaries)). Do not exclude a file because it is poorly tested.

### Shards

`frontend-utils` (`utils`, `demo`, `types`), `frontend-hooks`, `frontend-services`, and `frontend-components-a` to `-d` (components split by size, with `src/app` in the last). Logic shards run with every mutator on; the components shards run with the presentation tier.

### Mutators

| Mutator | Treatment | Why |
|---|---|---|
| `LogicalOperator`, `ArithmeticOperator`, `UnaryOperator`, `UpdateOperator`, `AssignmentOperator` | on | They change conditions and calculations. The pilot excluded them without a recorded reason, which hid real logic mutants. |
| `MethodExpression`, `OptionalChaining`, `Regex` | on | Parsing, URL handling and guards are logic; survivors point at untested inputs. |
| `ArrowFunction` | on | A handler or callback replaced by a no-op is what an interaction test must catch. |
| `StringLiteral` | on for logic code, **off for presentation code** | Logic code compares strings (game types, platform names). In components they are class names, copy and aria text that jsdom tests do not pin. |
| `ObjectLiteral` | on for logic code, **off for presentation code** | In components they are inline style and prop objects. |

The two presentation exclusions are in `frontend/stryker.config.mjs`; the summary reports the Ignored mutants separately.

### Legitimate exclusions
- `src/demo/data/**`: recorded fixture data (a data import, no logic).

### Cost
Stryker has no native sharding, so each shard repeats the dry run (about one minute). Components covered by hundreds of UI tests are the slowest and the most likely to time out.

### Not in scope
- Pull-request CI: mutation testing never runs there.

## 6. Troubleshooting

| Symptom | Cause | Resolution |
|---|---|---|
| `zsh: no matches found: --mutate=...*` | macOS zsh expanded the wildcard before passing arguments to npm. | Wrap the argument in quotes: `--mutate="src/utils/*.ts"`. |
| `ConfigError: No tests were executed...` | 1. Typo in `--mutate` path pattern.<br>2. Mutated file is not imported by any test file. | Verify file path spelling and ensure matching test imports the target file. |
| Tests run but 0 mutants killed | Test filter did not match tests exercising the mutated code. | Check that the target unit test directly imports and exercises the mutated module. |
| Stale report data | Previous runs under different targets remain in `reports/`. | Run `rm -rf frontend/reports/ frontend/.stryker-tmp/` before running against a new target. |
