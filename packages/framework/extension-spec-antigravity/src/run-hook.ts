import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  DEFAULT_MAX_HOOK_CONTEXT_CHARS,
  joinAndCapContext,
  readStdinJson,
  withSuppressedHandlerStdout,
} from "@gonk/extension-spec/node";
import type {
  HookAuthority,
  PluginHookRuntime,
  PortableHookEvent,
  PortableHookResult,
  PortableToolCall,
} from "@gonk/extension-spec/plugin";

import { ANTIGRAVITY_HOOK_DESCRIPTORS } from "./host-profile.ts";
import { resolveAntigravityConversationIdentity, resolveAntigravityWorkspace } from "./identity.ts";
import type {
  AntigravityHookContext,
  AntigravityHookEvent,
  AntigravityHookInput,
  AntigravityHookOutput,
} from "./types.ts";

// =============================================================================
// Adapter-owned Stop continuation loop guard
// =============================================================================

export interface StopContinuationGuard {
  /** Return true if a continuation is allowed for `turnKey` and record it. */
  tryAcquire(turnKey: string): boolean;
}

/** File-backed per-turn continuation guard stored under `guardDir` (defaults to
 *  `PLUGIN_DATA` or `os.tmpdir()/gonk-antigravity-stop-guard`). Protects
 *  against infinite `Stop` loops even on runtimes that omit `continuationActive`. */
export function createFileStopContinuationGuard(opts: {
  readonly guardDir?: string;
  readonly maxContinuationsPerTurn?: number;
  readonly ttlMs?: number;
  readonly now?: () => number;
} = {}): StopContinuationGuard {
  const dir = opts.guardDir ?? join(tmpdir(), "gonk-antigravity-stop-guard");
  const maxContinuations = opts.maxContinuationsPerTurn ?? 1;
  const ttlMs = opts.ttlMs ?? 15 * 60 * 1000;
  const now = opts.now ?? (() => Date.now());

  return {
    tryAcquire(turnKey: string): boolean {
      const digest = createHash("sha256").update(turnKey).digest("hex").slice(0, 32);
      const filePath = join(dir, `${digest}.json`);
      const ts = now();
      let count = 0;
      try {
        const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
          count?: unknown;
          updatedAt?: unknown;
        };
        if (
          typeof parsed.count === "number" &&
          typeof parsed.updatedAt === "number" &&
          ts - parsed.updatedAt < ttlMs
        ) {
          count = parsed.count;
        }
      } catch {
        // Fresh turn key.
      }
      if (count >= maxContinuations) return false;
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(filePath, JSON.stringify({ count: count + 1, updatedAt: ts }), "utf8");
      } catch {
        // If we cannot persist the guard state, fail closed so we never loop.
        return false;
      }
      return true;
    },
  };
}

// =============================================================================
// Hook execution & output translation
// =============================================================================

export interface RunAntigravityHookOptions {
  readonly specId?: string;
  readonly specEvent: PortableHookEvent;
  readonly authority: HookAuthority;
  readonly antigravityEvent: AntigravityHookEvent;
  readonly payload?: AntigravityHookInput | Record<string, unknown>;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly pluginRoot?: string;
  readonly maxContextChars?: number;
  readonly stopGuard?: StopContinuationGuard;
}

const VALID_AUTHORITIES = new Set<HookAuthority>([
  "boundary-context",
  "action-context",
  "enforcing",
  "side-effect",
]);

/** Invoke a plugin's portable hook handler under Antigravity's camelCase
 *  protocol with strict authority clamping, stdout suppression, workspace/
 *  conversation identity resolution, context capping, and `Stop` loop guards. */
