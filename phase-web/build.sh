#!/usr/bin/env bash
# Builds the patched Phase web client. Give it about 6 GB of memory for a few minutes; a small server
# should pull or load the finished image instead of building it.
#
#   ./phase-web/build.sh                                        deck-lotus-phase-web:latest, for this machine
#   IMAGE=registry.example/phase-web:v1 ./phase-web/build.sh --platform linux/amd64 --push
#
# Anything after the script's name goes to `docker buildx build`.
#
# Moving to a newer Phase, all in phase-web/Dockerfile:
#   PHASE_WEB_IMAGE  docker buildx imagetools inspect ghcr.io/phase-rs/phase-web:latest
#   PHASE_COMMIT     the commit in that client's version label (its menu shows it), in full
#   ENGINE_SHA256    printed by the build when it doesn't match
#   CARD_DATA_FILE   "card-data-<hash>.json" in the image's /usr/share/nginx/html/assets/*.js
# Run the phase-server image published with it, so their protocols match.
# An upgraded phase-server keeps its old card data until you delete it; the README says how.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ "${1:-}" = "--help" ]; then sed -n '2,/^set /p' "$0" | sed '$d;s/^# \{0,1\}//'; exit 0; fi
flags=("$@")
case " $* " in *" --push "* | *" --load "* | *" --output "*) ;; *) flags+=(--load) ;; esac
exec docker buildx build -f phase-web/Dockerfile -t "${IMAGE:-deck-lotus-phase-web:latest}" "${flags[@]}" .
