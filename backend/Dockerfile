# The build context is the repository root (`docker build -f backend/Dockerfile .`): the image carries the licences and
# notices in /licenses, which are generated from licenses/ and the repository's LICENSE (#1018). backend/Dockerfile.dockerignore
# keeps everything else out of the context.

# Stockfish stage: the engine is built from the release tag, so the image does not depend on a package repository that
# drops old versions, or on an official binary that is linked against glibc and does not run on this Alpine (musl) system.
# The commit and the network file are checked against licenses/policy.json by licenses/test/docker.test.mjs.
# Pin base image to specific digest for reproducible builds and security auditing
FROM eclipse-temurin:21-jdk-alpine@sha256:1ff763083f2993d57d0bf374ab10bb3e2cb873af6c13a04458ebbd3e0337dc76 AS stockfish
ARG STOCKFISH_TAG=sf_19
ARG STOCKFISH_COMMIT=edb0d9db6731067ec50ce619ff372b463bc4dd5d
ARG STOCKFISH_NET_SHA256=1a298aa575a085434d29027978dc36867fe9c5bcea9376654b7a8eba1e52dfc2
RUN apk add --no-cache g++ make git curl
WORKDIR /stockfish
RUN git clone --depth 1 --branch "$STOCKFISH_TAG" https://github.com/official-stockfish/Stockfish.git . \
    && test "$(git rev-parse HEAD)" = "$STOCKFISH_COMMIT"
WORKDIR /stockfish/src
# The "universal" architectures build every CPU variant into one binary that picks the fastest at start-up, as the official release assets do,
# so the image runs on any host CPU without the slow generic baseline.
# The published image is linux/arm64 only. The x86_64 case exists only so the test-only fullstack-e2e workflow, which builds this file on an
# amd64 runner, keeps working; it is not a published or validated distribution target.
# `make net` downloads the network file named in evaluate.h and checks it against that name; the full hash is checked here too.
RUN case "$(uname -m)" in aarch64) arch=arm64-universal ;; x86_64) arch=x86-64-universal ;; *) echo "unsupported architecture $(uname -m)"; exit 1 ;; esac \
    && make -j"$(nproc)" net \
    && net="$(grep -oE 'nn-[0-9a-f]{12}\.nnue' evaluate.h | head -1)" \
    && echo "$STOCKFISH_NET_SHA256  $net" | sha256sum -c - \
    && make -j"$(nproc)" build ARCH="$arch" COMP=gcc \
    && strip stockfish \
    && printf 'uci\nquit\n' | ./stockfish | grep -q uciok

# Builder stage
# Pin base image to specific digest for reproducible builds and security auditing
FROM eclipse-temurin:21-jdk-alpine@sha256:1ff763083f2993d57d0bf374ab10bb3e2cb873af6c13a04458ebbd3e0337dc76 AS builder
WORKDIR /app

# Copy only dependency definition files first — this layer is cached
# as long as gradle wrapper and build files don't change
COPY backend/gradle gradle
COPY backend/gradlew .
COPY backend/build.gradle.kts .
COPY backend/settings.gradle.kts .
RUN chmod +x gradlew

# Download dependencies — cached as long as build.gradle.kts doesn't change
RUN ./gradlew dependencies --no-daemon

# Copy source — cache only invalidates from here on source changes
COPY backend/src src
RUN ./gradlew bootJar -x test --no-daemon

# Runtime base: the Java runtime, the C++ runtime Stockfish links, the engine and the backend jar. The notices below are
# generated from this stage's own jar and package database, then added to the final image.
# Pin base image to specific digest for reproducible builds and security auditing
FROM eclipse-temurin:21-jre-alpine@sha256:3f08b13888f595cc49edabea7250ba69499ba25602b267da591720769400e08c AS runtime
WORKDIR /app
# libstdc++ (with libgcc) is the C++ runtime the Stockfish binary links.
RUN apk add --no-cache libstdc++
COPY --from=stockfish /stockfish/src/stockfish /usr/local/bin/stockfish
COPY --from=builder /app/build/libs/*.jar app.jar

# Notices stage: the third-party notices are generated from the jar this build produced and from the package database of
# the runtime stage, so they describe what the image runs. The build fails if the jar holds a library that
# licenses/policy.json does not account for, or if an installed Alpine package, version or licence identifier is not
# covered by licenses/alpine.json (licences, texts and upstream notices).
# Pin base image to specific digest for reproducible builds and security auditing
FROM node:22-alpine@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS notices
WORKDIR /repo
COPY licenses licenses
COPY --from=builder /app/build/libs/*.jar /tmp/backend.jar
RUN mkdir -p /out/stockfish \
    && node licenses/build-notices.mjs --jar=/tmp/backend.jar --profile=docker --out=/out/THIRD-PARTY-NOTICES.md \
    && cp licenses/texts/LGPL-2.1-hibernate-orm-6.5.3.txt /out/
COPY --from=runtime /lib/apk/db/installed /tmp/installed
RUN node licenses/build-alpine-notices.mjs --apk-db=/tmp/installed --out=/out/alpine
COPY LICENSE /out/ChessProbe-LICENSE.txt
COPY --from=stockfish /stockfish/Copying.txt /stockfish/AUTHORS /out/stockfish/

# Final image
FROM runtime
COPY --from=notices /out /licenses
# What the finished image contains, copied from the image itself so the notices cannot drift from it.
RUN cp /lib/apk/db/installed /licenses/alpine-packages.txt \
    && cp /etc/alpine-release /licenses/alpine-release.txt \
    && cp /opt/java/openjdk/release /licenses/java-runtime-release.txt
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "app.jar"]

# Last, so a new revision changes only these labels.
ARG VCS_REF=unknown
LABEL org.opencontainers.image.source="https://github.com/NathanZK/ChessProbe" \
      org.opencontainers.image.revision="$VCS_REF" \
      org.opencontainers.image.documentation="https://github.com/NathanZK/ChessProbe/blob/main/licenses/README.md" \
      io.github.nathanzk.chessprobe.notices="/licenses/THIRD-PARTY-NOTICES.md" \
      org.opencontainers.image.description="ChessProbe backend. Licences and third-party notices are in /licenses inside the image."
