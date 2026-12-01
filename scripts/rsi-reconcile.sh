#!/usr/bin/env bash
# Close RSI findings whose asset now passes or is gone (nightly rsi reconcile), safely. Idempotent.
#
#   scripts/rsi-reconcile.sh [--db FILE] [--backup-dir DIR] [--dry-run]
#
# 1. WAL-safe online backup (sqlite3 .backup) to DIR/nightly-pre-rsi-reconcile-<UTC>.db, then quick_check.
# 2. nightly rsi reconcile --dry-run: prints what would close.
# 3. Unless --dry-run: applies it, then checks the RsiFinding row count is unchanged (findings are closed, never
#    deleted; each closure adds a history event) and prints the board.
# Restore: stop the panel, copy the backup over FILE, delete FILE-wal and FILE-shm.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DB="${NIGHTLY_DB:-$ROOT/data/nightly.db}"; BACKUP_DIR=""; DRY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --db) DB="$2"; shift 2 ;;
    --backup-dir) BACKUP_DIR="$2"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[ -f "$DB" ] || { echo "no database at $DB" >&2; exit 1; }
BACKUP_DIR="${BACKUP_DIR:-$(dirname "$DB")/backup}"; mkdir -p "$BACKUP_DIR"
BK="$BACKUP_DIR/nightly-pre-rsi-reconcile-$(date -u +%Y%m%dT%H%M%SZ).db"
sqlite3 "$DB" ".backup '$BK'"
[ "$(sqlite3 "$BK" 'PRAGMA quick_check')" = ok ] || { echo "backup failed quick_check: $BK" >&2; exit 1; }
echo "backup: $BK"
N() { NIGHTLY_DB="$DB" node --no-warnings "$ROOT/bin/nightly.mjs" "$@"; }
count() { sqlite3 "$DB" 'SELECT COUNT(*) FROM RsiFinding'; }
open() { sqlite3 "$DB" "SELECT COUNT(*) FROM RsiFinding WHERE status = 'open'"; }
T0=$(count); O0=$(open)
N rsi reconcile --dry-run
[ "$DRY" = 1 ] && { echo "dry run: nothing changed ($O0 open of $T0)"; exit 0; }
N rsi reconcile
T1=$(count); O1=$(open)
[ "$T0" = "$T1" ] || { echo "ROW COUNT CHANGED $T0 -> $T1; restore $BK" >&2; exit 1; }
echo "rows $T0 -> $T1 (unchanged); open $O0 -> $O1"
N rsi board
