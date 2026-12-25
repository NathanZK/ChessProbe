# Licensing, notices and distribution

ChessProbe's own material is under the MIT License (`LICENSE`). Everything it ships that is somebody else's keeps its own
licence. This guide says where that is recorded, what each distribution carries, how the dependencies were read against
the MIT licence, and which controls keep publication paused. It is a record of facts and of readings made from evidence;
the items it marks as legal questions have not been decided by anyone qualified to decide them.

## One inventory, three distributions

The reviewed inventory is [`licenses/`](../../licenses/README.md): `policy.json` (Java libraries, npm packages, fonts,
artwork, generated media, base images), `alpine.json` (the Alpine system packages of the Docker image) and `texts/`. The
generators check it against what actually ships and fails on anything it cannot account for: an unlisted library, a new
version, an unknown licence identifier, a missing text or a notice that does not match its recorded hash.

| Distribution | Where the notices are | Generated from |
|---|---|---|
| Website and demo | `third-party-notices/` next to the demo, linked from the website footer and the demo banner | the demo build and `policy.json`, by `licenses/build-web-notices.mjs` in `docs.yml` |
| Docker image (linux/arm64 only) | `/licenses` inside the image: `THIRD-PARTY-NOTICES.md`, `alpine/`, the GPL-3.0 text and authors of Stockfish, the LGPL-2.1 text | the image's own jar and package database, by `backend/Dockerfile` |
| Desktop application | `licenses/` of the installed application, and Help > Licences and Notices | the staged package, by the desktop build (`desktop/` on the `desktop/local-application` branch) |

## How the dependencies were read against the MIT License

None of the direct dependencies of the backend and frontend is known to conflict with MIT-licensed original material: the
inventory finds only permissive licences (Apache-2.0, MIT, BSD, ISC and similar) and the copyleft licences below. A
component under a copyleft licence is a legal question only where ChessProbe combines with it; the readings are:

