import { mkdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FleetConfig } from "./config.js";
import type {
  CommandEvidence,
  FleetState,
  GitHubIssue,
  PlanArtifact,
  ReviewArtifact,
} from "./contracts.js";
import { GitHubClient } from "./github.js";
import { runConfiguredShellCommand, runProcess, type CommandExecutor } from "./process.js";

export type PreparedWorkspace = {
  sourceRepositoryPath: string;
  worktreePath: string;
  branch: string;
};

export type PublishedDelivery = {
  pullRequestUrl?: string;
  publicationWarning?: string;
};

export interface FleetDeliveryRuntime {
  loadIssue(issueUrl: string): Promise<GitHubIssue>;
  prepareWorkspace(params: {
    repositoryPath: string;
    flowId: string;
    issueNumber: number;
    baseBranch: string;
  }): Promise<PreparedWorkspace>;
  writePlan(worktreePath: string, issue: GitHubIssue, plan: PlanArtifact): Promise<void>;
  runQuality(worktreePath: string): Promise<CommandEvidence>;
  deploy(worktreePath: string, publish: boolean): Promise<string | undefined>;
  writeDeliverySummary(state: FleetState): Promise<void>;
  publish(state: FleetState): Promise<PublishedDelivery>;
}

function bulletList(items: string[]): string {
  return items.length > 0 ? items.map((item) => `- ${item}`).join("\n") : "- None";
}

