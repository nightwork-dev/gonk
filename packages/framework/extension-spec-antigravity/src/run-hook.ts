import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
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
import {
  recordAntigravityConversationWorkspace,
  resolveAntigravityConversationIdentity,
  resolveAntigravityWorkspace,
} from "./identity.ts";
import type {
  AntigravityHookContext,
  AntigravityHookEvent,
  AntigravityHookInput,
  AntigravityHookOutput,
} from "./types.ts";

// =============================================================================
// Adapter-owned continuation loop guard (shared by Stop and PostInvocation)
// =============================================================================

// In the owner's home: other users can write to a shared temporary folder.
function defaultStopGuardDir(env: Readonly<Record<string, string | undefined>> = process.env) {
  const home = env.HOME?.trim() || env.USERPROFILE?.trim() || homedir();
  return join(home, ".agents", "gonk", "antigravity-stop-guard");
}

export interface StopContinuationGuard {
  /** Return true if a continuation is allowed for `turnKey` and record it.
   *  When `sequenceNum` resets (is `<= lastSequenceNum` for the same key), a
   *  new user turn has started and the per-turn counter resets automatically. */
  tryAcquire(turnKey: string, opts?: { readonly sequenceNum?: number }): boolean;
}

/** File-backed per-turn continuation guard stored under `guardDir` (defaults to
 *  `~/.agents/gonk/antigravity-stop-guard`). Protects
 *  against infinite `Stop` and `PostInvocation` `force_continue` loops even on
 *  runtimes that omit `continuationActive`. */
