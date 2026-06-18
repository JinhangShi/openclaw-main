import { describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../runtime-api.js";
import type { AgentRole, AgentStart, AgentWaitResult, FleetAgentRuntime } from "./agent-runtime.js";
import { resolveFleetConfig } from "./config.js";
import type { JsonValue } from "./contracts.js";
import { FleetController } from "./controller.js";
import type { FleetDeliveryRuntime } from "./delivery.js";

const issue = {
  owner: "acme",
  repository: "widget",
  number: 42,
  title: "Add delivery status",
  body: "Show the current delivery status.",
  url: "https://github.com/acme/widget/issues/42",
};

const plan = JSON.stringify({
  summary: "Add a visible status.",
  userStories: ["As a user, I can see delivery status."],
  acceptanceCriteria: ["The current status is visible."],
  ux: {
    approach: "Show a status label.",
    userFlow: ["Open the delivery page."],
    accessibility: ["Expose status text."],
  },
  architecture: {
    approach: "Render existing state.",
    components: ["StatusLabel"],
    decisions: ["Reuse the delivery model."],
  },
  testPlan: ["Test status rendering."],
  risks: [],
});

const implementation = JSON.stringify({
  summary: "Implemented the status label.",
  changedFiles: ["src/status.ts"],
  testsRun: ["pnpm test src/status.test.ts"],
  notes: [],
});

const approved = JSON.stringify({
  verdict: "approved",
  summary: "Acceptance criteria are covered.",
  findings: [],
  acceptanceEvidence: ["Status test passes."],
  testsRun: ["pnpm test src/status.test.ts"],
});

const changesRequested = JSON.stringify({
  verdict: "changes_requested",
  summary: "Missing an empty-state test.",
  findings: [
    {
      severity: "medium",
      file: "src/status.test.ts",
      line: 12,
      message: "Add empty-state coverage.",
    },
  ],
  acceptanceEvidence: [],
  testsRun: ["pnpm test src/status.test.ts"],
});

type TestFlow = {
  flowId: string;
  syncMode: "managed";
  ownerKey: string;
  controllerId: string;
  revision: number;
  status: string;
  notifyPolicy: string;
  goal: string;
  currentStep?: string;
  stateJson?: JsonValue;
  waitJson?: JsonValue;
  createdAt: number;
  updatedAt: number;
  endedAt?: number;
};

function createApi() {
  let flow: TestFlow | undefined;
  const update = (params: Record<string, unknown>, status: string, clearWait = false) => {
    if (!flow || params.expectedRevision !== flow.revision) {
      return { applied: false, code: "revision_conflict" };
    }
    flow = {
      ...flow,
      revision: flow.revision + 1,
      status,
      updatedAt: Date.now(),
      ...(typeof params.currentStep === "string" ? { currentStep: params.currentStep } : {}),
      ...(params.stateJson !== undefined ? { stateJson: params.stateJson as JsonValue } : {}),
      ...(clearWait
        ? { waitJson: undefined }
        : params.waitJson !== undefined
          ? { waitJson: params.waitJson as JsonValue }
          : {}),
      ...(["succeeded", "failed"].includes(status) ? { endedAt: Date.now() } : {}),
    };
    return { applied: true, flow };
  };
  const bound = {
    tryCreateManaged(params: Record<string, unknown>) {
      flow = {
        flowId: "flow-1",
        syncMode: "managed",
        ownerKey: "agent:main:main",
        controllerId: String(params.controllerId),
        revision: 0,
        status: String(params.status ?? "queued"),
        notifyPolicy: "never",
        goal: String(params.goal),
        currentStep: String(params.currentStep),
        stateJson: params.stateJson as JsonValue,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      return flow;
    },
    get: () => flow,
    findLatest: () => flow,
    resolve: () => flow,
    setWaiting: (params: Record<string, unknown>) => update(params, "waiting"),
    resume: (params: Record<string, unknown>) => update(params, "running", true),
    finish: (params: Record<string, unknown>) => update(params, "succeeded", true),
    fail: (params: Record<string, unknown>) => update(params, "failed", true),
  };
  const api = {
    runtime: {
      tasks: {
        managedFlows: {
          bindSession: () => bound,
        },
      },
    },
  } as unknown as OpenClawPluginApi;
  return { api, getFlow: () => flow };
}

type ScriptedRun = {
  role: AgentRole;
  waits: AgentWaitResult[];
};

class ScriptedAgents implements FleetAgentRuntime {
  readonly starts: AgentRole[] = [];
  private readonly active = new Map<string, ScriptedRun>();

  constructor(private readonly scripts: ScriptedRun[]) {}

  async start(params: {
    flowId: string;
    role: AgentRole;
    agentId: string;
    cycle: number;
    prompt: string;
  }): Promise<AgentStart> {
    const script = this.scripts.shift();
    expect(script?.role).toBe(params.role);
    const runId = `run-${this.starts.length + 1}`;
    this.starts.push(params.role);
    this.active.set(runId, script as ScriptedRun);
    return {
      runId,
      sessionKey: `agent:${params.agentId}:agent-fleet:${params.flowId}:${params.role}:${params.cycle}`,
      startedAt: Date.now(),
    };
  }

  async wait(params: { runId: string; sessionKey: string }): Promise<AgentWaitResult> {
    const result = this.active.get(params.runId)?.waits.shift();
    if (!result) {
      throw new Error(`Missing scripted wait for ${params.runId}`);
    }
    return result;
  }
}

function ok(text: string): AgentWaitResult {
  return { status: "ok", text, endedAt: Date.now() };
}

function createDelivery(): FleetDeliveryRuntime & {
  writePlan: ReturnType<typeof vi.fn>;
  writeDeliverySummary: ReturnType<typeof vi.fn>;
  publish: ReturnType<typeof vi.fn>;
} {
  return {
    loadIssue: vi.fn().mockResolvedValue(issue),
    prepareWorkspace: vi.fn().mockResolvedValue({
      sourceRepositoryPath: "C:/repo",
      worktreePath: "C:/worktree",
      branch: "agent-fleet/issue-42-flow-1",
    }),
    writePlan: vi.fn().mockResolvedValue(undefined),
    runQuality: vi.fn().mockResolvedValue({
      command: "pnpm test",
      exitCode: 0,
      durationMs: 10,
      stdout: "passed",
      stderr: "",
    }),
    deploy: vi.fn().mockResolvedValue(undefined),
    writeDeliverySummary: vi.fn().mockResolvedValue(undefined),
    publish: vi.fn().mockResolvedValue({}),
  };
}

function createController(agents: FleetAgentRuntime, delivery: FleetDeliveryRuntime) {
  const runtime = createApi();
  return {
    ...runtime,
    controller: new FleetController(runtime.api, resolveFleetConfig({}), agents, delivery),
  };
}

describe("FleetController", () => {
  it("delivers an approved issue through the managed Task Flow", async () => {
    const agents = new ScriptedAgents([
      { role: "planner", waits: [ok(plan)] },
      { role: "developer", waits: [ok(implementation)] },
      { role: "reviewer", waits: [ok(approved)] },
    ]);
    const delivery = createDelivery();
    const { controller } = createController(agents, delivery);

    const result = await controller.start({
      sessionKey: "agent:main:main",
      issueUrl: issue.url,
      repositoryPath: "C:/repo",
    });

    expect(result.flow.status).toBe("succeeded");
    expect(result.state.phase).toBe("completed");
    expect(result.state.review?.verdict).toBe("approved");
    expect(agents.starts).toEqual(["planner", "developer", "reviewer"]);
    expect(delivery.writePlan).toHaveBeenCalledOnce();
    expect(delivery.writeDeliverySummary).toHaveBeenCalledOnce();
    expect(delivery.publish).toHaveBeenCalledOnce();
  });

  it("routes requested review changes back to the developer", async () => {
    const agents = new ScriptedAgents([
      { role: "planner", waits: [ok(plan)] },
      { role: "developer", waits: [ok(implementation)] },
      { role: "reviewer", waits: [ok(changesRequested)] },
      { role: "developer", waits: [ok(implementation)] },
      { role: "reviewer", waits: [ok(approved)] },
    ]);
    const { controller } = createController(agents, createDelivery());

    const result = await controller.start({
      sessionKey: "agent:main:main",
      issueUrl: issue.url,
      repositoryPath: "C:/repo",
    });

    expect(result.flow.status).toBe("succeeded");
    expect(result.state.reviewCycle).toBe(1);
    expect(agents.starts).toEqual(["planner", "developer", "reviewer", "developer", "reviewer"]);
  });

  it("resumes a timed-out agent run without starting a duplicate", async () => {
    const agents = new ScriptedAgents([
      { role: "planner", waits: [{ status: "timeout" }, ok(plan)] },
      { role: "developer", waits: [ok(implementation)] },
      { role: "reviewer", waits: [ok(approved)] },
    ]);
    const { controller, getFlow } = createController(agents, createDelivery());

    const waiting = await controller.start({
      sessionKey: "agent:main:main",
      issueUrl: issue.url,
      repositoryPath: "C:/repo",
    });
    expect(waiting.flow.status).toBe("waiting");
    expect(waiting.state.phase).toBe("planning");

    const completed = await controller.resume({
      sessionKey: "agent:main:main",
      flowId: getFlow()?.flowId ?? "missing",
    });

    expect(completed.flow.status).toBe("succeeded");
    expect(agents.starts).toEqual(["planner", "developer", "reviewer"]);
  });
});
