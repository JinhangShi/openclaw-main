import { describe, expect, it, vi } from "vitest";
import plugin from "./index.js";
import type { OpenClawPluginApi, OpenClawPluginToolFactory } from "./runtime-api.js";

describe("agent-fleet plugin", () => {
  it("registers its CLI and optional session-bound tool", () => {
    const registerCli = vi.fn();
    const registerTool = vi.fn();
    const api = {
      pluginConfig: {},
      registerCli,
      registerTool,
      runtime: {
        system: { runCommandWithTimeout: vi.fn() },
      },
    } as unknown as OpenClawPluginApi;

    plugin.register(api);

    expect(registerCli).toHaveBeenCalledOnce();
    expect(registerTool).toHaveBeenCalledOnce();
    expect(registerTool.mock.calls[0]?.[1]).toEqual({ optional: true });

    const factory = registerTool.mock.calls[0]?.[0] as OpenClawPluginToolFactory;
    expect(factory({ sandboxed: true, sessionKey: "agent:main:main" } as never)).toBeNull();
    expect(factory({ sandboxed: false, sessionKey: "agent:main:main" } as never)).toMatchObject({
      name: "agent_fleet",
    });
  });
});
