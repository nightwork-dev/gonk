import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { ExtensionSpec } from "@gonk/extension-spec";
import {
  DEFAULT_MAX_HOOK_CONTEXT_CHARS,
  joinAndCapContext,
  readStdinJson,
  withSuppressedHandlerStdout,
} from "@gonk/extension-spec/node";
import type {
  PluginHookRuntime,
  PortableHookContext,
  PortableHookEvent,
  PortableHookResult,
  PortableToolCall,
} from "@gonk/extension-spec/plugin";

import type {
  CodexActionContextEvent,
  CodexEnforcingEvent,
  CodexHookEvent,
  CodexHookPlacementAuthorization,
} from "./types.ts";

export interface CodexBoundaryHookContext {
  kind: "boundary-context";
  event: Record<string, unknown>;
  cwd: string;
  source: "startup" | "resume" | "clear" | "compact" | "fork" | undefined;
  injectContext(text: string): void;
}

export interface CodexActionContextHookContext {
  kind: "action-context";
  event: Record<string, unknown>;
  cwd: string;
  hookEventName: CodexActionContextEvent;
  injectContext(text: string): void;
}

export interface CodexSideEffectHookContext {
  kind: "side-effect";
  event: Record<string, unknown>;
  cwd: string;
}

export interface CodexBoundaryHookOutput {
  hookSpecificOutput?: {
    hookEventName: "SessionStart";
    additionalContext: string;
  };
}

export interface CodexActionContextHookOutput {
  hookSpecificOutput?: {
    hookEventName: CodexActionContextEvent;
    additionalContext: string;
  };
}

/** What a policy hook answers. Codex fails the hook on any other shape: a
 *  refusal needs a reason, and `allow` is accepted only with `updatedInput`. */
export interface CodexEnforcingHookOutput {
  decision?: "block";
  reason?: string;
  hookSpecificOutput?: {
    hookEventName: CodexActionContextEvent;
    additionalContext?: string;
    permissionDecision?: "allow" | "deny";
    permissionDecisionReason?: string;
    /** Replaces the whole tool input. */
    updatedInput?: Record<string, unknown>;
  };
}

export type CodexHookOutput =
  | CodexBoundaryHookOutput
  | CodexActionContextHookOutput
  | CodexEnforcingHookOutput
  | Record<string, never>;

/** Existing exported cap, applied to every context-producing Codex hook. */
export const MAX_BOUNDARY_CONTEXT_CHARS = DEFAULT_MAX_HOOK_CONTEXT_CHARS;

const CODEX_HOOK_EVENTS: readonly CodexHookEvent[] = [
  "SessionStart",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "PreCompact",
  "PostCompact",
  "UserPromptSubmit",
  "SubagentStart",
  "SubagentStop",
  "PreModelRequest",
  "PostModelRequest",
  "Stop",
  "SessionEnd",
  "Interrupt",
];

const HOOK_SPEC_CANDIDATES = [
  join("dist", "hook-spec.mjs"),
  join("dist", "hook-spec.js"),
  join("dist", "hook-spec.cjs"),
] as const;

/** Resolve a Codex plugin's bundled hook spec module.
 *
 *  Prefers ESM (`dist/hook-spec.mjs`, then `dist/hook-spec.js`) before falling
 *  back to legacy CommonJS (`dist/hook-spec.cjs`), so ESM plugins no longer
 *  need CJS trampolines. */
export function resolveCodexHookSpecPath(root: string): string {
  for (const rel of HOOK_SPEC_CANDIDATES) {
    const candidate = join(root, rel);
    if (existsSync(candidate)) return candidate;
  }
  return join(root, HOOK_SPEC_CANDIDATES[0]);
}

function isPluginHookRuntime(value: unknown): value is PluginHookRuntime {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    "id" in (value as object) &&
    "handlers" in (value as object) &&
    typeof (value as { handlers?: unknown }).handlers === "object" &&
    (value as { handlers?: unknown }).handlers !== null
  );
}

/** Dispatch the materialized placement carried as command arguments. The
 *  payload can confirm the Codex event, but cannot grant context authority. */
