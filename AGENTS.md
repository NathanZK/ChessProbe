# ChessProbe Agent Instructions

## Repository conventions

- Preserve the Kotlin/Spring Boot backend and Next.js frontend architecture described in `README.md`.
- Keep changes focused on the issue being addressed. Do not perform unrelated refactors.
- Read `docs/engineering/repository-conventions.md` for pre-deployment defaults,
  baseline migration rules, and shared verification and review standards.
  Do not rediscover these conventions per issue.
- Backend validation: `./gradlew ktlintCheck`, `./gradlew detektMain detektTest`, and `./gradlew test` from `backend/`.
  When a change touches persistence, also run `./gradlew sqliteTest` (the desktop build's engine; see `docs/architecture/desktop.md`).
- Frontend validation: `npm run lint`, `npx tsc --noEmit`, `npm run test`, and `npm run build` from `frontend/`.
- `scripts/verify.sh [backend|frontend|all]` runs those and prints only failures.
- Follow the additional generated instructions in `frontend/AGENTS.md` for frontend work.
- Target pull requests at `main`, use a focused branch, reference the issue, and summarize changes and validation.

## Keeping context small

- Locate code and docs with `docs/PROJECT_MAP.md`; do not rediscover the layout.
- Search before reading: `grep -n` or `rg -l` in a named directory, then read only the matching range.
- Never read the large docs whole (journey flowcharts and findings, `docs/generated/`, `docs/tech-spec.md`, `README.md`).
- Limit command output: `git diff --stat` before a path-scoped diff, `--json` with named fields for `gh`.
- Do not re-read a file or re-run a passing check when nothing it covers has changed.

## Code navigation with Graphify

For architecture, execution-path, dependency or cross-module work, query the code graph before
exploring broadly, without waiting to be asked. Skip it for trivial or isolated tasks.

- Commands take symbol names, not questions: `graphify explain "Symbol"`, `graphify path "A" "B"`,
  `graphify affected "Symbol" --depth 1`. If a name is ambiguous, retry with a printed ID.
  Query limits are in `.agents/rules/graphify.md`.
- The graph is `graphify-out/graph.json`. A worktree without one can pass the main checkout's:
  `--graph "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/graphify-out/graph.json"`.
- Check freshness first: take the commit under "Graph Freshness" in the `GRAPH_REPORT.md` beside
  that graph, then run `git diff --stat <commit> -- '*.kt' '*.ts' '*.tsx'` and `git status --short`.
  If code differs, run `graphify update .` in your own checkout (local, no API cost) and query
  that graph, or say that you are relying on a stale one.
- It is a navigation aid, not evidence. Verify important findings in the source; call edges can be missing.
