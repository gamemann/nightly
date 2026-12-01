#!/usr/bin/env bash
# chk-maps-in-nightly.sh: is every converted map in a *-maps repo on the Nightly assets board? (nightly check, report only)
# A map is worlds/<s>/<s>.json, or maps/<s>/<s>.json with no world of that name (the same convention the scan uses, lib/assets-mapprops.mjs).
# Every repo <GAMES_ROOT>/*-maps with at least one map is compared with the rows of its pack (nightly assets list --pack P --json): a repo with no
# registered pack, or a map with no row, is one FLAG line. Fix: `nightly assets source add <repo> --root <dir>`, then the next rsi-audit.sh run
# (it scans maps by convention and ships them to the panel). The recurring job chk-xdev.sh files the item chk-maps-in-nightly-flags.
#   chk-maps-in-nightly.sh
#   env: GAMES_ROOT (else the parent of BOOTSTRAP_DIR, else /home/gamedev/godot) holds the checkouts; NIGHTLY is the CLI (default: this checkout's).
# Exit 0 = every map is on the board, 1 = a gap, 2 = the check could not run.
set -u
export LC_ALL=C   # sort and comm must agree
here=$(cd "$(dirname "$0")/.." && pwd)
root=${GAMES_ROOT:-${BOOTSTRAP_DIR:+$(dirname "$BOOTSTRAP_DIR")}}; root=${root:-/home/gamedev/godot}
nightly=${NIGHTLY:-$here/bin/nightly}
[ -d "$root" ] || { echo "FLAG maps-unreadable: no checkout directory $root (set GAMES_ROOT)"; exit 2; }
bad=0; seen=' '
for repo in "$root"/*-maps; do
    [ -d "$repo/worlds" ] || [ -d "$repo/maps" ] || continue
    # the pack is named for the repo it was cloned from (a checkout under another directory name still counts for its repo)
    pack=$(git -C "$repo" remote get-url origin 2>/dev/null | sed 's#.*/##; s#\.git$##'); pack=${pack:-$(basename "$repo")}
    case "$seen" in *" $pack "*) continue ;; esac; seen="$seen$pack "
    want=$(python3 -I - "$repo" <<'PY'
import os, sys
r = sys.argv[1]; ids = set()
for d in ('worlds', 'maps'):
    p = os.path.join(r, d)
    if not os.path.isdir(p): continue
    for s in os.listdir(p):
        if os.path.isfile(os.path.join(p, s, s + '.json')): ids.add(s)
print("\n".join(sorted(ids)))
PY
) || { echo "FLAG maps-unreadable: cannot list $repo"; exit 2; }
    [ -n "$want" ] || continue
    have=$("$nightly" assets list --pack "$pack" --json 2>/dev/null | python3 -I -c "import json,sys; print('\n'.join(r['weaponId'] for r in json.load(sys.stdin)))") || { echo "FLAG maps-unreadable: nightly assets list failed for $pack"; exit 2; }
    n=$(echo "$want" | wc -l)
    if [ -z "$have" ]; then echo "FLAG maps-pack-missing: $pack has $n map(s) in the repo and no assets on the board (nightly assets source add $pack --root $repo)"; bad=1; continue; fi
    missing=$(comm -23 <(echo "$want" | LC_ALL=C sort -u) <(echo "$have" | LC_ALL=C sort -u))
    if [ -n "$missing" ]; then
        k=$(echo "$missing" | wc -l)
        echo "FLAG maps-missing: $pack $k of $n map(s) not on the board: $(echo "$missing" | head -8 | tr '\n' ' ')$([ "$k" -gt 8 ] && echo '...')"
        bad=1
    fi
done
exit $bad
