# Third-party notices

ChessProbe's original material is under the MIT License, which applies only to material the project has the rights to; its text is in
`ChessProbe-LICENSE.txt`, in the same folder as this file. The licences below are those of the separate components listed. The MIT License
does not replace them or relicense them. An item whose origin, licence or attribution is still open is named under
"Not yet resolved"; without that heading, there is none.

ChessProbe is an independent project. It is not affiliated with or endorsed by Chess.com.

ChessProbe's desktop package bundles the separately licensed programs and libraries below. Each remains
under its own licence; this file says where its licence text and source code are.

## Stockfish (chess engine)

- Bundled build: {{STOCKFISH_BUILD}}.
- Licence: GNU General Public License, version 3 or later (the licence statement in Stockfish's source files). The full text of version 3 is in `Copying.txt` and the authors are in `Stockfish-AUTHORS.txt`, next to this file.
- It is installed as `engine/stockfish` (`stockfish.exe` on Windows) in the application's resources.
- Stockfish is a separate program. ChessProbe starts it as its own process and talks to it only through the
  text-based UCI protocol over that process's standard input and output; ChessProbe is not linked with it.
{{STOCKFISH_DETAILS}}

## Java runtime (OpenJDK)

- A reduced OpenJDK runtime image built with `jlink`, in `runtime/` in the application's resources. Its
  exact Java version is in `runtime/release`. Release builds use the Eclipse Temurin JDK {{JAVA_BUILD}}, pinned in `jdk.lock.json`; the build fails if the JDK it runs is another build.
- Licence: GNU General Public License, version 2, with the Classpath Exception. The licence and the
  additional notices of each included module are in `runtime/legal/`.
- Source code: <https://openjdk.org/>; the source of the pinned build is the tarball that Eclipse Temurin publishes for it,
  <{{JAVA_SOURCE_URL}}> (SHA-256 `{{JAVA_SOURCE_SHA256}}`), also at <https://github.com/adoptium/jdk21u/tree/{{JAVA_SOURCE_TAG}}>.
  That source tarball is attached to the same GitHub release as the installers (<https://github.com/NathanZK/ChessProbe/releases>).

## Electron and Chromium

- The application window is Electron, which includes Chromium and Node.js.
- Licences: Electron is under the MIT licence; Chromium and its components are under BSD-style and other
  open-source licences.
- Electron's distribution ships the notice files `LICENSE.electron.txt` (Electron) and
  `LICENSES.chromium.html` (Chromium and everything it includes); they are included with the application.
- Source code: <https://github.com/electron/electron> and <https://www.chromium.org/>.
- Electron's `libffmpeg` is a separate library under the GNU Lesser General Public License, version 2.1 or later;
  ChessProbe does not modify it; its source and the pinned revision are under "Runtime components" below, and the FFmpeg source and Electron's
  FFmpeg patches are attached to the same GitHub release as the installers (<https://github.com/NathanZK/ChessProbe/releases>). The macOS
  application also contains the frameworks Mantle and ReactiveObjC, which have no entry in `LICENSES.chromium.html`;
  their licence texts are under "Runtime components" below.

## SQLite and the Xerial SQLite JDBC driver

- Included inside the backend archive (`backend/chessprobe-backend.jar`, under `BOOT-INF/lib/`).
- SQLite is in the public domain: <https://www.sqlite.org/copyright.html>.
- The Xerial SQLite JDBC driver, which embeds SQLite, is under the Apache License, version 2.0. Its licence
  files are inside its jar. Source code: <https://github.com/xerial/sqlite-jdbc>.

## PostgreSQL JDBC driver

- Included inside the backend archive (`backend/chessprobe-backend.jar`, under `BOOT-INF/lib/`).
- Licence: BSD 2-Clause. Its licence file is inside its jar. Source code: <https://github.com/pgjdbc/pgjdbc>.

## Hibernate ORM (GNU Lesser General Public License)

- `hibernate-core` 6.5.3.Final and `hibernate-commons-annotations` 6.0.6.Final (and, in the desktop application,
  `hibernate-community-dialects` 6.5.3.Final) are included, unmodified, inside the backend archive
  (`backend/chessprobe-backend.jar`, under `BOOT-INF/lib/`).
- Licence: GNU Lesser General Public License, version 2.1 or later. The text is in the appendix at the end of this
  file (as published with Hibernate ORM 6.5.3).
- Source code: <https://github.com/hibernate/hibernate-orm/tree/6.5.3>,
  <https://github.com/hibernate/hibernate-commons-annotations/tree/6.0.6.Final>, and the `-sources.jar` next to each jar at
  <https://repo1.maven.org/maven2/org/hibernate/orm/hibernate-core/6.5.3.Final/>. Source archives of both tags and the
  `-sources.jar` files are attached to the same GitHub release as the installers (<https://github.com/NathanZK/ChessProbe/releases>).
- The libraries are used in ChessProbe, and they and their use are covered by that licence. They come WITHOUT ANY WARRANTY (sections 15 and 16 of the licence). Hibernate's own source headers name the licence but no copyright holder; the project is at <https://hibernate.org/orm/>.
- ChessProbe's own licence (MIT) lets you modify the application for your own use and reverse engineer it to debug such modifications.
  ChessProbe's own source is at <https://github.com/NathanZK/ChessProbe>, under the release's tag.
- To use a modified version of one of these libraries: each library is its own jar inside the backend archive, and
  the backend archive is a separate file in the application's resources (`Resources/backend/chessprobe-backend.jar` on
  macOS; `resources\backend\` in the install folder on Windows; `/opt/ChessProbe/resources/backend/` on Linux). Replace
  `BOOT-INF/lib/<library>-<version>.jar` with your jar **of the same file name, stored uncompressed**; a compressed nested
  jar is not loaded. Close ChessProbe first, and run the command from a folder that contains that path:
  - macOS: `zip -0 chessprobe-backend.jar BOOT-INF/lib/hibernate-core-6.5.3.Final.jar`, then sign the edited application
    again (`codesign --force --deep --sign - ChessProbe.app`).
  - Linux: the same `zip -0` command with `sudo`, because the file belongs to root.
  - Windows, with 7-Zip: `7z u -tzip -mx=0 chessprobe-backend.jar BOOT-INF\lib\hibernate-core-6.5.3.Final.jar`.

  These steps were tested with a marked `hibernate-core` on a copy of the macOS application and on the published 0.1.0 installers for
  Windows and Ubuntu. Why Hibernate is pinned at 6.5.3.Final is recorded in `docs/architecture/licensing.md` of the ChessProbe repository.

## Where the licences of the libraries are

The backend archive contains its libraries as jars inside it (`BOOT-INF/lib/`), two archive levels below the installed
application, so a file manager cannot open them. Every library is therefore listed in the section "Java libraries inside the
backend archive" below, with its version, its licence, where the licence text was read from and where its source is; each
licence text is reproduced once in the appendix at the end of this file and referenced by its number. Libraries that carry
a NOTICE file have it quoted under their entry. The `licenses/` folder next to this file holds ChessProbe's own licence
(`ChessProbe-LICENSE.txt`), the GNU General Public License text of Stockfish (`Copying.txt`) and this file; the Java runtime
carries the licence and notices of each of its modules in `runtime/legal/`.
