import type { Command } from "commander";
import type { FleetController } from "./controller.js";
import { summarizeFleetResult } from "./presentation.js";

function print(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function registerFleetCli(params: { program: Command; controller: FleetController }): void {
  const fleet = params.program
    .command("fleet")
    .description("Run and inspect the Agent Fleet software-delivery harness");

  fleet
    .command("run")
    .requiredOption("--issue <url>", "GitHub issue URL")
    .requiredOption("--repo <path>", "local Git repository path")
    .requiredOption("--session-key <key>", "OpenClaw session that owns the Task Flow")
    .option("--base <branch>", "base branch")
    .option("--publish", "push, deploy, open a pull request, and comment on the issue")
    .action(
      async (options: {
        issue: string;
        repo: string;
        sessionKey: string;
        base?: string;
        publish?: boolean;
      }) => {
        const result = await params.controller.start({
          sessionKey: options.sessionKey,
          issueUrl: options.issue,
          repositoryPath: options.repo,
          ...(options.base ? { baseBranch: options.base } : {}),
          publish: options.publish ?? false,
        });
        print(summarizeFleetResult(result));
      },
    );

  fleet
    .command("status")
    .requiredOption("--session-key <key>", "OpenClaw session that owns the Task Flow")
    .option("--flow <id>", "flow id or unique prefix; defaults to the latest flow")
    .option("--json", "include the complete persisted delivery state")
    .action((options: { sessionKey: string; flow?: string; json?: boolean }) => {
      const result = params.controller.status({
        sessionKey: options.sessionKey,
        ...(options.flow ? { flowId: options.flow } : {}),
      });
      print(options.json ? result : summarizeFleetResult(result));
    });

  fleet
    .command("resume")
    .requiredOption("--session-key <key>", "OpenClaw session that owns the Task Flow")
    .requiredOption("--flow <id>", "flow id")
    .action(async (options: { sessionKey: string; flow: string }) => {
      const result = await params.controller.resume({
        sessionKey: options.sessionKey,
        flowId: options.flow,
      });
      print(summarizeFleetResult(result));
    });
}