export async function dispatchCodexHook(opts: {
  root: string;
  specId: string;
  specEvent: string;
  placement: CodexHookPlacementAuthorization;
  payload?: unknown;
}): Promise<CodexHookOutput> {
  if (!isValidCodexHookPlacement(opts.placement)) return {};
  return withSuppressedHandlerStdout(async () => {
    const specPath = resolveCodexHookSpecPath(opts.root);
    const mod = (await import(pathToFileURL(specPath).href)) as Record<string, unknown>;
    let exported: unknown = mod.default ?? mod;
    if (exported && typeof exported === "object" && "default" in exported) {
      exported = (exported as { default: unknown }).default;
    }
    const spec = typeof exported === "function" ? await (exported as () => unknown)() : exported;
    if (!spec || typeof spec !== "object" || !("id" in spec)) {
      throw new Error(`${specPath} did not yield an ExtensionSpec or PluginHookRuntime`);
    }
    if ((spec as { id: unknown }).id !== opts.specId) {
      throw new Error(`${specPath} id does not match the materialized hook command`);
    }
    return runCodexHook(spec as ExtensionSpec | PluginHookRuntime, opts);
  });
}

export interface RunCodexHookCliOptions {
  readonly argv?: readonly string[];
}

/** Bundled ESM CLI hook runner invoked directly by Codex `hooks/hooks.json`:
 *    `node "$PLUGIN_ROOT/dist/hook-runner.mjs" '<specId>' '<specEvent>' '<kind>' '<codexEvent>'`
 *
 *  Accepts either a legacy `ExtensionSpec` or a `PluginHookRuntime`
 *  (`@gonk/extension-spec/plugin`). Fails soft to `{}` on errors. */
export async function runCodexHookCli(
  specOrFactory:
    | ExtensionSpec
    | PluginHookRuntime
    | (() => ExtensionSpec | PluginHookRuntime | Promise<ExtensionSpec | PluginHookRuntime>),
  opts: RunCodexHookCliOptions = {},
): Promise<void> {
  const argv = opts.argv ?? process.argv;
  const specId = argv[2];
  const specEvent = argv[3];
  const placementKind = argv[4];
  const codexEvent = argv[5];

  if (!specId || !specEvent || !placementKind || !codexEvent) {
    process.stdout.write("{}");
    return;
  }

  const placement = {
    kind: placementKind,
    event: codexEvent,
  } as CodexHookPlacementAuthorization;
  if (!isValidCodexHookPlacement(placement)) {
    process.stdout.write("{}");
    return;
  }

  const payload = await readStdinJson();
  try {
    const out = await withSuppressedHandlerStdout(async () => {
      const spec =
        typeof specOrFactory === "function" ? await specOrFactory() : specOrFactory;
      if (!spec || typeof spec !== "object" || !("id" in spec)) {
        throw new Error("Codex hook runner did not yield an ExtensionSpec or PluginHookRuntime");
      }
      if (spec.id !== specId) {
        throw new Error(
          `Codex hook spec id '${spec.id}' does not match materialized '${specId}'`,
        );
      }
      return runCodexHook(spec, { specEvent, placement, payload });
    });
    process.stdout.write(JSON.stringify(out));
  } catch (error) {
    process.stderr.write(
      `[gonk-codex-hook] ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`,
    );
    process.stdout.write("{}");
  }
}

/** Execute a portable hook from either a legacy `ExtensionSpec` or a
 *  `PluginHookRuntime`. A matching materialized placement is required for
 *  any model-visible context; unplaced direct calls can only run side effects. */
