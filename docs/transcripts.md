Conversations shows your agent CLI sessions in the panel, and lets you start and continue Claude Code ones.

![Conversations](screenshots/transcripts-list.png)

## Per provider

| Agent CLI | Read | Start and continue | Files read |
| --- | --- | --- | --- |
| Claude Code | yes | yes | `~/.claude/projects/**/*.jsonl` |
| Codex | yes | no | `~/.codex/sessions` |
| Gemini CLI | yes | no | `~/.gemini/tmp` |
| Qwen Code | yes | no | `~/.qwen` |
| OpenCode | JSONL exports only | no | sessions in `opencode.db` count on Usage but are not shown here |

## Pages

| Page | Shows |
| --- | --- |
| `/transcripts` | session list |
| `/transcripts/new` | start a Claude Code conversation |
| `/transcripts/<id>`, `/transcripts/session/<sid>` | one conversation, live while running |
| `/transcripts/agents` | subagent threads with their parent, tools and tokens |

![New conversation](screenshots/transcripts-new.png)

## How it works

| Topic | Detail |
| --- | --- |
| Index, not copy | ids, counts, tokens, tools and byte offsets are stored; message text is read from the session file on demand |
| Ingest | incremental, on the scheduler tick and with `nightly transcript ingest` |
| Roots | only files under `transcriptDirs` are opened |
| Runs | a detached worker runs `claude -p` with stream-JSON input and output, so a run survives a panel restart |
| OS user | `--as USER` or `transcriptsDefaultUser`, through `sudo -n`; that user needs its own `claude` login |
| Credentials | `ANTHROPIC_*` and `CLAUDE_CODE_OAUTH_TOKEN` are removed from the run's environment |
| Fork | continuing a session written in the last 90 seconds forks it, leaving an open editor window alone |
| Live view | server-sent events at `/api/transcripts/stream?id=N` |

## Command line

```sh
bin/nightly transcript list --limit 20
bin/nightly transcript show <id>
bin/nightly transcript start ...
bin/nightly transcript send ...
bin/nightly transcript stop ...
```

Arguments are listed in [cli.md](cli.md#conversations).

## Permissions

| Permission | Allows |
| --- | --- |
| `transcripts.view` | your own conversations |
| `transcripts.viewAll` | everyone's |
| `transcripts.run`, with `nodes.use` | starting and continuing |
| `agents.view` | the agents page |

## Limits

| Limit | Detail |
| --- | --- |
| Tool approval | in the default permission mode a tool that needs approval is denied; there is no live approval prompt |
| New subagent files | found on the next full ingest |

## Settings

| Setting | Meaning |
| --- | --- |
| `transcriptDirs` | where to look; entries may name the provider (`provider=dir`) |
| `transcriptsIdleMinutes` | when a session counts as idle |
| `transcriptsDefaultUser` | OS user for runs |
