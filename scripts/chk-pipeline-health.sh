#!/usr/bin/env bash
# chk-pipeline-health.sh: is the Nightly pipeline itself healthy? (recurring check; files its findings as one Nightly item)
# Reads `nightly run list --all --json`, `nightly schedule list --json` and `nightly list --all --json`; changes nothing but that one item.
# Flags (one FLAG line each):
#   job-no-ok         an enabled schedule has had no ok run in the last DAYS days (it may never have had one)
#   job-all-findings  a job's last MIN_RUNS runs were all findings or failed: the job is noise or broken, not a signal
#   agent-idle        no run of the Nightly agent schedule did real work (over 5 turns or a minute) in DAYS days (login or hooks broken)
#   agent-quick-exit  the newest 3 agent runs all ended in under a minute (the run starts and dies)
#   run-stuck         a run is still "running" more than STUCK_HOURS hours after it started (a dead runner or an audit that died)
#   item-stale        an in_progress item untouched for STALE_DAYS days
#   item-open-fixed   a queued/review issue or task whose body says the fix landed, untouched for STALE_DAYS days
#   perf-gate-no-baseline  a game ships tools/perf_budget.sh or visual_check.sh with no recorded baseline (PERF_BASELINE_CHECK=0 = off)
# Coverage of games, maps and avatars judged: chk-maps-in-nightly.sh checks the maps; a job-no-ok flag on a schedule whose name
# mentions visual, review, rsi, avatar or map is tagged "(covers games/maps/avatars)", so a judge that never ran is visible here.
#   chk-pipeline-health.sh
#   env: DAYS (default 3), MIN_RUNS (5), STUCK_HOURS (6), STALE_DAYS (14); a value of 0 turns that check off.
#        FILE=1 also files the item chk-pipeline-health-flags itself (default 0: the recurring job chk-xdev.sh files it, like every chk-*.sh).
#        NIGHTLY is the CLI (default: this checkout's).
# Exit 0 healthy, 1 flags, 2 unreadable.
set -u
here=$(cd "$(dirname "$0")/.." && pwd)
export NIGHTLY=${NIGHTLY:-$here/bin/nightly}
export DAYS=${DAYS:-3} MIN_RUNS=${MIN_RUNS:-5} STUCK_HOURS=${STUCK_HOURS:-6} STALE_DAYS=${STALE_DAYS:-14}
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
{ "$NIGHTLY" run list --all --json >"$tmp/runs" && "$NIGHTLY" schedule list --json >"$tmp/sched" \
  && "$NIGHTLY" list --all --json >"$tmp/items"; } 2>"$tmp/err" \
  || { echo "FLAG health-unreadable: nightly CLI failed: $(head -c 200 "$tmp/err")"; exit 2; }
python3 -I - "$tmp" >"$tmp/out" <<'PY'
import json, os, re, sys, datetime as dt
d = sys.argv[1]
L = lambda n: json.load(open(f"{d}/{n}"))
runs, sched, items = L("runs"), L("sched"), L("items")
E = lambda k, dflt: int(os.environ.get(k, dflt))
days, minr, stuck, stale = E("DAYS", 3), E("MIN_RUNS", 5), E("STUCK_HOURS", 6), E("STALE_DAYS", 14)
now = dt.datetime.now(dt.timezone.utc)
def ts(s):
    t = dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
    return t if t.tzinfo else t.replace(tzinfo=dt.timezone.utc)
by = {}
for r in runs:
    by.setdefault(r.get("schedule") or "?", []).append(r)
for v in by.values():
    v.sort(key=lambda r: r["startedAt"], reverse=True)
cover = re.compile(r"visual|review|rsi|avatar|map", re.I)
for s in sched:
    if not s.get("enabled"):
        continue
    n, rs = s["name"], by.get(s["name"], [])
    if days and (now - ts(s["createdAt"])).days >= days and not any(
            r["status"] == "ok" and (now - ts(r["startedAt"])).total_seconds() < days * 86400 for r in rs):
        # a weekly job legitimately has no run in 3 days: only flag when the schedule fired in the window
        fired = s.get("lastFiredAt") and (now - ts(s["lastFiredAt"])).total_seconds() < days * 86400
        if fired or not rs:
            last = next((r for r in rs if r["status"] == "ok"), None)
            tag = " (covers games/maps/avatars)" if cover.search(n) else ""
            print(f"FLAG job-no-ok: {n}{tag}: no ok run in {days} days; last ok " + (last["startedAt"][:16] if last else "never"))
    if minr and n != "Nightly":
        last = [r for r in rs if r["status"] != "running"][:minr]
        if len(last) >= minr and all(r["status"] in ("findings", "failed") for r in last):
            print(f"FLAG job-all-findings: {n}: last {minr} runs all " + "/".join(sorted({r['status'] for r in last})))
