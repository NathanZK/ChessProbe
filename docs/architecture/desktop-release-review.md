# Desktop architecture, packaging and release review

Reviewed 2026-12-07 at `02c71cd2` (`desktop/local-application`). Tracked work: #845 (roadmap), #894 (Windows and
Linux builds, previews), #895 (signing, updates, upgrade safety), #977 (licence), #979–#983 (defects).

How to read the evidence:

- **Measured**: run or counted during this review, on one machine (Apple M4, 16 GB, macOS 27.2, arm64).
- **Read**: taken from repository files, GitHub settings or official documentation.
- **Estimate** / **Not verified**: said so where it appears.
- MB means 1,000,000 bytes.

## 1. Executive summary

| Question | Decision |
|---|---|
| Electron or Tauri | **Keep Electron** for the first public release. Tauri works and is much smaller, but the saving does not yet pay for the migration |
| Java runtime | **Keep `jlink`**. Add a check on the module list and pin the JDK |
| Size target | DMG at most 320 MB (today 319.6); fail the release build above 340 MB |
| Branch ownership | **Not in place today.** A PR to `desktop/local-application` runs no checks at all |
| Release | Tag only, from the desktop branch's first-parent history, behind a reviewed environment |

The most urgent findings, in order:

1. **No workflow runs on PRs or pushes to the desktop branch.** Every `pull_request` and `push` filter names
   only `main`, including `desktop.yml`'s. The branch protection requires no status check.
2. **A `desktop-v*` tag on any commit that contains `desktop.yml` builds installers.** Nothing checks the branch.
3. **The macOS build would not open after a download.** `codesign --verify` fails on the unsigned bundle
   ("code has no resources but signature indicates they must be present"). Gatekeeper normally reports such a
   quarantined app as damaged; that dialog was not reproduced here.
4. **The installer jobs have never run on a runner.** Windows, Linux and Intel macOS are unproven.
5. **Desktop dependencies are unwatched.** CodeQL, Dependency Review, dependency submission and Dependabot cover
   only the default branch, so Electron advisories would not reach anyone.
6. A recorded reason for rejecting Tauri is wrong: #845 says the bundle is "near 300 MB either way". Measured:
   about 200 MB with Tauri. The decision still stands, for the reasons in section 3.

## 2. Current architecture, verified

```
Electron shell (desktop/src, 601 lines) ── spawns ──► bundled Java (jlink) ── runs ──► Spring Boot jar
        │  window, cookie, links, lifecycle                 127.0.0.1:port, profile "desktop"
        └─ loads http://127.0.0.1:port ──────────────────► static Next.js export + /api ──► SQLite, Stockfish
```

Verified by running the packaged app built from this commit:

