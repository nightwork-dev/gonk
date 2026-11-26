export { ANTIGRAVITY_HOOK_DESCRIPTORS, ANTIGRAVITY_HOST_PROFILE } from "./host-profile.ts";

export {
  ANTIGRAVITY_META_ARTIFACTS_DIR,
  ANTIGRAVITY_META_CONVERSATION_ID,
  ANTIGRAVITY_META_ROOT_CONVERSATION_ID,
  ANTIGRAVITY_SCOPE_SESSION_PREFIX,
  antigravityScopeSessionId,
  extractAntigravityConversationId,
  extractAntigravityMcpMeta,
  isAntigravityChildConversation,
  readAntigravityConversationWorkspace,
  recordAntigravityConversationWorkspace,
  resolveAntigravityConversationIdentity,
  resolveAntigravityWorkspace,
  type AntigravityMcpMeta,
  type AntigravityWorkspaceBindingOptions,
} from "./identity.ts";

export {
  materializeAntigravityPlugin,
  pluginPath,
  readMaterializationManifest,
  unmaterializeAntigravityPlugin,
} from "./materialize.ts";

export {
  resolveAntigravityHookBinding,
  resolveAntigravityPluginPlacement,
} from "./placement.ts";

export {
  createFileStopContinuationGuard,
  runAntigravityHook,
  runAntigravityHookCli,
  type RunAntigravityHookCliOptions,
  type RunAntigravityHookOptions,
  type StopContinuationGuard,
} from "./run-hook.ts";

export {
  acquireAntigravityStorage,
  type AcquireAntigravityStorageOptions,
  type AcquireBoundAntigravityStorageOptions,
  type AntigravityBoundStorageLease,
  type AntigravityStorageConsumer,
  type AntigravityStorageLease,
} from "./storage.ts";

export type {
  AntigravityConversationIdentity,
  AntigravityFlatHookEvent,
  AntigravityHookContext,
  AntigravityHookDispatchArgs,
  AntigravityHookEvent,
  AntigravityHookHandler,
  AntigravityHookInput,
  AntigravityHookOutput,
  AntigravityHookPlacementResolution,
  AntigravityHookToolCall,
  AntigravityHooksFile,
  AntigravityInjectedStep,
  AntigravityInjectionHookOutput,
  AntigravityMaterializationResult,
  AntigravityMcpConfigFile,
  AntigravityMcpServerEntry,
  AntigravityNamedHookSpec,
  AntigravityPluginManifest,
  AntigravityPreToolUseOutput,
  AntigravitySessionIdentity,
  AntigravityStopOutput,
  AntigravityToolHookEvent,
  AntigravityToolHookGroup,
  AntigravityWorkspaceIdentity,
  MaterializeAntigravityOptions,
} from "./types.ts";
