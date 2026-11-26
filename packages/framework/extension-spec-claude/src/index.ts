export {
  materializeClaudePlugin,
  pluginPath,
  readMaterializationManifest,
  unmaterializeClaudePlugin,
} from "./materialize.ts";

export {
  defaultCommandPlacement,
  defaultHookPlacement,
  resolveClaudePluginPlacement,
} from "./placement.ts";

export {
  dispatchClaudeHook,
  MAX_CLAUDE_HOOK_CONTEXT_CHARS,
  runClaudeHook,
  runClaudeHookCli,
} from "./run-hook.ts";
export type {
  ClaudeHookContext,
  ClaudeHookDecision,
  ClaudeHookOutput,
  RunClaudeHookCliOptions,
} from "./run-hook.ts";

export { resolveClaudeHookSpecPath } from "./spec-path.ts";

export type {
  ClaudeHookCommand,
  ClaudeHookEvent,
  ClaudeHookMatcher,
  ClaudeHooksFile,
  ClaudePluginManifest,
  CommandFrontmatter,
  CommandPlacementInput,
  CommandPlacementPolicy,
  CommandPlacementResult,
  HookPlacementInput,
  HookPlacementPolicy,
  HttpClaudeMcpServerEntry,
  MaterializationManifest,
  MaterializeClaudeOptions,
  McpServerEntry,
  PluginHookRuntime,
  PluginSkillSource,
  PluginSpec,
  SpecHookEvent,
  StdioClaudeMcpServerEntry,
} from "./types.ts";

export { CLAUDE_HOST_PROFILE } from "./host-profile.ts";
