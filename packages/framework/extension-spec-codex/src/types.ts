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
  PluginAuthor,
  PluginHookRuntime,
  PluginSkillSource,
  PluginSpec,
};

// =============================================================================
// Materialization options + manifest
// =============================================================================

/** Input to `materializeCodexPlugin`. Accepts either a legacy `ExtensionSpec`
 *  or a declarative `PluginSpec` (`@gonk/extension-spec/plugin`) and translates
 *  it into Codex's filesystem plugin contract. */
export interface MaterializeCodexOptions {
  /** The shared host-agnostic spec (`ExtensionSpec` or declarative `PluginSpec`) to materialize. */
  spec: ExtensionSpec | PluginSpec;

  /** Plugin root on disk. The materializer writes only inside this directory,
   *  creating it when missing. */
  outDir: string;

  /** Package name to record in `.codex-plugin/plugin.json`.
   *  Falls back to `spec.id` when absent. */
  packageName?: string;

  /** Version string recorded in `.codex-plugin/plugin.json`.
   *  Defaults to `"0.0.0"` so install-time callers can pin it explicitly. */
  version?: string;

  /** Optional plugin author metadata (opt-in; omitted unless supplied here or
   *  via `manifest.author`). */
  author?: string | PluginAuthor;

  /** Optional Codex marketplace/interface metadata. Values supplied here
   *  override the defaults derived from the spec. */
  interface?: Partial<CodexPluginInterface>;

  /** Extra manifest fields copied into `.codex-plugin/plugin.json`.
   *  Useful for author/homepage/license metadata owned by the package. */
  manifest?: Partial<
    Omit<
      CodexPluginManifest,
      "name" | "version" | "description" | "skills" | "mcpServers" | "interface"
    >
  >;

  /** Optional override of how the spec command maps to Codex skill files.
   *  Defaults to one skill at `skills/gonk-<command.name>/SKILL.md`. */
  skillPlacement?: SkillPlacementPolicy;

  /** Optional override for translating portable spec hooks into Codex hook
   *  events. Action-context placements require an explicit policy choice;
   *  the default remains side-effect-only during a turn. */
  hookPlacement?: CodexHookPlacementPolicy;

  /** Relative path to the plugin's bundled ESM hook runner inside `outDir`
   *  (e.g. `"dist/hook-runner.mjs"`). Used to construct the default
   *  `$PLUGIN_ROOT`-anchored Node command when `hookDispatchBinary` is omitted. */
  hookRunnerPath?: string;

  /** Command prefix referenced from generated `hooks/hooks.json` entries.
   *  Must contain `$PLUGIN_ROOT`. Defaults to the plugin's bundled ESM runner
   *  at `node "$PLUGIN_ROOT/dist/hook-runner.mjs"`. */
  hookDispatchBinary?: string;

  /** Explicit skills to write. Accepts inline `CodexSkill` entries as well as
   *  canonical `PluginSkillSource` directories (`{ kind: "directory", dir }`)
   *  or inline skill sources (`{ kind: "inline", ... }`). When omitted, the
   *  default derives one skill from `spec.command` if present. */
  skills?: readonly (CodexSkill | PluginSkillSource)[];

  /** Optional MCP server entry. When present the materializer writes `.mcp.json`
   *  and points the plugin manifest's `mcpServers` field at it. */
  mcpServerEntry?: McpServerEntry;

  /** Key used under `.mcp.json` -> `mcpServers`.
   *  Defaults to `gonk-${spec.id}` to match the existing gonk Codex packages and
   *  keep server identity distinct from Claude's bare capability keys. */
  mcpServerKey?: string;

  /** When `true`, throw on any materialization diagnostic (including warnings
   *  for dropped non-enforcing hooks). Dropped `enforcing` bindings always
   *  throw unless `strict: false` is explicitly passed alongside `onDiagnostic`. */
  strict?: boolean;

  /** Optional diagnostic sink invoked whenever a portable hook binding cannot
   *  be mapped onto Codex's native hook table. */
  onDiagnostic?: (diagnostic: MaterializationDiagnostic) => void;
}

/** Shape of a single entry under `.mcp.json` -> `mcpServers`. Codex plugin
 *  examples use stdio entries with relative cwd rooted at the plugin directory,
 *  but HTTP entries (including `@gonk/extension-spec/plugin`'s
 *  `StreamableHttpMcpServerEntry`) are also supported. */
export interface McpServerEntry {
  type?: "stdio" | "http";
  transport?: "stdio" | "http";
  command?: string;
  args?: readonly string[];
  cwd?: string;
  env?: Readonly<Record<string, string>>;
  url?: string;
  bearer_token_env_var?: string;
  bearerTokenEnvVar?: string;
  /** Written as `http_headers`, the key Codex reads. */
  headers?: Readonly<Record<string, string>>;
}

// =============================================================================
// Codex plugin manifest shape
// =============================================================================

/** The shape written to `<pluginRoot>/.codex-plugin/plugin.json`. This models
 *  the keys gonk emits rather than every possible Codex marketplace field. */