export async function runCodexHook(
  specOrRuntime: ExtensionSpec | PluginHookRuntime,
  opts: {
    specEvent: string;
    payload?: unknown;
    placement?: CodexHookPlacementAuthorization;
  },
): Promise<CodexHookOutput> {
  const payload =
    opts.payload && typeof opts.payload === "object"
      ? (opts.payload as Record<string, unknown>)
      : {};
  if (opts.placement) {
    if (!isValidCodexHookPlacement(opts.placement)) return {};
    if (
      payload.hook_event_name !== undefined &&
      payload.hook_event_name !== opts.placement.event
    ) {
      return {};
    }
  }

  const cwd = typeof payload.cwd === "string" ? payload.cwd : process.cwd();
  const isBoundary =
    opts.specEvent === "session_start" &&
    opts.placement?.kind === "boundary-context" &&
    opts.placement.event === "SessionStart" &&
    payload.hook_event_name === "SessionStart" &&
    isSessionStartSource(payload.source);
  const isActionContext =
    opts.placement?.kind === "action-context" &&
    isActionContextEvent(opts.placement.event) &&
    payload.hook_event_name === opts.placement.event;
  const enforcingEvent =
    opts.placement?.kind === "enforcing" && payload.hook_event_name === opts.placement.event
      ? opts.placement.event
      : undefined;

  if (isPluginHookRuntime(specOrRuntime)) {
    const handler = specOrRuntime.handlers[opts.specEvent as PortableHookEvent];
    if (!handler) return {};

    const captured: string[] = [];
    const canInject =
      isBoundary || isActionContext || (enforcingEvent !== undefined && enforcingEvent !== "Stop");
    const authority = isBoundary
      ? "boundary-context"
      : isActionContext
        ? "action-context"
        : enforcingEvent
          ? "enforcing"
          : "side-effect";
    const hostEvent = opts.placement?.event ?? (typeof payload.hook_event_name === "string" ? payload.hook_event_name : opts.specEvent);
    const toolCall = parseCodexToolCall(payload);

    const ctx: PortableHookContext = {
      host: "codex",
      event: opts.specEvent as PortableHookEvent,
      hostEvent,
      authority,
      cwd,
      ...(typeof payload.session_id === "string" ? { sessionId: payload.session_id } : {}),
      ...(typeof payload.source === "string" ? { source: payload.source } : {}),
      ...(toolCall ? { toolCall } : {}),
      rawEvent: payload,
      ...(canInject
        ? {
            injectContext(text: string) {
              if (typeof text === "string" && text.trim()) captured.push(text.trim());
            },
          }
        : {}),
    };

    const result = await withSuppressedHandlerStdout(() => handler(ctx));
    if (enforcingEvent) return buildEnforcingOutput(enforcingEvent, payload, result, captured);
    if (isBoundary) return buildContextOutput("SessionStart", captured);
    if (isActionContext) {
      return buildContextOutput(opts.placement!.event as CodexActionContextEvent, captured);
    }
    return {};
  }

  const handler = specOrRuntime.hooks?.[opts.specEvent];
  if (!handler) return {};

  if (isBoundary) {
    const source = payload.source as CodexBoundaryHookContext["source"];
    const captured: string[] = [];
    const ctx: CodexBoundaryHookContext = {
      kind: "boundary-context",
      event: payload,
      cwd,
      source,
      injectContext(text) {
        if (typeof text === "string" && text.trim()) captured.push(text.trim());
      },
    };
    await withSuppressedHandlerStdout(() => handler(payload, ctx));
    return buildContextOutput("SessionStart", captured);
  }

  if (isActionContext) {
    const hookEventName = opts.placement!.event as CodexActionContextEvent;
    const captured: string[] = [];
    const ctx: CodexActionContextHookContext = {
      kind: "action-context",
      event: payload,
      cwd,
      hookEventName,
      injectContext(text) {
        if (typeof text === "string" && text.trim()) captured.push(text.trim());
      },
    };
    await withSuppressedHandlerStdout(() => handler(payload, ctx));
    return buildContextOutput(hookEventName, captured);
  }

  const ctx: CodexSideEffectHookContext = { kind: "side-effect", event: payload, cwd };
  await withSuppressedHandlerStdout(() => handler(payload, ctx));
  return {};
}

function parseCodexToolCall(payload: Record<string, unknown>): PortableToolCall | undefined {
  const name = typeof payload.tool_name === "string" ? payload.tool_name : undefined;
  if (!name) return undefined;
  const rawArgs = payload.tool_input;
  return {
    ...(typeof payload.tool_use_id === "string" ? { id: payload.tool_use_id } : {}),
    name,
    ...(rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
      ? { args: rawArgs as Record<string, unknown> }
      : {}),
  };
}

