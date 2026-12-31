#!/usr/bin/env bash
# View model captures from a game's latest release, so a broken main branch does not stop them: build a fresh tree from the
# release bundle, add the gs_sim library its REQUIRED_ADDONS.md pins and the current capture tools, then hand it to
# assets-captures.sh (plan, record on a GPU box, copy to the panel, attach).
#   scripts/assets-captures-release.sh <game> <owner/repo> <client scene | - for a game with its own capture script> [--all]
# Environment (host specific, set by the caller):
#   GS_CAPTURE_TOOLS_REPO  owner/repo holding addons/gs_game/tools (required)
#   GS_CAPTURE_SIM_REPO    owner/repo whose releases carry the gs_sim library (required)
#   GS_CAPTURE_GPU         the GPU box router (gpu.sh)
#   GS_CAPTURE_WORK        work folder owned by gamedev (not tmpfs)
#   GS_CAPTURE_ASSETS      optional folder of *.glb/*.jpg the release does not carry, copied into the tree's assets/
#   GS_CAPTURE_LIMIT_S     seconds this whole call may take (3600; it needs at least 900). The run on the box gets what is left
#                          after the queue wait, the import and the copy, so it ends there by itself: a `timeout` around this
#                          script cannot stop gamedev's processes or the box's job
#   GS_CAPTURE_BATCH       weapons per run (8): a run that is cut brings nothing back, so a long plan is done in parts
# Exit 0 = done or nothing to do, 75 = skipped (no GPU box, or too little time left), other = failed. A weapon is captured once
# per release and tools; one whose run failed is tried twice (--all runs regardless).
set -euo pipefail
game=${1:?usage: assets-captures-release.sh <game> <owner/repo> <client scene|-> [--all]}
repo=${2:?missing owner/repo}
client=${3:?missing client scene, or -}
all=${4:-}
[[ $game =~ ^[a-z0-9-]+$ ]] || { echo "bad game id: $game" >&2; exit 2; }
[[ $repo =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || { echo "bad repository: $repo" >&2; exit 2; }
[[ $client == - || $client =~ ^res://[A-Za-z0-9_./-]+\.tscn$ ]] || { echo "bad client scene: $client" >&2; exit 2; }
tools_repo=${GS_CAPTURE_TOOLS_REPO:?set GS_CAPTURE_TOOLS_REPO}
sim_repo=${GS_CAPTURE_SIM_REPO:?set GS_CAPTURE_SIM_REPO}
gpu=${GS_CAPTURE_GPU:-/home/gamedev/godot/gs-bootstrap/tools/gpu.sh}
work=${GS_CAPTURE_WORK:-/home/gamedev/gs-capture}
limit=${GS_CAPTURE_LIMIT_S:-3600}
batch=${GS_CAPTURE_BATCH:-8}
[[ $limit =~ ^[1-9][0-9]*$ && $batch =~ ^[1-9][0-9]*$ ]] || { echo "GS_CAPTURE_LIMIT_S and GS_CAPTURE_BATCH are whole numbers of at least 1" >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
NIGHTLY="${NIGHTLY_ROOT:-/home/core/projects/nightly}/bin/nightly"
[ -r /etc/nightly/remote.env ] && . /etc/nightly/remote.env

gh_() { sudo -n -u core gh "$@"; }
dev() { sudo -n -u gamedev env HOME=/home/gamedev "$@"; }
put() { dev tee "$1" > /dev/null; }
# a new executable: gamedev cannot reopen this user's pipe as /dev/stdin, so create it first and write into it
putx() { dev install -m 755 /dev/null "$1" && put "$1"; }

# a failed plan (an id that is no asset source) must not read as "up to date"
plan=$("$NIGHTLY" assets captures plan "$game")
ids=$(cut -f1 <<< "$plan" | grep -E '^[A-Za-z0-9_.-]+$' | sort -u) || true
if [[ $all != --all && -z $ids ]]; then echo "captures: every $game weapon is up to date"; exit 0; fi

tag=$(gh_ release view -R "$repo" --json tagName --jq .tagName)
# the last change to the tools themselves: any other commit there is no reason to try a weapon again
tools_sha=$(gh_ api "repos/$tools_repo/commits?sha=main&path=addons/gs_game/tools&per_page=1" --jq '.[0].sha')
[[ $tools_sha =~ ^[0-9a-f]{40}$ ]] || { echo "captures: $tools_repo has no capture tools on main" >&2; exit 1; }
# one line per try: "<release>:<tools> <weapon>"; two lines = done with this weapon until the release or the tools change
key="$tag:${tools_sha:0:12}" tried="$work/$game.tried"
if [[ $all != --all ]]; then
    ids=$(awk -v k="$key" '!plan { if ($1 == k) n[$2]++; next } n[$1] < 2 { print n[$1] + 0, $1 }' <(cat "$tried" 2> /dev/null || true) plan=1 <(printf '%s\n' "$ids") | sort -s -n -k1,1 | cut -d' ' -f2 | head -n "$batch")
    if [[ -z $ids ]]; then echo "captures: $game $tag already tried with these tools for every weapon still without a capture"; exit 0; fi
fi
note_try() { { grep "^$key " "$tried" 2> /dev/null || true; sed "s|^|$key |" <<< "$ids"; } | dev sh -c 'cat > "$1.new" && mv "$1.new" "$1"' sh "$tried"; }

name=${repo#*/}
# its own name: gpu.sh keeps one copy per folder name on a box, and other work captures from $name too
base="$work/$game" tree="$work/$game/vmcap-$name"
echo "captures: $game from $name $tag"
# a failed run keeps its log for a look, never its tree
clean() {
    dev cp "$tree/screenshots/viewmodel/capture.log" "$work/$game.log" 2> /dev/null || true
    dev rm -rf "$base"
}
trap clean EXIT
dev rm -rf "$base"
dev mkdir -p "$tree" "$base/dl" "$base/tools-src"
dev ln -s "$gpu" "$base/gpu.sh"

gh_ release download "$tag" -R "$repo" -p '*-bundle.tar.gz' -O - | put "$base/dl/bundle.tar.gz"
dev tar -C "$tree" --strip-components=1 -xzf "$base/dl/bundle.tar.gz"

# the library of the commit the release was built against, not of whatever is newest
pin=$(sed -n 's/^| *`addons\/gs_sim` *|.*| *`\([0-9a-f]\{7,40\}\)` *|.*/\1/p' "$tree/REQUIRED_ADDONS.md" | head -1)
[[ -n $pin ]] || { echo "captures: $name $tag pins no gs_sim commit in REQUIRED_ADDONS.md" >&2; exit 1; }
sim_tag=$(gh_ api --paginate "repos/$sim_repo/tags" --jq '.[] | "\(.commit.sha) \(.name)"' | awk -v p="$pin" 'index($1, p) == 1 && !t {t = $2} END {print t}')
if [[ -z $sim_tag ]]; then
    # a pin between two releases: the oldest release that contains it
    while read -r t; do
        state=$(gh_ api "repos/$sim_repo/compare/$pin...$t" --jq .status) || continue
        if [[ $state == ahead || $state == identical ]]; then sim_tag=$t; break; fi
    done < <(gh_ release list -R "$sim_repo" -L 40 --json tagName --jq '.[].tagName' | sort -V)
fi
[[ -n $sim_tag ]] || { echo "captures: no $sim_repo release contains gs_sim commit $pin" >&2; exit 1; }
gh_ release download "$sim_tag" -R "$sim_repo" -p 'gs_sim-*-linux-x86_64.zip' -O - | put "$base/dl/sim.zip"
dev unzip -q -o "$base/dl/sim.zip" 'addons/gs_sim/*' -d "$tree"
# the manifest names what was recorded from: this release and library, as a bundle has no git history
printf '%s %s%s\n' "$name" "$tag" "${GS_CAPTURE_ASSETS:+ with $(basename "$(dirname "$GS_CAPTURE_ASSETS")") assets}" | put "$tree/.capture_build"
printf '%s\n' "$sim_tag" | put "$tree/addons/gs_sim/bin/.natives-linux-x86_64"

# a release from before gs_audio played into Movie Maker recordings (it saw only the Dummy driver) would be recorded without
# gunshots, footsteps and ambience
sink="$tree/addons/gs_audio/sink/gs_audio_sink.gd"
if dev test -f "$sink"; then
    dev sed -i 's/^\treturn AudioServer.get_driver_name() != "Dummy"$/& or OS.has_feature("movie")/' "$sink"
    dev grep -q 'has_feature("movie")' "$sink" || { echo "captures: $name $tag would be recorded without its sounds (gs_audio_sink.gd changed)" >&2; exit 1; }
fi

gh_ api "repos/$tools_repo/tarball/$tools_sha" | put "$base/dl/tools.tar.gz"
dev tar -C "$base/tools-src" --strip-components=1 -xzf "$base/dl/tools.tar.gz"
dev mkdir -p "$tree/addons/gs_game/tools" "$tree/tools" "$tree/screenshots/viewmodel"
dev sh -c 'cp "$1"/gs_game_viewmodel* "$1"/gs_game_visual_qa*.sh "$1"/gs_game_import_ready.py "$2"/' sh \
    "$base/tools-src/addons/gs_game/tools" "$tree/addons/gs_game/tools"

n=$(grep -c . <<< "$ids" || true)
[[ $all != --all ]] || n=40
if [[ $client == - ]]; then
    dev mkdir -p "$base/game-src"
    gh_ api "repos/$repo/tarball/main" | put "$base/dl/game.tar.gz"
    dev tar -C "$base/game-src" --strip-components=1 -xzf "$base/dl/game.tar.gz"
    dev sh -c 'cp "$1"/viewmodel_capture* "$1"/weapon_lab.gd "$2"/' sh "$base/game-src/tools" "$tree/tools"
    # one game start per shard, so not twelve of them for a few weapons
    dev sed -i "s/VM_SHARDS:-[0-9]*/VM_SHARDS:-$((n < 24 ? (n + 1) / 2 : 12))/" "$tree/tools/viewmodel_capture_shot.sh"
else
    shards=$((n / 10 + 1))
    put "$tree/tools/viewmodel_capture.sh" << EOF
#!/usr/bin/env bash
exec bash addons/gs_game/tools/gs_game_viewmodel_capture.sh --shot tools/viewmodel_capture_shot.sh --game $game "\$@"
EOF
    putx "$tree/tools/viewmodel_capture_shot.sh" << EOF
#!/usr/bin/env bash
# the lab takes weapon ids as --items
args=()
while ((\$#)); do
    case \$1 in
        --only) args+=("--items=\$2"); shift 2 ;;
        *) args+=("\$1"); shift ;;
    esac
done
exec bash "\$(dirname "\$0")/../addons/gs_game/tools/gs_game_viewmodel_shot.sh" --script addons/gs_game/tools/gs_game_viewmodel_lab.gd --shards $shards --timeout 3000 -- --client=$client "\${args[@]}"
EOF
fi

if [[ -n ${GS_CAPTURE_ASSETS:-} ]]; then
    dev mkdir -p "$tree/assets"
    dev sh -c 'cp "$1"/*.glb "$1"/*.jpg "$2"/' sh "$GS_CAPTURE_ASSETS" "$tree/assets"
fi

# the upload replaces the panel's manifest, so start from it: a partial run must keep every other weapon's entry
remote="${NIGHTLY_REMOTE_ROOT:-/home/core/projects/nightly}/data/rsi-assets/captures/$game/manifest.json"
if [[ -n ${NIGHTLY_REMOTE_HOST:-} ]]; then
    sudo -n -u core ssh -i "${NIGHTLY_REMOTE_KEY:-/home/core/.ssh/ph}" -o BatchMode=yes -o StrictHostKeyChecking=accept-new "$NIGHTLY_REMOTE_HOST" "if [ -f '$remote' ]; then cat '$remote'; fi" | put "$tree/screenshots/viewmodel/manifest.json"
elif sudo -n -u core test -f "$remote"; then
    sudo -n -u core cat "$remote" | put "$tree/screenshots/viewmodel/manifest.json"
fi
dev sh -c '[ -s "$1" ] || rm -f "$1"' sh "$tree/screenshots/viewmodel/manifest.json"

# what is left for the box: 300 s for the copy back and to the panel, 900 s for gpu.sh's import, a quarter for its queue
left=$((limit - SECONDS - 300))
import=$((left > 3000 ? 900 : left / 4)) wait=$((left / 4))
run=$((left - wait - import))
if ((run < 300)); then echo "captures: too little time left for $game, skipped"; exit 75; fi
[[ $all == --all ]] || note_try
rc=0
GS_CAPTURE_ONLY=$(paste -sd, - <<< "$ids") GS_CAPTURE_RUN_S=$run GS_CAPTURE_WAIT_S=$((wait / 2)) GS_CAPTURE_IMPORT_S=$import \
    bash "$here/assets-captures.sh" "$game" "$tree" $all || rc=$?
# 76: the capture driver found no GPU box, so nothing was tried
if [[ $rc == 75 || $rc == 76 ]]; then
    if [[ $all != --all ]]; then
        # take this try back: the last line of each weapon
        dev awk -v k="$key" -v ids="$(paste -sd' ' - <<< "$ids")" 'BEGIN { split(ids, a, " "); for (i in a) d[k " " a[i]] = 1 } { l[NR] = $0 } END { for (i = NR; i; i--) if (l[i] in d) { delete d[l[i]]; x[i] = 1 } for (i = 1; i <= NR; i++) if (!(i in x)) print l[i] }' "$tried" | dev sh -c 'cat > "$1.new" && mv "$1.new" "$1"' sh "$tried"
    fi
    echo "captures: no GPU box for $game, skipped"
    exit 75
fi
# the run got to its end with no shard cut or crashed: a weapon it gave no clip is not in this release, so no second try
# (a shard whose weapons are all unknown to the game exits 1 after "0 weapons done")
log="$tree/screenshots/viewmodel/capture.log"
if [[ $all != --all ]] && grep -q '^gs_game_viewmodel_shot.sh: [0-9]* clips' "$log" 2> /dev/null && awk '/^VMSHARD .* exit [1-9]/ && last !~ /^WEAPON_LAB: 0 weapons done/ { bad = 1 } { last = $0 } END { exit bad }' "$log"; then
    note_try
    if grep -q '^gs_game_viewmodel_shot.sh: 0 clips' "$log"; then echo "captures: none of $(paste -sd, - <<< "$ids") is in $game $tag"; exit 0; fi
fi
exit $rc
