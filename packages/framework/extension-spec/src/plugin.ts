/**
 * Pure, client-safe plugin contracts shared across out-of-process Gonk host
 * adapters (Antigravity, Claude Code, Codex) and provider-aware installers.
 *
 * ZERO `node:*` imports: checked by `scripts/check-client-safe-contracts.mjs`.
 */

// =============================================================================
// Provider-specific placement contract
// =============================================================================

/** Caller-supplied context describing where a running provider reads its
 *  plugins from. Kept strictly independent from Gonk's shared state binding
 *  (`@gonk/store/host-storage`): isolated provider homes (T3's private
 *  `GEMINI_HOME`, Codex `CODEX_HOME`/shadow homes, Claude `CLAUDE_CONFIG_DIR`,
 *  Pi `PI_CODING_AGENT_DIR`) determine where plugin files are discovered, while
 *  Gonk state remains shared across hosts via `@gonk/scope`. */
export interface ProviderPlacementInput {
  /** Kebab-case plugin identifier (e.g. `"comms"`, `"antigravity-comms"`). */
  readonly pluginId: string;
  /** User/profile-level install vs. workspace/project-level install. */
  readonly scope: "user" | "project";
  /** Effective provider config root supplied by the installer/host (e.g.
   *  `GEMINI_HOME`, `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `PI_CODING_AGENT_DIR`). */
  readonly providerConfigRoot?: string;
  /** Workspace or repository root for project-scoped placement. */
  readonly workspaceRoot?: string;
  /** Optional environment map for host-default fallback when
   *  `providerConfigRoot` is omitted. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Concrete filesystem targets resolved by a host adapter for a given
 *  `ProviderPlacementInput`. */
export interface ResolvedPluginPlacement {
  readonly host: string;
  readonly scope: "user" | "project";
  /** Directory passed as `outDir` to the host materializer. */
  readonly pluginDir: string;
  /** Parent discovery root scanned by the host. */
  readonly discoveryRoot: string;
  /** Optional host configuration file controlling enablement (e.g. `config/config.json`). */
  readonly enablementPath?: string;
  /** Optional manifest/registry file for explicit workspace registration (e.g. `.agents/plugins.json`). */
  readonly registryPath?: string;
  /** Optional CLI flags required by the host to load a local/unregistered
   *  plugin directory (e.g. Claude Code `["--plugin-dir", pluginDir]`). */
  readonly loadArgs?: readonly string[];
}

export type PluginPlacementResolver = (input: ProviderPlacementInput) => ResolvedPluginPlacement;

// =============================================================================
// MCP server entries (stdio + Streamable HTTP)
// =============================================================================

export interface StdioMcpServerEntry {
  readonly transport?: "stdio";
  readonly command: string;
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface StreamableHttpMcpServerEntry {
  readonly transport: "http";
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly bearerTokenEnvVar?: string;
}

export type McpServerEntry = StdioMcpServerEntry | StreamableHttpMcpServerEntry;

// =============================================================================
// Skills & rules
// =============================================================================

export type PluginSkillSource =
  | {
      readonly kind: "directory";
      /** Path to a canonical skill directory containing `SKILL.md` (and optional
       *  sibling resources such as `scripts/` or `references/`). */
      readonly dir: string;
      /** Target directory name under `skills/`. Defaults to basename of `dir`. */
      readonly name?: string;
    }
  | {
      readonly kind: "inline";
      /** Directory name under `skills/`, e.g. `"gonk-comms"`. */
      readonly name: string;
      /** Short routing description written to YAML frontmatter. */
      readonly description: string;
      /** Markdown body written after frontmatter. */
      readonly body: string;
    };

export interface PluginRuleFile {
  /** Filename under `rules/`, e.g. `"AGENTS.md"`. */
  readonly filename: string;
  readonly content: string;
}

// =============================================================================
// Portable hook timing, authority, and typed execution contract
// =============================================================================

/** Portable hook events with explicit host-timing semantics. Events with
 *  incompatible cadences (e.g. once-per-prompt `user_prompt_submit` vs.
 *  per-LLM-call `before_model_call`) are kept distinct so adapters never
 *  silently conflate them. */
export type PortableHookEvent =
  | "session_start"
  | "user_prompt_submit"
  | "before_model_call"
  | "after_model_call"
  | "before_tool"
  | "after_tool"
  | "turn_complete"
  | "session_end";

export type HookCadence =
  | "session-boundary"
  | "per-user-turn"
  | "per-model-call"
  | "per-tool-call"
  | "turn-end"
  | "session-end";

/** Explicit privilege boundary encoded into each materialized hook command:
 *  - `boundary-context`: may inject model-visible context at session boundaries.
 *  - `action-context`: may inject context during an active turn (explicit opt-in).
 *  - `enforcing`: may veto, gate, rewrite args, terminate, or force-continue.
 *    A handler that throws or times out decides nothing, so the call goes ahead:
 *    use this to steer an agent, and a sandbox to contain one.
 *  - `side-effect`: observe-only; runner discards any context or decision output. */
export type HookAuthority = "boundary-context" | "action-context" | "enforcing" | "side-effect";

/** Host adapter declaration of a native hook event's real runtime semantics. */
export interface HostHookEventDescriptor<HostEvent extends string = string> {
  readonly event: HostEvent;
  readonly cadence: HookCadence;
  /** Whether injected steps/messages persist in the conversation trajectory
   *  across subsequent model calls (true for Antigravity `injectSteps`). */
  readonly persistsInjection: boolean;
  readonly supportedAuthorities: readonly HookAuthority[];
  /** Whether this host event uses tool-name matchers (e.g. `PreToolUse`). */
  readonly usesMatcher: boolean;
}

/** Declarative hook binding inside a `PluginSpec`. */
export interface PortableHookBinding {
  readonly event: PortableHookEvent;
  readonly authority: HookAuthority;
  /** Optional matcher regex for tool events (`before_tool`, `after_tool`). Default `"*"`. */
  readonly matcher?: string;
  /** Optional per-hook timeout in seconds. */
  readonly timeoutSeconds?: number;
}

export interface PortableToolCall {
  readonly id?: string;
  readonly name: string;
  readonly args?: Record<string, unknown>;
}

/** Typed runtime context passed to portable hook handlers. */
export interface PortableHookContext {
  readonly host: string;
  readonly event: PortableHookEvent;
  readonly hostEvent: string;
  readonly authority: HookAuthority;
  /** Resolved workspace/project cwd (never silently the plugin install directory). */
  readonly cwd: string;
  /** Native conversation / session / thread id when exposed by the host. */
  readonly sessionId?: string;
  /** Host-supplied trigger source (e.g. `"startup"`, `"resume"`, `"compact"`). */
  readonly source?: string;
  /** Tool call details on `before_tool` / `after_tool` events. */
  readonly toolCall?: PortableToolCall;
  /** Error text when `after_tool` reports a call that failed, on hosts that
   *  say so (Claude Code, Antigravity). */
  readonly toolError?: string;
  /** Raw parsed host payload for host-specific metadata access. */
  readonly rawEvent: Record<string, unknown>;
  /** Inject model-visible context. Present only when the binding's authority
   *  permits context injection on this host event. */
  readonly injectContext?: (text: string) => void;
}

/** Typed enforcement decision returned by an `enforcing` hook handler.
 *
 *  Return nothing to have no opinion: the host's own permission rules decide.
 *  `allow` is stronger. It approves the call, and Claude Code and Antigravity
 *  then skip the prompt the user would have seen. `overwrite` is merged over
 *  the call's arguments. Codex cannot ask, so `ask` becomes a denial there. */
export type PortableHookResult =
  | void
  | {
      readonly decision: "allow";
      readonly reason?: string;
      readonly overwrite?: Record<string, unknown>;
      readonly permissionOverrides?: readonly string[];
    }
  | {
      readonly decision: "deny";
      readonly reason?: string;
    }
  | {
      readonly decision: "ask" | "force_ask";
      readonly reason?: string;
    }
  | {
      readonly decision: "continue";
      readonly reason?: string;
    }
  | {
      readonly decision: "terminate";
      readonly userMessage?: string;
    };

export type PortableHookHandler = (
  ctx: PortableHookContext,
) => PortableHookResult | Promise<PortableHookResult>;

/** Runtime hook registry bundled into a plugin's ESM hook runner. */
export interface PluginHookRuntime {
  readonly id: string;
  readonly handlers: Partial<Record<PortableHookEvent, PortableHookHandler>>;
}

// =============================================================================
// Plugin spec & materialization diagnostics/manifest
// =============================================================================

export interface PluginAuthor {
  readonly name: string;
  readonly email?: string;
  readonly url?: string;
}

export interface PluginSpec {
  /** Stable kebab-case identifier (e.g. `"comms"`, `"persona"`). */
  readonly id: string;
  /** Human-readable description. */
  readonly description: string;
  /** Optional display name. Defaults to `id`. */
  readonly name?: string;
  /** Optional semantic version string. */
  readonly version?: string;
  readonly author?: string | PluginAuthor;
  readonly homepage?: string;
  readonly repository?: string | { readonly type: "git"; readonly url: string };
  /** Whether the plugin ships disabled by default (supported by Antigravity). */
  readonly disabled?: boolean;
  /** MCP servers exposed by this plugin (stdio and/or Streamable HTTP). */
  readonly mcpServers?: Readonly<Record<string, McpServerEntry>>;
  /** Canonical `SKILL.md` directories or inline skill definitions. */
  readonly skills?: readonly PluginSkillSource[];
  /** Optional rule markdown files (e.g. `AGENTS.md`). */
  readonly rules?: readonly PluginRuleFile[];
  /** Declarative lifecycle hook bindings; handlers live in the bundled runner. */
  readonly hooks?: readonly PortableHookBinding[];
}

export type MaterializationDiagnosticSeverity = "warning" | "error";

export interface MaterializationDiagnostic {
  readonly severity: MaterializationDiagnosticSeverity;
  readonly code:
    | "UNSUPPORTED_HOOK_EVENT"
    | "UNSUPPORTED_HOOK_AUTHORITY"
    | "UNSUPPORTED_MCP_FIELD"
    | "HOOK_PERSISTS_INJECTION"
    | "MISSING_HOOK_RUNNER"
    | "RESERVED_PLUGIN_NAME"
    | "SYMLINK_DISABLES_HOOKS";
  readonly message: string;
  readonly event?: PortableHookEvent;
  readonly authority?: HookAuthority;
}

export interface MaterializationManifest {
  readonly pluginRoot: string;
  readonly specId: string;
  readonly packageName: string;
  readonly written: string[];
  readonly manifestPath: string;
}

export interface MaterializationResult extends MaterializationManifest {
  readonly diagnostics: readonly MaterializationDiagnostic[];
}

// =============================================================================
// Incremental interop from legacy ExtensionSpec
// =============================================================================

/** Structural subset of `ExtensionSpec` accepted by `pluginSpecFromExtensionSpec`
 *  so this subpath stays free of external package dependencies. */
export interface LegacyExtensionSpecLike {
  readonly id: string;
  readonly description: string;
  readonly defaultEnabled?: boolean;
  readonly hooks?: Readonly<Record<string, unknown>>;
  readonly command?: PluginCommandLike;
}

/** Structural subset of `SlashCommandSpec` that `commandSkill` reads. */
export interface PluginCommandLike {
  readonly name: string;
  readonly description: string;
  readonly subcommands?: Readonly<
    Record<string, { readonly description: string; readonly requires?: () => boolean }>
  >;
}

/** One skill that teaches a model a spec's command and its verbs. Skills are the
 *  one command surface that Claude Code, Codex and Antigravity plugins share. */
export function commandSkill(spec: {
  readonly description: string;
  readonly command: PluginCommandLike;
}): Extract<PluginSkillSource, { kind: "inline" }> {
  const { command } = spec;
  const verbs = Object.entries(command.subcommands ?? {})
    .filter(([, verb]) => verb.requires?.() !== false)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, verb]) => `- ${name}: ${verb.description}`);
  return {
    kind: "inline",
    name: `gonk-${command.name}`,
    description: command.description || spec.description,
    body: [
      `# ${toDisplayName(command.name)}`,
      "",
      spec.description,
      "",
      ...(verbs.length > 0 ? ["Available verbs:", "", ...verbs, ""] : []),
      "Use this plugin's MCP tools to carry them out.",
    ].join("\n"),
  };
}