function buildContextOutput(
  hookEventName: "SessionStart" | CodexActionContextEvent,
  captured: string[],
): CodexHookOutput {
  const additionalContext = joinAndCapContext(captured, MAX_BOUNDARY_CONTEXT_CHARS);
  if (!additionalContext) return {};
  return { hookSpecificOutput: { hookEventName, additionalContext } } as CodexHookOutput;
}

function buildEnforcingOutput(
  event: CodexEnforcingEvent,
  payload: Record<string, unknown>,
  result: PortableHookResult,
  captured: string[],
): CodexHookOutput {
  const decision = result?.decision;
  const given = result && ("reason" in result ? result.reason : "userMessage" in result ? result.userMessage : undefined);
  const reason = given?.trim() || "A Gonk policy hook refused this.";

  if (event === "Stop") {
    // `stop_hook_active` means a hook already kept this turn going.
    return decision === "continue" && payload.stop_hook_active !== true
      ? { decision: "block", reason: given?.trim() || "A Gonk policy hook asked to continue." }
      : {};
  }

  // A Codex hook cannot ask, so a call or prompt that needs a person is refused.
  const asks = (decision === "ask" || decision === "force_ask") && event !== "PostToolUse";
  const refused = decision === "deny" || decision === "terminate" || asks;
  const refusal = asks ? `Needs the user's approval. ${given ?? ""}`.trim() : reason;
  const out: CodexEnforcingHookOutput = {};
  if (refused && event !== "PreToolUse") {
    Object.assign(out, { decision: "block", reason: refusal });
  } else if (refused) {
    out.hookSpecificOutput = {
      hookEventName: event,
      permissionDecision: "deny",
      permissionDecisionReason: refusal,
    };
  } else if (
    event === "PreToolUse" &&
    decision === "allow" &&
    result &&
    "overwrite" in result &&
    result.overwrite
  ) {
    out.hookSpecificOutput = {
      hookEventName: event,
      permissionDecision: "allow",
      updatedInput: { ...(payload.tool_input as object | undefined), ...result.overwrite },
    };
  }

  let additionalContext: string | undefined;
  try {
    additionalContext = joinAndCapContext(captured, MAX_BOUNDARY_CONTEXT_CHARS);
  } catch (error) {
    // Oversized context must not discard a refusal.
    if (!out.decision && !out.hookSpecificOutput) throw error;
    process.stderr.write(`[gonk-codex-hook] ${(error as Error).message}\n`);
  }
  if (additionalContext) {
    out.hookSpecificOutput = {
      ...(out.hookSpecificOutput ?? { hookEventName: event }),
      additionalContext,
    };
  }
  return out as CodexHookOutput;
}

function isEnforcingEvent(value: unknown): value is CodexEnforcingEvent {
  return (
    value === "PreToolUse" ||
    value === "PostToolUse" ||
    value === "UserPromptSubmit" ||
    value === "Stop"
  );
}

function isActionContextEvent(value: unknown): value is CodexActionContextEvent {
  return (
    value === "PreToolUse" ||
    value === "PostToolUse" ||
    value === "UserPromptSubmit" ||
    value === "SubagentStart"
  );
}

function isValidCodexHookPlacement(value: unknown): value is CodexHookPlacementAuthorization {
  if (!value || typeof value !== "object") return false;
  const placement = value as { kind?: unknown; event?: unknown };
  if (placement.kind === "boundary-context") return placement.event === "SessionStart";
  if (placement.kind === "action-context") return isActionContextEvent(placement.event);
  if (placement.kind === "enforcing") return isEnforcingEvent(placement.event);
  if (placement.kind === "side-effect") {
    return CODEX_HOOK_EVENTS.includes(placement.event as CodexHookEvent);
  }
  return false;
}

function isSessionStartSource(
  value: unknown,
): value is "startup" | "resume" | "clear" | "compact" | "fork" {
  return (
    value === "startup" ||
    value === "resume" ||
    value === "clear" ||
    value === "compact" ||
    value === "fork"
  );
}
