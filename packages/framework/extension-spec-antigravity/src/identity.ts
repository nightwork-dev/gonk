import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { canonicalPath, resolveStableSessionId } from "@gonk/scope";

import type { AntigravityConversationIdentity, AntigravityHookInput } from "./types.ts";

export const ANTIGRAVITY_SCOPE_SESSION_PREFIX = "antigravity:";
export const ANTIGRAVITY_META_CONVERSATION_ID = "antigravity.google/conversation_id";
export const ANTIGRAVITY_META_ROOT_CONVERSATION_ID = "antigravity.google/root_conversation_id";
export const ANTIGRAVITY_META_ARTIFACTS_DIR = "antigravity.google/artifacts_dir";

export interface AntigravityMcpMeta {
  readonly conversationId?: string;
  readonly rootConversationId?: string;
  readonly artifactsDir?: string;
  readonly isChild: boolean;
}

/** Parse Antigravity's per-call MCP `_meta` envelope (verified on `agy 1.5.15`).
 *  Child/subagent calls carry distinct `conversation_id` vs `root_conversation_id`. */
export function extractAntigravityMcpMeta(
  meta?: Record<string, unknown>,
): AntigravityMcpMeta {
  const conversationId =
    readNonEmptyString(meta?.[ANTIGRAVITY_META_CONVERSATION_ID]) ??
    readNonEmptyString(meta?.conversationId) ??
    readNonEmptyString(meta?.conversation_id) ??
    readNonEmptyString(meta?.sessionId);
  const rootConversationId =
    readNonEmptyString(meta?.[ANTIGRAVITY_META_ROOT_CONVERSATION_ID]) ??
    readNonEmptyString(meta?.rootConversationId) ??
    readNonEmptyString(meta?.root_conversation_id);
  const artifactsDir = readNonEmptyString(meta?.[ANTIGRAVITY_META_ARTIFACTS_DIR]);
  const isChild = Boolean(
    conversationId && rootConversationId && conversationId !== rootConversationId,
  );
  return {
    ...(conversationId ? { conversationId } : {}),
    ...(rootConversationId ? { rootConversationId } : {}),
    ...(artifactsDir ? { artifactsDir } : {}),
    isChild,
  };
}

/** Resolve the user's workspace root from an Antigravity hook payload or MCP
 *  metadata. Antigravity runs hook commands with `process.cwd()` set to the
 *  plugin install directory, so any candidate equal to `pluginRoot` is ignored. */
export function resolveAntigravityWorkspace(opts: {
  readonly cwd?: unknown;
  readonly workspacePaths?: unknown;
  readonly pluginRoot?: string;
}): string | undefined {
  const canonicalPluginRoot = opts.pluginRoot ? safeCanonical(opts.pluginRoot) : undefined;
  const candidates: string[] = [];

  if (typeof opts.cwd === "string" && opts.cwd.trim().length > 0) {
    candidates.push(opts.cwd.trim());
  }
  if (Array.isArray(opts.workspacePaths)) {
    for (const entry of opts.workspacePaths) {
      if (typeof entry === "string" && entry.trim().length > 0) {
        candidates.push(entry.trim());
      }
    }
  }

  for (const candidate of candidates) {
    const resolved = safeCanonical(candidate);
    if (!resolved) continue;
    if (canonicalPluginRoot && resolved === canonicalPluginRoot) continue;
    return resolved;
  }
  return undefined;
}

// =============================================================================
// Shared hook <-> MCP conversation-to-workspace binding store
// =============================================================================

