# Desktop application

ChessProbe runs in two ways from one codebase:

- **Web application** (unchanged): the Next.js server and the Spring Boot backend run separately, the backend
  uses PostgreSQL, and users register and sign in.
- **Desktop application**: an installed program for one person on one machine. It needs nothing else
  installed, keeps its data in a local file, and has no sign-in.

This page describes the desktop build: what it is made of, the rules that keep it from leaking into the web
application, and how to build and test it.

## Shape

```mermaid
flowchart LR
    Shell["Desktop shell (Electron, desktop/)<br/>window only, no product logic"]
    Backend["Backend (same jar as the web application)<br/>profile desktop: serves the interface and /api<br/>on 127.0.0.1"]
    DB[("SQLite file<br/>in the user's data directory")]
    SF["Stockfish<br/>bundled, separate program"]
    Shell -- "starts it, then shows http://127.0.0.1:port" --> Backend
    Backend --> DB
    Backend -- "UCI over pipes" --> SF
```

Four rules:

1. **The backend is the application.** Under the `desktop` profile it serves the exported interface and the
   API from one origin, owns the data directory, and stops itself when its launcher goes away.
2. **The shell is replaceable.** It holds no product logic and the interface never calls it. The interface is
   an ordinary web page; it runs the same in a browser pointed at the backend.
3. **Desktop behaviour is switched on, not woven in.** It lives in `com.chessprobe.desktop` behind the
   `desktop` profile or the `chessprobe.database.engine=sqlite` property, in `desktop/`, and behind the
   frontend's `NEXT_PUBLIC_DESKTOP_MODE` build flag. With none of them set the web application behaves as
   before. Shared code knows about the second database engine in exactly two places: the set of engines
   whose `ON CONFLICT` takes a conflict target (`CONFLICT_SAFE_DATABASES`, a check that already existed for
   H2), and the recognition of a lost race in `EngineAnalysisService`.
4. **Nothing for the user to manage.** No database server, no port to choose, no account.

## What the shell does

`desktop/src/main.ts` and the modules beside it:

