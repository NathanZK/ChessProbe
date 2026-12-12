#!/usr/bin/env bash
# Smoke checks of the backend image, shared by the `docker` job and the `publish` job of ci.yml, so what is pushed has
# passed the same checks as what was tested (#804, #1018).
# Usage: scripts/smoke-image.sh <image> <expected revision label>
set -eo pipefail
image=${1:?usage: smoke-image.sh <image> <revision>}
revision=${2:?usage: smoke-image.sh <image> <revision>}

docker run --rm --entrypoint java "$image" -version
docker run --rm --entrypoint test "$image" -s /app/app.jar

# The engine answers the UCI handshake and isready, loads the pinned network file and completes a MultiPV search without
# exiting. shortcut: assumes depth 12 finishes within the 6 s sleep; wait for bestmove if it ever flakes.
output=$( (printf "uci\nsetoption name MultiPV value 5\nisready\nposition startpos\neval\ngo depth 12\n"; sleep 6; printf "quit\n") | timeout 60s docker run --rm -i --entrypoint stockfish "$image" )
tail -n 12 <<<"$output"
grep -qx "uciok" <<<"$output"
grep -qx "readyok" <<<"$output"
grep -q "NNUE evaluation using nn-1a298aa575a0.nnue" <<<"$output"
grep -q "^info depth 12 .* multipv 5 " <<<"$output"
grep -q "^bestmove " <<<"$output"

# The image carries its licences, notices and labels.
docker run --rm --entrypoint sh "$image" -c 'for f in THIRD-PARTY-NOTICES.md ChessProbe-LICENSE.txt LGPL-2.1-hibernate-orm-6.5.3.txt alpine-packages.txt alpine-release.txt java-runtime-release.txt stockfish/Copying.txt stockfish/AUTHORS alpine/ALPINE-NOTICES.md; do test -s "/licenses/$f" || { echo "missing /licenses/$f"; exit 1; }; done'
docker run --rm --entrypoint grep "$image" -c "nn-1a298aa575a0.nnue" /licenses/THIRD-PARTY-NOTICES.md
label() { docker image inspect "$image" --format "{{ index .Config.Labels \"$1\" }}"; }
label org.opencontainers.image.revision | grep -Fqx -- "$revision"
label org.opencontainers.image.source | grep -qx "https://github.com/NathanZK/ChessProbe"
label io.github.nathanzk.chessprobe.notices | grep -qx "/licenses/THIRD-PARTY-NOTICES.md"
echo "smoke-image: $image passed"
