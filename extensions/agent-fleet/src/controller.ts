import { z } from "zod";
import type { OpenClawPluginApi } from "../runtime-api.js";
import type { AgentRole, AgentStart, AgentWaitResult, FleetAgentRuntime } from "./agent-runtime.js";
import type { FleetConfig } from "./config.js";
import {
  fleetStateSchema,
  implementationArtifactSchema,
  parseJsonArtifact,
  planArtifactSchema,
  reviewArtifactSchema,
  type CommandEvidence,
  type FleetAgentRun,
  type FleetState,
  type JsonValue,
} from "./contracts.js";
import type { FleetDeliveryRuntime } from "./delivery.js";
import { buildDeveloperPrompt, buildPlannerPrompt, buildReviewerPrompt } from "./prompts.js";

type BoundTaskFlow = ReturnType<
  NonNullable<OpenClawPluginApi["runtime"]>["tasks"]["managedFlows"]["bindSession"]
>;
type FlowRecord = NonNullable<ReturnType<BoundTaskFlow["tryCreateManaged"]>>;
type MutationResult = ReturnType<BoundTaskFlow["setWaiting"]>;

const waitStateSchema = z.object({
  kind: z.literal("agent_fleet_run"),
  role: z.enum(["planner", "developer", "reviewer"]),
  agentId: z.string().min(1),
  sessionKey: z.string().min(1),
  runId: z.string().min(1).optional(),
  startedAt: z.number().int().nonnegative(),
});

type AgentWaitState = z.infer<typeof waitStateSchema>;

type RoleRunResult =
  | { status: "ok"; flow: FlowRecord; state: FleetState; text: string }
  | { status: "waiting"; flow: FlowRecord; state: FleetState }
  | { status: "error"; flow: FlowRecord; state: FleetState; error: string };

export type FleetControllerResult = {
  flow: FlowRecord;
  state: FleetState;
};

function toJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

function applied(result: MutationResult, action: string): FlowRecord {
  if (!result.applied) {
    throw new Error(`Task Flow ${action} failed: ${result.code}`);
  }
  return result.flow;
}

function persistedState(flow: FlowRecord): FleetState {
  return fleetStateSchema.parse(flow.stateJson);
}

function trimEvidence(evidence: CommandEvidence): CommandEvidence {
  const limit = 12_000;
  return {
    ...evidence,
    stdout: evidence.stdout.slice(-limit),
    stderr: evidence.stderr.slice(-limit),
  };
}

function feedbackFromReview(state: FleetState): string {
  const findings = state.review?.findings ?? [];
  return findings
    .map((finding) => {
      const location = finding.file
        ? `${finding.file}${finding.line ? `:${finding.line}` : ""}: `
        : "";
      return `[${finding.severity}] ${location}${finding.message}`;
    })
    .join("\n");
}

function roleAgentId(state: FleetState, role: AgentRole): string {
  return state.roles[role];
}

function rolePrompt(state: FleetState, role: AgentRole): string {
  switch (role) {
    case "planner":
      return buildPlannerPrompt(state);
    case "developer":
      return buildDeveloperPrompt(state);
    case "reviewer":
      return buildReviewerPrompt(state);
  }
}

export class FleetController {
  constructor(
    private readonly api: OpenClawPluginApi,
    private readonly config: FleetConfig,
    private readonly agents: FleetAgentRuntime,
    private readonly delivery: FleetDeliveryRuntime,
  ) {}

  async start(params: {
    sessionKey: string;
    issueUrl: string;
    repositoryPath: string;
    baseBranch?: string;
    publish?: boolean;
  }): Promise<FleetControllerResult> {
    const issue = await this.delivery.loadIssue(params.issueUrl);
    const state: FleetState = {
      version: 1,
      phase: "preparing",
      issue,
      sourceRepositoryPath: params.repositoryPath,
      worktreePath: "",
      branch: "",
      baseBranch: params.baseBranch ?? this.config.baseBranch,
      publish: params.publish ?? false,
      reviewCycle: 0,
      maxReviewCycles: this.config.maxReviewCycles,
      roles: {
        planner: this.config.plannerAgentId,
        developer: this.config.developerAgentId,
        reviewer: this.config.reviewerAgentId,
      },
      runs: [],
    };
    const taskFlow = this.bind(params.sessionKey);
    const flow = taskFlow.tryCreateManaged({
      controllerId: "agent-fleet",
      goal: `Deliver GitHub issue #${issue.number}: ${issue.title}`,
      status: "running",
      currentStep: state.phase,
      stateJson: toJson(state),
    });
    if (!flow) {
      throw new Error("Task Flow persistence failed.");
    }
    return await this.drive(taskFlow, flow);
  }

