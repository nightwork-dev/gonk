import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { assertValidPluginId, pluginPath, shellQuote } from "@gonk/extension-spec/node";
import type {
  MaterializationDiagnostic,
  PluginPlacementResolver,
  PortableHookBinding,
  PortableHookEvent,
  ProviderPlacementInput,
  ResolvedPluginPlacement,
} from "@gonk/extension-spec/plugin";

import { CLAUDE_HOOK_DESCRIPTORS } from "./host-profile.ts";
import type {
  ClaudeHookCommand,
  ClaudeHookEvent,
  CommandFrontmatter,
  CommandPlacementInput,
  CommandPlacementPolicy,
  CommandPlacementResult,
  HookPlacementInput,
  HookPlacementPolicy,
} from "./types.ts";

// =============================================================================
// Provider-specific plugin placement resolution
// =============================================================================

/** Resolve the folder Claude Code loads a plugin from in place: a plugin saved
 *  under a skills directory needs no marketplace and no install step, and loads
 *  as `<name>@skills-dir`.
 *
 *  - `scope: "project"` → `<workspaceRoot>/.claude/skills/<pluginId>`
 *  - `scope: "user"` → `<claudeConfigDir>/skills/<pluginId>`, where
 *    `claudeConfigDir` comes from `providerConfigRoot`, then
 *    `env.CLAUDE_CONFIG_DIR`, then `env.HOME/.claude`, then `~/.claude`.
 *
 *  Claude Code owns `plugins/cache/` and never scans a project's
 *  `.claude/plugins/`, so neither is a place to write. This target governs
 *  plugin discovery only, never Gonk's shared state storage
 *  (`@gonk/store/host-storage`). */
export const resolveClaudePluginPlacement: PluginPlacementResolver = (
  input: ProviderPlacementInput,
): ResolvedPluginPlacement => {
  assertValidPluginId(input.pluginId, "Claude plugin");

  const workspaceRoot = input.workspaceRoot?.trim();
  if (input.scope === "project" && !workspaceRoot) {
    throw new Error("Project-scoped Claude placement requires `workspaceRoot`");
  }
  const env = input.env ?? process.env;
  const configDir =
    input.scope === "project"
      ? join(resolve(workspaceRoot!), ".claude")
      : resolve(
          input.providerConfigRoot?.trim() ||
            env.CLAUDE_CONFIG_DIR?.trim() ||
            join(env.HOME?.trim() || homedir(), ".claude"),
        );
  const discoveryRoot = join(configDir, "skills");
  return {
    host: "claude",
    scope: input.scope,
    discoveryRoot,
    pluginDir: pluginPath(discoveryRoot, input.pluginId),
    enablementPath: join(configDir, "settings.json"),
  };
};

// =============================================================================
// Default command placement
// =============================================================================

/** Default mapping from `<SlashCommandSpec, verb>` to a Claude skill. */
export const defaultCommandPlacement: CommandPlacementPolicy = (input) => {
  const { command, verb, subcommand, pluginName } = input;
  if (verb === null) return bareCommandSkill(command, pluginName);
  if (!subcommand) return "drop";
  return verbSkill(command.name, verb, subcommand);
};

function bareCommandSkill(
  command: CommandPlacementInput["command"],
  pluginName: string,
): CommandPlacementResult {
  const verbs = Object.entries(command.subcommands ?? {})
    .filter(([, sub]) => sub.requires?.() !== false)
    .map(([verb, sub]) => `- \`/${pluginName}:${command.name}-${verb}\` — ${sub.description}`);

  const body = [
    `# ${command.name}`,
    "",
    command.description,
    "",
    verbs.length > 0 ? "## Available verbs" : "## No verbs available",
    "",
    ...(verbs.length > 0 ? verbs : ["(this command exposes no subcommands)"]),
    "",
    "Ask the user which verb to run, then invoke it as a follow-up.",
    "",
  ].join("\n");

  const frontmatter: CommandFrontmatter = {
    description: command.description,
  };

  return {
    name: command.name,
    body,
    frontmatter,
  };
}