export async function runAntigravityHook(
  runtime: PluginHookRuntime,
  opts: RunAntigravityHookOptions,
): Promise<AntigravityHookOutput> {
  if (opts.specId !== undefined && runtime.id !== opts.specId) {
    throw new Error(
      `Antigravity hook runtime id '${runtime.id}' does not match expected '${opts.specId}'`,
    );
  }

  const descriptor = ANTIGRAVITY_HOOK_DESCRIPTORS[opts.antigravityEvent];
  if (!descriptor) return {};
  if (!VALID_AUTHORITIES.has(opts.authority)) return {};
  if (!descriptor.supportedAuthorities.includes(opts.authority)) return {};

  const payload: AntigravityHookInput =
    opts.payload && typeof opts.payload === "object" && !Array.isArray(opts.payload)
      ? (opts.payload as AntigravityHookInput)
      : {};

  if (
    typeof payload.hookEventName === "string" &&
    payload.hookEventName.length > 0 &&
    payload.hookEventName !== opts.antigravityEvent
  ) {
    return {};
  }

  const handler = runtime.handlers[opts.specEvent];
  if (!handler) return {};

  const env = opts.env ?? process.env;
  const pluginRoot = opts.pluginRoot ?? env.PLUGIN_ROOT;
  const workspacePaths = Array.isArray(payload.workspacePaths)
    ? payload.workspacePaths.filter((p): p is string => typeof p === "string" && p.trim().length > 0)
    : [];
  const resolvedWorkspace = resolveAntigravityWorkspace({
    cwd: payload.cwd,
    workspacePaths,
    ...(pluginRoot ? { pluginRoot } : {}),
  });
  const identity = resolveAntigravityConversationIdentity({
    payload,
    env,
    ...(resolvedWorkspace ? { workspaceRoot: resolvedWorkspace } : {}),
    ...(pluginRoot ? { pluginRoot } : {}),
  });

  const canInjectContext =
    (opts.antigravityEvent === "SessionStart" && opts.authority === "boundary-context") ||
    ((opts.antigravityEvent === "PreInvocation" || opts.antigravityEvent === "PostInvocation") &&
      (opts.authority === "action-context" || opts.authority === "enforcing"));

  const capturedContext: string[] = [];
  const toolCall = parseToolCall(payload.toolCall);

  const ctx: AntigravityHookContext = {
    host: "antigravity",
    event: opts.specEvent,
    hostEvent: opts.antigravityEvent,
    authority: opts.authority,
    cwd: resolvedWorkspace ?? "",
    ...(identity ? { sessionId: identity.conversationId, identity } : {}),
    ...(toolCall ? { toolCall } : {}),
    workspacePaths,
    ...(typeof payload.transcriptPath === "string" ? { transcriptPath: payload.transcriptPath } : {}),
    ...(typeof payload.modelName === "string" ? { modelName: payload.modelName } : {}),
    rawEvent: payload as Record<string, unknown>,
    ...(canInjectContext
      ? {
          injectContext(text: string) {
            if (typeof text === "string" && text.trim()) {
              capturedContext.push(text.trim());
            }
          },
        }
      : {}),
  };

  const result = await withSuppressedHandlerStdout(() => handler(ctx));

  if (opts.authority === "side-effect") {
    return {};
  }

  return translateHookOutput({
    event: opts.antigravityEvent,
    authority: opts.authority,
    payload,
    capturedContext,
    result,
    maxContextChars: opts.maxContextChars ?? DEFAULT_MAX_HOOK_CONTEXT_CHARS,
    ...(opts.stopGuard ? { stopGuard: opts.stopGuard } : {}),
    env,
  });
}

// =============================================================================
// Bundled ESM CLI entrypoint
// =============================================================================