  async resume(params: { sessionKey: string; flowId: string }): Promise<FleetControllerResult> {
    const taskFlow = this.bind(params.sessionKey);
    const current = taskFlow.get(params.flowId);
    if (!current || current.syncMode !== "managed" || current.controllerId !== "agent-fleet") {
      throw new Error(`Agent Fleet flow not found: ${params.flowId}`);
    }
    const flow = current as FlowRecord;
    const state = persistedState(flow);
    if (["succeeded", "failed", "cancelled", "lost"].includes(flow.status)) {
      return { flow, state };
    }
    return await this.drive(taskFlow, flow);
  }

  status(params: { sessionKey: string; flowId?: string }): FleetControllerResult {
    const taskFlow = this.bind(params.sessionKey);
    const current = params.flowId ? taskFlow.resolve(params.flowId) : taskFlow.findLatest();
    if (!current || current.syncMode !== "managed" || current.controllerId !== "agent-fleet") {
      throw new Error("No Agent Fleet flow was found for this session.");
    }
    return { flow: current as FlowRecord, state: persistedState(current as FlowRecord) };
  }

  private bind(sessionKey: string): BoundTaskFlow {
    return this.api.runtime.tasks.managedFlows.bindSession({ sessionKey });
  }

  private transition(taskFlow: BoundTaskFlow, flow: FlowRecord, state: FleetState): FlowRecord {
    return applied(
      taskFlow.resume({
        flowId: flow.flowId,
        expectedRevision: flow.revision,
        status: "running",
        currentStep: state.phase,
        stateJson: toJson(state),
      }),
      `transition to ${state.phase}`,
    );
  }

  private fail(
    taskFlow: BoundTaskFlow,
    flow: FlowRecord,
    state: FleetState,
    error: unknown,
  ): FleetControllerResult {
    const message = error instanceof Error ? error.message : String(error);
    const failedState: FleetState = { ...state, phase: "failed", failure: message };
    const failed = applied(
      taskFlow.fail({
        flowId: flow.flowId,
        expectedRevision: flow.revision,
        stateJson: toJson(failedState),
        blockedSummary: message.slice(0, 500),
      }),
      "failure",
    );
    return { flow: failed, state: failedState };
  }

  private async drive(
    taskFlow: BoundTaskFlow,
    initialFlow: FlowRecord,
  ): Promise<FleetControllerResult> {
    let flow = initialFlow;
    let state = persistedState(flow);

    for (let step = 0; step < 30; step += 1) {
      if (flow.cancelRequestedAt) {
        return this.fail(taskFlow, flow, state, "Delivery was cancelled.");
      }
      try {
        switch (state.phase) {
          case "preparing": {
            const workspace = await this.delivery.prepareWorkspace({
              repositoryPath: state.sourceRepositoryPath,
              flowId: flow.flowId,
              issueNumber: state.issue.number,
              baseBranch: state.baseBranch,
            });
            state = { ...state, ...workspace, phase: "planning" };
            flow = this.transition(taskFlow, flow, state);
            break;
          }
          case "planning": {
            const result = await this.runRole(taskFlow, flow, state, "planner");
            if (result.status === "waiting") {
              return result;
            }
            if (result.status === "error") {
              return this.fail(taskFlow, result.flow, result.state, result.error);
            }
            try {
              const plan = parseJsonArtifact(result.text, planArtifactSchema, "Planner agent");
              await this.delivery.writePlan(state.worktreePath, state.issue, plan);
              state = { ...result.state, plan, phase: "implementing" };
              flow = this.transition(taskFlow, result.flow, state);
            } catch (error) {
              return this.fail(taskFlow, result.flow, result.state, error);
            }
            break;
          }
          case "implementing": {
            const result = await this.runRole(taskFlow, flow, state, "developer");
            if (result.status === "waiting") {
              return result;
            }
            if (result.status === "error") {
              return this.fail(taskFlow, result.flow, result.state, result.error);
            }
            try {
              const implementation = parseJsonArtifact(
                result.text,
                implementationArtifactSchema,
                "Developer agent",
              );
              state = {
                ...result.state,
                implementation,
                reviewFeedback: undefined,
                phase: "verifying",
              };
              flow = this.transition(taskFlow, result.flow, state);
            } catch (error) {
              return this.fail(taskFlow, result.flow, result.state, error);
            }
            break;
          }
          case "verifying": {
            const quality = trimEvidence(await this.delivery.runQuality(state.worktreePath));
            if (quality.exitCode !== 0) {
              if (state.reviewCycle >= state.maxReviewCycles) {
                return this.fail(taskFlow, flow, { ...state, quality }, "Quality gate failed.");
              }
              state = {
                ...state,
                quality,
                reviewCycle: state.reviewCycle + 1,
                reviewFeedback: `Quality gate failed.\n${quality.stderr || quality.stdout}`,
                phase: "implementing",
              };
              flow = this.transition(taskFlow, flow, state);
              break;
            }
            state = { ...state, quality, phase: "reviewing" };
            flow = this.transition(taskFlow, flow, state);
            break;
          }
          case "reviewing": {
            const result = await this.runRole(taskFlow, flow, state, "reviewer");
            if (result.status === "waiting") {
              return result;
            }
            if (result.status === "error") {
              return this.fail(taskFlow, result.flow, result.state, result.error);
            }
            try {
              const review = parseJsonArtifact(result.text, reviewArtifactSchema, "Reviewer agent");
              state = { ...result.state, review };
              if (review.verdict === "changes_requested") {
                if (state.reviewCycle >= state.maxReviewCycles) {
                  return this.fail(
                    taskFlow,
                    result.flow,
                    state,
                    "Review changes remained after the maximum remediation cycles.",
                  );
                }
                state = {
                  ...state,
                  reviewCycle: state.reviewCycle + 1,
                  reviewFeedback: feedbackFromReview(state),
                  phase: "implementing",
                };
              } else {
                state = { ...state, phase: "deploying" };
              }
              flow = this.transition(taskFlow, result.flow, state);
            } catch (error) {
              return this.fail(taskFlow, result.flow, result.state, error);
            }
            break;
          }
          case "deploying": {
            const deploymentUrl = await this.delivery.deploy(state.worktreePath, state.publish);
            state = { ...state, deploymentUrl, phase: "publishing" };
            await this.delivery.writeDeliverySummary(state);
            flow = this.transition(taskFlow, flow, state);
            break;
          }
          case "publishing": {
            const published = await this.delivery.publish(state);
            state = {
              ...state,
              pullRequestUrl: published.pullRequestUrl,
              publicationWarning: published.publicationWarning,
              phase: "completed",
            };
            flow = applied(
              taskFlow.finish({
                flowId: flow.flowId,
                expectedRevision: flow.revision,
                stateJson: toJson(state),
              }),
              "completion",
            );
            return { flow, state };
          }
          case "completed":
          case "failed":
            return { flow, state };
        }
      } catch (error) {
        return this.fail(taskFlow, flow, state, error);
      }
    }
    return this.fail(taskFlow, flow, state, "Delivery exceeded the maximum transition count.");
  }

