import { definePluginEntry } from "./runtime-api.js";
import type { AnyAgentTool, OpenClawPluginToolFactory } from "./runtime-api.js";
import { OpenClawFleetAgentRuntime } from "./src/agent-runtime.js";
import { registerFleetCli } from "./src/cli.js";
import { resolveFleetConfig } from "./src/config.js";
import { FleetController } from "./src/controller.js";
import { DefaultFleetDeliveryRuntime } from "./src/delivery.js";
import { createFleetTool } from "./src/tool.js";

export default definePluginEntry({
  id: "agent-fleet",
  name: "Agent Fleet",
  description: "Task Flow-backed software-delivery team harness",
  register(api) {
    const config = resolveFleetConfig(api.pluginConfig as Record<string, unknown> | undefined);
    const agents = new OpenClawFleetAgentRuntime(api, config.agentTimeoutSeconds * 1_000);
    const delivery = new DefaultFleetDeliveryRuntime(
      config,
      api.runtime.system.runCommandWithTimeout,
    );
    const controller = new FleetController(api, config, agents, delivery);

    api.registerCli(
      ({ program }) => {
        registerFleetCli({ program, controller });
      },
      {
        descriptors: [
          {
            name: "fleet",
            description: "Run the Agent Fleet delivery harness",
            hasSubcommands: true,
          },
        ],
      },
    );

    api.registerTool(
      ((context) => {
        if (context.sandboxed || !context.sessionKey) {
          return null;
        }
        return createFleetTool(controller, context.sessionKey) as AnyAgentTool;
      }) as OpenClawPluginToolFactory,
      { optional: true },
    );
  },
});
