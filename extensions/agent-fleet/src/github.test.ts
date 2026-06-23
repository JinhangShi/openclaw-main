import { describe, expect, it, vi } from "vitest";
import { GitHubClient, parseIssueUrl } from "./github.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("GitHubClient", () => {
  it("loads a GitHub issue with the versioned REST contract", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      jsonResponse({
        title: "Ship status page",
        body: "Provide delivery status.",
        html_url: "https://github.com/acme/widget/issues/42",
      }),
    );
    const client = new GitHubClient(fetchImpl, "test-token");

    await expect(
      client.getIssue("https://github.com/acme/widget/issues/42"),
    ).resolves.toMatchObject({
      owner: "acme",
      repository: "widget",
      number: 42,
      title: "Ship status page",
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.github.com/repos/acme/widget/issues/42",
      expect.objectContaining({
        headers: expect.objectContaining({
          Accept: "application/vnd.github+json",
          Authorization: "Bearer test-token",
          "X-GitHub-Api-Version": "2022-11-28",
        }),
      }),
    );
  });

  it("publishes a same-repository pull request and issue comment", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ html_url: "https://github.com/acme/widget/pull/7" }, 201),
      )
      .mockResolvedValueOnce(jsonResponse({ id: 9 }, 201));
    const client = new GitHubClient(fetchImpl, "test-token");
    const issue = {
      owner: "acme",
      repository: "widget",
      number: 42,
      title: "Ship status page",
      body: "Provide delivery status.",
      url: "https://github.com/acme/widget/issues/42",
    };

    await expect(
      client.createPullRequest({
        issue,
        branch: "agent-fleet/issue-42",
        baseBranch: "main",
        body: "Delivery evidence",
      }),
    ).resolves.toBe("https://github.com/acme/widget/pull/7");
    await client.commentOnIssue(issue, "Delivered in pull request 7");

    expect(fetchImpl).toHaveBeenNthCalledWith(
      1,
      "https://api.github.com/repos/acme/widget/pulls",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          title: "feat: Ship status page",
          head: "agent-fleet/issue-42",
          base: "main",
          body: "Delivery evidence",
        }),
      }),
    );
    expect(fetchImpl).toHaveBeenNthCalledWith(
      2,
      "https://api.github.com/repos/acme/widget/issues/42/comments",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("rejects non-Issue URLs before making a request", () => {
    expect(() => parseIssueUrl("http://github.com/acme/widget/issues/42")).toThrow(
      "Issue URL must match",
    );
    expect(() => parseIssueUrl("https://example.com/acme/widget/issues/42")).toThrow(
      "Issue URL must match",
    );
    expect(() => parseIssueUrl("https://github.com/acme/widget/pull/42")).toThrow(
      "Issue URL must match",
    );
  });

  it("loads a local mock issue when AGENT_FLEET_MOCK_ISSUE is set", async () => {
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");
    const tmp = path.join(os.tmpdir(), `agent-fleet-mock-${Date.now()}.json`);
    fs.writeFileSync(
      tmp,
      JSON.stringify({ title: "Local mock issue", body: "Mock body for offline demo." }),
      "utf8",
    );
    const fetchImpl = vi.fn();
    const client = new GitHubClient(fetchImpl, "test-token");
    process.env.AGENT_FLEET_MOCK_ISSUE = tmp;
    try {
      await expect(
        client.getIssue("https://github.com/acme/widget/issues/42"),
      ).resolves.toMatchObject({
        owner: "acme",
        repository: "widget",
        number: 42,
        title: "Local mock issue",
        body: "Mock body for offline demo.",
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    } finally {
      delete process.env.AGENT_FLEET_MOCK_ISSUE;
      fs.unlinkSync(tmp);
    }
  });
});