agent = by.get("Nightly", [])
if days:
    win = [r for r in agent if (now - ts(r["startedAt"])).total_seconds() < days * 86400 and r["status"] != "running"]
    if not any((r.get("turns") or 0) > 5 or (r.get("minutes") or 0) >= 1 for r in win):
        print(f"FLAG agent-idle: no agent run in {days} days did real work ({len(win)} runs, none over 5 turns / 1 minute)")
    recent = [r for r in agent if r["status"] != "running"][:3]
    if len(recent) == 3 and all((r.get("minutes") or 0) < 1 and (r.get("turns") or 0) <= 5 for r in recent):
        print("FLAG agent-quick-exit: the last 3 agent runs ended in under a minute: " + ", ".join("#%s %s" % (r["id"], r["status"]) for r in recent))
if stuck:
    for r in runs:
        if r["status"] == "running" and (now - ts(r["startedAt"])).total_seconds() > stuck * 3600:
            print(f"FLAG run-stuck: #{r['id']} {r.get('schedule')} running since {r['startedAt'][:16]}")
if stale:
    fixed = re.compile(r"\b(fixed|landed|merged|commit [0-9a-f]{7,})\b", re.I)
    for i in items:
        age = (now - ts(i["updatedAt"])).days
        if age < stale:
            continue
        if i["status"] == "in_progress":
            print(f"FLAG item-stale: {i['key']}: in_progress, untouched {age} days")
        elif i["status"] in ("queue", "review") and i["kind"] in ("issue", "task") and fixed.search(i.get("body") or ""):
            print(f"FLAG item-open-fixed: {i['key']}: {i['status']}, body says the fix landed, untouched {age} days")
PY
# GPU queue: a heavy job or capture that has waited over GPU_WAIT_ALERT_S (gpu.sh queue check, default 900; 0 = off there)
# files a FLAG here. It runs as the GPU user because only that user's /proc shows every agent's jobs (GPU_QUEUE_USER).
# GPU_QUEUE_CHECK=0 skips it. Unreadable (gpu.sh missing, sudo refused) is a flag too, not silence.
if [ "${GPU_QUEUE_CHECK:-1}" = 1 ]; then
    GPU_SH=${GPU_SH:-/home/gamedev/godot/gs-bootstrap/tools/gpu.sh}
    gq=$(timeout 120 sudo -n -u "${GPU_QUEUE_USER:-gamedev}" "$GPU_SH" queue check 2>&1); gqrc=$?
    case $gqrc in
        0) ;;
        1) printf '%s\n' "$gq" | grep '^FLAG' >>"$tmp/out" ;;
        *) echo "FLAG gpu-queue-unreadable: gpu.sh queue check exit $gqrc: $(printf '%s' "$gq" | head -c 200)" >>"$tmp/out" ;;
    esac
fi
# review-health: per review item (state, open weapons, idle days) and per judged pack (good/wrong/unverified, newest verdict
# age). Flags: review-stale (an open review item untouched REVIEW_STALE_DAYS, default 7), verdict-wrong-old (a wrong verdict
# older than WRONG_AGE_DAYS, default 7: nobody re-judged it), judge-none (no judged row holds a good verdict: nothing has
# passed the judge). A day value of 0 turns that flag off; REVIEW_HEALTH=0 skips the block; REVIEW_HEALTH_VERBOSE=1 prints
# the per-item and per-pack INFO table.
if [ "${REVIEW_HEALTH:-1}" = 1 ]; then
    "$NIGHTLY" review list --json >"$tmp/rv" 2>/dev/null && "$NIGHTLY" assets list --json >"$tmp/as" 2>/dev/null \
      && "$NIGHTLY" list --all --json >"$tmp/items2" 2>/dev/null \
      && RVD=${REVIEW_STALE_DAYS:-7} WAD=${WRONG_AGE_DAYS:-7} TMP=$tmp VERB=${REVIEW_HEALTH_VERBOSE:-0} python3 -I - >>"$tmp/out" <<'PY'
