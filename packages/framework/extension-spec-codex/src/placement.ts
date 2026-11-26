import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import { assertValidPluginId, pluginPath } from "@gonk/extension-spec/node";
import type {
  PluginPlacementResolver,
  ProviderPlacementInput,
  ResolvedPluginPlacement,
} from "@gonk/extension-spec/plugin";

import type { CodexHookPlacementPolicy } from "./types.ts";

/** Resolve where Codex discovers and enables a plugin.
 *
 *  - `scope: "project"` → `<workspaceRoot>/.codex/plugins/<pluginId>`
 *    (with `enablementPath: <workspaceRoot>/.codex/config.toml` and
 *    `registryPath: <workspaceRoot>/.agents/plugins/marketplace.json`).
 *  - `scope: "user"` → `<codexHome>/plugins/<pluginId>`
 *    (with `enablementPath: <codexHome>/config.toml` and marketplace registry
 *    at `<shadowHome>/.agents/plugins/marketplace.json`), where `codexHome`
 *    comes from `providerConfigRoot`, then `env.CODEX_HOME`, then
 *    `env.HOME/.codex` (shadow-home layout), then `~/.codex`.
 *
 *  This target governs plugin artifact discovery ONLY — never Gonk's shared
 *  state storage (`@gonk/store/host-storage`). */
export const resolveCodexPluginPlacement: PluginPlacementResolver = (
  input: ProviderPlacementInput,
): ResolvedPluginPlacement => {
  assertValidPluginId(input.pluginId, "Codex plugin");

  if (input.scope === "project") {
    const workspaceRoot = input.workspaceRoot?.trim();
    if (!workspaceRoot) {
      throw new Error("Project-scoped Codex placement requires `workspaceRoot`");
    }
    const resolvedWorkspace = resolve(workspaceRoot);
    const discoveryRoot = join(resolvedWorkspace, ".codex", "plugins");
    return {
      host: "codex",
      scope: "project",
      discoveryRoot,
      pluginDir: pluginPath(discoveryRoot, input.pluginId),
      enablementPath: join(resolvedWorkspace, ".codex", "config.toml"),
      registryPath: join(resolvedWorkspace, ".agents", "plugins", "marketplace.json"),
    };
  }

  const env = input.env ?? process.env;
  const codexHome = resolve(
    input.providerConfigRoot?.trim() ||
      env.CODEX_HOME?.trim() ||
      (env.HOME?.trim() ? join(env.HOME.trim(), ".codex") : join(homedir(), ".codex")),
  );
  const discoveryRoot = join(codexHome, "plugins");
  const marketplaceRoot = basename(codexHome) === ".codex" ? dirname(codexHome) : codexHome;

  return {
    host: "codex",
    scope: "user",
    discoveryRoot,
    pluginDir: pluginPath(discoveryRoot, input.pluginId),
    enablementPath: join(codexHome, "config.toml"),
    registryPath: join(marketplaceRoot, ".agents", "plugins", "marketplace.json"),
  };
};

/** Default portable-hook mapping. `session_start` includes Codex's `fork`
 *  and `compact` start sources. Turn hooks remain side-effect-only by default
 *  to preserve cache stability. */
export const defaultCodexHookPlacement: CodexHookPlacementPolicy = (input) => {
  switch (input.specEvent) {
    case "session_start": {
      const placement = {
        kind: "boundary-context",
        event: "SessionStart",
        matcher: "startup|resume|clear|compact|fork",
      } as const;
      return [{ ...placement, command: input.dispatchCommand(placement) }];
    }
    case "before_provider_request": {
      const placement = { kind: "side-effect", event: "UserPromptSubmit" } as const;
      return [{ ...placement, command: input.dispatchCommand(placement) }];
    }
    case "turn_complete": {
      const placement = { kind: "side-effect", event: "Stop" } as const;
      return [{ ...placement, command: input.dispatchCommand(placement) }];
    }
    default:
      return [];
  }
};
