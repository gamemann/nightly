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
# Exit 0 = done or nothing to do, 75 = skipped (no GPU box), other = failed. A plan that already ran against the same
# release and tools is not run again (--all runs regardless).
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
ids=$(cut -f1 <<< "$plan" | grep -E '^[A-Za-z0-9_.-]+$' | sort | paste -sd, -) || true
if [[ $all != --all && -z $ids ]]; then echo "captures: every $game weapon is up to date"; exit 0; fi

tag=$(gh_ release view -R "$repo" --json tagName --jq .tagName)
tools_sha=$(gh_ api "repos/$tools_repo/commits/main" --jq .sha)
key=$(printf '%s %s %s' "$tag" "$tools_sha" "$ids" | sha1sum | cut -c1-16)
memo="$work/$game.last"
if [[ $all != --all && -r $memo && $(cat "$memo") == "$key" ]]; then
    echo "captures: $game $tag already tried with these tools, still without a capture: $ids"
    exit 0
fi

name=${repo#*/}
base="$work/$game" tree="$work/$game/$name"
echo "captures: $game from $name $tag"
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
printf '%s %s\n' "$name" "$tag" | put "$tree/.capture_build"
printf '%s\n' "$sim_tag" | put "$tree/addons/gs_sim/bin/.natives-linux-x86_64"

gh_ api "repos/$tools_repo/tarball/$tools_sha" | put "$base/dl/tools.tar.gz"
dev tar -C "$base/tools-src" --strip-components=1 -xzf "$base/dl/tools.tar.gz"
dev mkdir -p "$tree/addons/gs_game/tools" "$tree/tools" "$tree/screenshots/viewmodel"
dev sh -c 'cp "$1"/gs_game_viewmodel* "$1"/gs_game_visual_qa*.sh "$1"/gs_game_import_ready.py "$2"/' sh \
    "$base/tools-src/addons/gs_game/tools" "$tree/addons/gs_game/tools"

if [[ $client == - ]]; then
    dev mkdir -p "$base/game-src"
    gh_ api "repos/$repo/tarball/main" | put "$base/dl/game.tar.gz"
    dev tar -C "$base/game-src" --strip-components=1 -xzf "$base/dl/game.tar.gz"
    dev sh -c 'cp "$1"/viewmodel_capture* "$1"/weapon_lab.gd "$2"/' sh "$base/game-src/tools" "$tree/tools"
else
    n=$(tr ',' '\n' <<< "$ids" | grep -c . || true)
    [[ $all != --all ]] || n=40
    shards=$((n / 10 + 1))
    put "$tree/tools/viewmodel_capture.sh" << EOF
#!/usr/bin/env bash
exec bash addons/gs_game/tools/gs_game_viewmodel_capture.sh --shot tools/viewmodel_capture_shot.sh --game $game --timeout 14400 "\$@"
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

rc=0
bash "$here/assets-captures.sh" "$game" "$tree" $all || rc=$?
# 76: the capture driver found no GPU box, so nothing was tried
if [[ $rc == 75 || $rc == 76 ]]; then echo "captures: no GPU box for $game, skipped"; exit 75; fi
# remember the attempt only when the game really ran, so a broken box or network is retried next time
if dev grep -qE '^(VMCAPTURE|VMSKIP) ' "$tree/screenshots/viewmodel/capture.log" 2> /dev/null; then
    printf '%s\n' "$key" | put "$memo"
fi
[[ $rc != 0 ]] || dev rm -rf "$base"
exit $rc
