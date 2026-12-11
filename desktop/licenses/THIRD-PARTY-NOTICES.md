# Third-party notices

ChessProbe's original material is under the MIT License, which applies only to material the project has the rights to; its text is in
`ChessProbe-LICENSE.txt`, in the same folder as this file. The licences below are those of the separate components listed. The MIT License
does not replace them or relicense them, and this list is not yet complete.

ChessProbe's desktop package bundles the separately licensed programs and libraries below. Each remains
under its own licence; this file says where its licence text and source code are.

## Stockfish (chess engine)

- Bundled build: {{STOCKFISH_BUILD}}.
- Licence: GNU General Public License, version 3 or later (the licence statement in Stockfish's source files). The full text of version 3 is in `Copying.txt` next to this file.
- It is installed as `engine/stockfish` (`stockfish.exe` on Windows) in the application's resources.
- Stockfish is a separate program. ChessProbe starts it as its own process and talks to it only through the
  text-based UCI protocol over that process's standard input and output; ChessProbe is not linked with it.
{{STOCKFISH_DETAILS}}

## Java runtime (OpenJDK)

- A reduced OpenJDK runtime image built with `jlink`, in `runtime/` in the application's resources. Its
  exact Java version is in `runtime/release`. Release builds use an Eclipse Temurin 21 JDK.
- Licence: GNU General Public License, version 2, with the Classpath Exception. The licence and the
  additional notices of each included module are in `runtime/legal/`.
- Source code: <https://openjdk.org/>; Eclipse Temurin publishes the source of each build at
  <https://github.com/adoptium>. Which exact Temurin build each release contains, and where its source is kept for
  that release, is not yet pinned (issue #1023).

## Electron and Chromium

- The application window is Electron, which includes Chromium and Node.js.
- Licences: Electron is under the MIT licence; Chromium and its components are under BSD-style and other
  open-source licences.
- Electron's distribution ships the notice files `LICENSE.electron.txt` (Electron) and
  `LICENSES.chromium.html` (Chromium and everything it includes); they are included with the application.
- Source code: <https://github.com/electron/electron> and <https://www.chromium.org/>.
- Electron's `libffmpeg` is a separate library under the GNU Lesser General Public License, version 2.1 or later;
  ChessProbe does not modify it. The macOS application also contains the frameworks Mantle and ReactiveObjC, which
  have no entry in `LICENSES.chromium.html`; their notices are not yet included (issue #1023).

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
  <https://repo1.maven.org/maven2/org/hibernate/orm/hibernate-core/6.5.3.Final/>.
- To use a modified version of one of these libraries: each library is its own jar inside the backend archive, and
  the backend archive is a separate file in the application's resources (`Resources/backend/chessprobe-backend.jar` on
  macOS; `resources/backend/` in the install folder on Windows and inside the AppImage on Linux). Replace
  `BOOT-INF/lib/<library>-<version>.jar` with your jar **of the same file name, stored uncompressed** (for example
  `zip -0 chessprobe-backend.jar BOOT-INF/lib/hibernate-core-6.5.3.Final.jar` run from a folder that contains that path); a
  compressed nested jar is not loaded. This was tested on a copy of the macOS application, where the edited bundle then has to be
  signed again (`codesign --force --deep --sign - ChessProbe.app`). On Linux the AppImage must first be extracted
  (`--appimage-extract`) and run from the extracted folder. The Windows, Linux and Docker procedures have not been
  tested yet (issue #1025).
