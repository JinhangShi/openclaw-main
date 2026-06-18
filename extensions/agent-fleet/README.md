# Agent Fleet plugin

Agent Fleet is an OpenClaw-native software-delivery Harness. It treats OpenClaw
Task Flow as the orchestration and persistence layer, then delegates product
planning, implementation, and QA to three isolated OpenClaw agents.

## Delivery flow

```mermaid
flowchart LR
  I[GitHub issue] --> P[Planner]
  P --> D[Developer]
  D --> Q[Quality command]
  Q --> R[Reviewer]
  R -->|changes requested| D
  R -->|approved| X[Deploy command]
  X --> G[Commit, push, pull request]
```

Task Flow persists the current phase, optimistic revision, role run IDs, wait
metadata, review count, test evidence, deployment URL, and pull request URL in
OpenClaw's shared SQLite state. The plugin creates a separate Git worktree for
the delivery; it does not add another workflow database or JSON state file.

## OpenClaw runtime integration

| Runtime surface      | MVP integration                                                                                                                           |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Task Flow            | `managedFlows` owns durable phase, revision, wait, completion, failure, and cancellation state                                            |
| Agent sessions       | `subagent.run`, `waitForRun`, and `getSessionMessages` execute roles and parse their structured artifacts                                 |
| Models and providers | Each role uses its normal OpenClaw agent model and auth configuration, including OpenAI or Anthropic                                      |
| Workspaces           | Role identity and `SOUL.md`, `USER.md`, and memory stay in standard isolated agent workspaces; delivery code uses a separate Git worktree |
| Channels             | The optional `agent_fleet` tool can be invoked from an eligible OpenClaw session regardless of the configured message channel             |

This MVP intentionally has no separate UI and no Hermes adapter. The controller
and delivery interfaces are the runtime boundary where a future Hermes adapter
can be added without replacing Task Flow.

## Quick start

Create the three OpenClaw agents, enable the bundled plugin, and configure the
agent IDs:

```bash
openclaw agents add planner
openclaw agents add developer
openclaw agents add reviewer
openclaw plugins enable agent-fleet
openclaw config set plugins.entries.agent-fleet.config.plannerAgentId planner
openclaw config set plugins.entries.agent-fleet.config.developerAgentId developer
openclaw config set plugins.entries.agent-fleet.config.reviewerAgentId reviewer
openclaw config set plugins.entries.agent-fleet.config.qualityCommand "pnpm test"
openclaw gateway restart
```

Run a local delivery without pushing or deploying:

```bash
openclaw fleet run \
  --issue https://github.com/<owner>/<repo>/issues/<number> \
  --repo /path/to/repo \
  --session-key agent:main:main
```

Inspect the same durable flow with either command surface:

```bash
openclaw fleet status --session-key agent:main:main --flow <flow-id> --json
openclaw tasks flow show <flow-id> --json
```

For deployment and GitHub publication, configure `deployCommand`, set
`GITHUB_TOKEN`, and add `--publish`. The deploy command must exit successfully
and print an HTTPS deployment URL.

See [the full Agent Fleet guide](../../docs/plugins/agent-fleet.md) for the
architecture, configuration, artifacts, security boundaries, and demo script.