- choose a port (stable per install, because the page's saved state is scoped to the port) and a random
  per-launch secret;
- start the bundled Java runtime with the backend jar, keeping the child's standard input open;
- wait for the line `CHESSPROBE_READY` on the child's standard output. Only then is the secret sent anywhere:
  a line on that pipe can only come from the process the shell started, whereas a TCP port could be answered
  by another program that took it first;
- set the launch-secret cookie on the window's session and load `http://127.0.0.1:<port>/`;
- open links to other sites in the system browser and refuse every other navigation;
- on quit, close the child's standard input, wait, then force-kill.

## What the backend does under `desktop`

| Concern | Behaviour | Where |
|---|---|---|
| Data directory | `chessprobe.desktop.data-dir`, else the per-user directory of the operating system (the local profile on Windows); made owner-only at every start; holds `chessprobe.db`, `logs/`, `backups/` | `DesktopEnvironmentPostProcessor`, `DesktopPaths` |
| One instance | Exclusive lock on `chessprobe.lock`; a second process exits with a message and never opens the database | `DesktopEnvironmentPostProcessor` |
| Launcher gone | Exits when standard input reaches end of file (`chessprobe.desktop.watch-stdin=true`), so a crashed or killed shell leaves no backend behind. Stockfish exits the same way when the backend goes, and a clean backend shutdown kills every engine process it started (`StockfishService.shutdown`). At most `chess.stockfish.max-processes` (default 4) engine processes run at once | `DesktopEnvironmentPostProcessor` |
| Failures are shown, never retried | The backend JVM exits on an `OutOfMemoryError` (`-XX:+ExitOnOutOfMemoryError`, exit code 3) rather than lingering unable to serve. An unrequested backend exit, or the page process dying, shows the "cannot continue" dialog and nothing restarts. `shell-backend.log` tells the cases apart: `quit requested` and `backend stopped on request, exit code 0` for a quit, `backend exited unexpectedly, <code or signal>` for a crash | `main.ts`, `backend.ts`, `JVM_FLAGS` |
| Network exposure | Bound to `127.0.0.1`; requests with a foreign `Host` or `Origin` are refused; everything routed under `/api` requires the launch secret; no CORS; no registration or password sign-in; API documentation endpoints off; responses cannot be framed | `application-desktop.yml`, `DesktopRequestGuardFilter`, `DesktopApiGuardInterceptor` |
| Sign-in | One local user (identity `desktop-local` / `local-user`), signed in on the first request; the existing session and CSRF machinery is unchanged | `DesktopSessionInterceptor` |
| Interface | Static export from `chessprobe.desktop.ui-dir`; hashed assets immutable, pages revalidated | `DesktopWebConfig` |
| Readiness and engine | Prints `CHESSPROBE_READY` when start-up has finished; `GET /api/desktop/status` reports the result of starting the engine once, in words | `DesktopStartup`, `DesktopStatusController` |
| Interrupted work | Import jobs left running by a previous process are released at start-up and resumed by the normal recovery sweep within seconds | `DesktopStartup`, `application-desktop.yml` |
| Upgrades | See "Upgrading a user's data" below | `DesktopMigration` |
| Start-up failures | One line on standard error, `CHESSPROBE_FATAL: <message for the user>`, which the shell shows | `DesktopFailureReporter` |

Settings the shell passes by environment: `SPRING_PROFILES_ACTIVE=desktop`, `CHESSPROBE_DESKTOP_DATA_DIR`,
`CHESSPROBE_DESKTOP_PORT`, `CHESSPROBE_DESKTOP_LAUNCH_SECRET`, `CHESSPROBE_DESKTOP_UI_DIR`,
`CHESSPROBE_DESKTOP_WATCH_STDIN`, `STOCKFISH_PATH`, `STOCKFISH_BUILD_ID`. Secrets are never passed as
command-line arguments.

### Who is trusted

The threat is a web page in the user's ordinary browser, or another device on the network, reaching the local
server. Loopback binding stops other devices. The `Host` check stops DNS rebinding, the `Origin` check stops
cross-site requests, and the launch secret means that even a same-machine browser cannot use the API.

The secret is checked by a Spring MVC interceptor, not a servlet filter, on purpose: a filter sees the URL as
the client wrote it, and `/%61pi/me` or `/api;x/me` do not look like `/api/` there although Spring routes both
to the API. The interceptor is matched against the same parsed path as the controllers, and a test asserts
that every controller lives under `/api`.

Programs running as the same operating-system user can read the data directory directly and are not defended
against.

## Two database engines

The web application uses PostgreSQL. The desktop build uses SQLite, because a database server bundled into a
consumer application fails on users' machines in ways tests cannot see (service accounts, antivirus, paths,
major-version upgrades), while SQLite is a file.

Carrying two engines has a cost, kept small by these rules:

- **Two sets of migrations, checked against each other.** `db/migration` (PostgreSQL) and `db/sqlite`
  describe the same schema. `BaselineParityTest` reads every migration of both and fails when they differ in
  a table, a column or its nullability or default, a foreign key or its delete rule, a CHECK, a unique
  constraint, an index's uniqueness, columns or condition, or a trigger. **Every schema change goes into
  both.**
- **One set of SQL.** Native statements are written once, in SQL both engines accept. Where PostgreSQL needs
  something SQLite lacks, SQLite is adapted below Hibernate (`SqliteCompatibility.kt`): `gen_random_uuid()`
  and `now()` are registered as functions, and `CAST(? AS uuid)` is removed. PostgreSQL never sees altered
  SQL. Spellings that would not fail on SQLite but mean something else (`CURRENT_TIMESTAMP`, other casts to
  `uuid`) are refused: by `NativeSqlPortabilityTest` in the source, and by the adapter at run time.
- **The same tests on both.** `./gradlew test` runs the database-backed integration tests on PostgreSQL;
  `./gradlew sqliteTest` runs the same classes on SQLite with the datasource configuration that ships.
  Tests that observe PostgreSQL internals are tagged `postgres-only`.

How SQLite differs, and what is done about it:

| Difference | Handling |
|---|---|
| One writer at a time; a transaction that reads then writes fails at once if another committed in between | Transactions marked `readOnly` use a read pool; all others take the write lock when they begin and wait up to 30 s (`SqliteDataSourceConfig`). Hibernate releases its connection after each transaction so a request never writes on a read connection |
| No isolation levels | Requested levels are accepted; SQLite's single level is at least as strict (`SqliteJpaDialect`) |
| A constraint failure is not reported as one by the stock dialect | `ChessProbeSqliteDialect` reports it, so the code that treats a unique violation as a lost race works unchanged |
| No UUID or timestamp types | Ids are lower-case text, checked for form; instants are integer epoch milliseconds, including column defaults |
| A non-integer primary key may be NULL unless told otherwise | Every primary key says `NOT NULL` |
| Regex checks, `NULLS NOT DISTINCT`, PL/pgSQL | Rewritten in the SQLite baseline with `GLOB`, an expression index and an inline trigger |
| `VARCHAR(n)` lengths are not enforced | The application validates lengths |
| A constraint cannot be altered in place | A migration that changes one rebuilds the table; see below for why that is safe |
| `NULL` sorts first where PostgreSQL sorts it last, and timestamps keep milliseconds where PostgreSQL keeps microseconds | Known and accepted: an ordering that must be identical on both names its `NULLS` rule |

Measured on one machine with a synthetic 2,000-game archive: the import took 8 s on SQLite, and a practice
write made during it waited a median of 53 ms and at most 205 ms, with no failures.

### Upgrading a user's data

A desktop install holds the user's only copy of their data, so `DesktopMigration` replaces Flyway's plain
`migrate()`:

- A database last written by a newer ChessProbe is refused, untouched.
- A database whose applied migrations do not match this version's files is refused, untouched, with a message
  that says so. **The files under `db/sqlite` are frozen**, as released copies validate them: schema changes
  are new, additive migrations there, even while the PostgreSQL baseline is still rewritten in place
  (`BaselineParityTest` pins the hash of the SQLite baseline).
- Before an existing database is upgraded, a consistent copy is written to `backups/` (the newest five are
  kept).
- Migrations run on their own connection with foreign-key enforcement off, and the whole database is checked
  for dangling references afterwards. With enforcement on, the table rebuild SQLite needs for a constraint
  change would cascade-delete every row referring to the rebuilt table, inside a migration that reports
  success.
- An upgrade that needs the application's own rules is a Flyway Java migration in `com.chessprobe.desktop`:
  `OneRowPerPositionMigration` (version 3) recomputes position hashes, merges rows of one position and corrects
  stored losses.
- If the upgrade fails or leaves a dangling reference, the database is restored from the copy and start-up
  stops with a message saying so.

## Building, running and testing

Prerequisites: JDK 21 and Node 22; a release build needs the Temurin build pinned in `desktop/jdk.lock.json` (another JDK needs `CHESSPROBE_ALLOW_OTHER_JDK=1` and gives a package that is marked as not releasable).

```bash
cd desktop && npm ci && npm run backend
cd frontend && npm ci && NEXT_PUBLIC_DESKTOP_MODE=true npm run build
cd desktop && npm run runtime && npm run stage && npm run package
```

`npm run stage` collects the jar, the exported interface, the Java runtime, the engine and the licence notices
under `desktop/build/stage`; `npm run package` produces the installer for the current platform under
`desktop/release`. See `desktop/README.md` for the options.

## Releasing

A release is started by hand, never by a tag or a push. From the desktop branch:

```bash
gh workflow run desktop-release.yml --ref desktop/local-application -f release=<40-character commit or desktop-vX.Y.Z tag> \
  -f macos=true -f windows=true -f linux=true
```

(or Actions > Desktop Release > Run workflow, with branch `desktop/local-application`). The run validates that
commit, builds the chosen platforms' installers and uploads them as artifacts for inspection. It publishes nothing
and creates no release or tag: a person creates the release from the artifacts when they decide to.

To publish, download the artifacts of the finished run (installers, checksums and the corresponding source)
into an empty folder and create the release from all of them, so the source files are attached to the same
release as the installers. `<sha>` is the commit the run built.

