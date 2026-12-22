import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { assertValidPluginId } from "@gonk/extension-spec/node";
import type {
  MaterializationDiagnostic,
  PluginPlacementResolver,
  PortableHookBinding,
  PortableHookEvent,
  ProviderPlacementInput,
  ResolvedPluginPlacement,
} from "@gonk/extension-spec/plugin";
import { safeJoin } from "@gonk/utils/path";

import { ANTIGRAVITY_HOOK_DESCRIPTORS } from "./host-profile.ts";
import type { AntigravityHookEvent, AntigravityHookPlacementResolution } from "./types.ts";

// =============================================================================
// Provider-specific placement resolution
// =============================================================================

/** Resolve where Antigravity discovers and enables a plugin.
 *
 *  - `scope: "project"` → `<workspaceRoot>/.agents/plugins/<pluginId>`
 *    (with optional registry file `<workspaceRoot>/.agents/plugins.json`).
 *  - `scope: "user"` → `<geminiHome>/config/plugins/<pluginId>`
 *    (with enablement in `<geminiHome>/config/config.json`), where
 *    `geminiHome` comes from explicit `providerConfigRoot` (for T3 Code's
 *    isolated ACP profile dirs), else `env.HOME/.gemini` (matching standalone
 *    `agy`, which reads `$HOME/.gemini` and ignores `GEMINI_HOME`), else
 *    `~/.gemini`.
 *
 *  This target governs plugin artifact discovery ONLY — never Gonk's shared
 *  state storage (`@gonk/store/host-storage`). */
export const resolveAntigravityPluginPlacement: PluginPlacementResolver = (
  input: ProviderPlacementInput,
): ResolvedPluginPlacement => {
  assertValidPluginId(input.pluginId, "Antigravity plugin");

  if (input.scope === "project") {
    const workspaceRoot = input.workspaceRoot?.trim();
    if (!workspaceRoot) {
      throw new Error("Project-scoped Antigravity placement requires `workspaceRoot`");
    }
    const resolvedWorkspace = resolve(workspaceRoot);
    const discoveryRoot = join(resolvedWorkspace, ".agents", "plugins");
    return {
      host: "antigravity",
      scope: "project",
      discoveryRoot,
      pluginDir: safeJoin(discoveryRoot, input.pluginId),
      registryPath: join(resolvedWorkspace, ".agents", "plugins.json"),
    };
  }

  const env = input.env ?? process.env;
  const geminiHome = resolve(
    input.providerConfigRoot?.trim() ||
      (env.HOME?.trim() ? join(env.HOME.trim(), ".gemini") : join(homedir(), ".gemini")),
  );
  const discoveryRoot = join(geminiHome, "config", "plugins");
  return {
    host: "antigravity",
    scope: "user",
    discoveryRoot,
    pluginDir: safeJoin(discoveryRoot, input.pluginId),
    enablementPath: join(geminiHome, "config", "config.json"),
  };
};

// =============================================================================
// Portable hook event → Antigravity hook event mapping with diagnostics
// =============================================================================

const PORTABLE_TO_ANTIGRAVITY_EVENT: Readonly<
  Partial<Record<PortableHookEvent, AntigravityHookEvent>>
> = {
  session_start: "SessionStart",
  before_model_call: "PreInvocation",
  after_model_call: "PostInvocation",
  before_tool: "PreToolUse",
  after_tool: "PostToolUse",
  turn_complete: "Stop",
};

/** Resolve one portable hook binding onto Antigravity's native hook table,
 *  preserving cadence/persistence semantics and emitting explicit diagnostics
 *  whenever an event or authority is unsupported or carries persistence risk. */
export function resolveAntigravityHookBinding(
  binding: PortableHookBinding,
): AntigravityHookPlacementResolution {
  const diagnostics: MaterializationDiagnostic[] = [];
  const hostEvent = PORTABLE_TO_ANTIGRAVITY_EVENT[binding.event];

  if (!hostEvent) {
    const detail =
      binding.event === "user_prompt_submit"
        ? "Antigravity has no once-per-prompt UserPromptSubmit hook; PreInvocation fires before every model call and persists injected steps."
        : binding.event === "session_end"
          ? "Antigravity does not emit a SessionEnd lifecycle hook; close presence on MCP process exit or TTL."
          : `Antigravity does not support portable hook event '${binding.event}'.`;
    diagnostics.push({
      severity: binding.authority === "enforcing" ? "error" : "warning",
      code: "UNSUPPORTED_HOOK_EVENT",
      message: detail,
      event: binding.event,
      authority: binding.authority,
    });
    return { binding, diagnostics };
  }

  const descriptor = ANTIGRAVITY_HOOK_DESCRIPTORS[hostEvent];
  if (!descriptor.supportedAuthorities.includes(binding.authority)) {
    diagnostics.push({
      severity: binding.authority === "enforcing" ? "error" : "warning",
      code: "UNSUPPORTED_HOOK_AUTHORITY",
      message: `Antigravity event '${hostEvent}' (${binding.event}) does not support authority '${binding.authority}'; allowed: ${descriptor.supportedAuthorities.join(", ")}.`,
      event: binding.event,
      authority: binding.authority,
    });
    return { binding, diagnostics };
  }

  if (
    descriptor.cadence === "per-model-call" &&
    descriptor.persistsInjection &&
    (binding.authority === "action-context" || binding.authority === "enforcing")
  ) {
    diagnostics.push({
      severity: "warning",
      code: "HOOK_PERSISTS_INJECTION",
      message: `Antigravity '${hostEvent}' runs before/after every model call and persists injectSteps across turns; handlers must deduplicate injections.`,
      event: binding.event,
      authority: binding.authority,
    });
  }

  return { binding, hostEvent, diagnostics };
}