export function createFileStopContinuationGuard(opts: {
  readonly guardDir?: string;
  readonly maxContinuationsPerTurn?: number;
  readonly ttlMs?: number;
  readonly now?: () => number;
} = {}): StopContinuationGuard {
  const dir = opts.guardDir ?? defaultStopGuardDir();
  const maxContinuations = opts.maxContinuationsPerTurn ?? 1;
  const ttlMs = opts.ttlMs ?? 15 * 60 * 1000;
  const now = opts.now ?? (() => Date.now());

  return {
    tryAcquire(turnKey: string, acquireOpts?: { readonly sequenceNum?: number }): boolean {
      const digest = createHash("sha256").update(turnKey).digest("hex").slice(0, 32);
      const filePath = join(dir, `${digest}.json`);
      const ts = now();
      const seq = acquireOpts?.sequenceNum;
      let count = 0;
      let lastSequenceNum: number | undefined;
      try {
        const parsed = JSON.parse(readFileSync(filePath, "utf8")) as {
          count?: unknown;
          lastSequenceNum?: unknown;
          updatedAt?: unknown;
        };
        if (
          typeof parsed.count === "number" &&
          typeof parsed.updatedAt === "number" &&
          ts - parsed.updatedAt < ttlMs
        ) {
          count = parsed.count;
          if (typeof parsed.lastSequenceNum === "number") {
            lastSequenceNum = parsed.lastSequenceNum;
          }
        }
      } catch {
        // Fresh turn key.
      }
      // If the runtime's per-turn sequence counter (executionNum / invocationNum)
      // reset back to <= the previously observed value, a new user turn started
      // even if lastUserInput is identical to an earlier turn.
      if (seq !== undefined && lastSequenceNum !== undefined && seq <= lastSequenceNum) {
        count = 0;
      }
      if (count >= maxContinuations) return false;
      try {
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          filePath,
          JSON.stringify({
            count: count + 1,
            ...(seq !== undefined ? { lastSequenceNum: seq } : {}),
            updatedAt: ts,
          }),
          "utf8",
        );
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
  readonly workspaceBindingDir?: string;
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
 *  conversation identity resolution, context capping, and continuation guards. */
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
    ...(opts.workspaceBindingDir ? { bindingDir: opts.workspaceBindingDir } : {}),
  });

  // Persist conversation -> workspace binding so MCP calls for the same
  // conversationId (which omit workspacePaths) resolve the same project root.
  if (identity?.identityKind === "session" && resolvedWorkspace) {
    recordAntigravityConversationWorkspace({
      conversationId: identity.conversationId,
      workspaceRoot: resolvedWorkspace,
      env,
      ...(opts.workspaceBindingDir ? { bindingDir: opts.workspaceBindingDir } : {}),
    });
  }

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
    cwd: resolvedWorkspace ?? identity?.workspaceRoot ?? "",
    ...(identity ? { sessionId: identity.conversationId, identity } : {}),
    ...(toolCall ? { toolCall } : {}),
    ...(toolCall && typeof payload.error === "string" && payload.error
      ? { toolError: payload.error }
      : {}),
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
 *  Suppresses stdout across both factory evaluation and handler execution, and
 *  fails soft to `{}` on errors with diagnostics written to stderr so a broken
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
    const output = await withSuppressedHandlerStdout(async () => {
      const runtime =
        typeof runtimeOrFactory === "function" ? await runtimeOrFactory() : runtimeOrFactory;
      return runAntigravityHook(runtime, {
        specId,
        specEvent,
        authority,
        antigravityEvent,
        payload,
        ...(opts.env ? { env: opts.env } : {}),
        ...(opts.maxContextChars !== undefined ? { maxContextChars: opts.maxContextChars } : {}),
        ...(opts.stopGuard ? { stopGuard: opts.stopGuard } : {}),
      });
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
    let terminationBehavior: "" | "terminate" | "force_continue" | undefined;
    let errorUserMessage: string | undefined;

    if (authority === "enforcing" && result) {
      const refused =
        result.decision === "terminate" ||
        result.decision === "deny" ||
        // Only a tool call can wait for a person here, so the turn stops instead.
        result.decision === "ask" ||
        result.decision === "force_ask";
      if (refused) {
        terminationBehavior = "terminate";
        errorUserMessage =
          (result.decision === "terminate" ? result.userMessage : result.reason) || undefined;
      } else if (result.decision === "continue" && event === "PostInvocation") {
        if (
          payload.continuationActive !== true &&
          acquireContinuationSlot({
            event: "PostInvocation",
            payload,
            env: args.env,
            ...(args.stopGuard ? { stopGuard: args.stopGuard } : {}),
          })
        ) {
          terminationBehavior = "force_continue";
        }
      }
    }

    let context: string | undefined;
    try {
      context = joinAndCapContext(capturedContext, maxContextChars);
    } catch (err) {
      // Never let an oversized context note discard an enforcing termination decision.
      if (terminationBehavior) {
        process.stderr.write(
          `[gonk-antigravity-hook] ${err instanceof Error ? err.message : String(err)}; preserving '${terminationBehavior}' decision\n`,
        );
      } else {
        throw err;
      }
    }

    const injectSteps: Array<
      | { systemMessage: { systemMessage: string } }
      | { errorMessage: { userMessage: string } }
    > = [];
    if (context) {
      injectSteps.push({ systemMessage: { systemMessage: context } });
    }
    if (errorUserMessage) {
      injectSteps.push({ errorMessage: { userMessage: errorUserMessage } });
    }

    if (injectSteps.length === 0 && !terminationBehavior) return {};
    return {
      ...(injectSteps.length > 0 ? { injectSteps } : {}),
      ...(terminationBehavior ? { terminationBehavior } : {}),
    };
  }

  if (event === "PreToolUse") {
    if (authority !== "enforcing" || !result) return {};
    if (result.decision === "terminate") {
      return {
        decision: "deny",
        ...(result.userMessage !== undefined ? { reason: result.userMessage } : {}),
      };
    }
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
    if (payload.continuationActive === true) {
      return {};
    }
    if (
      !acquireContinuationSlot({
        event: "Stop",
        payload,
        env: args.env,
        ...(args.stopGuard ? { stopGuard: args.stopGuard } : {}),
      })
    ) {
      return {};
    }
    return {
      decision: "continue",
      ...(result.reason !== undefined ? { reason: result.reason } : {}),
    };
  }

  return {};
}

function acquireContinuationSlot(args: {
  readonly event: "Stop" | "PostInvocation";
  readonly payload: AntigravityHookInput;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stopGuard?: StopContinuationGuard;
}): boolean {
  const guard =
    args.stopGuard ??
    createFileStopContinuationGuard({
      guardDir: args.env.PLUGIN_DATA
        ? join(args.env.PLUGIN_DATA, "stop-guard")
        : defaultStopGuardDir(args.env),
    });
  const turnKey = buildContinuationTurnKey(args.event, args.payload);
  const sequenceNum =
    args.event === "Stop"
      ? typeof args.payload.executionNum === "number"
        ? args.payload.executionNum
        : undefined
      : typeof args.payload.invocationNum === "number"
        ? args.payload.invocationNum
        : undefined;
  return guard.tryAcquire(turnKey, sequenceNum !== undefined ? { sequenceNum } : undefined);
}

function buildContinuationTurnKey(
  event: "Stop" | "PostInvocation",
  payload: AntigravityHookInput,
): string {
  const conv = typeof payload.conversationId === "string" ? payload.conversationId : "unknown";
  const lastInput = typeof payload.lastUserInput === "string" ? payload.lastUserInput : "";
  // Antigravity's `PostInvocation` sets `initialNumSteps` to the current
  // trajectory size, which increases across consecutive invocations within the
  // same user turn. Omit it for `PostInvocation` and rely on `invocationNum`
  // sequence-reset detection so repeated invocations in one turn share a key.
  if (event === "PostInvocation") {
    return `${event}\0${conv}\0${lastInput}`;
  }
  const initialSteps =
    typeof payload.initialNumSteps === "number" ? String(payload.initialNumSteps) : "";
  return `${event}\0${conv}\0${initialSteps}\0${lastInput}`;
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
