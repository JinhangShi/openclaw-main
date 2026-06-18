import { describe, expect, it } from "vitest";
import { githubRemoteRepository } from "./delivery.js";

describe("githubRemoteRepository", () => {
  it.each([
    ["https://github.com/acme/widget.git", { owner: "acme", repository: "widget" }],
    ["git@github.com:acme/widget.git", { owner: "acme", repository: "widget" }],
    ["https://git.example.com/acme/widget.git", undefined],
  ])("parses supported same-repository remotes", (remote, expected) => {
    expect(githubRemoteRepository(remote)).toEqual(expected);
  });
});
