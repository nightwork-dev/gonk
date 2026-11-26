export {
  materializeCodexPlugin,
  pluginPath,
  readMaterializationManifest,
  unmaterializeCodexPlugin,
} from "./materialize.ts";

export {
  CODEX_HOOK_DESCRIPTORS,
  defaultCodexHookPlacement,
  resolveCodexHookBinding,
  resolveCodexPluginPlacement,
  type CodexHookBindingResolution,
} from "./placement.ts";
export {
  dispatchCodexHook,
  MAX_BOUNDARY_CONTEXT_CHARS,
  resolveCodexHookSpecPath,
  runCodexHook,
  runCodexHookCli,
} from "./run-hook.ts";

export type {
  CodexPluginInterface,
  CodexPluginManifest,
  CodexActionContextEvent,
  CodexActionContextHookPlacement,
  CodexBoundaryHookPlacement,
  CodexHookCommand,
  CodexHookEvent,
  CodexHookMatcher,
  CodexHookPlacement,
  CodexHookPlacementAuthorization,
  CodexHookPlacementInput,
  CodexHookPlacementPolicy,
  CodexHooksFile,
  CodexSideEffectHookPlacement,
  CodexSkill,
  MaterializationDiagnostic,
  MaterializationManifest,
  MaterializeCodexOptions,
  McpServerEntry,
  PluginAuthor,
  PluginHookRuntime,
  PluginSkillSource,
  PluginSpec,
  SkillPlacementInput,
  SkillPlacementPolicy,
  SkillPlacementResult,
} from "./types.ts";

export type {
  CodexActionContextHookContext,
  CodexActionContextHookOutput,
  CodexBoundaryHookContext,
  CodexBoundaryHookOutput,
  CodexHookOutput,
  CodexSideEffectHookContext,
  RunCodexHookCliOptions,
} from "./run-hook.ts";

export { CODEX_HOST_PROFILE } from "./host-profile.ts";
