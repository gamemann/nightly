Nightly works with several AI coding tools. This page says, per provider, what works today and what is still specific to Claude.

## Support by feature

| Feature | Claude Code | Codex (`openai`) | Gemini CLI | Qwen Code | OpenCode |
| --- | --- | --- | --- | --- | --- |
| Scheduled runs (`scripts/run.sh`) | yes | yes | yes | yes | yes |
| Max turns enforced | yes | no | no | yes | no |
| Turns and cost read back from the run | yes | turns only | no | where reported | no (plain text) |
| Plan-usage gate before a run | yes | no | no | no | no |
| Several accounts with switching | yes | no | no | no | no |
| Read conversations in the panel | yes | yes | yes | yes | JSONL exports only |
| Start, resume, send, stop from the panel or CLI | yes | no | no | no | no |
| Token usage on the Usage pages | yes | when the session logs it | yes | yes | yes, including `opencode.db` |
| Orchestra agents | yes | yes | yes | no | yes |
| Orchestra managed tools | yes | yes | no | no | no |

Orchestra also has an `api` runtime for OpenAI-style chat completion endpoints. See [orchestra.md](orchestra.md).

## Ids and data locations

The registry is `lib/providers.mjs`. The panel keeps display fields in `src/lib/providers.ts`.

| Id | Aliases | Command | Sessions read from |
| --- | --- | --- | --- |
| `claude-code` (default) | `claude`, `anthropic` | `claude` | `~/.claude/projects` |
| `openai` | `codex`, `openai-codex` | `codex` | `~/.codex/sessions` |
| `gemini` | `gemini-cli`, `google` | `gemini` | `~/.gemini/tmp` |
| `qwen` | `qwen-code` | `qwen` | `~/.qwen/tmp`, `~/.qwen/projects` |
| `opencode` | | `opencode` | `~/.local/share/opencode`, `~/.config/opencode` |

Any other short slug is accepted as a generic provider. Its usage shows as not reported unless a parser recognises its files.

Extra directories go in the `usageDirs` and `transcriptDirs` settings as `dir`, `provider=dir` or `provider:dir`.

## Choosing a provider for a schedule

Each schedule has a provider and a model. An empty model means the CLI's own default.

```sh
bin/nightly schedule add night --cron "0 2 * * *" --prompt nightly.md --provider codex --model gpt-5-codex
```

The panel has the same two fields under Automation, Schedules. Each run records the provider and model it used.

## Runner variables

`scripts/run.sh` starts each CLI through `scripts/agent-launch.sh`, which reads these.

| Variable | Use |
| --- | --- |
| `NIGHTLY_<CLI>_BIN` | binary to run; `<CLI>` is `CLAUDE`, `CODEX`, `GEMINI`, `QWEN` or `OPENCODE` |
| `NIGHTLY_<CLI>_ARGS` | extra arguments for that CLI |
| `NIGHTLY_CMD_<PROVIDER>` | replaces the launch for one provider id (upper case, `-` as `_`); gets the prompt on stdin and `NIGHTLY_MODEL` |
| `NIGHTLY_SKIP_PERMISSIONS` | `0` runs without the CLI's auto-approve flag |

`NIGHTLY_CMD_<PROVIDER>` is the only way to run a provider that is not in the table above.

An unattended run cannot answer permission prompts, so auto-approve is on by default. Only run agents on a machine and a workspace where that is acceptable.

## Claude-only parts

- `scripts/claude-usage.sh` reads Claude plan limits. Settings `usageMaxFiveHour` and `usageMaxWeekly` apply to it.
- `scripts/claude-acct` and `nightly account` switch between Claude logins.
- The conversation composer (start, resume, send) runs `claude -p`.
- Other providers need their own login for the OS user that runs them.
