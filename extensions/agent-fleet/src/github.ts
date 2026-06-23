import { readFileSync } from "node:fs";
import { githubIssueSchema, type GitHubIssue } from "./contracts.js";

const API_VERSION = "2022-11-28";
const MOCK_ISSUE_ENV = "AGENT_FLEET_MOCK_ISSUE";

type GitHubIssueLocation = {
  owner: string;
  repository: string;
  number: number;
};

function parseIssueUrl(issueUrl: string): GitHubIssueLocation {
  const url = new URL(issueUrl);
  const match = /^\/([^/]+)\/([^/]+)\/issues\/(\d+)\/?$/u.exec(url.pathname);
  if (url.protocol !== "https:" || url.hostname !== "github.com" || !match) {
    throw new Error(
      "Issue URL must match https://github.com/<owner>/<repository>/issues/<number>.",
    );
  }
  return {
    owner: match[1],
    repository: match[2],
    number: Number(match[3]),
  };
}

function headers(token?: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": API_VERSION,
    "User-Agent": "openclaw-agent-fleet",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function readJson(response: Response): Promise<unknown> {
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`GitHub API request failed (${response.status}): ${body.slice(0, 500)}`);
  }
  return body ? JSON.parse(body) : {};
}

export class GitHubClient {
  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly token = process.env.GITHUB_TOKEN,
  ) {}

  async getIssue(issueUrl: string): Promise<GitHubIssue> {
    const location = parseIssueUrl(issueUrl);
    const mockPath = process.env[MOCK_ISSUE_ENV];
    if (mockPath) {
      const mock = JSON.parse(readFileSync(mockPath, "utf8")) as Record<string, unknown>;
      return githubIssueSchema.parse({
        ...location,
        title: String(mock.title ?? ""),
        body: String(mock.body ?? ""),
        url: issueUrl,
      });
    }
    const response = await this.fetchImpl(
      `https://api.github.com/repos/${encodeURIComponent(location.owner)}/${encodeURIComponent(location.repository)}/issues/${location.number}`,
      { headers: headers(this.token) },
    );
    const body = (await readJson(response)) as Record<string, unknown>;
    if (body.pull_request) {
      throw new Error("The supplied URL points to a pull request, not a product issue.");
    }
    return githubIssueSchema.parse({
      ...location,
      title: body.title,
      body: body.body ?? "",
      url: body.html_url,
    });
  }

  async createPullRequest(params: {
    issue: GitHubIssue;
    branch: string;
    baseBranch: string;
    body: string;
  }): Promise<string> {
    const token = this.requireToken();
    const response = await this.fetchImpl(
      `https://api.github.com/repos/${encodeURIComponent(params.issue.owner)}/${encodeURIComponent(params.issue.repository)}/pulls`,
      {
        method: "POST",
        headers: { ...headers(token), "Content-Type": "application/json" },
        body: JSON.stringify({
          title: `feat: ${params.issue.title}`,
          head: params.branch,
          base: params.baseBranch,
          body: params.body,
        }),
      },
    );
    const body = (await readJson(response)) as Record<string, unknown>;
    if (typeof body.html_url !== "string") {
      throw new Error("GitHub did not return a pull request URL.");
    }
    return body.html_url;
  }

  async commentOnIssue(issue: GitHubIssue, body: string): Promise<void> {
    const token = this.requireToken();
    const response = await this.fetchImpl(
      `https://api.github.com/repos/${encodeURIComponent(issue.owner)}/${encodeURIComponent(issue.repository)}/issues/${issue.number}/comments`,
      {
        method: "POST",
        headers: { ...headers(token), "Content-Type": "application/json" },
        body: JSON.stringify({ body }),
      },
    );
    await readJson(response);
  }

  private requireToken(): string {
    if (!this.token) {
      throw new Error("GITHUB_TOKEN is required when --publish is enabled.");
    }
    return this.token;
  }
}

export { parseIssueUrl };
