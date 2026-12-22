import type {
  HookAuthority,
  MaterializationDiagnostic,
  MaterializationResult,
  PluginAuthor,
  PluginSpec,
  PortableHookBinding,
  PortableHookContext,
  PortableHookEvent,
} from "@gonk/extension-spec/plugin";

// =============================================================================
// Antigravity native manifest, MCP config, and hooks.json shapes
// =============================================================================

/** Root-level `plugin.json` manifest read by Antigravity native plugin discovery. */
export interface AntigravityPluginManifest {
  readonly name: string;
  readonly displayName?: string;
  readonly version?: string;
  readonly description?: string;
  readonly author?: string | { readonly name: string; readonly url?: string };
  readonly homepage?: string;
  readonly repository?: string | { readonly type: "git"; readonly url: string };
  readonly disabled?: boolean;
}

/** Single entry under root-level `mcp_config.json` → `mcpServers`. */
export type AntigravityMcpServerEntry =
  | {
      readonly command: string;
      readonly args?: readonly string[];
      readonly cwd?: string;
      readonly env?: Readonly<Record<string, string>>;
    }
  | {
      readonly url: string;
      readonly headers?: Readonly<Record<string, string>>;
    };

export interface AntigravityMcpConfigFile {
  readonly mcpServers: Readonly<Record<string, AntigravityMcpServerEntry>>;
}

export type AntigravityHookEvent =
  | "SessionStart"
  | "PreInvocation"
  | "PostInvocation"
  | "PreToolUse"
  | "PostToolUse"
  | "Stop";

export type AntigravityFlatHookEvent =
  | "SessionStart"
  | "PreInvocation"
  | "PostInvocation"
  | "Stop";

export type AntigravityToolHookEvent = "PreToolUse" | "PostToolUse";

export interface AntigravityHookHandler {
  readonly type: "command";
  readonly command: string;
  readonly timeout?: number;
}

export interface AntigravityToolHookGroup {
  readonly matcher: string;
  readonly hooks: AntigravityHookHandler[];
}

export interface AntigravityNamedHookSpec {
  readonly enabled?: boolean;
  SessionStart?: AntigravityHookHandler[];
  PreInvocation?: AntigravityHookHandler[];
  PostInvocation?: AntigravityHookHandler[];
  PreToolUse?: AntigravityToolHookGroup[];
  PostToolUse?: AntigravityToolHookGroup[];
  Stop?: AntigravityHookHandler[];
}

/** Root-level `hooks.json` keyed by named hook group. */
export type AntigravityHooksFile = Record<string, AntigravityNamedHookSpec>;

// =============================================================================
// Antigravity hook stdin/stdout protocol (camelCase protojson)
// =============================================================================

export interface AntigravityHookToolCall {
  readonly id?: string;
  readonly name?: string;
  readonly args?: Record<string, unknown>;
}

/** CamelCase stdin payload emitted by Antigravity lifecycle hooks. */
export interface AntigravityHookInput {
  readonly conversationId?: string;
  readonly workspacePaths?: readonly string[];
  readonly transcriptPath?: string;
  readonly artifactDirectoryPath?: string;
  readonly modelName?: string;
  readonly lastUserInput?: string;
  readonly hookEventName?: string;
  readonly cwd?: string;
  readonly stepIdx?: number;
  readonly toolCall?: AntigravityHookToolCall;
  readonly error?: string;
  readonly invocationNum?: number;
  readonly initialNumSteps?: number;
  readonly executionNum?: number;
  readonly terminationReason?: string;
  readonly fullyIdle?: boolean;
  readonly continuationActive?: boolean;
  readonly [key: string]: unknown;
}

export type AntigravityInjectedStep =
  | {
      readonly systemMessage: {
        readonly systemMessage: string;
        readonly metadata?: Record<string, unknown>;
      };
    }
  | { readonly userMessage: string }
  | { readonly errorMessage: { readonly userMessage: string } };

