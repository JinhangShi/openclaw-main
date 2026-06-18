import { z } from "zod";

const agentIdSchema = z
  .string()
  .trim()
  .min(1)
  .regex(/^[a-zA-Z0-9_-]+$/u, "agent ids may contain letters, numbers, _ and - only");

const relativeArtifactPathSchema = z
  .string()
  .trim()
  .min(1)
  .refine((value) => !/^(?:[a-zA-Z]:[\\/]|[\\/])/u.test(value), "must be a relative path")
  .refine(
    (value) => !value.split(/[\\/]/u).includes(".."),
    "must not traverse outside the worktree",
  );

const fleetConfigSchema = z
  .object({
    plannerAgentId: agentIdSchema.default("planner"),
    developerAgentId: agentIdSchema.default("developer"),
    reviewerAgentId: agentIdSchema.default("reviewer"),
    baseBranch: z.string().trim().min(1).default("main"),
    qualityCommand: z.string().trim().min(1).default("git diff --check"),
    deployCommand: z.string().trim().min(1).optional(),
    artifactsDirectory: relativeArtifactPathSchema.default("docs/deliveries"),
    maxReviewCycles: z.number().int().min(0).max(5).default(2),
    agentTimeoutSeconds: z.number().int().min(30).max(3600).default(900),
  })
  .strict();

export type FleetConfig = z.infer<typeof fleetConfigSchema>;

export function resolveFleetConfig(value: Record<string, unknown> | undefined): FleetConfig {
  return fleetConfigSchema.parse(value ?? {});
}
