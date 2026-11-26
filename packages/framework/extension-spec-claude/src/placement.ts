import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { assertValidPluginId, pluginPath, shellQuote } from "@gonk/extension-spec/node";
import type {
  PluginPlacementResolver,
  ProviderPlacementInput,
  ResolvedPluginPlacement,
} from "@gonk/extension-spec/plugin";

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

/** Resolve where Claude Code discovers and enables a plugin.
 *
 *  - `scope: "project"` → `<workspaceRoot>/.claude/plugins/<pluginId>`
 *    (with settings at `<workspaceRoot>/.claude/settings.json`).
 *  - `scope: "user"` → `<claudeConfigDir>/plugins/cache/<pluginId>`
 *    (with settings at `<claudeConfigDir>/settings.json` and registry at
 *    `<claudeConfigDir>/plugins/installed_plugins.json`), where
 *    `claudeConfigDir` comes from `providerConfigRoot`, then
 *    `env.CLAUDE_CONFIG_DIR`, then `env.HOME/.claude`, then `~/.claude`.
 *
 *  This target governs plugin artifact discovery ONLY — never Gonk's shared
 *  state storage (`@gonk/store/host-storage`). */
export const resolveClaudePluginPlacement: PluginPlacementResolver = (
  input: ProviderPlacementInput,
): ResolvedPluginPlacement => {
  assertValidPluginId(input.pluginId, "Claude plugin");

  if (input.scope === "project") {
    const workspaceRoot = input.workspaceRoot?.trim();
    if (!workspaceRoot) {
      throw new Error("Project-scoped Claude placement requires `workspaceRoot`");
    }
    const resolvedWorkspace = resolve(workspaceRoot);
    const discoveryRoot = join(resolvedWorkspace, ".claude", "plugins");
    return {
      host: "claude",
      scope: "project",
      discoveryRoot,
      pluginDir: pluginPath(discoveryRoot, input.pluginId),
      enablementPath: join(resolvedWorkspace, ".claude", "settings.json"),
    };
  }

  const env = input.env ?? process.env;
  const claudeConfigDir = resolve(
    input.providerConfigRoot?.trim() ||
      env.CLAUDE_CONFIG_DIR?.trim() ||
      (env.HOME?.trim() ? join(env.HOME.trim(), ".claude") : join(homedir(), ".claude")),
  );
  const discoveryRoot = join(claudeConfigDir, "plugins", "cache");
  return {
    host: "claude",
    scope: "user",
    discoveryRoot,
    pluginDir: pluginPath(discoveryRoot, input.pluginId),
    enablementPath: join(claudeConfigDir, "settings.json"),
    registryPath: join(claudeConfigDir, "plugins", "installed_plugins.json"),
  };
};

// =============================================================================
// Default command placement
// =============================================================================

/** Default mapping from `<SlashCommandSpec, verb>` to a Claude command file. */
export const defaultCommandPlacement: CommandPlacementPolicy = (input) => {
  const { command, verb, subcommand } = input;
  if (verb === null) return bareCommandFile(command);
  if (!subcommand) return "drop";
  return verbCommandFile(command.name, verb, subcommand);
};

function bareCommandFile(command: CommandPlacementInput["command"]): CommandPlacementResult {
  const verbs = Object.entries(command.subcommands ?? {})
    .filter(([, sub]) => sub.requires?.() !== false)
    .map(([verb, sub]) => `- \`/${command.name} ${verb}\` — ${sub.description}`);

  const body = [
    `# /${command.name}`,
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
    filename: `${command.name}.md`,
    body,
    frontmatter,
  };
}

function verbCommandFile(
  commandName: string,
  verb: string,
  subcommand: NonNullable<CommandPlacementInput["subcommand"]>,
): CommandPlacementResult {
  if (subcommand.requires?.() === false) return "drop";

  const positionalHint = (subcommand.positional ?? [])
    .map((p) => (p.required === false ? `[${p.name}]` : `<${p.name}>`))
    .join(" ");

  const body = [
    `# /${commandName} ${verb}`,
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
    filename: `${commandName}-${verb}.md`,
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
  after_tool: ["PostToolUse"],
  tool_complete: ["PostToolUse"],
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
