// The hand-written head of the Docker image's notices (everything the generator cannot read from the jar), from the
// reviewed licenses/policy.json: the project's own licence, Stockfish (GPL), the base images and the Alpine packages.
import { MIT_STATEMENT, NON_AFFILIATION } from './statements.mjs';
import { underLgpl } from './notices.mjs';

/** The LGPL libraries the Docker image ships, as `{ artifact, version }`. */
export function lgplLibraries(policy) {
  return Object.entries(policy.jars)
    .filter(([, e]) => underLgpl(e) && (!e.profiles || e.profiles.includes('docker')))
    .map(([file]) => /^(.+?)-(\d.*)\.jar$/.exec(file).slice(1, 3))
    .map(([artifact, version]) => ({ artifact, version, group: policy.jars[`${artifact}-${version}.jar`].group }))
    .map((l) => ({ ...l, maven: `https://repo1.maven.org/maven2/${l.group.replace(/\./g, '/')}/${l.artifact}/${l.version}/`, tree: `https://github.com/hibernate/${l.artifact === 'hibernate-core' ? 'hibernate-orm' : l.artifact}/tree/${l.version.replace(/\.Final$/, l.artifact === 'hibernate-core' ? '' : '.Final')}` }));
}

export function imageHead(policy) {
  const sf = policy.stockfish;
  const lgpl = lgplLibraries(policy);
  const core = lgpl.find((l) => l.artifact === 'hibernate-core');
  const bases = policy.docker.bases.filter((b) => b.role === 'runtime');
  const builds = policy.docker.bases.filter((b) => b.role === 'build');
  return [
    '# Third-party notices: the ChessProbe backend image',
    '',
    `${MIT_STATEMENT} Its text is in \`ChessProbe-LICENSE.txt\`, in the same folder as this file. The components below keep their own licences; the MIT License does not replace or relicense them.`,
    '',
    NON_AFFILIATION,
    '',
    '## What is in this folder',
    '',
    '- `THIRD-PARTY-NOTICES.md`: this file, generated while the image was built from the backend jar the image runs (`/app/app.jar`).',
    '- `ChessProbe-LICENSE.txt`: the MIT License of the original ChessProbe material.',
    '- `stockfish/Copying.txt` and `stockfish/AUTHORS`: the GNU General Public License, version 3, and the authors file of the Stockfish source that was built.',
    '- `LGPL-2.1-hibernate-orm-6.5.3.txt`: the GNU Lesser General Public License, version 2.1, as published with Hibernate ORM 6.5.3 (also in the appendix below).',
    '- `alpine/ALPINE-NOTICES.md`, `alpine/texts/` and `alpine/notices/`: the notices of the Alpine system packages, generated from the image\'s own package database: every package with its version, declared licence, source archive and recipe, the canonical licence texts, the upstream notice files of the packages whose licences name their copyright holders, the packages whose notice could not be established, and the Alpine packages whose corresponding source still needs analysis.',
    '- `alpine-packages.txt`, `alpine-release.txt` and `java-runtime-release.txt`: the package database of the base image (every installed Alpine package with its version and licence) and the release files of the Alpine system and of the Java runtime, copied from the finished image.',
    '',
    '## Stockfish (chess engine)',
    '',
    `- Stockfish ${sf.tag.replace(/^sf_/, '')}, built from source in this image's build (stage \`stockfish\` of \`backend/Dockerfile\`), unmodified, from the release tag \`${sf.tag}\` of <https://github.com/official-stockfish/Stockfish> (commit \`${sf.commit}\`, checked by the build). It is installed as \`/usr/local/bin/stockfish\`.`,
    '- Licence: GNU General Public License, version 3 or later. The text is `stockfish/Copying.txt`; the authors are in `stockfish/AUTHORS`.',
    '- Stockfish is a separate program. ChessProbe starts it as its own process and talks to it only through the text-based UCI protocol over that process\'s standard input and output; ChessProbe is not linked with it.',
    `- Source code: <https://github.com/official-stockfish/Stockfish/tree/${sf.tag}>. The build recipe is the \`stockfish\` stage of <https://github.com/NathanZK/ChessProbe/blob/main/backend/Dockerfile> at the revision recorded in the image label \`org.opencontainers.image.revision\`.`,
    `- The binary embeds the neural-network file \`${sf.network.name}\` (SHA-256 \`${sf.network.sha256}\`, verified by the build). It is not part of the source archive; Stockfish publishes it at ${sf.network.urls.map((u) => `<${u}>`).join(' and ')}.`,
    '- The binary links the C++ runtime libraries `libstdc++` and `libgcc` of the Alpine system (package `gcc`); they are listed in `alpine-packages.txt` with the licence the Alpine package declares. The text of that licence is not carried in this folder (see the items still being resolved below).',
    '',
    '## Hibernate ORM (GNU Lesser General Public License)',
    '',
    `- ${lgpl.map((l) => `\`${l.artifact}\` ${l.version}`).join(' and ')} are included, unmodified, inside the backend archive \`/app/app.jar\` (under \`BOOT-INF/lib/\`).`,
    '- Licence: GNU Lesser General Public License, version 2.1 or later. The text is `LGPL-2.1-hibernate-orm-6.5.3.txt` next to this file (as published with Hibernate ORM 6.5.3) and in the appendix below.',
    '- The libraries are used in ChessProbe, and they and their use are covered by that licence. They come WITHOUT ANY WARRANTY (sections 15 and 16 of the licence). Hibernate\'s own source headers name the licence but no copyright holder; the project is at <https://hibernate.org/orm/>.',
    '- ChessProbe\'s own licence (MIT) lets you modify the application for your own use and reverse engineer it to debug such modifications.',
    `- Source code: ${lgpl.map((l) => `<${l.tree}> and the \`-sources.jar\` next to the jar at <${l.maven}>`).join('; ')}.`,
    `- To run the image with a modified version of one of these libraries: copy the archive out (\`docker cp <container>:/app/app.jar .\`), replace \`BOOT-INF/lib/${core.artifact}-${core.version}.jar\` with your jar **of the same file name, stored uncompressed** (for example \`zip -0 app.jar BOOT-INF/lib/${core.artifact}-${core.version}.jar\`, run from a folder that contains that path), and start the image with your archive over the original (\`docker run -v "$PWD/app.jar:/app/app.jar:ro" ...\`). A compressed nested jar is not loaded: the application fails to start.`,
    '- This was tested on the image built for linux/arm64 on 2026-12-12 with a modified `hibernate-core` jar: the application started with the stored replacement and failed to start with a compressed one. It has not been tested on linux/amd64. The licence asks for the source to be offered from the same place as the image (section 6, option d); the locations above are other places, so the source archives have to accompany an image when it is published (issue #1018).',
    '',
    '## Base images',
    '',
    'The image is built from the base images below, each pinned by digest in `backend/Dockerfile` (a test checks that every one is listed here):',
    '',
    ...bases.flatMap((b) => [`- Runtime: \`${b.image}@${b.digest}\`: ${b.contents}. Source: ${b.sources.map((u) => `<${u}>`).join(', ')}.`]),
    ...builds.flatMap((b) => [`- Build only: \`${b.image}@${b.digest}\`: ${b.contents} Source: ${b.sources.map((u) => `<${u}>`).join(', ')}.`]),
    '',
    'The Eclipse Temurin runtime is under the GNU General Public License, version 2, with the Classpath Exception; the licence and the notices of each of its modules are in `/opt/java/openjdk/legal/` inside the image. The Alpine system is a set of packages, each under its own licence (listed with its version in `alpine-packages.txt` and, with its notices, in `alpine/ALPINE-NOTICES.md`; they include GPL and LGPL programs and libraries such as BusyBox and GnuPG); the build recipe of each Alpine package is in the aports tree of the Alpine release named above, <https://github.com/alpinelinux/aports/tree/v3.23.5> (the installed package may be a later rebuild of that recipe), and the upstream location of the source of each package is its `U:` line in `alpine-packages.txt`. Whether these pointers are enough to satisfy the GPL and LGPL source requirements for a redistributed image is a legal question that has not been settled (issue #1023).',
    '',
  ].join('\n');
}
