import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

import { assertValidPluginId, pluginPath } from "@gonk/extension-spec/node";
import type {
  HostHookEventDescriptor,
  MaterializationDiagnostic,
  PluginPlacementResolver,
  PortableHookBinding,
  PortableHookEvent,
  ProviderPlacementInput,
  ResolvedPluginPlacement,
} from "@gonk/extension-spec/plugin";

import type { CodexHookEvent, CodexHookPlacementPolicy } from "./types.ts";

/** Native Codex hook descriptors declaring cadence and allowed authorities.
 *  Injected context stays in the thread's history. */
export const CODEX_HOOK_DESCRIPTORS: Readonly<
  Partial<Record<CodexHookEvent, HostHookEventDescriptor<CodexHookEvent>>>
> = {
  SessionStart: {
    event: "SessionStart",
    cadence: "session-boundary",
    persistsInjection: true,
    supportedAuthorities: ["boundary-context", "side-effect"],
    usesMatcher: true,
  },
  UserPromptSubmit: {
    event: "UserPromptSubmit",
    cadence: "per-user-turn",
    persistsInjection: true,
    supportedAuthorities: ["action-context", "enforcing", "side-effect"],
    usesMatcher: false,
  },
  PreToolUse: {
    event: "PreToolUse",
    cadence: "per-tool-call",
    persistsInjection: true,
    supportedAuthorities: ["action-context", "enforcing", "side-effect"],
    usesMatcher: true,
  },
  PostToolUse: {
    event: "PostToolUse",
    cadence: "per-tool-call",
    persistsInjection: true,
    supportedAuthorities: ["action-context", "enforcing", "side-effect"],
    usesMatcher: true,
  },
  Stop: {
    event: "Stop",
    cadence: "turn-end",
    persistsInjection: false,
    supportedAuthorities: ["enforcing", "side-effect"],
    usesMatcher: false,
  },
  SessionEnd: {
    event: "SessionEnd",
    cadence: "session-end",
    persistsInjection: false,
    supportedAuthorities: ["side-effect"],
    usesMatcher: true,
  },
};

const PORTABLE_TO_CODEX_EVENT: Readonly<Partial<Record<PortableHookEvent, CodexHookEvent>>> = {
  session_start: "SessionStart",
  user_prompt_submit: "UserPromptSubmit",
  before_tool: "PreToolUse",
  after_tool: "PostToolUse",
  turn_complete: "Stop",
  session_end: "SessionEnd",
};

export interface CodexHookBindingResolution {
  readonly binding: PortableHookBinding;
  readonly hostEvent?: CodexHookEvent;
  readonly diagnostics: readonly MaterializationDiagnostic[];
}

/** Resolve a declarative `PortableHookBinding` onto Codex's native hook table,
 *  emitting explicit diagnostics whenever Codex cannot honor an event or
 *  authority. */
export function resolveCodexHookBinding(
  binding: PortableHookBinding,
): CodexHookBindingResolution {
  const diagnostics: MaterializationDiagnostic[] = [];
  const hostEvent = PORTABLE_TO_CODEX_EVENT[binding.event];
  if (!hostEvent) {
    diagnostics.push({
      severity: binding.authority === "enforcing" ? "error" : "warning",
      code: "UNSUPPORTED_HOOK_EVENT",
      message: `Codex does not support portable hook event '${binding.event}'.`,
      event: binding.event,
      authority: binding.authority,
    });
    return { binding, diagnostics };
  }

  const descriptor = CODEX_HOOK_DESCRIPTORS[hostEvent];
  if (!descriptor || !descriptor.supportedAuthorities.includes(binding.authority)) {
    const allowed = descriptor?.supportedAuthorities.join(", ") ?? "none";
    diagnostics.push({
      severity: binding.authority === "enforcing" ? "error" : "warning",
      code: "UNSUPPORTED_HOOK_AUTHORITY",
      message: `Codex event '${hostEvent}' (${binding.event}) does not support authority '${binding.authority}'; allowed: ${allowed}.`,
      event: binding.event,
      authority: binding.authority,
    });
    return { binding, diagnostics };
  }

  return { binding, hostEvent, diagnostics };
}

/** Resolve where to write a plugin that a Codex marketplace file points at.
 *
 *  Codex does not load a plugin because it sits in this folder. List it in
 *  `registryPath`, then run `codex plugin add <name>@<marketplace>`, which
 *  copies it to Codex's own cache and enables it. Its hooks stay off until the
 *  user reviews them with `/hooks`.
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

export const SESSION_START_MATCHER = "startup|resume|clear|compact|fork";

/** Default portable-hook mapping. `session_start` includes Codex's `fork`
 *  and `compact` start sources. Turn hooks remain side-effect-only by default
 *  to preserve cache stability. */
export const defaultCodexHookPlacement: CodexHookPlacementPolicy = (input) => {
  switch (input.specEvent) {
    case "session_start": {
      const placement = {
        kind: "boundary-context",
        event: "SessionStart",
        matcher: SESSION_START_MATCHER,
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
