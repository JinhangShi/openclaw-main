import { z } from "zod";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

const nonEmpty = z.string().trim().min(1);

export const githubIssueSchema = z.object({
  owner: nonEmpty,
  repository: nonEmpty,
  number: z.number().int().positive(),
  title: nonEmpty,
  body: z.string(),
  url: z.url(),
});

export type GitHubIssue = z.infer<typeof githubIssueSchema>;

export const planArtifactSchema = z.object({
  summary: nonEmpty,
  userStories: z.array(nonEmpty).min(1),
  acceptanceCriteria: z.array(nonEmpty).min(1),
  ux: z.object({
    approach: nonEmpty,
    userFlow: z.array(nonEmpty).min(1),
    accessibility: z.array(nonEmpty).default([]),
  }),
  architecture: z.object({
    approach: nonEmpty,
    components: z.array(nonEmpty).min(1),
    decisions: z.array(nonEmpty).min(1),
  }),
  testPlan: z.array(nonEmpty).min(1),
  risks: z.array(nonEmpty).default([]),
});

export type PlanArtifact = z.infer<typeof planArtifactSchema>;

export const implementationArtifactSchema = z.object({
  summary: nonEmpty,
  changedFiles: z.array(nonEmpty),
  testsRun: z.array(nonEmpty),
  notes: z.array(nonEmpty).default([]),
});

export type ImplementationArtifact = z.infer<typeof implementationArtifactSchema>;

const reviewFindingSchema = z.object({
  severity: z.enum(["critical", "high", "medium", "low"]),
  file: z.string().trim().optional(),
  line: z.number().int().positive().optional(),
  message: nonEmpty,
});

export const reviewArtifactSchema = z.object({
  verdict: z.enum(["approved", "changes_requested"]),
  summary: nonEmpty,
  findings: z.array(reviewFindingSchema),
  acceptanceEvidence: z.array(nonEmpty),
  testsRun: z.array(nonEmpty),
});

export type ReviewArtifact = z.infer<typeof reviewArtifactSchema>;

export const commandEvidenceSchema = z.object({
  command: nonEmpty,
  exitCode: z.number().int(),
  durationMs: z.number().int().nonnegative(),
  stdout: z.string(),
  stderr: z.string(),
});

export type CommandEvidence = z.infer<typeof commandEvidenceSchema>;

export const fleetAgentRunSchema = z.object({
  role: z.enum(["planner", "developer", "reviewer"]),
  agentId: nonEmpty,
  sessionKey: nonEmpty,
  runId: nonEmpty,
  startedAt: z.number().int().nonnegative(),
  endedAt: z.number().int().nonnegative(),
  status: z.enum(["ok", "error"]),
  error: z.string().optional(),
});

export type FleetAgentRun = z.infer<typeof fleetAgentRunSchema>;

export const fleetPhaseSchema = z.enum([
  "preparing",
  "planning",
  "implementing",
  "verifying",
  "reviewing",
  "deploying",
  "publishing",
  "completed",
  "failed",
]);

export type FleetPhase = z.infer<typeof fleetPhaseSchema>;

export const fleetStateSchema = z.object({
  version: z.literal(1),
  phase: fleetPhaseSchema,
  issue: githubIssueSchema,
  sourceRepositoryPath: nonEmpty,
  worktreePath: z.string(),
  branch: z.string(),
  baseBranch: nonEmpty,
  publish: z.boolean(),
  reviewCycle: z.number().int().nonnegative(),
  maxReviewCycles: z.number().int().nonnegative(),
  roles: z.object({
    planner: nonEmpty,
    developer: nonEmpty,
    reviewer: nonEmpty,
  }),
  runs: z.array(fleetAgentRunSchema),
  plan: planArtifactSchema.optional(),
  implementation: implementationArtifactSchema.optional(),
  review: reviewArtifactSchema.optional(),
  quality: commandEvidenceSchema.optional(),
  reviewFeedback: z.string().optional(),
  deploymentUrl: z.string().optional(),
  pullRequestUrl: z.string().optional(),
  publicationWarning: z.string().optional(),
  failure: z.string().optional(),
});

export type FleetState = z.infer<typeof fleetStateSchema>;

export function parseJsonArtifact<T>(text: string, schema: z.ZodType<T>, label: string): T {
  const trimmed = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(trimmed);
  const candidate = fence?.[1] ?? trimmed;
  try {
    return schema.parse(JSON.parse(candidate));
  } catch (directError) {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return schema.parse(JSON.parse(candidate.slice(start, end + 1)));
      } catch {
        // Report the direct parse failure below; it usually contains the useful schema path.
      }
    }
    const detail = directError instanceof Error ? directError.message : String(directError);
    throw new Error(`${label} did not return the required JSON artifact: ${detail}`);
  }
}
