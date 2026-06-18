import type { FleetState } from "./contracts.js";

function issueContext(state: FleetState): string {
  return [
    `Issue: ${state.issue.url}`,
    `Title: ${state.issue.title}`,
    "Description:",
    state.issue.body || "(empty)",
    `Repository worktree: ${state.worktreePath || "not created yet"}`,
  ].join("\n");
}

export function buildPlannerPrompt(state: FleetState): string {
  return `${issueContext(state)}

Act as the Product / Planner agent. Analyze the requirement and produce a delivery plan that a developer and reviewer can execute. Include concrete UX, architecture, acceptance, testing, and risk decisions. Do not edit files.

Return JSON only with this exact shape:
{"summary":"...","userStories":["..."],"acceptanceCriteria":["..."],"ux":{"approach":"...","userFlow":["..."],"accessibility":["..."]},"architecture":{"approach":"...","components":["..."],"decisions":["..."]},"testPlan":["..."],"risks":["..."]}`;
}

export function buildDeveloperPrompt(state: FleetState): string {
  return `${issueContext(state)}

Act as the Developer agent. Work only in the repository worktree shown above. Implement the approved plan, add or update unit and integration tests, run the most relevant tests, and update user-facing documentation when behavior changes. Do not publish, push, or deploy.

Plan:
${JSON.stringify(state.plan, null, 2)}

${state.reviewFeedback ? `Required remediation:\n${state.reviewFeedback}\n` : ""}
Return JSON only after editing and testing, with this exact shape:
{"summary":"...","changedFiles":["..."],"testsRun":["..."],"notes":["..."]}`;
}

export function buildReviewerPrompt(state: FleetState): string {
  return `${issueContext(state)}

Act as the QA / Reviewer agent. Review the complete worktree against every acceptance criterion. Inspect the diff and tests, run focused verification where useful, and prioritize correctness, security, regressions, missing tests, and deployment risk. Do not edit files. Approve only when there are no actionable findings.

Plan:
${JSON.stringify(state.plan, null, 2)}

Implementation report:
${JSON.stringify(state.implementation, null, 2)}

Quality command evidence:
${JSON.stringify(state.quality, null, 2)}

Return JSON only with this exact shape:
{"verdict":"approved|changes_requested","summary":"...","findings":[{"severity":"critical|high|medium|low","file":"optional/path","line":1,"message":"..."}],"acceptanceEvidence":["..."],"testsRun":["..."]}`;
}