  private async runRole(
    taskFlow: BoundTaskFlow,
    initialFlow: FlowRecord,
    state: FleetState,
    role: AgentRole,
  ): Promise<RoleRunResult> {
    let flow = initialFlow;
    const existingWait = waitStateSchema.safeParse(flow.waitJson);
    let started: AgentStart;

    if (existingWait.success && existingWait.data.role === role && existingWait.data.runId) {
      started = {
        runId: existingWait.data.runId,
        sessionKey: existingWait.data.sessionKey,
        startedAt: existingWait.data.startedAt,
      };
    } else {
      const agentId = roleAgentId(state, role);
      const pendingWait: AgentWaitState = {
        kind: "agent_fleet_run",
        role,
        agentId,
        sessionKey: `pending:${role}`,
        startedAt: Date.now(),
      };
      flow = applied(
        taskFlow.setWaiting({
          flowId: flow.flowId,
          expectedRevision: flow.revision,
          currentStep: `await_${role}`,
          stateJson: toJson(state),
          waitJson: toJson(pendingWait),
        }),
        `wait for ${role}`,
      );
      try {
        started = await this.agents.start({
          flowId: flow.flowId,
          role,
          agentId,
          cycle: state.reviewCycle,
          prompt: rolePrompt(state, role),
        });
      } catch (error) {
        return {
          status: "error",
          flow,
          state,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      const activeWait: AgentWaitState = {
        kind: "agent_fleet_run",
        role,
        agentId,
        ...started,
      };
      flow = applied(
        taskFlow.setWaiting({
          flowId: flow.flowId,
          expectedRevision: flow.revision,
          currentStep: `await_${role}`,
          stateJson: toJson(state),
          waitJson: toJson(activeWait),
        }),
        `record ${role} run`,
      );
    }

    let wait: AgentWaitResult;
    try {
      wait = await this.agents.wait({ runId: started.runId, sessionKey: started.sessionKey });
    } catch (error) {
      wait = {
        status: "error",
        error: error instanceof Error ? error.message : String(error),
        endedAt: Date.now(),
      };
    }
    if (wait.status === "timeout") {
      return { status: "waiting", flow, state };
    }

    const run: FleetAgentRun = {
      role,
      agentId: roleAgentId(state, role),
      sessionKey: started.sessionKey,
      runId: started.runId,
      startedAt: started.startedAt,
      endedAt: wait.endedAt,
      status: wait.status,
      ...(wait.status === "error" ? { error: wait.error } : {}),
    };
    const nextState = { ...state, runs: [...state.runs, run] };
    if (wait.status === "error") {
      return { status: "error", flow, state: nextState, error: wait.error };
    }
    return { status: "ok", flow, state: nextState, text: wait.text };
  }
}
