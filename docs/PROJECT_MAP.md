# Project map

Where things live, so a task can start at the right file. For how they fit together, read
[backend architecture](architecture/backend-architecture.md) or [frontend architecture](architecture/frontend.md).

## Code

| Path | Contents |
|---|---|
| `backend/src/main/kotlin/com/chessprobe/` | `controller`, `service`, `repository`, `domain`, `dto`, `similarity`, `config`, `web` |
| `backend/src/main/resources/db/migration/` | Flyway schema (see the baseline rule in the conventions) |
| `backend/src/test/kotlin/com/chessprobe/` | Tests, mirroring main, plus `integration`, `architecture`, `contract`, `benchmark` |
| `frontend/src/` | `app` (routes), `components`, `hooks`, `services`, `types`, `utils`, `__tests__` |
| `frontend/journeys/` | Playwright journeys (`npm run test:journeys`) |
| `scripts/` | `verify.sh`, docs generation, CI gate, mutation tooling; workflow tests in `scripts/tests` |
| `.github/workflows/` | `ci.yml` is the main gate |
| `website/` | Public landing page |
| `.claude/skills/chessprobe-customer/` | `/chessprobe-customer`: uses the desktop app as a player and reports where it fails them |
| `.claude/skills/chessprobe-low-bandwidth/`, `.claude/agents/low-bandwidth-learner.md` | `/chessprobe-low-bandwidth`: what the app costs a tired or interrupted player; builds on `chessprobe-customer` |

## Documents

Search these for the heading or ID you need, then read that section. Several are 30–100 KB.

| Need | File |
|---|---|
| Review a change (index of the rest) | [tech-spec.md](tech-spec.md) |
| Conventions, verification standard | [repository-conventions.md](engineering/repository-conventions.md) |
| Agreed user behaviour (large) | [user-journey-flowcharts.md](testing/user-journey-flowcharts.md) |
| Findings F* (large) | [journey-findings.md](testing/journey-findings.md) |
| Journeys J*, decisions PO-DEC-* | [journey-registry.md](testing/journey-registry.md) |
| Invariants and their tests | [invariants.md](testing/invariants.md) |
| Endpoints, DTOs (generated, large) | [rest-api.md](generated/rest-api.md) |
| Schema (generated) | [database-schema.md](generated/database-schema.md) |
| Topic designs | [architecture/](architecture/backend-architecture.md) |