| Component | Licence | How it is used | Reading (not a legal opinion) |
|---|---|---|---|
| Stockfish 19 | GPL-3.0-or-later | A separate program started as its own process, talking UCI over standard input and output; never linked | GPLv3 treats a separate program in an aggregate as not extending the licence to the other parts; the GPL text, the authors, the source tag and commit and the network file are carried. For the desktop release the source files are attached to the same release as the installers (<https://github.com/NathanZK/ChessProbe/releases>); for the Docker image, whether a pointer to the source is enough to satisfy section 6 is a legal question (#1023) |
| Hibernate ORM 6.5.3 (core, commons-annotations; community dialects on desktop) | LGPL-2.1-or-later | Unmodified libraries inside the backend archive, imported and extended by ChessProbe's code | Section 6 is followed: see [Hibernate and section 6](#hibernate-and-section-6-of-the-lgpl). For the desktop application every part is in place (the copyright line from the release after 0.1.0); for the Docker image the source archives still have to accompany a published image (#1018) |
| Eclipse Temurin / OpenJDK runtime | GPL-2.0 with the Classpath Exception | The Java runtime of the image and the desktop application | Licence and per-module notices ship in the runtime's `legal/` folder; the source tag is recorded, and the desktop release attaches the source tarball to the same release (<https://github.com/NathanZK/ChessProbe/releases>) (#1023) |
| Electron, Chromium, `libffmpeg`, Mantle, ReactiveObjC | MIT, BSD-style and others; `libffmpeg` is LGPL | The desktop window | Electron's own notice files ship in the package; the `libffmpeg` source files are attached to the same release (<https://github.com/NathanZK/ChessProbe/releases>); see the desktop notices |
| Alpine packages of the Docker image | GPL, LGPL, MPL, MIT, BSD and others | The base system of the image | `/licenses/alpine` lists every package with its licence, source archive and recipe and carries the texts and upstream notices found; corresponding-source analysis is open (#1023) |
| Dual-licensed Java libraries | EPL-2.0, EDL, LGPL, GPL with the Classpath Exception | Libraries in the backend jar | The owner's election (#1026): EPL-2.0, or EDL where the library offers it; recorded with its evidence in `policy.json` |

## Hibernate and section 6 of the LGPL

The [FSF's page on the LGPL and Java](https://www.gnu.org/licenses/lgpl-java.html) says an application that imports an LGPL
library, or extends its classes, may be distributed under its own licence if it follows section 6: users can put in a modified
library, may reverse engineer the application to debug that, and get the library's source. ChessProbe takes that reading, the
stricter one, so nothing depends on whether the application counts as a derivative work. The bundled archive is not an obstacle:
section 6 asks for one of the options (a) to (e), and only (b) asks for a library already on the user's computer.

| Section 6 asks for | Desktop application |
|---|---|
| Terms that permit modification and reverse engineering for debugging it | The MIT License; the notices say so |
| A notice that the library is used and is under the LGPL, and a copy of the licence | `THIRD-PARTY-NOTICES.md`, in the package and under Help > Licences and Notices |
| The library's source, offered from the same place (options a and d) | Source archives of both tags and the `-sources.jar` files, on the same GitHub release as the installers |
| If the running program shows copyright notices, the library's notice among them and a pointer to the licence | The copyright line of the application (the About panel on macOS, the file properties on Windows) names Hibernate ORM and Help > Licences and Notices |
| A way to run the application with a modified library | The replacement steps in the notices, tested on macOS, on the Docker image (arm64) and, on 2026-12-24, on the published 0.1.0 installers for Windows and Ubuntu 24.04: a marked `hibernate-core` was put in and the application's log named it |

## NOTICE files

Apache-2.0 section 4(d) speaks of a NOTICE that the work includes as part of its distribution, and the ASF's
[licensing how-to](https://www.apache.org/dev/licensing-howto.html) says to carry the portions that concern what is bundled.
ChessProbe keeps the NOTICE a jar ships. It also carries a repository's NOTICE that the jar left out when it concerns the
library (Kotlin, sqlite-jdbc, Swagger UI, jakarta.validation-api), and does not copy one that only lists other things
(istack-commons-runtime). All 82 libraries were checked at their release tags on 2026-12-24; the result for each is in
`policy.json` (`annotations` 13.0 has no tag to check), and a new version fails until it is checked again.

A library under Apache-2.0 with no notice of its own needs a copy of the licence, and any notices it does carry kept, so the
standard text is enough; the holders named in its source headers are listed as a courtesy. The sources of
81 libraries were searched for permission notices that the jar's own licence files lack (`licenses/tools/source_notices.py`;
chesslib in its repository; Swagger UI has no Java sources and its own section below). They are carried verbatim: CERN's for the sorting
code in fastutil (also compiled into networkanalysis), QOS.ch's for SLF4J code in micrometer-commons, and two ISC notices in
sqlite-jdbc.

Kotlin's JVM jars contain some third-party code: collections derived from GWT, `UnsignedJVM.kt` based on Guava and
`MathJVM.kt` derived from Boost, and in `kotlin-reflect` a relocated protobuf-lite. The notices name each and carry the
Boost and protobuf texts.

## Swagger UI

Swagger UI is under Apache-2.0, but its JavaScript files contain npm packages under MIT, BSD, ISC and Apache-2.0, which ask for their
own notices. `licenses/texts/THIRD-PARTY-swagger-ui-5.31.0.txt` carries them for every runtime package of its lock file, more
than the files are known to contain. The desktop application has the Swagger UI switched off, but its files are in the backend
archive. A new Swagger UI version needs a new file: read the licence files out of the npm packages its lock file names (#1019).

These are the project's readings of the licence texts, not legal advice.

## Why Hibernate is pinned at 6.5.3

`hibernate.version` is pinned in `backend/build.gradle.kts` by commit `1e7a4503` (#617) "to preserve stable entity persist
semantics and avoid optimistic lock `StaleObjectStateException` regressions with assigned UUIDs", while the Spring Boot
baseline moved to 3.5. Spring Boot's own BOM would give a 6.6 release, also LGPL; Hibernate 7 (Apache-2.0) needs Spring
Boot 4 and is a separate project.

## Stockfish in the Docker image

The image builds Stockfish from the `sf_19` release tag (commit and network file hash are checked) instead of installing a
package: Alpine's `edge/testing` package floats, and the official `linux-arm64` release asset is linked against glibc and
does not run on Alpine (musl). The published image is linux/arm64 only; the Dockerfile keeps an `x86_64` case only for the
test-only `fullstack-e2e` workflow. In CI the image answers `uci` and `isready`, loads `nn-1a298aa575a0.nnue` and completes a
MultiPV 5 search (`scripts/smoke-image.sh`).

Findings for #804. Stockfish 19 is adopted: nothing found requires falling back to Stockfish 16.1. It starts and loads its
network in the Alpine (musl) image, and one engine process at the default 16 MB hash searched four positions to depth 16 with
MultiPV 5 inside a container limited to 256 MiB, and also with 512 MiB, with the same result. Measured on the arm64 image
with one engine process (a script that reads `/proc/<pid>/status` and the container's `memory.peak` after the four searches):
the engine's peak resident memory was about 324 MB and the container's peak about 236 MB at both limits. The engine's resident memory counts the shared, file-backed pages of the roughly 100 MB binary that embeds the network, which is why it is larger than the container's own peak and than the 256 MiB limit. This is the engine alone: the
Java process it shares a container with is not included, and each further engine process adds its own hash and search memory. A cap on the number of
engine processes the backend runs at once exists on the desktop branch (#1032, #1034) and not yet on main. The unit test
`StockfishServiceTest` was not run inside the image (the image has no JDK to run Gradle); the handshake and search checks above
stand in for it.

## Publication controls

Nothing is published automatically.

- **Pages:** the site is built and checked on every run; it is uploaded and deployed only when the repository variable
  `PAGES_PUBLISH_ENABLED` is `true`, and the `github-pages` environment requires the owner's approval. Pausing publication does not
  take a published site down; redeploying one that is down needs a deployment, which is the owner's call.
- **Docker:** the `docker` job builds and smoke-tests the image and never pushes. Only the separate `publish` job in `ci.yml` can reach Docker Hub: main only, only when `DOCKER_PUBLISH_ENABLED` is `true`, and in the `docker-hub` environment whose required reviewer must approve each run. The job also refuses to push an image without the source of its LGPL libraries in `/licenses/sources`, which the image does not carry yet (#1018). That environment does not exist yet: the owner creates it before setting the variable, and the job refuses to push if it has no required reviewer or no deployment branch policy; the numbered steps are in the comment above the job.

## Open items

Named in the generated notices rather than hidden: three MIT notices of Alpine packages that publish no copyright holder; code
bundled inside Alpine packages that the search did not find; and the legal questions marked above.
