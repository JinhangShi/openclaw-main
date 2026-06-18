import type { OpenClawPluginApi } from "../runtime-api.js";
import type { CommandEvidence } from "./contracts.js";

export type CommandExecutor = NonNullable<
  OpenClawPluginApi["runtime"]
>["system"]["runCommandWithTimeout"];

export async function runProcess(
  execute: CommandExecutor,
  params: {
    command: string;
    args: string[];
    cwd: string;
    timeoutMs?: number;
    displayCommand?: string;
  },
): Promise<CommandEvidence> {
  const startedAt = Date.now();
  const result = await execute([params.command, ...params.args], {
    cwd: params.cwd,
    timeoutMs: params.timeoutMs ?? 60_000,
    maxOutputBytes: 64_000,
    killProcessTree: true,
  });
  return {
    command: params.displayCommand ?? [params.command, ...params.args].join(" "),
    exitCode: result.code ?? (result.termination === "timeout" ? 124 : 1),
    durationMs: Date.now() - startedAt,
    stdout: result.stdout,
    stderr:
      result.termination === "timeout"
        ? `${result.stderr}\nCommand timed out.`.trim()
        : result.stderr,
  };
}

export function runConfiguredShellCommand(
  execute: CommandExecutor,
  params: {
    command: string;
    cwd: string;
    timeoutMs?: number;
  },
): Promise<CommandEvidence> {
  // This command is trusted operator configuration, never issue or agent output.
  const shell = process.platform === "win32" ? (process.env.ComSpec ?? "cmd.exe") : "/bin/sh";
  const args =
    process.platform === "win32" ? ["/d", "/s", "/c", params.command] : ["-lc", params.command];
  return runProcess(execute, {
    command: shell,
    args,
    cwd: params.cwd,
    timeoutMs: params.timeoutMs,
    displayCommand: params.command,
  });
}