| Check | Result |
|---|---|
| Shell unit tests, lint, build | 22/22 pass |
| Backend desktop tests (`com.chessprobe.desktop.*`) | 37 run, 0 failed, 4 skipped |
| `npm run smoke` on the unpacked app | pass |
| `npm run test:desktop` (journeys in the packaged app, real engine) | 20 pass, 1 `fixme` (#979) |
| HTTPS to `api.chess.com` from the bundled runtime | HTTP 200, TLS 1.3 (one-off probe) |
| `./gradlew sqliteTest` | not rerun; passed in CI on this commit (PR #978's `CI` run) |

None of these installed from the DMG or ran a signed, quarantined copy.

## 3. Electron or Tauri

### Why Electron was chosen

#845's decision record: Chromium is the only engine the journeys test, and Java plus Stockfish dominate the size
either way. Tauri, a browser tab and JCEF are listed as rejected. No Tauri build or measurement existed.

### The prototype

A throwaway Tauri 2 shell (about 150 lines of Rust) outside the repository, bundling the identical staged
backend, runtime, interface and engine. **The backend and frontend were not modified.** It covered spawn,
`CHESSPROBE_READY` on stdout, secret by environment, cookie then navigate, crash detection, stdin-close shutdown
with forced kill, and single instance. It did not cover error dialogs, external links, menus, a stable port, log
rotation, a smoke mode or packaging resources for other platforms. Its automatic DMG step failed (Finder
AppleScript timeout), so both apps were compressed with the same commands for comparison.

Observed on macOS:

| Behaviour | Result |
|---|---|
| Existing static export in WKWebView: loads, authenticated `/api` calls, `localStorage`, no JS errors, no sideways scroll at 1440×900 | pass (first screen only) |
| Second launch | exits 0, one backend, first window notified |
| Backend killed with SIGKILL | shell notices and exits 1 |
| Shell killed with SIGKILL | everything gone in 0.8 s |
| Normal quit | everything gone |
| Forced kill after 10 s of ignored stdin | written, not exercised |

Separately, all **459 web journeys pass in Playwright's WebKit 27.2** (`next start`, mocked backend). That is
the same engine family, not WKWebView, not the desktop export, and only the current version.

### Measured comparison

| | Electron | Tauri prototype |
|---|---|---|
| Installed (`du`) | 510,032 KiB (522 MB) | 250,212 KiB (256 MB) |
| ZIP (`ditto`, same method) | 319,687,748 | 200,264,184 |
| DMG (`hdiutil` UDZO, same method) | 335,244,676 | 207,243,824 |
| `tar.xz` (same method) | 272,887,484 | 188,598,852 |
| First launch to loaded window, median of 7 (range) | 6.98 s (6.00–7.41) | 6.31 s (5.90–7.32) |
| Relaunch, median of 7 (range) | 6.42 s (5.91–7.10) | 5.86 s (5.75–6.66) |
| Idle memory, physical footprint, median of 3 | 584 MB, 5 processes | 582 MB, 7 processes |
| Package build | 40 s | 134 s clean Rust compile, then bundling |

Startup is "warm OS cache", not after a reboot; load average was 3–4. Memory is `footprint` after 30 s idle,
with WebKit's XPC processes counted by what appeared at launch. Java is about 450–470 MB of it in both. Summed
RSS (Electron 870–957, Tauri 239–503) is not comparable across the two and should not be quoted.

### What Electron does for ChessProbe

| Used today | Tauri equivalent | Work |
|---|---|---|
| Spawn, read stdout/stderr, close stdin, kill, exit detection | `std::process` in Rust | rewrite `backend.ts`, `paths.ts`, `port.ts` and their 22 tests |
| Launch cookie, navigation guard | `set_cookie`, `on_navigation` | done in prototype |
| New-window handling and external link allow-list | opener plugin plus a handler | rewrite `links.ts` |
| Single instance | official plugin | done in prototype |
| Error dialog, menu | dialog plugin, menu API | rewrite |
| `--smoke-test` | custom | rewrite |
| One pinned Chromium everywhere | **none**: WKWebView, WebView2, WebKitGTK | test three engines |
| Playwright drives the packaged window | Playwright cannot; Tauri documents WebdriverIO, including macOS through an embedded server | port the 20 packaged journeys |

### WebView and platform risks (read, not tested)

- **macOS:** WebKit comes with the OS. The frontend uses Tailwind 4, which needs Safari 16.4, so the real floor
  would be about macOS 13.3 whatever the bundle declares. The Electron build declares macOS 13.0.
- **Windows:** WebView2 is preinstalled on Windows 11. Elsewhere the installer downloads it, or carries about
  127 MB for an offline installer, which would cancel the saving there.
- **Linux:** needs WebKitGTK 4.1, with versions that differ by distribution. Tauri's AppImage bundles
  dependencies (documented at 70+ MB), so the Linux saving is likely much smaller. Build on the oldest
  supported base.
- **"Install nothing":** holds on macOS and Windows 11; on Linux and older Windows it depends on the packaging
  choice above.

Signing and notarisation cost the same either way: the bundled `java`, `jspawnhelper` and Stockfish must be
signed. Tauri's updater always requires its own signing key.

### Decision

**Keep Electron.**

- *Alternatives:* migrate to Tauri now; defer; a browser tab; JCEF (the last two not re-evaluated).
- *Evidence:* Tauri saves 119 MB of download (37%) and 266 MB of disk on macOS. It saves no memory and about half
  a second of a six-second start that the JVM dominates. It costs a Rust rewrite of the shell, a port of the
  packaged journeys and two more rendering engines, none of which are proven even for Electron outside macOS arm64.
- *Trade-off:* a 320 MB download, and following Electron's release train: three majors are supported, and 45 is
  due to end on 2027-04-27 (tentative).
- *Revisit when:* download size measurably loses users; or Electron upgrades cost more than a few days a quarter;
  or the first release has shipped on all platforms and someone can own WebKitGTK testing. The boundary is small
  (the backend is the application), so the option stays cheap to keep.

## 4. Java runtime and `jlink`

**Why bundle Java:** users install nothing (#845's outcome), and one known runtime is testable.

**What is included.** `desktop/scripts/build-runtime.mjs` names 20 modules: `java.base, java.sql, java.naming,
java.management, java.instrument, java.xml, java.logging, java.security.jgss, java.net.http, java.desktop,
jdk.unsupported, jdk.crypto.ec, jdk.management, java.compiler, java.rmi, java.scripting, java.transaction.xa,
java.prefs, jdk.charsets, jdk.zipfs`. `jlink` adds `java.datatransfer` and `java.security.sasl`. Flags:
`--strip-debug --no-header-files --no-man-pages --compress zip-6`. `CHESSPROBE_JLINK_EXTRA_MODULES` appends.

**How the list was determined:** not recorded. It is a hand-kept constant. `jdeps --print-module-deps` fails on
this jar (`jakarta.interceptor not found`), which is probably why.

**Completeness** (per-library `jdeps` over all 83 jars):

- Referenced but absent: `java.sql.rowset` (Spring JDBC's `SqlRowSet`; the application does not use it) and
  `jdk.jfr` (Spring's optional startup recording). Both are optional paths.
- Also absent: `jdk.localedata`, so non-English locale data is not available. The sources use `Locale.ROOT`/`US`.
- `jdeps` cannot see reflection or service loading. The only real proof is running the packaged app, which the
  journeys do.

**How it is tested:** only by running it (smoke and journeys). CI would do smoke on tags only. Backend tests run
on a full JDK.

| Runtime (macOS arm64) | Installed | Download | Backend to ready, median of 5 |
|---|---|---|---|
| Full JDK | 321,503,905 (21.0.2, installed here) | 199,772,678 (21.0.13) | not measured |
| Temurin JRE 21.0.13 | 157,357,904 | 47,946,379 | 5.34 s |
| `jlink` (21.0.2, shipped) | 57,113,892 | 36,688,418 (gzip -9) | 5.67 s |
| `jlink`, jar extracted | same | not measured | 5.17 s |
| `jlink`, extracted + AppCDS | + 111,001,600 | + 28,386,691 | 4.23 s |

The JRE and `jlink` rows differ in patch version, so small time differences mean little. Adding only the base CDS
archive gave no gain (5.86 s). AppCDS over the unextracted jar **failed to start** (null class in Kotlin
reflection).

Temurin JRE download sizes elsewhere: Windows x64 49,108,427; Linux x64 52,190,567; macOS x64 41,907,486.

**Licence and updates.** OpenJDK is GPLv2 with the Classpath Exception; `runtime/legal/` ships. Nothing pins the
vendor or patch level: the script accepts any JDK 21 or newer (this review's build used a January 2024 patch
release because it was what the machine had). Users receive Java fixes only when a new installer is built and
installed, and there is no updater yet.

### Decision

**Keep `jlink`.**

- *Alternatives:* vendor JRE; GraalVM native image (rejected in #845, not re-measured); `jpackage` (it would
  replace the shell's packaging, not the shell); system Java (breaks "install nothing").
- *Evidence:* 100 MB less on disk and 11 MB less download than the vendor JRE, for a 20-line script.
- *Trade-off:* a missing module fails only at run time.
- *Do:* (1) CI step that runs `jdeps` per jar and fails on a module outside the list or a documented exclusion;
  (2) release builds only on CI with Temurin 21 at an exact version, recorded from `runtime/release`;
  (3) rebuild and release after each quarterly Java update that affects us.
- *Revisit when:* a second missing-module failure reaches a user, or the module check needs frequent hand edits;
  then ship the vendor JRE. Revisit extracted jar plus AppCDS only if startup matters more than 28 MB.

## 5. Sizes

### Electron artifacts, macOS arm64

| Artifact | Bytes | SHA-256 |
|---|---|---|
| `ChessProbe-0.1.0-mac-arm64.dmg` (electron-builder) | 319,641,233 | `e1d73bb8137fd9caff314c340e00e3087a3d50e7fdc8505d6c97a2cb2eb4c409` |
| `ChessProbe-0.1.0-mac-arm64.zip` (electron-builder) | 314,244,072 | `f5c6eb12d41173dbe6b1454ff80f97c3122bab3f28c3a99d99e21b6981dd1709` |
| Unpacked `.app`, file bytes | 520,983,598 | |
| Installed, disk blocks (`du`) | 522,272,768 | |

electron-builder's DMG compresses harder than the plain `hdiutil` DMG in section 3, so compare like with like.

### Components

| Component | Electron: file bytes | Electron: inside ZIP | Tauri: file bytes | Tauri: inside ZIP |
|---|---|---|---|---|
| Framework (Chromium, Node / Tauri binary) | 270,043,422 | 117,131,255 | 4,315,105 | 1,392,849 |
| Stockfish (universal x86_64 + arm64) | 105,458,655 | 80,794,008 | 105,458,655 | 82,018,843 |
| Backend jar | 86,432,959 | 78,925,832 | 86,432,959 | 79,006,668 |
| Java runtime | 57,115,719 | 36,388,073 | 57,594,834 | 36,912,671 |
| Frontend export | 1,867,835 | 736,149 | 1,867,835 | 758,000 |
| Licences | 40,689 | 13,524 | 40,689 | 14,295 |
| Shell code (`app.asar`) | 24,319 | 8,043 | in binary | |

Largest contributors to the download: Chromium (37%), Stockfish (26%), backend jar (25%), Java (12%).

### Other platforms: not built

No Windows or Linux installer exists, so there are no installer sizes for them. Measured inputs only: Stockfish
is 103,046,300 bytes on Windows (80,918,179 deflated) and 103,153,472 on Linux (80,939,992). Intel macOS was not
built either.

### Reductions

| Change | Download saving | Verdict |
|---|---|---|
| Drop `sqlite-jdbc` natives for other platforms (24 libraries) | up to about 13 MB | worth doing |
| Ship only English Electron locales | about 2 MB | cheap |
| Thin Stockfish to arm64 | 1.9 MB (measured) | skip; the neural net dominates |
| Remove Swagger UI and PostgreSQL driver from the desktop jar | a few MB | skip; forks the shared jar |

**Target:** at most 320 MB for the first release, with a release-job failure above 340 MB to catch accidents.
About 305 MB is reachable with the first two rows (estimate). Under about 300 MB would need a different shell.

## 6. Branch ownership

### Today (read)

| Event | What runs |
|---|---|
| PR to `main` | CI, Journey Tests, CodeQL, Dependency Review, Docs; `Desktop` shell job if `desktop/**` changed |
| PR to `desktop/local-application` | **nothing** |
| Push to `main` | CI (publishes the Docker image), Journeys, CodeQL, dependency submission, Docs deploy |
| Push to `desktop/local-application` | **nothing** |
| Tag `desktop-v*` | `Desktop`: shell, installers on 3 runners, smoke, 14-day artifacts. Never run |
| Manual dispatch of `Desktop` | not available: GitHub requires the workflow file on the default branch |
| Weekly schedules | default branch only |

Protection on `desktop/local-application`: PR required, 0 approvals, **no required checks**, admins exempt, no
force push or deletion. No tag rules, no release environment, immutable releases off. PR #978 (desktop → `main`)
is closed unmerged; its checks are the only CI the desktop code has had.

### Model

- Desktop code is developed on branches cut from `desktop/local-application` and merged by PR into it.
- `main` reaches desktop by a sync PR merged with a **merge commit** (never squash or rebase, which would lose
  ancestry and repeat every conflict). It passes the same required checks.
- Nothing desktop-only goes to `main`. All triggers below work from the desktop branch's own workflow files.
  Do not rely on `workflow_dispatch` or `schedule` for desktop.

**Decision:** workflow files on the desktop branch own desktop CI. *Alternatives:* workflows on `main` with
branch filters (breaks ownership; needed only for dispatch and schedules); a separate repository (splits shared
code). *Trade-off:* a few permanent one-line differences in shared workflow files, which sync PRs must keep, and
no scheduled desktop runs. *Revisit when:* manual dispatch or a nightly desktop run becomes necessary.

## 7. CI and test ownership

### Required workflows (changes on the desktop branch only)

> **Superseded (2026-12-11, #989).** The design below, with installers built on every pull request, was replaced
> by product-specific CI ([PR 999](https://github.com/NathanZK/ChessProbe/pull/999)). Pull requests and pushes on the
> desktop branch run the shared checks, `Desktop` (shell tests; on macOS arm64 the unpacked app, smoke and
> `test:desktop`; chosen by changed paths under a fail-closed `Desktop Gate`) and, for documentation changes, the
> `Docs` build and link check. They build no Docker image, deploy no Pages site and build no installer. Installers
> come only from a manually started `desktop-release.yml` run. There are no push-triggered desktop runs. The
> findings above are unchanged. Since 2026-12-24 (#1063) the macOS job is started by hand, not by pull requests.


| Situation | Runs | Required check |
|---|---|---|
| PR to `main` | as today; no desktop packaging or desktop journeys | unchanged |
| PR to desktop | `ci.yml`, `journey-tests.yml`, `codeql.yml`, `dependency-review.yml` with the desktop branch added to their filters; `desktop.yml` retargeted to it, **without a path filter** | `CI Gate`, `Journey Gate`, `Desktop Gate` |
| Push to desktop | the same, plus dependency submission is skipped (default branch only) | — ; never publishes |
| Tag `desktop-v*` | `desktop-release.yml` (section 8) | environment approval |

`desktop.yml` on a PR: shell build, lint, tests; jar and desktop export; on macOS arm64, package, smoke and
`npm run test:desktop` (6 minutes here); on Windows and Linux, package and smoke. A `Desktop Gate` job
summarises them. The repository is public, so runner minutes are free; queue time on macOS is the cost.

`ci.yml` publishes Docker images only for `refs/heads/main`, so adding the desktop branch to its triggers
publishes nothing. GitHub's alerts will not cover the desktop branch, so add to `desktop.yml` an `npm audit` of
`desktop/` and a check that the pinned Electron major is still supported.

### Coverage

| Area | Source level | Packaged app |
|---|---|---|
| Java runtime start, backend ready | shell tests with a fake backend | smoke, journeys |
| Start-up failure messages | shell and backend tests | missing engine only |
| Backend crash while running | fake backend only | **none** (journeys kill the shell, not the backend) |
| Shell kill, restart, second copy | shell tests | journeys |
| Local API security, launch secret | backend and shell tests | one journey (first launch) |
| SQLite migrations, backup, restore | `DesktopMigrationTest`, `sqliteTest` | **none: no upgrade from a previously installed build** (#895) |
| Stockfish discovery and run | status tests | journeys |
| Frontend, import, analysis | web suites | journeys, 9-game fixture over HTTP |
| Import over real HTTPS | — | **none** (one-off probe here) |
| Install, uninstall, Gatekeeper, SmartScreen | — | **none** |
| Large archive, full disk, busy port, spaces or non-ASCII paths, sleep and wake | partly (port, paths) | **none** |

All packaged results so far are macOS arm64, unpacked, run by hand.

## 8. Release and publishing

> **Superseded in part (2026-12-11, #989, #990).** Releases are started by hand with `workflow_dispatch` from the
> desktop branch, not by a `desktop-v*` tag push; the tag lifecycle, the tag-triggered guards and the
> "manual dispatch needs a file on `main`" objection below no longer apply. A workflow that exists on the desktop
> branch only can be dispatched once a pull request run has registered it. The guard keeps the first-parent and
> version checks and no longer reads check results (a merge commit has none). Installers are uploaded as artifacts
> and nothing is published. The current procedure is in `docs/architecture/desktop.md`, "Releasing".

### Lifecycle

1. Change on a branch from desktop → PR to desktop → three gates → merge.
2. Pick a green commit on the desktop branch. Bump `desktop/package.json` in a PR first.
3. Tag that commit `desktop-vX.Y.Z` (previews `desktop-vX.Y.Z-preview.N`).
4. `desktop-release.yml` guards, builds each platform, signs, tests the packaged app, and creates a **draft**
   release.
5. A person installs the draft's artifacts on clean machines, then publishes.

### Guards, because a tag trigger alone proves nothing

A tag push runs the workflow file of the tagged commit, and GitHub cannot combine a tag filter with a branch
filter. So:

1. **Job guard:** the commit is on the desktop branch's *first-parent* history
   (`git rev-list --first-parent origin/desktop/local-application | grep -qx "$GITHUB_SHA"`). Plain ancestry is
   not enough: after a sync, every `main` commit is an ancestor.
2. Tag equals `desktop-v` + the version in `desktop/package.json`.
3. The three gates succeeded for that commit.
4. **Settings, which a workflow edit cannot remove:** an environment `desktop-release` limited to `desktop-v*`
   tags with a required reviewer, holding all signing secrets; a tag ruleset restricting who creates, moves or
   deletes `desktop-v*` (confirm availability in the repository settings).
5. `permissions: contents: write` only on the publish job.

Guards 1–3 live in the tagged file and could be edited out on another branch; guard 4 is what stops that build
from being signed or published. Check the branch name and commit in the approval.

`main` has no `desktop.yml`, so a desktop tag on a pure `main` commit runs nothing; the web publish (Docker on
push to `main`) never sees tags.

### Versions, notes, provenance, rollback

- One version, SemVer, in `desktop/package.json`. Pass it to Gradle: today the app is 0.1.0 and the backend
  reports `0.0.1-SNAPSHOT`.
- Notes: generated from the previous `desktop-v` tag, plus written lines for schema, engine build and minimum OS.
- Keep with each release: installers, `SHA256SUMS`, `runtime/release`, the Stockfish lock entry and source
  archive, and a build attestation (`actions/attest`, free for public repositories). Enable immutable releases.
- **Rollback:** never move or delete a published tag. Mark the bad release as a pre-release so nothing treats it
  as latest, and ship a higher version. A downgrade only works if no migration ran: older builds refuse newer
  data, and returning needs a file from `backups/`. Say so in the notes of any release with a migration.
- At the first release the `db/sqlite` migrations freeze (#895 criterion 8).

**Decision:** tag-triggered build, draft release, human publish. *Alternatives:* publish automatically (no clean
machine check); manual dispatch (needs a file on `main`). *Trade-off:* a manual step per release. *Revisit when:*
the packaged tests cover install and upgrade on all platforms.

## 9. Security and licensing

**Sound today:** sandboxed renderer, context isolation, no Node integration, no preload or IPC, permissions
denied, navigation locked to the origin, external links allow-listed, loopback only, Host and Origin checks,
per-launch secret, owner-only data directory.

| Item | Finding | Blocks first public release? |
|---|---|---|
| macOS signing and notarisation | none; bundle fails verification | **yes** (#895). Previews (#894) should at least be ad-hoc signed as a whole |
| Windows signing | none; owner decision on route | decide (#895 allows shipping unsigned with a warning) |
| Updater | none; without it, security fixes never reach users | **yes** (#895) |
| Project licence | none in the repository when reviewed; MIT chosen 2026-12-11 (#977), third-party notices still incomplete | **yes** (#977) |
| Application id | `io.github.chessprobe.desktop` implied a GitHub account `chessprobe`; it cannot change cheaply after release. Changed to `io.github.nathanzk.chessprobe.desktop` on 2026-12-11 (#992) | decided (#992) |
| Application icon | Electron default | **yes** (not tracked) |
| Desktop CI, release guards, dependency watching | missing | **yes** (not tracked) |
| Electron fuses | defaults; `runAsNode` lets the signed app run arbitrary scripts | recommended before signing. Do not disable inspect arguments without checking Playwright, which needs them |
| Content-Security-Policy | none found (only `X-Frame-Options`) | no |
| `npm audit` (desktop) | 12 findings (1 high, `tar`), all build tooling; 0 in production dependencies | no |
| Local data | unencrypted SQLite; backups only before upgrades; no export or restore for users | no; state it. Add export later |
| Uninstall | data is expected to stay behind on every OS; not tested | no; document where it is |

**Licences**

- **Stockfish (GPLv3):** separate process; licence text and source pointer ship. Attach the matching source
  archive to each release instead of relying on a third-party link. #977 covers the project-level reading.
- **Java libraries (83 when reviewed; 82 in the jar staged on 2026-12-11):** mostly Apache-2.0, MIT, BSD, EDL. LGPL: Hibernate (3 jars). Dual EPL/LGPL: Logback.
  EPL: AspectJ. No licence in the cached POM: `chesslib` (Apache-2.0 upstream), `spring-boot-jarmode-tools` (Apache-2.0, file in the jar), `jaxb-runtime` (EDL-1.0 through its parent POM, file in the jar); a later review corrected this. The notices file lists names only and says it is unaudited.
- **Frontend, missing from the notices:** React, Next.js, chess.js, react-chessboard, lucide, the Material
  Symbols font, and the sound files, whose origin is not recorded.
- **Electron/Chromium:** both notice files ship. **OpenJDK:** `legal/` ships.

This is an engineering inventory, not legal advice.

**Linux (not verified, test in #894):** AppImage needs `libfuse2`, which current Ubuntu does not install by
default, which would break "install nothing"; Ubuntu's user-namespace restrictions can also stop Electron's
sandbox in an AppImage. A `.deb` target avoids both; #895 mentions deb but `package.json` builds none.

## 10. Migration options and effort (estimates)

| Option | Effort | Gain |
|---|---|---|
| Keep Electron, do section 12 items 1–4 | 3–5 days, plus signing set-up and accounts | releasable macOS build |
| Prove Windows and Linux (#894) | 1–2 weeks | two platforms |
| Migrate to Tauri: shell parity | 3–5 days | |
| Port packaged journeys to WebdriverIO | 1–2 weeks | |
| WebView testing on three platforms, packaging | 1–2 weeks | about 120 MB smaller on macOS |
| Remove foreign `sqlite-jdbc` natives, extra locales | under 1 day | about 15 MB |

## 11. Outstanding risks

- Windows and Linux have never run: process cleanup (`taskkill`), paths, the engine's CPU floor, sandbox, FUSE.
- The hardened runtime with the JVM's entitlements has never been exercised in a signed, notarised build.
- No test upgrades an installed version with real data.
- Intel Macs get nothing (#894 excludes them); the download page must say Apple silicon only.
- Startup is 6–8 s behind a plain loading screen; most of it is the JVM and Spring.
- Idle memory is about 600 MB (`-Xmx768m`), peaking higher during analysis (journeys reported 1,276 MB summed
  RSS).
- A `main` change can break the desktop build and is only seen at sync time. Sync often.

## 12. Recommendations and decisions

In order:

1. Give the desktop branch its CI and required checks (section 7). Everything else depends on this.
2. Add the release guards, environment and tag rules (section 8) **before** pushing any `desktop-v*` tag.
3. Decide the application id, icon, licence (#977), Apple membership and Windows signing route.
4. Pin the JDK, add the module check, stamp one version, set the size budget.
5. Run #894: first runner builds, Linux packaging choice, clean-machine installs.
6. Run #895: signing, notarisation, updater, upgrade test, frozen migrations.

Decisions: **Electron stays. `jlink` stays. The desktop branch owns desktop CI and releases. No release until
#895, #977 and items 1–2 are done.**

No issues were created or changed when this review was written. On 2026-12-11 the "not tracked" items were filed
(decisions above unchanged): desktop-branch CI #989, release-tag guard #990, dependency watching #991,
application identifier #992, icon #993, size budget #994, runtime module check and JDK pin #995, Electron fuses #996,
one version #997. #894, #895 and #977 were updated or linked; #894 is now blocked by #990, and #895 by #992, #996 and
#997.

## Appendix: what this review changed

Nothing in production code or configuration. This file is the only repository change. Temporary and ignored:
build outputs under `desktop/`, `frontend/`, `backend/`; a temporary Playwright WebKit config, deleted. Outside
the repository: the Tauri prototype, a Rust toolchain, Tauri CLI and a Temurin JRE in the session scratchpad
(not durable), and Playwright's WebKit in its usual cache. The prototype's WebKit data folders were deleted.
