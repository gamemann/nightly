#!/usr/bin/env bash
# Hourly, as the user that can read the transcripts (christian): count them here into a scratch DB, ship only the
# counted rows to the host that owns the Nightly DB (bin/nightly forwards `usage import` there). No message text moves.
#   0 * * * * /home/core/projects/nightly/scripts/usage-ship.sh >>$HOME/.cache/nightly-usage/ship.log 2>&1
set -euo pipefail
here=$(cd -P "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
dir=${NIGHTLY_USAGE_SHIP_DIR:-$HOME/.cache/nightly-usage}
src=${NIGHTLY_USAGE_SRC:-$HOME/.claude/projects}
chunk=${NIGHTLY_USAGE_SHIP_CHUNK:-20000}
mkdir -p "$dir"
exec 9>"$dir/lock"
flock -n 9 || { echo "usage-ship: another run holds the lock" >&2; exit 0; }
export NIGHTLY_LOCAL=1 NIGHTLY_DB="$dir/scratch.db"
export NIGHTLY_CLI_TIMEOUT=${NIGHTLY_USAGE_SHIP_TIMEOUT:-10800}   # the CLI kills a call after 60 s by default; the first ingest takes far longer
[ -e "$NIGHTLY_DB" ] || node -e 'const {DatabaseSync}=require("node:sqlite");new DatabaseSync(process.env.NIGHTLY_DB).exec("CREATE TABLE IF NOT EXISTS Setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)")'
wmf=$dir/watermark
wm=$(cat "$wmf" 2>/dev/null || echo 0)
"$here/bin/nightly" usage ingest --dir "$src" --no-ch >/dev/null
rows=$(mktemp "$dir/rows.XXXXXX"); trap 'rm -f "$rows" "$rows".*' EXIT
"$here/bin/nightly" usage export --since "$wm" >"$rows"
new=$(tail -n 1 "$rows" | sed -n 's/.*"ver":\([0-9]*\).*/\1/p')
[ -n "$new" ] || { echo "usage-ship: export gave no watermark" >&2; exit 1; }
head -n -1 "$rows" | split -l "$chunk" - "$rows."
unset NIGHTLY_LOCAL NIGHTLY_DB
export NIGHTLY_CLI_TIMEOUT=900
for c in "$rows".*; do
    [ -e "$c" ] || break
    "$here/bin/nightly" usage import <"$c"
done
echo "$new" >"$wmf"
echo "usage-ship: shipped up to version $new"
