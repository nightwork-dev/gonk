import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { assertValidPluginId, pluginPath } from "@gonk/extension-spec/node";
import type {
  PluginPlacementResolver,
  ProviderPlacementInput,
  ResolvedPluginPlacement,
} from "@gonk/extension-spec/plugin";

/** Resolve where Pi discovers and enables an extension/plugin.
 *
 *  - `scope: "project"` → `<workspaceRoot>/.pi/extensions/<pluginId>`
 *    (with settings at `<workspaceRoot>/.pi/settings.json`).
 *  - `scope: "user"` → `<piAgentDir>/extensions/<pluginId>`
 *    (with settings at `<piAgentDir>/settings.json`), where `piAgentDir`
 *    comes from `providerConfigRoot`, then `env.PI_CODING_AGENT_DIR`, then
 *    `env.HOME/.pi/agent`, then `~/.pi/agent`.
 *
 *  This target governs extension discovery ONLY — never Gonk's shared state
 *  storage (`@gonk/store/host-storage`). */
export const resolvePiPluginPlacement: PluginPlacementResolver = (
  input: ProviderPlacementInput,
): ResolvedPluginPlacement => {
  assertValidPluginId(input.pluginId, "Pi plugin");

  if (input.scope === "project") {
    const workspaceRoot = input.workspaceRoot?.trim();
    if (!workspaceRoot) {
      throw new Error("Project-scoped Pi placement requires `workspaceRoot`");
    }
    const resolvedWorkspace = resolve(workspaceRoot);
    const discoveryRoot = join(resolvedWorkspace, ".pi", "extensions");
    return {
      host: "pi",
      scope: "project",
      discoveryRoot,
      pluginDir: pluginPath(discoveryRoot, input.pluginId),
      enablementPath: join(resolvedWorkspace, ".pi", "settings.json"),
    };
  }

  const env = input.env ?? process.env;
  const piAgentDir = resolve(
    input.providerConfigRoot?.trim() ||
      env.PI_CODING_AGENT_DIR?.trim() ||
      (env.HOME?.trim() ? join(env.HOME.trim(), ".pi", "agent") : join(homedir(), ".pi", "agent")),
  );
  const discoveryRoot = join(piAgentDir, "extensions");
  return {
    host: "pi",
    scope: "user",
    discoveryRoot,
    pluginDir: pluginPath(discoveryRoot, input.pluginId),
    enablementPath: join(piAgentDir, "settings.json"),
  };
};
