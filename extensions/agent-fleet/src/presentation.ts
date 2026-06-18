import type { FleetControllerResult } from "./controller.js";

export function summarizeFleetResult(result: FleetControllerResult) {
  return {
    flowId: result.flow.flowId,
    revision: result.flow.revision,
    status: result.flow.status,
    phase: result.state.phase,
    issue: result.state.issue.url,
    branch: result.state.branch || undefined,
    reviewCycle: result.state.reviewCycle,
    runs: result.state.runs.map((run) => ({
      role: run.role,
      agentId: run.agentId,
      runId: run.runId,
      status: run.status,
    })),
    qaVerdict: result.state.review?.verdict,
    deploymentUrl: result.state.deploymentUrl,
    pullRequestUrl: result.state.pullRequestUrl,
    publicationWarning: result.state.publicationWarning,
    failure: result.state.failure,
  };
}
