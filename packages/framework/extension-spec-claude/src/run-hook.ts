/** General runtime for Claude Code hooks declared in an ExtensionSpec or
 *  declarative PluginHookRuntime.
 *
 *  A spec declares `hooks` (`ExtensionSpec.hooks` or `PluginSpec.hooks` +
 *  `PluginHookRuntime.handlers`). The materializer emits `hooks/hooks.json`
 *  running `gonk-claude-hook` or a plugin's bundled ESM `runClaudeHookCli`;
 *  the runtime validates `spec.id` and `payload.hook_event_name`, suppresses
 *  handler stdout, enforces context size caps, and translates both
 *  `additionalContext` and enforcing decisions (`decision: "block"` on
 *  `Stop`/`UserPromptSubmit`/`PostToolUse`, `permissionDecision` on
 *  `PreToolUse`) into Claude Code's hook JSON protocol. */

import { pathToFileURL } from "node:url";

import type { ExtensionSpec } from "@gonk/extension-spec";
import {
  DEFAULT_MAX_HOOK_CONTEXT_CHARS,
  joinAndCapContext,
  readStdinJson,
  withSuppressedHandlerStdout,
} from "@gonk/extension-spec/node";
import type {
  HookAuthority,
  PluginHookRuntime,
  PortableHookContext,
  PortableHookEvent,
  PortableToolCall,
} from "@gonk/extension-spec/plugin";

import { CLAUDE_HOOK_DESCRIPTORS } from "./host-profile.ts";
import { resolveClaudeHookSpecPath } from "./spec-path.ts";
import type { ClaudeHookEvent } from "./types.ts";

export const MAX_CLAUDE_HOOK_CONTEXT_CHARS = DEFAULT_MAX_HOOK_CONTEXT_CHARS;

/** Narrowed hook context the Claude runtime provides to legacy `ExtensionSpec`
 *  handlers (typed `unknown` at the spec layer). */
export interface ClaudeHookContext {
  /** Parsed Claude hook payload (hook_event_name, source, cwd, ...). */
  event: Record<string, unknown>;
  /** Directory the hook fired in (from the payload, else process.cwd()). */
  cwd: string;
  /** For SessionStart: "startup" | "resume" | "clear" | "compact" | "fork". */
  source?: string;
  /** Inject text into the model's context. Concatenated and emitted as
   *  `additionalContext`. Empty/whitespace injections are ignored. */
  injectContext(text: string): void;
  /** Veto/block the active hook event on enforcing Claude events (`Stop`,
   *  `UserPromptSubmit`, `PreToolUse`, `PostToolUse`). On `PreToolUse` this
   *  emits `hookSpecificOutput.permissionDecision = "deny"`; on `Stop`,
   *  `UserPromptSubmit`, and `PostToolUse` it emits top-level `decision: "block"`.
   *  Ignored on non-enforcing events and when `stop_hook_active` is true on `Stop`. */
  block(reason?: string): void;
}

export interface ClaudeHookDecision {
  decision: "block";
  reason?: string;
}

export interface ClaudeHookOutput {
  decision?: "block";
  reason?: string;
  hookSpecificOutput?: {
    hookEventName: string;
    additionalContext?: string;
    permissionDecision?: "allow" | "deny" | "ask";
    permissionDecisionReason?: string;
    /** Replaces the whole tool input. */
    updatedInput?: Record<string, unknown>;
  };
}

/** Spec hook event → Claude hook event. Keep this aligned with the materializer's
 *  placement map so a generated hook always invokes its declared handler. */
const SPEC_TO_CLAUDE_EVENTS: Record<string, readonly ClaudeHookEvent[]> = {
  session_start: ["SessionStart"],
  session_end: ["SessionEnd"],
  turn_complete: ["Stop"],
  before_provider_request: ["UserPromptSubmit"],
  user_prompt_submit: ["UserPromptSubmit"],
  before_tool: ["PreToolUse"],
  after_tool: ["PostToolUse", "PostToolUseFailure"],
  tool_complete: ["PostToolUse", "PostToolUseFailure"],
};

