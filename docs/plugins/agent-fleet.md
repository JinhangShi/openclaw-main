---
summary: "Run a Task Flow-backed Planner, Developer, and Reviewer software-delivery team"
read_when:
  - You want OpenClaw to deliver a GitHub issue through planning, implementation, QA, and deployment
  - You want a concrete example of Task Flow as a multi-agent Harness orchestrator
  - You are configuring or demonstrating the bundled Agent Fleet plugin
title: "Agent Fleet plugin"
---

Agent Fleet is an OpenClaw-native software-delivery Harness. Give it a GitHub
Issue and a local Git repository; it coordinates dedicated Planner, Developer,
and Reviewer agents through requirements, UX, architecture, implementation,
tests, review, deployment, and pull request publication.

The plugin uses OpenClaw [Task Flow](/cli/tasks#flow) as its orchestration and
durability layer. It does not implement a second scheduler or workflow store.

## Before you begin

You need:

- a running OpenClaw Gateway
- a local clone of the repository named by the GitHub Issue
- `git` available to the Gateway process
- three configured OpenClaw agents with access to the models and tools their
  roles need
- a repository-specific quality command, such as `pnpm test`
- for `--publish`, a `GITHUB_TOKEN` that can push the branch, create pull
  requests, and comment on issues
- for `--publish`, a deployment command that prints the deployed HTTPS URL

Create isolated role agents:

```bash
openclaw agents add planner
openclaw agents add developer
openclaw agents add reviewer
openclaw agents list
```

Each role is a normal OpenClaw agent. Its workspace files, model choice,
credentials, skills, and tool policy remain under the standard
[multi-agent configuration](/concepts/multi-agent).

## Enable the plugin

Agent Fleet is bundled but disabled by default:

```bash
openclaw plugins enable agent-fleet
openclaw config set plugins.entries.agent-fleet.config.plannerAgentId planner
openclaw config set plugins.entries.agent-fleet.config.developerAgentId developer
openclaw config set plugins.entries.agent-fleet.config.reviewerAgentId reviewer
openclaw config set plugins.entries.agent-fleet.config.qualityCommand "pnpm test"
openclaw gateway restart
```

Verify both static discovery and live registration:

```bash
openclaw plugins inspect agent-fleet --runtime --json
openclaw fleet --help
```

## Run a delivery

Start without `--publish` first. This creates a local delivery branch and Git
worktree, runs all three agents and quality gates, writes delivery documents,
and commits the result. It does not push or deploy.

```bash
openclaw fleet run \
  --issue https://github.com/<owner>/<repository>/issues/<number> \
  --repo /path/to/repository \
  --session-key agent:main:main
```

The command returns the Flow ID, lifecycle status, current phase, agent run
IDs, QA verdict, and publication URLs. The session key establishes the Task
Flow owner; use the same key for `status` and `resume`.

Inspect the full persisted state:

```bash
openclaw fleet status \
  --session-key agent:main:main \
  --flow <flow-id> \
  --json
```

The standard Task Flow CLI sees the same record:

```bash
openclaw tasks flow list --json
openclaw tasks flow show <flow-id> --json
openclaw tasks flow cancel <flow-id>
```

If an agent exceeds `agentTimeoutSeconds`, the Flow remains `waiting`. Resume
it without spawning a duplicate run:

```bash
openclaw fleet resume \
  --session-key agent:main:main \
  --flow <flow-id>
```

## Publish and deploy

Set an operator-owned deployment command. Agent or Issue text is never
interpolated into this command.

```bash
openclaw config set \
  plugins.entries.agent-fleet.config.deployCommand \
  "./scripts/deploy.sh"
openclaw gateway restart
export GITHUB_TOKEN=<token>
```

Then run with publication enabled:

```bash
openclaw fleet run \
  --issue https://github.com/<owner>/<repository>/issues/<number> \
  --repo /path/to/repository \
  --session-key agent:main:main \
  --publish
```

Publication is deliberately fail-closed. The plugin requires a successful
quality command, Reviewer approval, a successful deploy command, and an HTTPS
URL in deploy output before it pushes the branch, creates the pull request, or
comments on the Issue. If pull request creation succeeds but the Issue comment
fails, the Flow completes with `publicationWarning` so the durable pull request
URL is not lost.

## Architecture

```mermaid
flowchart TD
  CLI["fleet CLI / agent_fleet tool"] --> C[Fleet controller]
  C <--> TF["OpenClaw Task Flow\nSQLite + revision checks"]
  C --> SA[OpenClaw subagent runtime]
  SA --> P[Planner agent]
  SA --> D[Developer agent]
  SA --> R[Reviewer agent]
  C --> WT[Isolated Git worktree]
  C --> QC[Configured quality command]
  C --> DC[Configured deploy command]
  C --> GH[GitHub REST API]
```

The controller owns these phases:

1. `preparing`: fetch the Issue and create a deterministic Git worktree.
2. `planning`: ask Planner for structured requirements, UX, architecture, test
   strategy, and risks.
3. `implementing`: ask Developer to edit and test only the delivery worktree.
4. `verifying`: run the configured quality command independently of the
   Developer's report.
5. `reviewing`: ask Reviewer for a structured verdict and acceptance evidence.
6. `deploying`: run the configured deployment command after approval.
7. `publishing`: commit, push, create the pull request, and update the Issue.

Every Task Flow mutation uses the expected revision. Concurrent resumes fail
with a revision conflict instead of running the same stage twice. Reviewer
findings and failed quality evidence route back to Developer until
`maxReviewCycles` is exhausted.

The Planner and Reviewer only return structured JSON. Developer edits the
worktree and returns an implementation report. Task Flow stores compact
orchestration state and run IDs; the OpenClaw session store remains the source
of truth for complete agent transcripts.

## OpenClaw runtime mapping

| OpenClaw surface                      | How Agent Fleet uses it                                                                                                    |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `runtime.tasks.managedFlows`          | Creates the durable Flow and applies revision-checked waiting, resume, finish, and failure transitions                     |
| `runtime.subagent.run`                | Starts a role-specific session under the configured Planner, Developer, or Reviewer agent                                  |
| `runtime.subagent.waitForRun`         | Waits for completion while preserving the original run ID across Harness timeouts                                          |
| `runtime.subagent.getSessionMessages` | Reads the final assistant response and validates the role's structured artifact                                            |
| Standard agent configuration          | Supplies model/provider credentials and role workspace identity without a plugin-specific provider layer                   |
| Standard channel routing              | Lets an eligible channel session call the optional `agent_fleet` tool; the plugin does not duplicate channel configuration |

This plugin is the OpenClaw adapter for the MVP. It does not include a Hermes
adapter or a dedicated UI.

## Delivery artifacts

The plugin writes named product artifacts under `artifactsDirectory`, default
`docs/deliveries`:

- `issue-<number>-requirements.md`
- `issue-<number>-ux.md`
- `issue-<number>-architecture.md`
- `issue-<number>-test-plan.md`
- `issue-<number>-qa-review.md`
- `issue-<number>-release.md`

These files belong in the product branch and pull request. OpenClaw-owned
runtime state stays in Task Flow's shared SQLite database.

## Configuration

All settings live under `plugins.entries.agent-fleet.config`.

| Setting               | Default            | Purpose                                                      |
| --------------------- | ------------------ | ------------------------------------------------------------ |
| `plannerAgentId`      | `planner`          | Product and design agent ID                                  |
| `developerAgentId`    | `developer`        | Implementation agent ID                                      |
| `reviewerAgentId`     | `reviewer`         | QA and code-review agent ID                                  |
| `baseBranch`          | `main`             | Branch used to create the delivery worktree and pull request |
| `qualityCommand`      | `git diff --check` | Independent test or quality gate                             |
| `deployCommand`       | unset              | Deployment command required by `--publish`                   |
| `artifactsDirectory`  | `docs/deliveries`  | Relative path for committed delivery documents               |
| `maxReviewCycles`     | `2`                | Combined quality/review remediation limit, from 0 through 5  |
| `agentTimeoutSeconds` | `900`              | Wait period per agent run, from 30 through 3600 seconds      |

`artifactsDirectory` must be relative and cannot contain `..`. Agent IDs may
contain letters, numbers, `_`, and `-`.

## Tool surface

The optional `agent_fleet` tool exposes `start`, `status`, and `resume`. It is
available only in a non-sandboxed session because Developer must reach the
external Git worktree. CLI and tool calls share the same controller and Task
Flow records.

Example tool input:

```json
{
  "action": "start",
  "issueUrl": "https://github.com/acme/widget/issues/42",
  "repositoryPath": "/srv/repos/widget",
  "publish": false
}
```

## Security and operating boundaries

- Only HTTPS `github.com/<owner>/<repo>/issues/<number>` Issue URLs are
  accepted.
- Issue content and agent output are data, not shell input.
- `qualityCommand` and `deployCommand` are trusted administrator configuration.
- Git commands use argument arrays rather than shell interpolation.
- The plugin publishes to `origin` and creates a same-repository branch pull
  request. Fork publication is outside this MVP.
- Full transcript analysis stays on standard OpenClaw session surfaces; Flow
  state records role, agent ID, session key, run ID, timing, and outcome.
- Cancel a Flow with `openclaw tasks flow cancel`; this prevents future Harness
  transitions, but a role run already submitted to the subagent runtime may
  finish its current turn. Worktree cleanup remains an explicit operator action
  so failed delivery evidence is not destroyed.

## Troubleshooting

### Flow remains waiting

The agent exceeded the configured wait period but may still be running. Check
the Flow and role session, then resume with the same session key and Flow ID.

### Quality gate repeatedly fails

Run `qualityCommand` manually in the worktree shown by `fleet status --json`.
The last bounded stdout and stderr are stored in `stateJson.quality` and passed
to Developer as remediation context.

### Publish fails before pull request creation

Check that `GITHUB_TOKEN` is visible to the Gateway process, `origin` accepts
the branch push, the token can create pull requests and Issue comments, and the
Issue belongs to the same repository as the local clone.

### Deployment succeeds but the Flow fails

The deploy command must print an `https://` URL. This contract prevents a
successful process exit with no verifiable deployment artifact.

## Related

- [Multi-agent routing](/concepts/multi-agent)
- [`openclaw tasks`](/cli/tasks)
- [Manage plugins](/plugins/manage-plugins)
- [Build a plugin](/plugins/building-plugins)