export interface CodexPluginManifest {
  name: string;
  version: string;
  description: string;
  author?: {
    name: string;
    email?: string;
    url?: string;
  };
  homepage?: string;
  repository?: string;
  license?: string;
  keywords?: string[];
  skills?: string;
  mcpServers?: string;
  hooks?: string;
  interface?: CodexPluginInterface;
  bundledContentVariant?: string;
}

export interface CodexPluginInterface {
  displayName: string;
  shortDescription: string;
  longDescription: string;
  developerName?: string;
  category?: string;
  capabilities?: string[];
  websiteURL?: string;
  privacyPolicyURL?: string;
  termsOfServiceURL?: string;
  supportURL?: string;
  logo?: string;
  logoDark?: string;
  composerIcon?: string;
  defaultPrompt?: string[];
  brandColor?: string;
  brandColorDark?: string;
  screenshots?: string[];
}

// =============================================================================
// Skills
// =============================================================================

export interface CodexSkill {
  /** Directory name under `skills/`, e.g. `gonk-memory`. */
  name: string;
  /** Short routing description written to YAML frontmatter. */
  description: string;
  /** Markdown body written after frontmatter. */
  body: string;
}

export type SkillPlacementResult = CodexSkill | "drop";

export interface SkillPlacementInput {
  spec: ExtensionSpec;
  command: SlashCommandSpec;
  subcommands: Array<[string, SubcommandSpec]>;
}

export type SkillPlacementPolicy = (input: SkillPlacementInput) => SkillPlacementResult;

// =============================================================================
// Hooks
// =============================================================================

export type CodexHookEvent =
  | "SessionStart"
  | "PreToolUse"
  | "PermissionRequest"
  | "PostToolUse"
  | "PreCompact"
  | "PostCompact"
  | "UserPromptSubmit"
  | "SubagentStart"
  | "SubagentStop"
  | "PreModelRequest"
  | "PostModelRequest"
  | "Stop"
  | "SessionEnd"
  | "Interrupt";

/** Codex accepts additionalContext from these hooks after a session starts. */
export type CodexActionContextEvent =
  | "PreToolUse"
  | "PostToolUse"
  | "UserPromptSubmit"
  | "SubagentStart";

/** Codex lets a hook on these events refuse, rewrite or continue the work. */
export type CodexEnforcingEvent = "PreToolUse" | "PostToolUse" | "UserPromptSubmit" | "Stop";

export interface CodexHookCommand {
  type: "command";
  command: string;
  timeout?: number;
  statusMessage?: string;
  /** Tokens of context Codex passes to the model before it writes the rest to
   *  a file. Codex's own default is 2,500. */
  additionalContextLimit?: number;
}

export interface CodexHookMatcher {
  matcher?: string;
  hooks: CodexHookCommand[];
}

export interface CodexHooksFile {
  hooks: Partial<Record<CodexHookEvent, CodexHookMatcher[]>>;
}

/** `SessionStart` context is the default model-visible boundary. Its `compact`
 *  and `fork` sources are supported start boundaries. */
export interface CodexBoundaryHookPlacement {
  kind: "boundary-context";
  event: "SessionStart";
  matcher: string;
  command: CodexHookCommand;
}

/** Explicit opt-in for event-specific context that can change the active turn.
 *  The default policy never creates this placement. */
export interface CodexActionContextHookPlacement {
  kind: "action-context";
  event: CodexActionContextEvent;
  matcher?: string;
  command: CodexHookCommand;
}

/** A policy hook that may refuse, rewrite or continue. Only a
 *  `PluginHookRuntime` handler can answer one. */
export interface CodexEnforcingHookPlacement {
  kind: "enforcing";
  event: CodexEnforcingEvent;
  matcher?: string;
  command: CodexHookCommand;
}

/** Side-effect placements never emit prompt/developer context. */
export interface CodexSideEffectHookPlacement {
  kind: "side-effect";
  event: CodexHookEvent;
  matcher?: string;
  command: CodexHookCommand;
}

export type CodexHookPlacement =
  | CodexBoundaryHookPlacement
  | CodexActionContextHookPlacement
  | CodexEnforcingHookPlacement
  | CodexSideEffectHookPlacement;

/** The host event and context authority encoded in each materialized command. */
export type CodexHookPlacementAuthorization =
  | Pick<CodexBoundaryHookPlacement, "kind" | "event">
  | Pick<CodexActionContextHookPlacement, "kind" | "event">
  | Pick<CodexEnforcingHookPlacement, "kind" | "event">
  | Pick<CodexSideEffectHookPlacement, "kind" | "event">;

export interface CodexHookPlacementInput {
  specEvent: string;
  specId: string;
  dispatchBinary: string;
  /** Build a dispatcher command that binds this portable hook to the exact
   *  Codex placement. Use this for every placement returned by a custom policy. */
  dispatchCommand: (placement: CodexHookPlacementAuthorization) => CodexHookCommand;
}

export type CodexHookPlacementPolicy = (
  input: CodexHookPlacementInput,
) => CodexHookPlacement[];
