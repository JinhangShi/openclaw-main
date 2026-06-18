import { Type } from "typebox";
import type { FleetController } from "./controller.js";
import { summarizeFleetResult } from "./presentation.js";

function readRequiredString(params: Record<string, unknown>, name: string): string {
  const value = params[name];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`${name} is required`);
  }
  return value.trim();
}

function toolResult(result: Awaited<ReturnType<FleetController["resume"]>>) {
  const summary = summarizeFleetResult(result);
  return {
    content: [{ type: "text" as const, text: JSON.stringify(summary, null, 2) }],
    details: summary,
  };
}

export function createFleetTool(controller: FleetController, sessionKey: string) {
  return {
    name: "agent_fleet",
    label: "Agent Fleet",
    description:
      "Start, resume, or inspect a Task Flow-backed Planner/Developer/Reviewer delivery.",
    parameters: Type.Object({
      action: Type.Unsafe<"start" | "status" | "resume">({
        type: "string",
        enum: ["start", "status", "resume"],
      }),
      issueUrl: Type.Optional(Type.String()),
      repositoryPath: Type.Optional(Type.String()),
      baseBranch: Type.Optional(Type.String()),
      publish: Type.Optional(Type.Boolean()),
      flowId: Type.Optional(Type.String()),
    }),
    async execute(_id: string, params: Record<string, unknown>) {
      const action = readRequiredString(params, "action");
      if (action === "start") {
        const result = await controller.start({
          sessionKey,
          issueUrl: readRequiredString(params, "issueUrl"),
          repositoryPath: readRequiredString(params, "repositoryPath"),
          ...(typeof params.baseBranch === "string" && params.baseBranch.trim()
            ? { baseBranch: params.baseBranch.trim() }
            : {}),
          publish: params.publish === true,
        });
        return toolResult(result);
      }
      if (action === "status") {
        const result = controller.status({
          sessionKey,
          ...(typeof params.flowId === "string" && params.flowId.trim()
            ? { flowId: params.flowId.trim() }
            : {}),
        });
        return toolResult(result);
      }
      if (action === "resume") {
        const result = await controller.resume({
          sessionKey,
          flowId: readRequiredString(params, "flowId"),
        });
        return toolResult(result);
      }
      throw new Error(`Unknown action: ${action}`);
    },
  };
}
