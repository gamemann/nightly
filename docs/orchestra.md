Orchestra runs multi-agent workflows in which each step can use a different model or CLI, on one machine or several workers.

![Orchestra editor](screenshots/orchestra-editor.png)

Open `/automation/orchestra`. It needs `automation.view` and `admin.orchestra`. The second gives access to every workflow, output and worker, including passing any task to a model, so treat it as code execution access. Schedules and ordinary runs are separate and keep going.

![Orchestra](gifs/orchestra.gif)

## Runtimes

| Kind | Runs | Managed tools |
| --- | --- | --- |
| `claude-code` | Claude Code CLI | yes |
| `openai` | `codex exec --json` | yes |
| `gemini` | Gemini CLI | no |
| `opencode` | `opencode run --format json` | no |
| `api` | any OpenAI-style Chat Completions endpoint, hosted or local | yes |

There is no Qwen runtime. An agent on `gemini` or `opencode` that asks for managed tools is rejected.

## Start a worker

Write a private JSON file outside the checkout, listing only the runtimes and tools you mean to offer.

```json
{
  "name": "dev-1",
  "cwd": "/work/repo",
  "caps": ["linux", "project-a"],
  "runtimes": {
    "claude-code": {"kind": "claude-code"},
    "openai": {"kind": "openai"},
    "local": {"kind": "api", "url": "http://127.0.0.1:11434/v1/chat/completions"},
    "api": {"kind": "api", "url": "https://api.openai.com/v1/chat/completions", "keyEnv": "OPENAI_API_KEY"}
  },
  "tools": {
    "check": {"command": ["/opt/tools/check"], "description": "Run project checks"},
    "files": {"command": ["node", "/path/to/nightly/lib/orchestra-workspace.mjs"], "method": "files", "description": "List workspace files"}
  }
}
```

```sh
NIGHTLY_DB=/path/to/nightly.db node bin/orchestra-worker.mjs /path/to/worker.json          # add --once for one job
```

| Worker key | Meaning |
| --- | --- |
| `name`, `cwd` | unique name and workspace; one job at a time per process |
| `caps` | tags that pin agents to a repository, GPU or program; your own declaration |
| `runtimes` | profiles by name, with optional `models`, `bin`, `keyEnv` and `prices` (USD per million input and output tokens) |
| `tools` | named commands; with `method`, an MCP server over stdio |
| `coordinator` | command that reaches a remote coordinator |

Workers check that CLIs and API key variables exist, not that logins or models work. Restart a worker after changing its profile.

### Remote workers

Set `coordinator` to `["ssh","-T","-o","BatchMode=yes","nightly-coordinator"]`. On the coordinator, give that key a forced command such as `cd /srv/nightly && NIGHTLY_DB=/data/nightly.db node bin/orchestra.mjs worker`, with forwarding and PTY disabled. Workers claim any job matching the capabilities they report, so enroll only machines you fully trust.

## Plan and run

| Step | What happens |
| --- | --- |
| Define | name, goal, optional item key, agents and skills; save it as a template |
| Plan | the first agent proposes steps without tools; load the proposal and review it |
| Delegate | plan and execute in one go, keeping approval steps |
| Dependencies | `success`, `failure` or `always`; independent steps run in parallel |
| Approval | pauses a step before its first attempt |
| Retries | 0 to 3 per step |
| Cancel | stops scheduling; workers abort at their next heartbeat, side effects may remain |
| Finish | a note is added to the linked item; the item is not moved |

![Orchestra run](screenshots/orchestra-run.png)

## Limits

| Limit | Value |
| --- | --- |
| Agents, steps | 24, 32 |
| Goal length | 8000 characters |
| Step output and dependency context | 32000 characters |
| Lease, heartbeat | 90 s, 25 s |
| Attempt timeout | 30 minutes |
| Runs listed | latest 30 plus all active |

Retried work must tolerate running twice.

## Tool boundaries

| Rule | Detail |
| --- | --- |
| Managed calls | a CLI agent asks for a tool as JSON; the worker runs it and returns the result |
| Native tools | Claude Code has them disabled and Codex runs in a read-only sandbox for these calls |
| Command tools | JSON on stdin, text on stdout, a new process per call |
| Wrappers | wrap GitHub, SSH or database access in fixed scripts that validate input; never offer a shell |
| Trust | CLIs keep their own configuration, so isolate worker accounts |
| Data | prompts, memory and outputs are stored in SQLite and sent to the provider; keep secrets out |