export interface AntigravityInjectionHookOutput {
  readonly injectSteps?: readonly AntigravityInjectedStep[];
  readonly terminationBehavior?: "" | "terminate" | "force_continue";
}

export interface AntigravityPreToolUseOutput {
  readonly decision: "allow" | "deny" | "ask" | "force_ask";
  readonly reason?: string;
  readonly permissionOverrides?: readonly string[];
  readonly overwrite?: Record<string, unknown>;
}

export interface AntigravityStopOutput {
  readonly decision: "continue";
  readonly reason?: string;
}

export type AntigravityHookOutput =
  | AntigravityInjectionHookOutput
  | AntigravityPreToolUseOutput
  | AntigravityStopOutput
  | Record<string, never>;

// =============================================================================
// Conversation & workspace identity
// =============================================================================

export interface AntigravitySessionIdentity {
  readonly identityKind: "session";
  /** Native Antigravity `conversationId`. */
  readonly conversationId: string;
  /** Host-prefixed session key for `@gonk/scope` (`antigravity:<id>`). */
  readonly scopeSessionId: string;
  /** Resolved canonical workspace root when known (never plugin root). */
  readonly workspaceRoot?: string;
  /** True when the payload/env indicates a child or subagent conversation. */
  readonly isChild: boolean;
}

export interface AntigravityWorkspaceIdentity {
  readonly identityKind: "workspace";
  /** Deterministic workspace-scoped fallback id (`resolveStableSessionId`). */
  readonly conversationId: string;
  readonly scopeSessionId: string;
  readonly workspaceRoot: string;
  readonly isChild: boolean;
}

export type AntigravityConversationIdentity =
  | AntigravitySessionIdentity
  | AntigravityWorkspaceIdentity;

/** Narrowed Antigravity hook context passed to portable hook handlers. */
export interface AntigravityHookContext extends PortableHookContext {
  readonly host: "antigravity";
  readonly hostEvent: AntigravityHookEvent;
  readonly identity?: AntigravityConversationIdentity;
  readonly workspacePaths: readonly string[];
  readonly transcriptPath?: string;
  readonly modelName?: string;
}

// =============================================================================
// Materialization options & results
// =============================================================================

export interface AntigravityHookPlacementResolution {
  readonly binding: PortableHookBinding;
  readonly hostEvent?: AntigravityHookEvent;
  readonly diagnostics: readonly MaterializationDiagnostic[];
}

export interface MaterializeAntigravityOptions {
  /** Declarative `PluginSpec` to materialize. */
  readonly spec: PluginSpec;
  /** Target plugin directory on disk (created if missing). */
  readonly outDir: string;
  /** Package name recorded in `.gonk-materialize.json`. Defaults to `spec.id`. */
  readonly packageName?: string;
  /** Optional relative command path to the consumer-bundled ESM hook runner
   *  inside `outDir`. Defaults to `"./dist/hook-runner.mjs"`. */
  readonly hookRunnerPath?: string;
  /** Node executable used in `hooks.json` commands. Defaults to `"node"`. */
  readonly nodeCommand?: string;
  /** Named hook group key inside `hooks.json`. Defaults to `gonk-${spec.id}`. */
  readonly hookGroupName?: string;
  /** Default hook command timeout in seconds. Defaults to `10`. */
  readonly defaultHookTimeoutSeconds?: number;
  /** When true, throw if materialization produces any `"error"` diagnostic
   *  (such as an unsupported `enforcing` hook binding). Default `false`. */
  readonly strict?: boolean;
  /** Optional explicit author override (never hardcoded by core). */
  readonly author?: string | PluginAuthor;
}

export type AntigravityMaterializationResult = MaterializationResult;

export interface AntigravityHookDispatchArgs {
  readonly specId: string;
  readonly specEvent: PortableHookEvent;
  readonly authority: HookAuthority;
  readonly antigravityEvent: AntigravityHookEvent;
}