/** Events where context reaches the model without changing what happens next.
 *  Claude also accepts it on `Stop`, but there it starts another turn, so a
 *  handler that wants one returns `{ decision: "continue", reason }`. */
const CONTEXT_OUTPUT_EVENTS = new Set([
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
]);

/** Claude events that accept top-level `{ decision: "block", reason? }`. */
const TOP_LEVEL_BLOCK_EVENTS = new Set([
  "Stop",
  "UserPromptSubmit",
  "PostToolUse",
  "PostToolUseFailure",
]);

const VALID_AUTHORITIES = new Set<HookAuthority>([
  "boundary-context",
  "action-context",
  "enforcing",
  "side-effect",
]);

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

/** Invoke a spec's or `PluginHookRuntime`'s hook handler for `specEvent` and
 *  return the Claude hook output. Validates `payload.hook_event_name` when
 *  present, clamps output to `authority` when supplied, suppresses handler
 *  stdout, enforces the context size cap, and translates enforcing decisions
 *  into Claude Code's native JSON protocol. */
export async function runClaudeHook(
  specOrRuntime: ExtensionSpec | PluginHookRuntime,
  opts: {
    specEvent: string;
    payload?: unknown;
    authority?: HookAuthority;
    maxContextChars?: number;
  },
): Promise<ClaudeHookOutput> {
  const payload =
    opts.payload && typeof opts.payload === "object" && !Array.isArray(opts.payload)
      ? (opts.payload as Record<string, unknown>)
      : {};
  const hookEvents = SPEC_TO_CLAUDE_EVENTS[opts.specEvent] ?? [];
  const hookEventName = payload.hook_event_name
    ? hookEvents.find((event) => event === payload.hook_event_name)
    : hookEvents[0];
  if (!hookEventName) return {};
  if (opts.authority !== undefined) {
    if (!VALID_AUTHORITIES.has(opts.authority)) return {};
    const descriptor = CLAUDE_HOOK_DESCRIPTORS[hookEventName];
    if (!descriptor || !descriptor.supportedAuthorities.includes(opts.authority)) {
      return {};
    }
  }

  const cwd = typeof payload.cwd === "string" ? payload.cwd : process.cwd();
  const source = typeof payload.source === "string" ? payload.source : undefined;

  const allowContext =
    opts.authority === undefined ||
    opts.authority === "boundary-context" ||
    opts.authority === "action-context" ||
    opts.authority === "enforcing";
  const allowEnforcing = opts.authority === undefined || opts.authority === "enforcing";

  const captured: string[] = [];
  let blocked = false;
  let blockReason: string | undefined;
  let preToolDecision: "allow" | "deny" | "ask" | undefined;
  let preToolReason: string | undefined;
  let updatedInput: Record<string, unknown> | undefined;

  let returned: unknown;

  if (isPluginHookRuntime(specOrRuntime)) {
    const handler = specOrRuntime.handlers[opts.specEvent as PortableHookEvent];
    if (!handler) return {};
    const toolCall = parseClaudeToolCall(payload);
    const ctx: PortableHookContext = {
      host: "claude",
      event: opts.specEvent as PortableHookEvent,
      hostEvent: hookEventName,
      authority: opts.authority ?? "enforcing",
      cwd,
      ...(typeof payload.session_id === "string" ? { sessionId: payload.session_id } : {}),
      ...(source !== undefined ? { source } : {}),
      ...(toolCall ? { toolCall } : {}),
      ...(typeof payload.error === "string" ? { toolError: payload.error } : {}),
      rawEvent: payload,
      ...(allowContext && CONTEXT_OUTPUT_EVENTS.has(hookEventName)
        ? {
            injectContext(text: string) {
              if (typeof text === "string" && text.trim()) captured.push(text.trim());
            },
          }
        : {}),
    };
    returned = await withSuppressedHandlerStdout(() => handler(ctx));
  } else {
    const handler = specOrRuntime.hooks?.[opts.specEvent];
    if (!handler) return {};
    const ctx: ClaudeHookContext = {
      event: payload,
      cwd,
      ...(source !== undefined ? { source } : {}),
      injectContext: (text) => {
        if (allowContext && typeof text === "string" && text.trim()) {
          captured.push(text.trim());
        }
      },
      block: (reason) => {
        if (!allowEnforcing) return;
        blocked = true;
        if (typeof reason === "string" && reason.trim()) {
          blockReason = reason.trim();
        }
      },
    };
    returned = await withSuppressedHandlerStdout(() => handler(payload, ctx));
  }

  if (opts.authority === "side-effect") {
    return {};
  }

  // Interpret returned enforcement decisions alongside `ctx.block(reason)`.
  // `ctx.block()` wins over anything the handler returns.
  if (allowEnforcing && !blocked && returned && typeof returned === "object") {
    const decision = (returned as { decision?: unknown }).decision;
    const rawReason =
      (returned as { reason?: unknown; userMessage?: unknown }).reason ??
      (returned as { userMessage?: unknown }).userMessage;
    const cleanReason =
      typeof rawReason === "string" && rawReason.trim() ? rawReason.trim() : undefined;

    if (hookEventName === "PreToolUse") {
      if (decision === "deny" || decision === "block" || decision === "terminate") {
        preToolDecision = "deny";
        preToolReason = cleanReason;
      } else if (decision === "allow") {
        preToolDecision = "allow";
        preToolReason = cleanReason;
        const overwrite = (returned as { overwrite?: unknown }).overwrite;
        if (overwrite && typeof overwrite === "object") {
          updatedInput = { ...(payload.tool_input as object | undefined), ...overwrite };
        }
      } else if (decision === "ask" || decision === "force_ask") {
        preToolDecision = "ask";
        preToolReason = cleanReason;
      }
    } else if (
      decision === "block" ||
      decision === "deny" ||
      decision === "terminate" ||
      (decision === "continue" && hookEventName === "Stop")
    ) {
      blocked = true;
      blockReason = cleanReason;
    } else if (
      (decision === "ask" || decision === "force_ask") &&
      hookEventName === "UserPromptSubmit"
    ) {
      // Claude Code can only ask about a tool call, so the prompt is refused.
      blocked = true;
      blockReason = `Needs the user's approval. ${cleanReason ?? ""}`.trim();
    }
  }

  const out: ClaudeHookOutput = {};

  if (hookEventName === "PreToolUse" && allowEnforcing) {
    const resolvedDecision = preToolDecision ?? (blocked ? "deny" : undefined);
    const resolvedReason = preToolReason ?? blockReason;
    if (resolvedDecision !== undefined) {
      out.hookSpecificOutput = {
        hookEventName: "PreToolUse",
        permissionDecision: resolvedDecision,
        ...(resolvedReason !== undefined ? { permissionDecisionReason: resolvedReason } : {}),
        ...(resolvedDecision === "allow" && updatedInput ? { updatedInput } : {}),
      };
    }
  } else if (blocked && allowEnforcing && TOP_LEVEL_BLOCK_EVENTS.has(hookEventName)) {
    const stopLoopActive = hookEventName === "Stop" && payload.stop_hook_active === true;
    if (!stopLoopActive) {
      out.decision = "block";
      if (blockReason !== undefined) out.reason = blockReason;
    }
  }

  const hasEnforcingDecision =
    out.decision === "block" || out.hookSpecificOutput?.permissionDecision !== undefined;

  if (allowContext && CONTEXT_OUTPUT_EVENTS.has(hookEventName)) {
    try {
      const additionalContext = joinAndCapContext(
        captured,
        opts.maxContextChars ?? MAX_CLAUDE_HOOK_CONTEXT_CHARS,
      );
      if (additionalContext) {
        out.hookSpecificOutput = {
          ...(out.hookSpecificOutput ?? { hookEventName }),
          additionalContext,
        };
      }
    } catch (err) {
      // Never let an oversized context note discard an enforcing deny/block decision.
      if (hasEnforcingDecision) {
        process.stderr.write(
          `[gonk-claude-hook] ${err instanceof Error ? err.message : String(err)}; preserving enforcing decision\n`,
        );
      } else {
        throw err;
      }
    }
  }

  return out;
}