import json, os, collections
from datetime import datetime, timezone
t = os.environ["TMP"]; rvd = int(os.environ["RVD"]); wad = int(os.environ["WAD"]); verb = os.environ["VERB"] == "1"
now = datetime.now(timezone.utc)
def ts(x):
    d = datetime.fromisoformat(x.replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
rv = json.load(open(t + "/rv")); assets = json.load(open(t + "/as")); items = {i["key"]: i for i in json.load(open(t + "/items2"))}
rows = []
for r in rv:
    if r["status"] == "done":
        continue
    age = (now - ts(items[r["key"]]["updatedAt"])).days if r["key"] in items else -1
    rows.append("review %-48s %-8s open=%-3s idle=%sd" % (r["key"][:48], r["status"], r["open"], age))
    if rvd and age >= rvd and r["open"]:
        print(f"FLAG review-stale: {r['key']}: {r['open']} weapon(s) not good, untouched {age} days")
packs = collections.defaultdict(collections.Counter); newest = {}
for a in assets:
    v = a["verdict"]
    if not v:
        continue
    packs[a["pack"]][v] += 1
    if v != "unverified" and a.get("auditedAt"):
        newest[a["pack"]] = max(newest.get(a["pack"], ""), a["auditedAt"])
for p in sorted(packs):
    c = packs[p]; n = newest.get(p)
    age = (now - ts(n)).days if n else None
    rows.append("pack   %-40s good=%-4s wrong=%-4s unverified=%-5s newest-audit=%s" % (p[:40], c["good"], c["wrong"], c["unverified"], "never" if age is None else f"{age}d"))
    if wad and c["wrong"] and age is not None and age >= wad:
        print(f"FLAG verdict-wrong-old: {p}: {c['wrong']} wrong verdict(s), newest audit {age} days old, not re-judged")
if assets and not any(a["verdict"] == "good" for a in assets):
    print("FLAG judge-none: no judged asset holds a good verdict (%d unverified): nothing has passed the visual judge" % sum(a["verdict"] == "unverified" for a in assets))
if verb:
    print("\n".join("INFO " + x for x in rows))
PY
fi
# perf-gate baselines: a game that ships a perf gate (tools/perf_budget.sh) or a visual gate (tools/visual_check.sh) needs its
# baseline (tests/perf_budget.json with maps, tests/golden/renderer.txt); without one the gate has nothing to compare and can
# only pass or fail on absolute caps. One FLAG per game and gate (perf-gate-no-baseline). GATE_GAMES_DIR is where the game
# checkouts live (default /home/gamedev/godot, game-*). PERF_BASELINE_CHECK=0 skips the block (a knob, 0 = off).
if [ "${PERF_BASELINE_CHECK:-1}" = 1 ]; then
    gd=${GATE_GAMES_DIR:-/home/gamedev/godot}
    if ! ls -d "$gd"/game-*/ >/dev/null 2>&1; then
        echo "FLAG perf-baseline-unreadable: no game-* checkouts under $gd" >>"$tmp/out"
    else
        for g in "$gd"/game-*/; do
            g=${g%/}; n=${g##*/}
            if [ -e "$g/tools/perf_budget.sh" ] && ! grep -q '"maps"' "$g/tests/perf_budget.json" 2>/dev/null; then
                echo "FLAG perf-gate-no-baseline: $n: tools/perf_budget.sh has no tests/perf_budget.json baseline (record: tools/perf_budget.sh --update)" >>"$tmp/out"
            fi
            if [ -e "$g/tools/visual_check.sh" ] && [ ! -s "$g/tests/golden/renderer.txt" ]; then
                echo "FLAG perf-gate-no-baseline: $n: tools/visual_check.sh has no tests/golden baseline (record: tools/visual_check.sh --update)" >>"$tmp/out"
            fi
        done
    fi
fi
[ -s "$tmp/out" ] || { echo "summary: pipeline healthy"; exit 0; }
cat "$tmp/out"; echo "summary: $(wc -l <"$tmp/out") flag(s)"
if [ "${FILE:-0}" = 1 ]; then
    key=chk-pipeline-health-flags
    "$NIGHTLY" show "$key" >/dev/null 2>&1 || "$NIGHTLY" add --key "$key" --kind issue --by nightly \
        --title "Pipeline health flags (chk-pipeline-health.sh)" --body "Findings arrive as notes from the recurring check scripts/chk-pipeline-health.sh." >/dev/null 2>&1
    "$NIGHTLY" note "$key" --by nightly --file "$tmp/out" >/dev/null 2>&1 || echo "note: could not file $key"
fi
exit 1