function verbSkill(
  commandName: string,
  verb: string,
  subcommand: NonNullable<CommandPlacementInput["subcommand"]>,
): CommandPlacementResult {
  if (subcommand.requires?.() === false) return "drop";

  const positionalHint = (subcommand.positional ?? [])
    .map((p) => (p.required === false ? `[${p.name}]` : `<${p.name}>`))
    .join(" ");

  const body = [
    `# ${commandName} ${verb}`,
    "",
    subcommand.description,
    "",
    "## Task",
    "",
    `Perform the \`${verb}\` action for the \`${commandName}\` domain using the`,
    "following arguments verbatim:",
    "",
    "```text",
    "$ARGUMENTS",
    "```",
    "",
    "Use the appropriate MCP tool from this domain when available; otherwise",
    "report what you would have done and prompt the user to install the",
    `\`${commandName}\` MCP server.`,
    "",
  ].join("\n");

  const frontmatter: CommandFrontmatter = {
    description: subcommand.description,
  };
  if (positionalHint) frontmatter["argument-hint"] = positionalHint;

  return {
    name: `${commandName}-${verb}`,
    body,
    frontmatter,
  };
}

// =============================================================================
// Default hook placement
// =============================================================================

/** Mapping table from spec-side hook event names to Claude hook events. */
const SPEC_TO_CLAUDE_EVENTS: Record<string, ClaudeHookEvent[]> = {
  session_start: ["SessionStart"],
  session_end: ["SessionEnd"],
  turn_complete: ["Stop"],
  before_provider_request: ["UserPromptSubmit"],
  user_prompt_submit: ["UserPromptSubmit"],
  before_tool: ["PreToolUse"],
  after_tool: ["PostToolUse", "PostToolUseFailure"],
  tool_complete: ["PostToolUse", "PostToolUseFailure"],
};

export const defaultHookPlacement: HookPlacementPolicy = (input) => {
  const targets = SPEC_TO_CLAUDE_EVENTS[input.specEvent];
  if (!targets || targets.length === 0) return [];
  const command = buildDispatchCommand(input);
  return targets.map((event) => ({ event, command }));
};

function buildDispatchCommand(input: HookPlacementInput): ClaudeHookCommand {
  return {
    type: "command",
    command: `${input.dispatchBinary} ${shellQuote(input.specId)} ${shellQuote(input.specEvent)}`,
    timeout: 5,
  };
}

// =============================================================================
// Portable hook binding validation for declarative PluginSpec
// =============================================================================

const PORTABLE_TO_CLAUDE_EVENTS: Readonly<
  Partial<Record<PortableHookEvent, readonly ClaudeHookEvent[]>>
> = {
  session_start: ["SessionStart"],
  session_end: ["SessionEnd"],
  user_prompt_submit: ["UserPromptSubmit"],
  before_tool: ["PreToolUse"],
  after_tool: ["PostToolUse", "PostToolUseFailure"],
  turn_complete: ["Stop"],
};

export interface ClaudeHookBindingResolution {
  readonly binding: PortableHookBinding;
  /** Every Claude event the binding is written under; empty when unsupported. */
  readonly hostEvents: readonly ClaudeHookEvent[];
  readonly diagnostics: readonly MaterializationDiagnostic[];
}

/** Resolve one portable hook binding onto Claude Code's native hook table,
 *  validating per-event authority support (`CLAUDE_HOOK_DESCRIPTORS`). */
export function resolveClaudeHookBinding(
  binding: PortableHookBinding,
): ClaudeHookBindingResolution {
  const diagnostics: MaterializationDiagnostic[] = [];
  const hostEvents = PORTABLE_TO_CLAUDE_EVENTS[binding.event] ?? [];
  const hostEvent = hostEvents[0];
  if (!hostEvent) {
    diagnostics.push({
      severity: binding.authority === "enforcing" ? "error" : "warning",
      code: "UNSUPPORTED_HOOK_EVENT",
      message: `Claude Code does not support portable hook event '${binding.event}'.`,
      event: binding.event,
      authority: binding.authority,
    });
    return { binding, hostEvents: [], diagnostics };
  }

  const descriptor = CLAUDE_HOOK_DESCRIPTORS[hostEvent];
  if (!descriptor || !descriptor.supportedAuthorities.includes(binding.authority)) {
    const allowed = descriptor?.supportedAuthorities.join(", ") ?? "none";
    diagnostics.push({
      severity: binding.authority === "enforcing" ? "error" : "warning",
      code: "UNSUPPORTED_HOOK_AUTHORITY",
      message: `Claude event '${hostEvent}' (${binding.event}) does not support authority '${binding.authority}'; allowed: ${allowed}.`,
      event: binding.event,
      authority: binding.authority,
    });
    return { binding, hostEvents: [], diagnostics };
  }

  return { binding, hostEvents, diagnostics };
}