```bash
gh run download <run-id> -D release-files
gh release create desktop-v<version> --prerelease --target <sha> \
  --title "ChessProbe desktop <version> (preview)" --notes "<notes>" release-files/*/*
```

Then check the published release: every file `SOURCES.json` lists is attached with its recorded SHA-256, and the
sources of each LGPL part are listed. It only reads the release (run it from `desktop/`, at the released commit):

```bash
node scripts/release-sources.mjs --check-release=desktop-v<version>
```

The `guard` job refuses the run, before anything is built, unless:

- the run was started from `desktop/local-application`, by the repository owner (every job checks `github.actor`);
- `release` is a 40-character commit or a `desktop-v*` tag (a branch name is refused);
- the commit is in `git rev-list --first-parent origin/desktop/local-application`. Plain ancestry is not used:
  after a sync from `main` every `main` commit is an ancestor of the desktop branch, but a merge brings it in as a
  second parent, so only the branch's own line of merges and commits is on the first-parent list;
- the commit contains `desktop/package.json`. The first-parent history also holds the `main` history the branch was cut
  from, which predates the desktop application, so history alone does not say a commit has it;
- for a tag, the tag is `desktop-v` plus the version in `desktop/package.json` at that commit.

No earlier check results are required: a merge commit has none of its own, because pull request checks run on the
pull request head. The release run therefore validates the commit itself, with no path filters: backend lint and
tests (including `sqliteTest`), frontend lint, type check, unit tests, web journeys, static demo walk and desktop
export, the shell build, lint and tests, and the dependency check. Only then does each selected platform build its
installer, smoke-test the packaged app and, on macOS, run `npm run test:desktop`. The commands repeat the ones in
`ci.yml`, `journey-tests.yml` and `desktop.yml` on purpose, so that no workflow shared with `main` has to be
callable from here.