export function toDisplayName(id: string): string {
  return id
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

const LEGACY_HOOK_MAP: Readonly<
  Record<string, { readonly event: PortableHookEvent; readonly authority: HookAuthority }>
> = {
  session_start: { event: "session_start", authority: "boundary-context" },
  session_end: { event: "session_end", authority: "side-effect" },
  turn_complete: { event: "turn_complete", authority: "side-effect" },
  before_provider_request: { event: "before_model_call", authority: "side-effect" },
  tool_complete: { event: "after_tool", authority: "side-effect" },
};

/** Lift a legacy `ExtensionSpec` into a declarative `PluginSpec` for incremental
 *  migration without rewriting existing specs upfront. */
export function pluginSpecFromExtensionSpec(
  spec: LegacyExtensionSpecLike,
  overrides: Partial<Omit<PluginSpec, "id" | "description">> = {},
): PluginSpec {
  const derivedHooks: PortableHookBinding[] = [];
  for (const rawEvent of Object.keys(spec.hooks ?? {}).sort()) {
    const mapped = LEGACY_HOOK_MAP[rawEvent];
    if (mapped) derivedHooks.push(mapped);
  }
  return {
    id: spec.id,
    description: spec.description,
    ...(spec.defaultEnabled === false ? { disabled: true } : {}),
    ...(derivedHooks.length > 0 ? { hooks: derivedHooks } : {}),
    ...(spec.command ? { skills: [commandSkill({ description: spec.description, command: spec.command })] } : {}),
    ...overrides,
  };
}