function parseClaudeToolCall(payload: Record<string, unknown>): PortableToolCall | undefined {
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

/** Load a plugin's bundled spec or `PluginHookRuntime` (`dist/hook-spec.mjs`,
 *  `.js`, or `.cjs`), verify `spec.id === opts.specId`, and execute
 *  `runClaudeHook` with all module/factory/handler stdout suppressed. */
export async function dispatchClaudeHook(opts: {
  root: string;
  specId: string;
  specEvent: string;
  authority?: HookAuthority;
  payload?: unknown;
  maxContextChars?: number;
}): Promise<ClaudeHookOutput> {
  return withSuppressedHandlerStdout(async () => {
    const specPath = resolveClaudeHookSpecPath(opts.root);
    const mod = (await import(pathToFileURL(specPath).href)) as Record<string, unknown>;
    let exported: unknown = mod.default ?? mod;
    if (exported && typeof exported === "object" && "default" in exported) {
      exported = (exported as { default: unknown }).default;
    }
    const spec = typeof exported === "function" ? await (exported as () => unknown)() : exported;
    if (!spec || typeof spec !== "object" || !("id" in spec)) {
      throw new Error(
        `${specPath} did not yield an ExtensionSpec or PluginHookRuntime (got ${typeof spec})`,
      );
    }
    if ((spec as { id: unknown }).id !== opts.specId) {
      throw new Error(
        `${specPath} spec id '${String((spec as { id: unknown }).id)}' does not match expected '${opts.specId}'`,
      );
    }
    return runClaudeHook(spec as ExtensionSpec | PluginHookRuntime, {
      specEvent: opts.specEvent,
      payload: opts.payload,
      ...(opts.authority !== undefined ? { authority: opts.authority } : {}),
      ...(opts.maxContextChars !== undefined ? { maxContextChars: opts.maxContextChars } : {}),
    });
  });
}

export interface RunClaudeHookCliOptions {
  readonly argv?: readonly string[];
  readonly maxContextChars?: number;
}

/** Bundled ESM CLI hook runner invoked directly by Claude `hooks/hooks.json`:
 *    `node "${CLAUDE_PLUGIN_ROOT}/dist/hook-runner.mjs" '<specId>' '<specEvent>' ['<authority>']`
 *
 *  Accepts either a legacy `ExtensionSpec` or a `PluginHookRuntime`
 *  (`@gonk/extension-spec/plugin`). Fails soft to `{}` on errors. */
export async function runClaudeHookCli(
  specOrFactory:
    | ExtensionSpec
    | PluginHookRuntime
    | (() => ExtensionSpec | PluginHookRuntime | Promise<ExtensionSpec | PluginHookRuntime>),
  opts: RunClaudeHookCliOptions = {},
): Promise<void> {
  const argv = opts.argv ?? process.argv;
  const specId = argv[2];
  const specEvent = argv[3];
  const authority = argv[4] as HookAuthority | undefined;

  if (!specId || !specEvent) {
    process.stdout.write("{}");
    return;
  }

  const payload = await readStdinJson();
  try {
    const out = await withSuppressedHandlerStdout(async () => {
      const spec =
        typeof specOrFactory === "function" ? await specOrFactory() : specOrFactory;
      if (!spec || typeof spec !== "object" || !("id" in spec)) {
        throw new Error("Claude hook runner did not yield an ExtensionSpec or PluginHookRuntime");
      }
      if (spec.id !== specId) {
        throw new Error(
          `Claude hook spec id '${spec.id}' does not match materialized '${specId}'`,
        );
      }
      return runClaudeHook(spec, {
        specEvent,
        payload,
        ...(authority !== undefined ? { authority } : {}),
        ...(opts.maxContextChars !== undefined ? { maxContextChars: opts.maxContextChars } : {}),
      });
    });
    process.stdout.write(JSON.stringify(out));
  } catch (err) {
    process.stderr.write(
      `[gonk-claude-hook] ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`,
    );
    process.stdout.write("{}");
  }
}
