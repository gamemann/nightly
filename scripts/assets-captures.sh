#!/usr/bin/env bash
# In-game view model captures, on the audit host: ask the panel which weapons have no capture or changed since theirs, record
# those in the game on a GPU box (gs-game docs/viewmodel-capture.md), copy the clips to the panel and attach them.
#   scripts/assets-captures.sh <game> <game checkout> [--all]
# The checkout is one the capture runs in as gamedev; its screenshots/viewmodel/ keeps the clips of every earlier run.
set -euo pipefail
game=${1:?usage: assets-captures.sh <game> <game checkout> [--all]}
checkout=${2:?usage: assets-captures.sh <game> <game checkout> [--all]}
all=${3:-}
[[ $game =~ ^[a-z0-9-]+$ ]] || { echo "bad game id: $game" >&2; exit 2; }
NIGHTLY="${NIGHTLY_ROOT:-/home/core/projects/nightly}/bin/nightly"
[ -r /etc/nightly/remote.env ] && . /etc/nightly/remote.env

only=()
if [[ $all != --all ]]; then
    plan=$("$NIGHTLY" assets captures plan "$game")
    ids=$(cut -f1 <<< "$plan" | grep -E '^[A-Za-z0-9_.-]+$' | paste -sd, -) || true
    [[ -n $ids ]] || { echo "captures: every $game weapon is up to date"; exit 0; }
    only=(--only "$ids")
fi
rc=0
(cd "$checkout" && sudo -n -u gamedev env HOME=/home/gamedev bash tools/viewmodel_capture.sh "${only[@]}") || rc=$?
out="$checkout/screenshots/viewmodel"
[[ -r $out/manifest.json ]] || { echo "captures: no manifest in $out (capture exit $rc)" >&2; exit 1; }

dest="${NIGHTLY_REMOTE_ROOT:-/home/core/projects/nightly}/data/rsi-assets/captures/$game"
pack() { sudo -n -u gamedev tar -C "$out" -cf - manifest.json $(cd "$out" && find . -mindepth 2 -name '*.mp4' | sed 's|^\./||'); }
if [[ -n ${NIGHTLY_REMOTE_HOST:-} ]]; then
    pack | sudo -n -u core ssh -i "${NIGHTLY_REMOTE_KEY:-/home/core/.ssh/ph}" -o BatchMode=yes -o StrictHostKeyChecking=accept-new "$NIGHTLY_REMOTE_HOST" "mkdir -p '$dest' && tar -C '$dest' -xf -"
else
    sudo -n -u core mkdir -p "$dest"
    pack | sudo -n -u core tar -C "$dest" -xf -
fi
"$NIGHTLY" assets captures attach
exit $rc
