import type { ExtensionSpec, SlashCommandSpec, SubcommandSpec } from "@gonk/extension-spec";
import type {
  MaterializationDiagnostic,
  MaterializationManifest,
  PluginAuthor,
  PluginHookRuntime,
  PluginSkillSource,
  PluginSpec,
} from "@gonk/extension-spec/plugin";

export type {
  MaterializationDiagnostic,
  MaterializationManifest,
  PluginHookRuntime,
  PluginSkillSource,
  PluginSpec,
};

// =============================================================================
// Materialization options + manifest
// =============================================================================

/** Input to `materializeClaudePlugin`. Accepts either a legacy `ExtensionSpec`
 *  or a declarative `PluginSpec` (`@gonk/extension-spec/plugin`) and translates
 *  it into Claude Code's filesystem-discovered plugin contract. */
export interface MaterializeClaudeOptions {
  /** The spec (`ExtensionSpec` or declarative `PluginSpec`) to materialize. Required. */
  spec: ExtensionSpec | PluginSpec;

  /** Plugin root on disk. Required — the materializer writes inside this
   *  directory. `resolveClaudePluginPlacement` names a folder Claude Code
   *  loads from; a marketplace can also point at any folder. The directory
   *  will be created if missing. */
  outDir: string;

  /** Package name to record in `plugin.json` (e.g. `"@gonk/claude-memory"`).
   *  Falls back to `spec.id` when absent. */
  packageName?: string;

  /** Version string recorded in `plugin.json`. Defaults to `"0.0.0"`. */
  version?: string;

  /** Optional override of how each command/subcommand maps to a skill at
   *  `skills/<name>/SKILL.md`, which users run as `/<plugin>:<name>`. Default
   *  flattens `<name> <verb>` to `<name>-<verb>`. */
  commandPlacement?: CommandPlacementPolicy;

  /** Optional override of how hooks map to Claude hook events. Default uses
   *  the table in `placement.ts`. */
  hookPlacement?: HookPlacementPolicy;

  /** Optional relative path to a plugin-bundled ESM hook runner inside `outDir`
   *  (e.g. `"dist/hook-runner.mjs"`). Emits `node "${CLAUDE_PLUGIN_ROOT}/<path>"`
   *  in `hooks/hooks.json` when `hookDispatchBinary` is omitted, removing any
   *  runtime dependency on `gonk-claude-hook` being on `$PATH`. Defaults to
   *  `dist/hook-runner.mjs` when that file exists. */
  hookRunnerPath?: string;

  /** Optional shim binary the materializer references from `hooks/hooks.json`.
   *  Default: `gonk-claude-hook` (resolved from $PATH at hook-fire time), or
   *  `node "${CLAUDE_PLUGIN_ROOT}/<hookRunnerPath>"` when there is a runner. */
  hookDispatchBinary?: string;

  /** Optional canonical `skills/` sources (directories containing `SKILL.md`
   *  and sibling resources, or inline skill definitions). When present, the
   *  materializer writes `skills/<name>/...` and sets `skills: "./skills/"` in
   *  `.claude-plugin/plugin.json`. */
  skills?: readonly PluginSkillSource[];

  /** Optional single per-plugin MCP server entry (stdio or Streamable HTTP).
   *  Registered in `.mcp.json` under `spec.id`. */
  mcpServerEntry?: McpServerEntry;

  /** Optional map of named MCP server entries (stdio and/or Streamable HTTP).
   *  Merged into `.mcp.json` alongside `mcpServerEntry` if both are supplied. */
  mcpServers?: Readonly<Record<string, McpServerEntry>>;

  /** When `true`, throw on any materialization diagnostic. Dropped `enforcing`
   *  bindings always throw unless `strict: false` is passed with `onDiagnostic`. */
  strict?: boolean;

  /** Optional diagnostic sink invoked whenever a portable hook binding cannot
   *  be mapped onto Claude Code's native hook table. */
  onDiagnostic?: (diagnostic: MaterializationDiagnostic) => void;
}

/** Stdio MCP server entry for Claude `.mcp.json`. */
export interface StdioClaudeMcpServerEntry {
  readonly type?: "stdio";
  readonly transport?: "stdio";
  /** Executable Claude spawns at session start (e.g. `"node"`). */
  readonly command: string;
  /** Arguments passed to `command`. Use the literal string
   *  `${CLAUDE_PLUGIN_ROOT}` to reference paths inside the plugin tree;
   *  Claude expands it at connect time. */
  readonly args?: readonly string[];
  readonly cwd?: string;
  /** Environment variables set on the spawned server. Same
   *  `${CLAUDE_PLUGIN_ROOT}` expansion applies. */
  readonly env?: Readonly<Record<string, string>>;
}

