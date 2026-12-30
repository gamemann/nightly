# Orchestra

Open **Automation → Orchestra**. Grant `automation.view` and `admin.orchestra` only to trusted operators. The latter gives global access to all workflows, outputs and workers, including the ability to pass any linked task to a model. Treat it as code execution access. The regular scheduler and existing Claude runs continue independently.

## Start a worker

Install the locked dependencies with `npm ci` on a new checkout and run Nightly bootstrap on the coordinator. Save a private worker JSON file outside the checkout. Keep only the runtimes and tools you intend to offer.

```json
{
  "name": "dev-1",
  "cwd": "/work/repo",
  "caps": ["linux", "project-a"],
  "runtimes": {
    "claude-code": {"kind":"claude-code"},
    "openai": {"kind":"openai"},
    "gemini": {"kind":"gemini"},
    "opencode": {"kind":"opencode"},
    "local": {"kind":"api","url":"http://127.0.0.1:11434/v1/chat/completions"},
    "api": {"kind":"api","url":"https://api.openai.com/v1/chat/completions","keyEnv":"OPENAI_API_KEY"}
  },
  "tools": {
    "check": {"command":["/opt/tools/check"],"description":"Run project checks"},
    "lookup": {
      "command":["/opt/tools/docs-mcp"],
      "method":"search",
      "description":"Search project docs",
      "parameters":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}
    }
  }
}
```

Run from the Nightly root with the same database path as the panel.

```sh
NIGHTLY_DB=/path/to/nightly.db node bin/orchestra-worker.mjs /path/to/worker.json
```

Add `--once` to check for and execute at most one assignment. Each process takes one job at a time. For parallel work, use unique worker names and separate workspaces. Use capability tags to pin agents to the right repository, GPU or software. Tags are operator declarations. Workers check CLI executables and API key presence at startup. They do not test logins or model availability. The runtime field is the profile key. Set models to an array of suggested model IDs for each profile. The `openai` kind runs Codex. Set `bin` to override a CLI executable. Use model IDs supported by each provider. API profiles use Chat Completions and may declare `prices` as a map from model ID to [input USD per million tokens, output USD per million tokens].

For a trusted remote worker, set the top-level `coordinator` array to `["ssh","-T","-o","BatchMode=yes","nightly-coordinator"]`. Configure that SSH alias with a dedicated key restricted on the coordinator to a forced command such as `cd /srv/nightly && NIGHTLY_DB=/data/nightly.db /usr/bin/node bin/orchestra.mjs worker`. Use SSH key restrictions to disable forwarding and PTY. Workers can claim any matching job based on self-reported capabilities. Only enroll fully trusted machines. Job results travel over stdin/stdout. Files stay on each worker.

For the bundled workspace MCP server, use `{"command":["node","/path/to/nightly/lib/orchestra-workspace.mjs"],"method":"files","description":"List workspace files"}`. Its working directory is the worker workspace.

For Gemini CLI, authenticate the worker account before registering the profile. API keys can be provided by the worker service environment. The worker skips API profiles with a missing key variable. Restart the worker after changing profiles or environment variables.

## Plan and run

1. Name the workflow and enter a goal. An optional item key includes its title and body in prompts. Completed workflows append a status note without moving the item.
2. Configure agent profiles and optional skills. Save a template to reuse instructions, agent memory, tools and workflow steps. Saving the same name replaces that template. Memory is manually curated.
3. Generate a plan with the first agent or add steps directly. Generation immediately runs the lead with its normal privileges. Open **Review proposal** to load its proposed steps into the editor. Review all assignments before starting. Plan and execute dispatches a validated proposal automatically and respects any approval steps. The planner receives no managed tools.
4. Select earlier steps as dependencies. Independent steps can run concurrently. Success requires all dependencies to succeed. Failure requires at least one failed dependency. Always waits for every dependency to finish. A failed attempt can retry up to three times. Approval pauses before the first attempt. Cancel stops scheduling and workers abort on their next heartbeat. External side effects may persist.
5. Review attempt outputs and performance in the sidebar. The dashboard shows the latest 30 runs plus all active runs. Step results and combined dependency context each have a 32,000 character limit. Leases renew every 25 seconds and expire after 90 seconds. Each attempt times out after 30 minutes. Retried operations must tolerate duplicate execution.

## Tool boundaries

Managed tools work with API agents, Claude Code and Codex. The CLI adapters request a JSON tool call, run the selected tool and send its result back to the model. Claude Code disables native tools for these calls. Codex uses its read-only sandbox. A command receives JSON on stdin and returns text on stdout. A tool with a method uses MCP over stdio. Each call starts a new process. Use fixed wrappers for integrations such as GitHub, SSH, Godot, browser automation or databases. Validate inputs in the wrapper and scope credentials there. Never provide an unrestricted shell as a managed tool. CLI agents inherit their own configuration and permissions. Isolate worker accounts and environments. The worker config and environment are trusted. Prompts, memory and outputs are stored in SQLite and may be transmitted to the provider. Keep secrets out of them.
