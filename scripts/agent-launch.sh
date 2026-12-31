#!/usr/bin/env bash
# Start the run's agent CLI: the prompt arrives on stdin, the answer goes to stdout (the run's log).
# Used by scripts/run.sh, and by a customised runner that only wants the provider handling.
#   agent-launch.sh --check   exit 1 with a message when the provider cannot be started on this box
#
# From the run: NIGHTLY_ROOT, NIGHTLY_RUN_ID, NIGHTLY_PROVIDER, NIGHTLY_MODEL, NIGHTLY_MAX_TURNS.
# Configuration (environment or .env):
#   NIGHTLY_<CLI>_BIN        the binary, CLI = CLAUDE | CODEX | GEMINI | QWEN | OPENCODE
#   NIGHTLY_<CLI>_ARGS       extra arguments for it (e.g. NIGHTLY_CLAUDE_ARGS="--effort high")
#   NIGHTLY_CMD_<PROVIDER>   a command that replaces the above for one provider id (upper case, - as _),
#                            and the only way to run a provider not listed here: it gets the prompt on
#                            stdin and NIGHTLY_MODEL in its environment, e.g.
#                            NIGHTLY_CMD_COPILOT='copilot -p "$(cat)" --allow-all-tools'
#   NIGHTLY_SKIP_PERMISSIONS "0" to run without the CLI's auto-approve flag (default: 1; an
#                            unattended run cannot answer permission prompts)
# Max turns is enforced by Claude Code and Qwen Code only; the other CLIs have no flag for it.
set -euo pipefail

ROOT="${NIGHTLY_ROOT:-$(cd -P "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
PROVIDER="${NIGHTLY_PROVIDER:-claude-code}"
MODEL="${NIGHTLY_MODEL:-}"
MAX_TURNS="${NIGHTLY_MAX_TURNS:-400}"
key=$(printf '%s' "$PROVIDER" | tr 'a-z.-' 'A-Z__')
cmd_var="NIGHTLY_CMD_$key"
CUSTOM_CMD="${!cmd_var:-}"
# FORMAT: how the result is read back; "text" streams straight into the run's log.
case "$PROVIDER" in
  claude-code) CLI=CLAUDE;   FORMAT=claude; AUTO=(--dangerously-skip-permissions) ;;
  openai)      CLI=CODEX;    FORMAT=codex;  AUTO=(--dangerously-bypass-approvals-and-sandbox) ;;
  gemini)      CLI=GEMINI;   FORMAT=gemini; AUTO=(--approval-mode=yolo) ;;
  qwen)        CLI=QWEN;     FORMAT=qwen;   AUTO=(--yolo) ;;
  opencode)    CLI=OPENCODE; FORMAT=text;   AUTO=(--auto) ;;
  *)           CLI="";       FORMAT=text;   AUTO=() ;;
esac
if [ -n "$CUSTOM_CMD" ]; then
  FORMAT=text; AGENT_BIN=bash
elif [ -n "$CLI" ]; then
  bin_var="NIGHTLY_${CLI}_BIN"; args_var="NIGHTLY_${CLI}_ARGS"
  AGENT_BIN="${!bin_var:-${CLI,,}}"
  [ "$CLI" != OPENCODE ] || PATH="$PATH:$HOME/.opencode/bin"
  read -r -a EXTRA_ARGS <<< "${!args_var:-}"
  [ "${NIGHTLY_SKIP_PERMISSIONS:-1}" = "0" ] || EXTRA_ARGS+=("${AUTO[@]}")
else
  echo "Error: no runner for provider \"$PROVIDER\". Set $cmd_var to a command that reads the prompt on stdin."
  exit 1
fi
command -v "$AGENT_BIN" >/dev/null 2>&1 || { echo "Error: $AGENT_BIN is not on PATH (provider $PROVIDER)."; exit 1; }
[ "${1:-}" != "--check" ] || exit 0

PROMPT=$(cat)
RESULT_FILE=$(mktemp -t "nightly-result-${NIGHTLY_RUN_ID:-0}.XXXXXX.json")
trap 'rm -f "$RESULT_FILE"' EXIT
model_args=(); [ -z "$MODEL" ] || model_args=(--model "$MODEL")
status=0
# stderr stays on ours, so it reaches the run's log.
if [ -n "$CUSTOM_CMD" ]; then
  NIGHTLY_MODEL="$MODEL" bash -c "$CUSTOM_CMD" <<< "$PROMPT" || status=$?
else
  case "$PROVIDER" in
    claude-code)
      "$AGENT_BIN" -p "$PROMPT" --output-format json --max-turns "$MAX_TURNS" \
        "${model_args[@]}" "${EXTRA_ARGS[@]}" > "$RESULT_FILE" < /dev/null || status=$? ;;
    openai)
      "$AGENT_BIN" exec --json --skip-git-repo-check "${model_args[@]}" "${EXTRA_ARGS[@]}" - \
        > "$RESULT_FILE" <<< "$PROMPT" || status=$? ;;
    gemini)
      "$AGENT_BIN" -p "$PROMPT" -o json "${model_args[@]}" "${EXTRA_ARGS[@]}" \
        > "$RESULT_FILE" < /dev/null || status=$? ;;
    qwen)
      QWEN_CODE_SUPPRESS_YOLO_WARNING=1 "$AGENT_BIN" -p "$PROMPT" --output-format json \
        --max-session-turns "$MAX_TURNS" "${model_args[@]}" "${EXTRA_ARGS[@]}" > "$RESULT_FILE" < /dev/null || status=$? ;;
    opencode)
      # --standalone: a private server in this run's process group, so Stop ends it too.
      "$AGENT_BIN" run --standalone "${model_args[@]}" "${EXTRA_ARGS[@]}" "$PROMPT" < /dev/null || status=$? ;;
  esac
fi

# The final message goes into the run's log; turns, minutes and cost into its columns.
if [ "$FORMAT" = text ]; then
  echo   # the caller's closing line starts on its own line
else
  node --no-warnings "$ROOT/scripts/run-result.mjs" "$FORMAT" "$RESULT_FILE" || { [ "$status" -ne 0 ] || status=1; }
fi
exit "$status"