export interface AntigravityWorkspaceBindingOptions {
  readonly bindingDir?: string;
  readonly homeRoot?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

function resolveWorkspaceBindingDir(opts: AntigravityWorkspaceBindingOptions): string {
  if (opts.bindingDir) return opts.bindingDir;
  // Always derive the default binding directory from the user's home root
  // rather than `PLUGIN_DATA`: Antigravity sets `PLUGIN_DATA` for plugin MCP
  // servers while lifecycle hooks may run without it, so branching on
  // `PLUGIN_DATA` would split hook writes and MCP reads into different dirs.
  const home =
    opts.homeRoot?.trim() ||
    opts.env?.HOME?.trim() ||
    opts.env?.USERPROFILE?.trim() ||
    homedir();
  return join(home, ".agents", "gonk", "antigravity-workspaces");
}

function workspaceBindingFile(dir: string, conversationId: string): string {
  const digest = createHash("sha256").update(conversationId).digest("hex").slice(0, 32);
  return join(dir, `${digest}.json`);
}

/** Persist the workspace root observed by a hook for `conversationId` so
 *  subsequent MCP tool calls (which receive `conversation_id` in `_meta`
 *  without `workspacePaths`) resolve the same project workspace. */
export function recordAntigravityConversationWorkspace(
  opts: AntigravityWorkspaceBindingOptions & {
    readonly conversationId: string;
    readonly workspaceRoot: string;
  },
): void {
  const canonical = safeCanonical(opts.workspaceRoot);
  if (!canonical) return;
  const dir = resolveWorkspaceBindingDir(opts);
  const filePath = workspaceBindingFile(dir, opts.conversationId);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      filePath,
      JSON.stringify({
        conversationId: opts.conversationId,
        workspaceRoot: canonical,
        updatedAt: Date.now(),
      }),
      "utf8",
    );
  } catch {
    // Best-effort: never break hook execution if binding store is unwritable.
  }
}

/** Read a previously recorded workspace root for `conversationId`, if any. */
export function readAntigravityConversationWorkspace(
  opts: AntigravityWorkspaceBindingOptions & {
    readonly conversationId: string;
    readonly maxAgeMs?: number;
  },
): string | undefined {
  const dir = resolveWorkspaceBindingDir(opts);
  const filePath = workspaceBindingFile(dir, opts.conversationId);
  const maxAgeMs = opts.maxAgeMs ?? 7 * 24 * 60 * 60 * 1000;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
      conversationId?: unknown;
      workspaceRoot?: unknown;
      updatedAt?: unknown;
    };
    if (
      parsed.conversationId !== opts.conversationId ||
      typeof parsed.workspaceRoot !== "string" ||
      !parsed.workspaceRoot.trim()
    ) {
      return undefined;
    }
    if (typeof parsed.updatedAt === "number" && Date.now() - parsed.updatedAt > maxAgeMs) {
      return undefined;
    }
    return safeCanonical(parsed.workspaceRoot);
  } catch {
    return undefined;
  }
}

/** Extract a native Antigravity `conversationId` from hook stdin payload,
 *  MCP request `_meta`, or Antigravity environment variables
 *  (`ANTIGRAVITY_CONVERSATION_ID` or `ANTIGRAVITY_SOURCE_METADATA`). */
