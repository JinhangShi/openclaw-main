import { describe, expect, it, vi } from "vitest";
import { runProcess, type CommandExecutor } from "./process.js";

describe("runProcess", () => {
  it("uses the OpenClaw process-tree timeout contract", async () => {
    const execute = vi.fn().mockResolvedValue({
      stdout: "partial output",
      stderr: "",
      code: null,
      signal: null,
      killed: true,
      termination: "timeout",
    }) as CommandExecutor;

    const evidence = await runProcess(execute, {
      command: "git",
      args: ["status", "--porcelain"],
      cwd: "C:/repo",
      timeoutMs: 5_000,
    });

    expect(execute).toHaveBeenCalledWith(["git", "status", "--porcelain"], {
      cwd: "C:/repo",
      timeoutMs: 5_000,
      maxOutputBytes: 64_000,
      killProcessTree: true,
    });
    expect(evidence).toMatchObject({
      exitCode: 124,
      stdout: "partial output",
      stderr: "Command timed out.",
    });
  });
});