The guard is in a workflow file, so an edited copy could skip it. What prevents that is the branch protection on
`desktop/local-application`: changes arrive by pull request only, with `CI Gate`, `Journey Gate` and `Desktop Gate`
required, branches up to date and administrators included. Signing and publishing (#895) will add an environment
with a required reviewer; nothing here uses a secret. Never move or delete a tag that a published release uses.

The workflow runs on a pull request only when the pull request edits its own file, and then only lints it. That run
is also what makes the workflow dispatchable: GitHub will not dispatch a workflow it has never seen when the file
is not on the default branch, and the desktop files stay off `main`.

Linux ships as a `.deb`, not an AppImage: electron-builder's AppImage needs `libfuse2`, copies six extra system libraries
(LGPL, and GPL for libindicator) into the package and cannot start its sandbox under Ubuntu 24.04's AppArmor rules. The `.deb` uses the system's
libraries and installs an AppArmor profile.

## Dependency watch

GitHub's alerts, Dependabot and scheduled scans read only the default branch, which has no `desktop/`
files. `desktop/scripts/check-dependencies.mjs` therefore runs as the `dependencies` job of `desktop.yml`, on
every pull request into the desktop branch (`Desktop Gate` requires it; it has no path filter), and again in the
release run, where a failure stops the build. It fails
on a high or critical advisory in a production dependency, on any advisory against the pinned Electron, and
on an Electron major outside the newest three (the majors the Electron project supports). Build-tool
advisories are listed in the job summary without failing it.

Between pull requests and releases nothing runs. To hear of an Electron advisory, watch security alerts on
`electron/electron`; otherwise the next pull request or release finds it.

To run the desktop backend without the shell, for development:

```bash
SPRING_PROFILES_ACTIVE=desktop \
CHESSPROBE_DESKTOP_DATA_DIR=/tmp/chessprobe-dev \
CHESSPROBE_DESKTOP_LAUNCH_SECRET=$(openssl rand -hex 32) \
CHESSPROBE_DESKTOP_UI_DIR=$PWD/frontend/out \
java -jar backend/build/libs/chessprobe-<version>.jar
```

A browser then needs the `CHESSPROBE_LAUNCH` cookie set to the same secret for `/api` to answer.

Tests:

| What | Command |
|---|---|
| Desktop runtime (request guard, session, static serving, migration safety, schema parity) | `cd backend && ./gradlew test --tests 'com.chessprobe.desktop.*'` |
| The database-backed integration tests on SQLite | `cd backend && ./gradlew sqliteTest` |
| The shell | `cd desktop && npm test` |
| The packaged application starts and stops cleanly | `cd desktop && npm run smoke` |
| The user journeys in the packaged application, with the real engine | `cd desktop && npm run package:journeys`, then `cd frontend && npm run test:desktop` (it overwrites the unpacked app in `desktop/release`; run `npm run package` again before smoke-testing a release build) |

The journey suite (`frontend/journeys/desktop`) drives the packaged application's own window: first launch,
import, My Games, the Weakness Library, practice, line exploration, decision timing, similar positions,
explore a position, exact-position analysis and progress, then a restart on the same data, a second copy, a
shell killed during analysis and during an import, an import with no network, and a missing engine.

### Pull requests on `desktop/local-application`

A pull request into the desktop branch runs `CI` (backend and frontend checks, including `sqliteTest`),
`Journey Tests`, `CodeQL`, `Dependency Review` and `Desktop`. `Desktop` runs the shell build, lint and tests, the
dependency check and, for a change that can alter the package, the staged package on Linux (below). It has no trigger path filter: a `changes`
job runs `desktop/scripts/ci-tiers.mjs` and `Desktop Gate` always reports, failing when a job that should have run
was skipped (`scripts/desktop_gate.sh`, tested in `scripts/tests/test_desktop_tiers.py`).
`CI Gate`, `Journey Gate` and `Desktop Gate` are required by the branch protection, which also requires pull requests, up-to-date branches and applies to
administrators, so nothing reaches the branch without them and no push-triggered run exists. A pull request that
changes documentation also runs the `Docs` build and link check, which deploys nothing.

#### Validation tiers

The tiers are decided from the files the merge changes (`git diff HEAD^1 HEAD` of the pull request's merge commit)
by a plain path list, with no file contents read:

| Tier | When | What runs |
| --- | --- | --- |
| Documentation and ordinary code | only `docs/`, `website/`, `scripts/`, the root `README.md`, `AGENTS.md` and `CLAUDE.md`, `.github/` (except `desktop*.yml` and `actions/`), `frontend/src/`, `frontend/journeys/`, `backend/src/main/kotlin/`, `backend/src/test/` | the dependency check |
| Staged package (Linux) | any other path: dependencies, build settings, resources, `desktop/`, `licenses/` and whatever the list above does not name | jar, desktop interface export, pinned-JDK runtime, staging and the notices check on the real staged package, as `CI` also runs the backend and frontend suites |

The skipped code cannot change which libraries or notices the package holds, and `CI` builds the desktop interface and
checks its fonts and assets. The list names what may skip, so a forgotten path runs the check. An empty diff is an error. The `changes` job runs the classifier's own tests before it
uses its answer (the script comes from the pull request itself).

#### Packaged macOS app, by hand

No pull request builds the macOS app: macOS runners can be unavailable for long periods, and the release workflow
runs the same checks before any macOS installer is built. To run them earlier, on any branch and without releasing
anything:

```
gh workflow run desktop.yml --ref <branch>
```

It builds the unpacked app (no installer), checks its notices, and runs `npm run smoke` and `npm run test:desktop`, in
about 15 minutes once a runner is free. Until it or a release run has passed, a fault that only macOS shows, or a break
in the packaged journeys (the end-to-end run against this branch's real backend, SQLite and engine), can go unnoticed,
so run it after a change to packaging, start-up or the desktop journeys. Installers (DMG, NSIS, deb) and their smoke
tests are built only by `desktop-release.yml`.

The desktop branch builds no web artifact and no installer on a pull request. The Docker image (built only for
`main`, published only by a push to it) and the Pages site (deployed only by a push to `main`) belong to `main`;
installers are built only by a manual `desktop-release.yml` run (see Releasing). Pull requests into `main` do not
run `Desktop`: the file exists on the desktop branch only.

`main` reaches the desktop branch by a sync pull request, which runs the same checks and is merged with a **merge
commit**, never squashed or rebased, so that ancestry is kept and conflicts are not repeated.

## Identity, version and hardening of the packaged app

### Application identifier

`io.github.nathanzk.chessprobe.desktop` (`desktop/package.json`, `build.appId`): the reverse-DNS form of the owner's
own GitHub namespace (`nathanzk.github.io`), then the project and the application. Nothing had to be registered or
bought for it. It replaced `io.github.chessprobe.desktop` on 2026-12-11, before any release, because that one named a
GitHub account (`chessprobe`) that no one has registered (the GitHub API answers 404 for both a user and an
organisation of that name), so anyone could have taken the namespace.

What reads it (checked in electron-builder 26.18.0 and in a packaged macOS build):

| Platform | Use of the identifier |
|---|---|
| macOS | `CFBundleIdentifier` of the app, the helper bundles (`<id>.helper`, `.helper.GPU`, `.helper.Renderer`, `.helper.Plugin`), and the `Identifier=` recorded in the code signature |
| Windows | the NSIS installer's identity: its GUID and uninstall registry key are a UUID v5 of the identifier, and it is the installer's application id; electron-builder also writes it as the AppUserModelID of the Start Menu and desktop shortcuts (the shell itself never sets one) |
| Linux | not used by the deb target. electron-builder 26.18.0 names the package's `.desktop` file from `linux.executableName` (`chessprobe`) and sets `StartupWMClass` to the product name (`ChessProbe`) because `desktopName` is not set; only a Flatpak target would name the application by the identifier, and none is built. The Linux requirement is therefore that no Linux metadata contradicts the identifier (no `desktopName`, `linux.desktop` or `appImage.desktop` override; pinned in `identity.test.mjs`), not that the identifier appears in the desktop file |

Nothing in the shell or the backend reads the identifier, and the user's data does not depend on it: the data
directory and the shell's profile are named from the product name (`ChessProbe`) and the operating system's data
folders (`desktop/README.md`, "Data and logs"), not from the identifier. No release has been published,
so no released copy has an older identifier to upgrade from (preview builds from CI runs on 2026-12-11 and local
development builds do carry the old one).

Apple's `CFBundleIdentifier` documentation (developer.apple.com, "CFBundleIdentifier") says only that the string uses
alphanumerics, hyphens and periods, is typically reverse-DNS and is case-insensitive; it states no domain or account
ownership requirement. Whether Developer ID signing and notarisation add any requirement was not established, and no
Developer ID certificate was available to try. The earlier
statement that the old identifier "blocked signing" was overstated. The identifier is embedded in the signature,
which is why it should be settled before the first signed release; whether it is under a namespace the project
controls was a convention and ownership concern, not a signing rule that was shown.

**The identifier must not change after the first signed release.** The operating systems and the updater
treat a different identifier as a different application: notarisation records and Gatekeeper approvals do
not carry over, the macOS permission and preference records are filed under the old one, a Windows install
would not be recognised as an upgrade of the old one (the installer GUID would differ), and the update channel
would not find the existing installs. The data directory is derived from the product name, not the identifier, so
the user's data stays where it was; what is lost is the link between the install and the operating system's
records of it. `desktop/scripts/identity.test.mjs` pins the value, the derived Windows installer GUID and the absence of any packaging setting or configuration file that would override the identity.

### One version

`desktop/package.json` `version` is the only place the desktop version is written by hand.

- `npm run backend` (in `desktop/`) builds the jar with `./gradlew bootJar -PdesktopVersion=<that version>`.
  Without the property the backend keeps `0.0.1-SNAPSHOT`, so the web build and the Docker image are
  unchanged.
- `npm run stage` refuses a jar whose name does not carry that version.
- That one value is then the installer file name and `CFBundleShortVersionString` / the Windows version
  resource (electron-builder), the shell log line `backend <version> ready`, `GET /api/desktop/status`, the jar
  manifest's `Implementation-Version`, and the `ChessProbe/<version>` product token in the Chess.com
  `User-Agent`.
- A release tag is `desktop-v<version>` and must equal `desktop/package.json`'s version; raise the version in
  `package.json`, commit, then tag.

### Electron fuses

Fuses are flipped in the Electron binary at package time (`build.electronFuses` in `desktop/package.json`),
before any signing step, because changing them afterwards would invalidate the signature.

| Fuse | Release | Why |
|---|---|---|
| `runAsNode` | off | Otherwise `ELECTRON_RUN_AS_NODE=1` turns the signed executable into a Node interpreter for any script |
| `enableNodeOptionsEnvironmentVariable` | off | `NODE_OPTIONS` could inject code into the signed process |
| `enableNodeCliInspectArguments` | off | `--inspect` would open a debugger port into the signed process |
| `enableEmbeddedAsarIntegrityValidation` | on | `app.asar` is checked against the hash recorded at build time, so the shell's code cannot be swapped |
| `onlyLoadAppFromAsar` | on | The shell cannot be replaced by an unpacked `app/` folder |
| `resetAdHocDarwinSignature` (a build option, not a fuse) | on | Flipping fuses invalidates the signature, and an arm64 app with an invalid one is killed at launch; the ad-hoc signing of the whole app (`mac.identity` `-`) that follows in a release package replaces it |

The remaining fuses keep Electron's defaults and are not yet decided: `enableCookieEncryption` (off),
`loadBrowserProcessSpecificV8Snapshot` (off), `grantFileProtocolExtraPrivileges` (on, probably unneeded as the
interface is served over http).

The journey suite drives the app through Playwright's Electron driver, which needs the inspect arguments. It
therefore runs against the unpacked app made by `npm run package:journeys`, which differs from the release build
in that one fuse only (`enableNodeCliInspectArguments` on). `npm run package`, `npm run smoke` and the release
workflow use the release set. Inspect the result with `npx @electron/fuses read --app <path to the app>`.

Other platforms' fuse behaviour is not claimed until built (#894).

## Licences, notices and source obligations

What ships, and what accompanies it (a record of the current state, not legal advice):

- **ChessProbe's own licence** (MIT, original material only) is `licenses/ChessProbe-LICENSE.txt` in every package; staging fails without the root `LICENSE`.
- **Third-party notices** are `licenses/THIRD-PARTY-NOTICES.md` in the package: a hand-written head (`desktop/licenses/THIRD-PARTY-NOTICES.md`: the licence statement, the non-affiliation with Chess.com, Stockfish, the Java runtime and its pinned build, Electron, SQLite, PostgreSQL, Hibernate, where the library licences are) followed by the part generated by the shared generator `licenses/lib/notices.mjs` with the profile `desktop`. The inventory (`licenses/policy.json`) and the licence texts (`licenses/texts/`) are shared with the website, the demo and the Docker image and are described in [licensing.md](licensing.md); the desktop keeps only what is its own: `engine.lock.json`, `jdk.lock.json`, the head, `Copying.txt` and the staging. The generator reads the Java libraries from the staged jar itself and each must be covered by the policy (name, version, licence, licence text, election for a dual-licensed one; classes found in two jars and unexplained archive entries also fail); code compiled into a single jar is recorded by hand and not detected; the interface packages, vendored code, fonts, artwork and sounds are listed by hand and checked against the lockfile, the modules Next.js vendors and the shipped files (they are not derived from the minified bundle, which cannot be attributed reliably). It also lists the Electron parts that Electron's own notice file omits (Mantle and ReactiveObjC on macOS, libffmpeg) with their pinned sources, tested against the pinned Electron version. The release workflow runs the notices tests against the staged package on every platform it builds (pull-request CI builds macOS only); the Help menu opens the folder; the Windows installer and the macOS disk image show ChessProbe's licence (`build.nsis.license`, `build.dmg.license`; the Windows installer has not been built yet).
- **GPL and LGPL components** ship as binaries, so their corresponding source must be available with each release. State of each:
  - Stockfish `sf_19` (GPL-3.0-or-later; a separate program): the notices give the tag, commit and the embedded network file with its hash. The release workflow's `sources` job collects the source archive (made from the tag, commit checked), `AUTHORS`, the GPL text and the network file (SHA-256 checked) as a run artifact next to the installers (`desktop/scripts/release-sources.mjs`); it publishes nothing and the installers are built only if it succeeds; the files are attached to the release by the person publishing it. After signing, the engine is the same program code re-signed; the post-signing smoke test belongs to the signing work (#895) and does not exist yet.
  - OpenJDK (GPL-2.0 with the Classpath Exception) in the jlink runtime: the JDK is pinned to Eclipse Temurin 21.0.11+10 in `desktop/jdk.lock.json` (the workflows use that version and `build-runtime.mjs` refuses another build); the notices name the published source tarball and its SHA-256, and the `sources` job downloads and checks it. The `-sources.jar` of each LGPL Java library is collected the same way, with source archives of the Hibernate tags (commits checked), of Chromium's FFmpeg at the revision Electron uses and of Electron's `patches/ffmpeg` and `build/args/ffmpeg.gn`.
  - Hibernate (LGPL-2.1+) in the backend jar: notice, licence text, source locations and a replacement procedure are in the notices; the procedure was tested on macOS, Windows, Ubuntu and the Docker image. Why it is pinned at 6.5.3 is recorded in [licensing.md](licensing.md).
  - Electron's `libffmpeg` (LGPL-2.1+): the notices carry its licence text and name the pinned source (the Chromium FFmpeg revision and Electron's patches for the pinned version); it is a separate library in the Electron package. Its source is attached to the release. Only the macOS arm64 build was inspected.
  - The source files for Stockfish, the Java runtime, the LGPL libraries and libffmpeg are attached to the same release as the installers (<https://github.com/NathanZK/ChessProbe/releases>). How section 6 of the LGPL is met is in [licensing.md](licensing.md#hibernate-and-section-6-of-the-lgpl).

## Chess.com identification

Every Chess.com request carries `User-Agent: ChessProbe/<version> (username: <name>; contact: <contact>)`,
built in `ChessComClient`. `<version>` is the running jar's version (`dev` when not run from a jar).

| Build | `<name>` and `<contact>` | Example header |
|---|---|---|
| Web | Required, no defaults: `CHESS_PUBAPI_USERNAME`, `CHESS_PUBAPI_CONTACT`. The first Chess.com call fails until the operator sets both | `ChessProbe/0.0.1-SNAPSHOT (username: my_operator; contact: ops@example.org)` |
| Desktop | Defaults in `application-desktop.yml`: `chessprobe-desktop` and `https://github.com/NathanZK/ChessProbe`; the same variables override them | `ChessProbe/0.1.0 (username: chessprobe-desktop; contact: https://github.com/NathanZK/ChessProbe)` |

The desktop example was captured on 2026-12-11 from the packaged 0.1.0 backend (`desktop` profile, `CHESS_PUBAPI_BASE_URL`
pointed at a local capture server, connecting an account); the headers were User-Agent, Accept and Connection only.

The desktop contact is the project's repository, which the project controls and which does not expose any
person's email or Chess.com account. Every install shares it, so Chess.com cannot tell installs apart; that is
a known limit, recorded here rather than papered over with a personal address. Whether a repository URL
satisfies Chess.com's "contact information" is not confirmed with Chess.com.

How the client measures up against Chess.com's published rules is in
[`chesscom-api-rules.md`](chesscom-api-rules.md).

## Not included yet

- Developer ID signing and notarisation on macOS, and Windows code signing. The macOS app is only ad-hoc signed
  (no certificate), so Gatekeeper still blocks a downloaded copy until the user allows it; Windows SmartScreen
  will warn about the unsigned installer.
- Automatic updates.
- User journeys on Windows and Linux. The release run installs the Windows installer and the `.deb` (Ubuntu 24.04) and checks
  that the installed app starts, loads its page and stops cleanly; the journeys run on macOS (Apple silicon) only.
- A complete third-party licence audit of the bundled Java libraries.

Known limits of the current build:

- With the engine missing, a standing notice says analysis is unavailable, but starting an analysis ends
  without its own message.
- If the shell is force-killed within a few seconds of starting an import, the import still completes, but
  the Import page may not show it as the one in progress on the next launch.
- A session-carrying API request opens a short write transaction (the sliding session expiry), so it waits
  behind a long-running write.