export function extractAntigravityConversationId(opts: {
  readonly payload?: Record<string, unknown>;
  readonly meta?: Record<string, unknown>;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): string | undefined {
  const fromPayload = readNonEmptyString(opts.payload?.conversationId);
  if (fromPayload) return fromPayload;

  const fromMeta = extractAntigravityMcpMeta(opts.meta).conversationId;
  if (fromMeta) return fromMeta;

  const env = opts.env;
  if (!env) return undefined;

  const directEnv =
    readNonEmptyString(env.ANTIGRAVITY_CONVERSATION_ID) ??
    readNonEmptyString(env.AGY_CONVERSATION_ID);
  if (directEnv) return directEnv;

  const sourceMetadata = readNonEmptyString(env.ANTIGRAVITY_SOURCE_METADATA);
  if (sourceMetadata) {
    try {
      const parsed = JSON.parse(sourceMetadata) as {
        conversationId?: unknown;
        tool?: { conversationId?: unknown };
      };
      const nested =
        readNonEmptyString(parsed?.tool?.conversationId) ??
        readNonEmptyString(parsed?.conversationId);
      if (nested) return nested;
    } catch {
      // Ignore malformed metadata env.
    }
  }
  return undefined;
}

/** Detect whether the current Antigravity hook/MCP invocation belongs to a
 *  child/subagent conversation so unattended subagents do not hijack top-level
 *  presence or wake queues. */
export function isAntigravityChildConversation(
  payload?: Record<string, unknown>,
  env?: Readonly<Record<string, string | undefined>>,
  meta?: Record<string, unknown>,
): boolean {
  if (extractAntigravityMcpMeta(meta).isChild) return true;
  if (payload) {
    if (payload.isSubagent === true || payload.isChild === true) return true;
    if (readNonEmptyString(payload.parentConversationId)) return true;
    const convId = readNonEmptyString(payload.conversationId);
    const rootId = readNonEmptyString(payload.rootConversationId);
    if (convId && rootId && convId !== rootId) return true;
    if (readNonEmptyString(payload.subagentId)) return true;
    if (payload.delegatedFrom && typeof payload.delegatedFrom === "object") return true;
  }
  if (env) {
    const subagentFlag = readNonEmptyString(env.ANTIGRAVITY_IS_SUBAGENT ?? env.ANTIGRAVITY_SUBAGENT);
    if (subagentFlag === "1" || subagentFlag?.toLowerCase() === "true") return true;
    if (readNonEmptyString(env.ANTIGRAVITY_PARENT_CONVERSATION_ID)) return true;
  }
  return false;
}

/** Build a host-prefixed scope session key for a native Antigravity
 *  conversation ID so scope files never collide with other hosts. */
export function antigravityScopeSessionId(conversationId: string): string {
  return `${ANTIGRAVITY_SCOPE_SESSION_PREFIX}${conversationId}`;
}

/** Resolve the unified Antigravity conversation & workspace identity shared
 *  between hooks and MCP servers.
 *
 *  - When `conversationId` is present → `identityKind: "session"`. If
 *    `workspaceRoot` is absent from the current call (typical for MCP `_meta`
 *    requests), looks up the workspace previously recorded by hooks for the
 *    same `conversationId`.
 *  - When `conversationId` is absent but `workspaceRoot` is known → explicit
 *    `identityKind: "workspace"` fallback (never registers targeted wake).
 *  - When neither is known → `undefined` (callers skip presence rather than
 *    binding to `PLUGIN_ROOT`). */
export function resolveAntigravityConversationIdentity(opts: {
  readonly payload?: AntigravityHookInput | Record<string, unknown>;
  readonly meta?: Record<string, unknown>;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly workspaceRoot?: string;
  readonly pluginRoot?: string;
  readonly bindingDir?: string;
  readonly homeRoot?: string;
}): AntigravityConversationIdentity | undefined {
  const payload = opts.payload as Record<string, unknown> | undefined;
  const conversationId = extractAntigravityConversationId({
    ...(payload ? { payload } : {}),
    ...(opts.meta ? { meta: opts.meta } : {}),
    ...(opts.env ? { env: opts.env } : {}),
  });
  let workspaceRoot =
    (opts.workspaceRoot ? safeCanonical(opts.workspaceRoot) : undefined) ??
    resolveAntigravityWorkspace({
      cwd: payload?.cwd,
      workspacePaths: payload?.workspacePaths,
      ...(opts.pluginRoot ? { pluginRoot: opts.pluginRoot } : {}),
    });

  if (!workspaceRoot && conversationId) {
    workspaceRoot = readAntigravityConversationWorkspace({
      conversationId,
      ...(opts.bindingDir ? { bindingDir: opts.bindingDir } : {}),
      ...(opts.homeRoot ? { homeRoot: opts.homeRoot } : {}),
      ...(opts.env ? { env: opts.env } : {}),
    });
  }

  const isChild = isAntigravityChildConversation(payload, opts.env, opts.meta);

  if (conversationId) {
    return {
      identityKind: "session",
      conversationId,
      scopeSessionId: antigravityScopeSessionId(conversationId),
      ...(workspaceRoot ? { workspaceRoot } : {}),
      isChild,
    };
  }

  if (workspaceRoot) {
    const stable = resolveStableSessionId({ cwd: workspaceRoot });
    return {
      identityKind: "workspace",
      conversationId: stable,
      scopeSessionId: stable,
      workspaceRoot,
      isChild,
    };
  }

  return undefined;
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function safeCanonical(pathValue: string): string | undefined {
  try {
    return canonicalPath(pathValue);
  } catch {
    return undefined;
  }
}
