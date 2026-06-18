import { z } from "zod";
import type { OpenClawPluginApi } from "../runtime-api.js";

const messageSchema = z
  .object({
    role: z.string().optional(),
    content: z.unknown().optional(),
    text: z.string().optional(),
  })
  .passthrough();

export type AgentRole = "planner" | "developer" | "reviewer";

export type AgentStart = {
  runId: string;
  sessionKey: string;
  startedAt: number;
};

export type AgentWaitResult =
  | { status: "ok"; text: string; endedAt: number }
  | { status: "error"; error: string; endedAt: number }
  | { status: "timeout" };

export interface FleetAgentRuntime {
  start(params: {
    flowId: string;
    role: AgentRole;
    agentId: string;
    cycle: number;
    prompt: string;
  }): Promise<AgentStart>;
  wait(params: { runId: string; sessionKey: string }): Promise<AgentWaitResult>;
}

function textFromContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .map((part) => {
      if (typeof part === "string") {
        return part;
      }
      if (!part || typeof part !== "object") {
        return "";
      }
      const value = part as Record<string, unknown>;
      return typeof value.text === "string" ? value.text : "";
    })
    .filter(Boolean)
    .join("\n");
}

function extractAssistantText(messages: unknown[]): string {
  for (const rawMessage of messages.toReversed()) {
    const parsed = messageSchema.safeParse(rawMessage);
    if (!parsed.success || (parsed.data.role && parsed.data.role !== "assistant")) {
      continue;
    }
    const text = parsed.data.text ?? textFromContent(parsed.data.content);
    if (text.trim()) {
      return text;
    }
  }
  throw new Error("Agent run completed without an assistant text response.");
}

export class OpenClawFleetAgentRuntime implements FleetAgentRuntime {
  constructor(
    private readonly api: OpenClawPluginApi,
    private readonly timeoutMs: number,
  ) {}

  async start(params: {
    flowId: string;
    role: AgentRole;
    agentId: string;
    cycle: number;
    prompt: string;
  }): Promise<AgentStart> {
    const sessionKey = `agent:${params.agentId}:agent-fleet:${params.flowId}:${params.role}:${params.cycle}`;
    const startedAt = Date.now();
    const result = await this.api.runtime.subagent.run({
      sessionKey,
      message: params.prompt,
      deliver: false,
      idempotencyKey: `${params.flowId}:${params.role}:${params.cycle}`,
    });
    return { runId: result.runId, sessionKey, startedAt };
  }

  async wait(params: { runId: string; sessionKey: string }): Promise<AgentWaitResult> {
    const result = await this.api.runtime.subagent.waitForRun({
      runId: params.runId,
      timeoutMs: this.timeoutMs,
    });
    if (result.status === "timeout") {
      return { status: "timeout" };
    }
    if (result.status === "error") {
      return { status: "error", error: result.error ?? "Agent run failed.", endedAt: Date.now() };
    }
    const session = await this.api.runtime.subagent.getSessionMessages({
      sessionKey: params.sessionKey,
      limit: 20,
    });
    return { status: "ok", text: extractAssistantText(session.messages), endedAt: Date.now() };
  }
}

export { extractAssistantText };