export interface RunAntigravityHookCliOptions {
  readonly argv?: readonly string[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly maxContextChars?: number;
  readonly stopGuard?: StopContinuationGuard;
}

/** Single bundled ESM CLI runner invoked directly by Antigravity `hooks.json`:
 *    `node './dist/hook-runner.mjs' '<specId>' '<specEvent>' '<authority>' '<antigravityEvent>'`
 *
 *  Fails soft to `{}` on errors with diagnostics written to stderr so a broken
 *  hook never wedges an Antigravity session. */
export async function runAntigravityHookCli(
  runtimeOrFactory: PluginHookRuntime | (() => PluginHookRuntime | Promise<PluginHookRuntime>),
  opts: RunAntigravityHookCliOptions = {},
): Promise<void> {
  const argv = opts.argv ?? process.argv;
  const specId = argv[2];
  const specEvent = argv[3] as PortableHookEvent | undefined;
  const authority = argv[4] as HookAuthority | undefined;
  const antigravityEvent = argv[5] as AntigravityHookEvent | undefined;

  if (!specId || !specEvent || !authority || !antigravityEvent) {
    process.stdout.write("{}");
    return;
  }

  const payload = await readStdinJson();
  try {
    const runtime =
      typeof runtimeOrFactory === "function" ? await runtimeOrFactory() : runtimeOrFactory;
    const output = await runAntigravityHook(runtime, {
      specId,
      specEvent,
      authority,
      antigravityEvent,
      payload,
      ...(opts.env ? { env: opts.env } : {}),
      ...(opts.maxContextChars !== undefined ? { maxContextChars: opts.maxContextChars } : {}),
      ...(opts.stopGuard ? { stopGuard: opts.stopGuard } : {}),
    });
    process.stdout.write(JSON.stringify(output));
  } catch (error) {
    process.stderr.write(
      `[gonk-antigravity-hook] ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`,
    );
    process.stdout.write("{}");
  }
}

// =============================================================================
// Output translation
// =============================================================================

function translateHookOutput(args: {
  readonly event: AntigravityHookEvent;
  readonly authority: HookAuthority;
  readonly payload: AntigravityHookInput;
  readonly capturedContext: readonly string[];
  readonly result: PortableHookResult;
  readonly maxContextChars: number;
  readonly stopGuard?: StopContinuationGuard;
  readonly env: Readonly<Record<string, string | undefined>>;
}): AntigravityHookOutput {
  const { event, authority, payload, capturedContext, result, maxContextChars } = args;

  if (event === "PostToolUse") {
    return {};
  }

  if (event === "SessionStart") {
    const context = joinAndCapContext(capturedContext, maxContextChars);
    if (!context) return {};
    return {
      injectSteps: [{ systemMessage: { systemMessage: context } }],
    };
  }

  if (event === "PreInvocation" || event === "PostInvocation") {
    const context = joinAndCapContext(capturedContext, maxContextChars);
    const injectSteps: Array<
      | { systemMessage: { systemMessage: string } }
      | { errorMessage: { userMessage: string } }
    > = [];
    if (context) {
      injectSteps.push({ systemMessage: { systemMessage: context } });
    }

    let terminationBehavior: "" | "terminate" | "force_continue" | undefined;
    if (authority === "enforcing" && result) {
      if (result.decision === "terminate") {
        terminationBehavior = "terminate";
        if (result.userMessage) {
          injectSteps.push({ errorMessage: { userMessage: result.userMessage } });
        }
      } else if (result.decision === "continue" && event === "PostInvocation") {
        terminationBehavior = "force_continue";
      }
    }

    if (injectSteps.length === 0 && !terminationBehavior) return {};
    return {
      ...(injectSteps.length > 0 ? { injectSteps } : {}),
      ...(terminationBehavior ? { terminationBehavior } : {}),
    };
  }

  if (event === "PreToolUse") {
    if (authority !== "enforcing" || !result) return {};
    if (
      result.decision === "allow" ||
      result.decision === "deny" ||
      result.decision === "ask" ||
      result.decision === "force_ask"
    ) {
      return {
        decision: result.decision,
        ...(result.reason !== undefined ? { reason: result.reason } : {}),
        ...(result.decision === "allow" && result.overwrite !== undefined
          ? { overwrite: result.overwrite }
          : {}),
        ...(result.decision === "allow" &&
        result.permissionOverrides !== undefined &&
        result.permissionOverrides.length > 0
          ? { permissionOverrides: [...result.permissionOverrides] }
          : {}),
      };
    }
    return {};
  }

  if (event === "Stop") {
    if (authority !== "enforcing" || !result || result.decision !== "continue") {
      return {};
    }
    // Native continuationActive guard when exposed by the runtime.
    if (payload.continuationActive === true) {
      return {};
    }
    // Adapter-owned per-turn loop guard for runtimes that omit continuationActive.
    const guard =
      args.stopGuard ??
      createFileStopContinuationGuard({
        ...(args.env.PLUGIN_DATA
          ? { guardDir: join(args.env.PLUGIN_DATA, "stop-guard") }
          : {}),
      });
    const turnKey = buildStopTurnKey(payload);
    if (!guard.tryAcquire(turnKey)) {
      return {};
    }
    return {
      decision: "continue",
      ...(result.reason !== undefined ? { reason: result.reason } : {}),
    };
  }

  return {};
}

function buildStopTurnKey(payload: AntigravityHookInput): string {
  const conv = typeof payload.conversationId === "string" ? payload.conversationId : "unknown";
  const lastInput = typeof payload.lastUserInput === "string" ? payload.lastUserInput : "";
  const initialSteps =
    typeof payload.initialNumSteps === "number" ? String(payload.initialNumSteps) : "";
  return `${conv}\0${initialSteps}\0${lastInput}`;
}

function parseToolCall(raw: AntigravityHookInput["toolCall"]): PortableToolCall | undefined {
  if (!raw || typeof raw !== "object" || typeof raw.name !== "string" || !raw.name) {
    return undefined;
  }
  return {
    ...(typeof raw.id === "string" ? { id: raw.id } : {}),
    name: raw.name,
    ...(raw.args && typeof raw.args === "object" && !Array.isArray(raw.args)
      ? { args: raw.args }
      : {}),
  };
}