/** Streamable HTTP MCP server entry for Claude `.mcp.json`. */
export interface HttpClaudeMcpServerEntry {
  readonly type?: "http";
  readonly transport?: "http";
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** Optional environment variable holding a bearer token. Materialized into
   *  `headers.Authorization = "Bearer ${<var>}"` when no explicit
   *  `Authorization` header is already provided. */
  readonly bearerTokenEnvVar?: string;
}

/** Shape of a single entry under `.mcp.json` → `mcpServers` (stdio or
 *  Streamable HTTP, compatible with `@gonk/extension-spec/plugin`'s
 *  `McpServerEntry`). */
export type McpServerEntry = StdioClaudeMcpServerEntry | HttpClaudeMcpServerEntry;

// =============================================================================
// Placement policies
// =============================================================================

/** Result of placing a slash-command verb (or the bare command) into a Claude
 *  skill. Returning `"drop"` skips materialization. */
export type CommandPlacementResult =
  | { name: string; body: string; frontmatter?: CommandFrontmatter }
  | "drop";

/** Input shape for the command placement function. `verb` is `null` for the
 *  bare `/<name>` invocation (no subcommand). */
export interface CommandPlacementInput {
  command: SlashCommandSpec;
  /** Verb name for subcommands; `null` for the bare command. */
  verb: string | null;
  /** The verb's subcommand spec; `null` for the bare command. */
  subcommand: SubcommandSpec | null;
  /** Plugin name Claude puts before every skill: `/<pluginName>:<skill>`. */
  pluginName: string;
}

/** Decide where (and how) each command/verb is written as a Claude skill. */
export type CommandPlacementPolicy = (input: CommandPlacementInput) => CommandPlacementResult;

/** Claude skill frontmatter fields the materializer supports. Subset of
 *  what Claude understands; we only emit keys with values. */
export interface CommandFrontmatter {
  description?: string;
  "argument-hint"?: string;
  "allowed-tools"?: string;
  model?: string;
  "disable-model-invocation"?: boolean;
}

// =============================================================================
// Hook placement
// =============================================================================

/** Spec-side hook event names recognized by the default hook placement. */
export type SpecHookEvent =
  | "session_start"
  | "session_end"
  | "turn_complete"
  | "before_provider_request"
  | "user_prompt_submit"
  | "before_tool"
  | "after_tool"
  | "tool_complete";

/** Claude hook event names Gonk places hooks on. See
 *  https://code.claude.com/docs/en/hooks for the full set. */
export type ClaudeHookEvent =
  | "SessionStart"
  | "SessionEnd"
  | "Stop"
  | "SubagentStop"
  | "PreToolUse"
  | "PostToolUse"
  | "PostToolUseFailure"
  | "UserPromptSubmit"
  | "PreCompact"
  | "Notification"
  | "PermissionRequest";

/** Single entry inside Claude's `hooks/hooks.json` matcher-list. */
export interface ClaudeHookCommand {
  type: "command";
  command: string;
  timeout?: number;
  /** Run in the background without holding the turn. */
  async?: boolean;
  /** Run in the background and wake the session when the command exits 2. */
  asyncRewake?: boolean;
  statusMessage?: string;
}

export interface ClaudeHookMatcher {
  matcher: string;
  hooks: ClaudeHookCommand[];
}

export interface ClaudeHooksFile {
  description?: string;
  hooks: Partial<Record<ClaudeHookEvent, ClaudeHookMatcher[]>>;
}

/** Decide which Claude hook events each spec-side hook surfaces under, and
 *  with what shell command. Returning an empty array drops the hook. */
export type HookPlacementPolicy = (input: HookPlacementInput) => Array<{
  event: ClaudeHookEvent;
  command: ClaudeHookCommand;
}>;

export interface HookPlacementInput {
  /** The spec-side hook event name (loose string because specs may use any
   *  event identifier). */
  specEvent: string;
  /** Spec id (for building dispatch commands). */
  specId: string;
  /** Dispatch binary the materializer was configured with. */
  dispatchBinary: string;
}

// =============================================================================
// Plugin manifest shape
// =============================================================================

/** The shape written to `<pluginRoot>/.claude-plugin/plugin.json`. We don't
 *  exhaustively model Claude's manifest — only the keys we emit. */
export interface ClaudePluginManifest {
  name: string;
  version: string;
  description: string;
  displayName?: string;
  author?: PluginAuthor;
  homepage?: string;
  repository?: string;
  defaultEnabled?: boolean;
  skills?: string;
  mcpServers?: string;
}
