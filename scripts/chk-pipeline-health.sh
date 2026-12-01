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
[ -s "$tmp/out" ] || { echo "summary: pipeline healthy"; exit 0; }
cat "$tmp/out"; echo "summary: $(wc -l <"$tmp/out") flag(s)"
if [ "${FILE:-0}" = 1 ]; then
    key=chk-pipeline-health-flags
    "$NIGHTLY" show "$key" >/dev/null 2>&1 || "$NIGHTLY" add --key "$key" --kind issue --by nightly \
        --title "Pipeline health flags (chk-pipeline-health.sh)" --body "Findings arrive as notes from the recurring check scripts/chk-pipeline-health.sh." >/dev/null 2>&1
    "$NIGHTLY" note "$key" --by nightly --file "$tmp/out" >/dev/null 2>&1 || echo "note: could not file $key"
fi
exit 1