function artifactDirectory(worktreePath: string, configuredPath: string): string {
  const root = path.resolve(worktreePath);
  const target = path.resolve(root, configuredPath);
  const relative = path.relative(root, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("artifactsDirectory must remain inside the delivery worktree.");
  }
  return target;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function requireSuccessful(evidence: CommandEvidence, action: string): Promise<void> {
  if (evidence.exitCode !== 0) {
    const detail = evidence.stderr.trim() || evidence.stdout.trim();
    throw new Error(`${action} failed: ${detail.slice(0, 1_000)}`);
  }
}

function safeFlowSegment(flowId: string): string {
  return flowId.replace(/[^a-zA-Z0-9_-]/gu, "-").slice(0, 48);
}

function githubRemoteRepository(remote: string): { owner: string; repository: string } | undefined {
  const match =
    /^(?:https:\/\/github\.com\/|git@github\.com:)([^/]+)\/([^/]+?)(?:\.git)?\/?$/iu.exec(
      remote.trim(),
    );
  return match ? { owner: match[1], repository: match[2] } : undefined;
}

function reviewMarkdown(review: ReviewArtifact): string {
  const findings = review.findings.map((finding) => {
    const location = finding.file
      ? ` (${finding.file}${finding.line ? `:${finding.line}` : ""})`
      : "";
    return `- **${finding.severity}**${location}: ${finding.message}`;
  });
  return `# QA review

Verdict: **${review.verdict}**

${review.summary}

## Findings

${findings.length > 0 ? findings.join("\n") : "- None"}

## Acceptance evidence

${bulletList(review.acceptanceEvidence)}

## Tests run

${bulletList(review.testsRun)}
`;
}

export class DefaultFleetDeliveryRuntime implements FleetDeliveryRuntime {
  constructor(
    private readonly config: FleetConfig,
    private readonly execute: CommandExecutor,
    private readonly github = new GitHubClient(),
  ) {}

  loadIssue(issueUrl: string): Promise<GitHubIssue> {
    return this.github.getIssue(issueUrl);
  }

  async prepareWorkspace(params: {
    repositoryPath: string;
    flowId: string;
    issueNumber: number;
    baseBranch: string;
  }): Promise<PreparedWorkspace> {
    const rootEvidence = await runProcess(this.execute, {
      command: "git",
      args: ["-C", params.repositoryPath, "rev-parse", "--show-toplevel"],
      cwd: params.repositoryPath,
    });
    await requireSuccessful(rootEvidence, "Resolve Git repository");
    const sourceRepositoryPath = rootEvidence.stdout.trim();
    const segment = safeFlowSegment(params.flowId);
    const branch = `agent-fleet/issue-${params.issueNumber}-${segment.slice(0, 12)}`;
    const worktreePath = path.join(tmpdir(), "openclaw-agent-fleet", segment);

    // A deterministic path makes a prepare step recoverable after a process restart.
    if (!(await pathExists(path.join(worktreePath, ".git")))) {
      await mkdir(path.dirname(worktreePath), { recursive: true });
      const evidence = await runProcess(this.execute, {
        command: "git",
        args: [
          "-C",
          sourceRepositoryPath,
          "worktree",
          "add",
          "-b",
          branch,
          worktreePath,
          params.baseBranch,
        ],
        cwd: sourceRepositoryPath,
      });
      await requireSuccessful(evidence, "Create delivery worktree");
    }

    return { sourceRepositoryPath, worktreePath, branch };
  }

  async writePlan(worktreePath: string, issue: GitHubIssue, plan: PlanArtifact): Promise<void> {
    const directory = artifactDirectory(worktreePath, this.config.artifactsDirectory);
    await mkdir(directory, { recursive: true });
    const prefix = `issue-${issue.number}`;
    await Promise.all([
      writeFile(
        path.join(directory, `${prefix}-requirements.md`),
        `# ${issue.title}\n\n${plan.summary}\n\n## User stories\n\n${bulletList(plan.userStories)}\n\n## Acceptance criteria\n\n${bulletList(plan.acceptanceCriteria)}\n`,
        "utf8",
      ),
      writeFile(
        path.join(directory, `${prefix}-ux.md`),
        `# UX design\n\n${plan.ux.approach}\n\n## User flow\n\n${bulletList(plan.ux.userFlow)}\n\n## Accessibility\n\n${bulletList(plan.ux.accessibility)}\n`,
        "utf8",
      ),
      writeFile(
        path.join(directory, `${prefix}-architecture.md`),
        `# Architecture\n\n${plan.architecture.approach}\n\n## Components\n\n${bulletList(plan.architecture.components)}\n\n## Decisions\n\n${bulletList(plan.architecture.decisions)}\n\n## Risks\n\n${bulletList(plan.risks)}\n`,
        "utf8",
      ),
      writeFile(
        path.join(directory, `${prefix}-test-plan.md`),
        `# Test plan\n\n${bulletList(plan.testPlan)}\n`,
        "utf8",
      ),
    ]);
  }

  runQuality(worktreePath: string): Promise<CommandEvidence> {
    return runConfiguredShellCommand(this.execute, {
      command: this.config.qualityCommand,
      cwd: worktreePath,
      timeoutMs: this.config.agentTimeoutSeconds * 1_000,
    });
  }

  async deploy(worktreePath: string, publish: boolean): Promise<string | undefined> {
    if (!publish) {
      return undefined;
    }
    if (!this.config.deployCommand) {
      throw new Error("deployCommand must be configured when --publish is enabled.");
    }
    const evidence = await runConfiguredShellCommand(this.execute, {
      command: this.config.deployCommand,
      cwd: worktreePath,
      timeoutMs: this.config.agentTimeoutSeconds * 1_000,
    });
    await requireSuccessful(evidence, "Deploy");
    const url = /https:\/\/[^\s"'<>]+/u.exec(`${evidence.stdout}\n${evidence.stderr}`)?.[0];
    if (!url) {
      throw new Error("Deployment succeeded but did not print an HTTPS deployment URL.");
    }
    return url;
  }

  async writeDeliverySummary(state: FleetState): Promise<void> {
    if (!state.review) {
      throw new Error("Cannot write delivery summary before review.");
    }
    const directory = artifactDirectory(state.worktreePath, this.config.artifactsDirectory);
    await mkdir(directory, { recursive: true });
    const prefix = `issue-${state.issue.number}`;
    await writeFile(
      path.join(directory, `${prefix}-qa-review.md`),
      reviewMarkdown(state.review),
      "utf8",
    );
    await writeFile(
      path.join(directory, `${prefix}-release.md`),
      `# Delivery summary\n\nIssue: ${state.issue.url}\n\nBranch: \`${state.branch}\`\n\nImplementation: ${state.implementation?.summary ?? "Not reported"}\n\nQuality command: \`${state.quality?.command ?? "Not run"}\`\n\nQuality exit code: ${state.quality?.exitCode ?? "n/a"}\n\nDeployment: ${state.deploymentUrl ?? "Not published"}\n`,
      "utf8",
    );
  }

  async publish(state: FleetState): Promise<PublishedDelivery> {
    const add = await runProcess(this.execute, {
      command: "git",
      args: ["-C", state.worktreePath, "add", "--all"],
      cwd: state.worktreePath,
    });
    await requireSuccessful(add, "Stage delivery");
    const status = await runProcess(this.execute, {
      command: "git",
      args: ["-C", state.worktreePath, "status", "--porcelain"],
      cwd: state.worktreePath,
    });
    await requireSuccessful(status, "Inspect delivery status");
    if (status.stdout.trim()) {
      const commit = await runProcess(this.execute, {
        command: "git",
        args: [
          "-C",
          state.worktreePath,
          "commit",
          "-m",
          `feat: deliver issue ${state.issue.number}`,
        ],
        cwd: state.worktreePath,
      });
      await requireSuccessful(commit, "Commit delivery");
    }
    if (!state.publish) {
      return {};
    }

    const remote = await runProcess(this.execute, {
      command: "git",
      args: ["-C", state.worktreePath, "remote", "get-url", "origin"],
      cwd: state.worktreePath,
    });
    await requireSuccessful(remote, "Resolve origin remote");
    const repository = githubRemoteRepository(remote.stdout);
    const expectedRepository = `${state.issue.owner}/${state.issue.repository}`.toLowerCase();
    const actualRepository = repository
      ? `${repository.owner}/${repository.repository}`.toLowerCase()
      : undefined;
    if (actualRepository !== expectedRepository) {
      throw new Error(
        `origin must be the Issue repository (${expectedRepository}); received ${remote.stdout.trim()}.`,
      );
    }

    const push = await runProcess(this.execute, {
      command: "git",
      args: ["-C", state.worktreePath, "push", "--set-upstream", "origin", state.branch],
      cwd: state.worktreePath,
    });
    await requireSuccessful(push, "Push delivery branch");
    const pullRequestUrl = await this.github.createPullRequest({
      issue: state.issue,
      branch: state.branch,
      baseBranch: state.baseBranch,
      body: `## Summary\n\n${state.implementation?.summary ?? state.issue.title}\n\n## Verification\n\n- Quality command: \`${state.quality?.command}\`\n- QA verdict: ${state.review?.verdict}\n- Deployment: ${state.deploymentUrl}\n\nCloses #${state.issue.number}`,
    });
    try {
      await this.github.commentOnIssue(
        state.issue,
        `Agent Fleet delivery completed: ${pullRequestUrl}\n\nDeployment: ${state.deploymentUrl}`,
      );
      return { pullRequestUrl };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { pullRequestUrl, publicationWarning: `Issue comment failed: ${message}` };
    }
  }
}

export { githubRemoteRepository };
