#!/usr/bin/env bash
# Push a QA result to the nightly panel (/qa). Runs on the game machine: needs curl and python3.
#   qa-post.sh fuzz   GAME path/to/summary.json
#   qa-post.sh visual GAME path/to/log-with-"visual: N/M maps ok" [diff-dir: *_diff.png and *.mp4 are attached]
#   qa-post.sh suite  GAME path/to/payload.json     (payload in the /api/qa format; kind/game filled in)
#   qa-post.sh perf   GAME path/to/payload.json     (same; summary.metrics = {map:{metric:{value,baseline,budget,cap,status}}}, built by my-game tools/perf_budget.sh --post)
# Env: QA_URL (default $NIGHTLY_PUBLIC_URL, else http://nightly when /etc/nightly/remote.env says the panel is on another host, else http://localhost:3010), QA_USER / QA_PASSWORD if the panel login is on,
#      QA_COMMIT (default: git rev-parse HEAD of the current directory), QA_DRY_RUN=1 (print the payload, post nothing).
set -euo pipefail
[ $# -ge 3 ] || { sed -n 2,9p "$0"; exit 2; }
kind=$1 game=$2 file=$3 dir=${4:-}
local_url=http://localhost:3010; [ -r "${NIGHTLY_REMOTE_FILE:-/etc/nightly/remote.env}" ] && local_url=http://nightly
url=${QA_URL:-${NIGHTLY_PUBLIC_URL:-$local_url}}
commit=${QA_COMMIT:-$(git rev-parse HEAD 2>/dev/null || true)}
body=$(mktemp); jar=$(mktemp); trap 'rm -f "$body" "$jar"' EXIT
python3 -I - "$kind" "$game" "$file" "$dir" "$commit" > "$body" <<'PY'
import base64, glob, json, os, re, sys
kind, game, file, d, commit = sys.argv[1:6]
if kind == "fuzz":
    s = json.load(open(file))
    fails = [{"name": f"{r['map']} seed {r['seed']}", "repro": r.get("repro", ""),
              "reasons": (r.get("reasons") or []) + (r.get("errors") or [])[:5]} for r in s["runs"] if r.get("failed")]
    p = {"summary": {"total": s["pairs"], "failed": s["failed"]}, "failures": fails}
elif kind == "visual":
    txt = open(file, errors="replace").read()
    m = re.findall(r"visual: (\d+)/(\d+) maps ok", txt)
    if not m:
        sys.exit("no 'visual: N/M maps ok' line in " + file)
    ok, tot = int(m[-1][0]), int(m[-1][1])
    # Each "FAIL <map>_<shot> mean=..", "FAIL <map> <shot>: .." or "FAIL <map>: .." line is a reason of the map it names. The longest map name wins
    # (dm_box / dm_box_2); a map that only has such a line ("render failed") is named by it.
    bad = re.findall(r"^map (\S+): FAIL", txt, re.M)
    bad += [b for b in dict.fromkeys(re.findall(r"^FAIL ([^\s:]+): ", txt, re.M)) if b not in bad]
    why = {b: [] for b in bad}
    for line in re.findall(r"^FAIL (.+)", txt, re.M):
        owner = max((b for b in bad if re.match(re.escape(b) + r"[_\s:]", line)), key=len, default=None)
        text = re.sub(r"\s*\(golden \| frame.*", "", line)[:400]
        if owner and text not in why[owner]:
            why[owner].append(text)
    p = {"summary": {"total": tot, "failed": tot - ok}, "failures": [{"name": b, "reasons": why[b][:20]} for b in bad], "attachments": []}
    for png in sorted(glob.glob(os.path.join(d, "*_diff.png")) + glob.glob(os.path.join(d, "*.mp4")) if d else []):
        p["attachments"].append({"name": os.path.basename(png), "data": base64.b64encode(open(png, "rb").read()).decode()})
else:
    p = json.load(open(file))
p.update(kind=kind, game=game)
if commit:
    p.setdefault("commit", commit)
print(json.dumps(p))
PY
[ -z "${QA_DRY_RUN:-}" ] || { cat "$body"; exit 0; }
auth=()
if [ -n "${QA_USER:-}${QA_PASSWORD:-}" ]; then
    curl -fsS -c "$jar" -o /dev/null --data-urlencode "username=${QA_USER:-}" --data-urlencode "password=${QA_PASSWORD:-}" "$url/api/login"
    auth=(-b "$jar")
fi
curl -fsS ${auth[@]+"${auth[@]}"} -H 'content-type: application/json' --data-binary "@$body" "$url/api/qa"
echo
