/**
 * `toAgentTool` — converts a `@gonk/tool-registry` ToolDefinition into a
 * `pi-agent-core` AgentTool.
 *
 * Routes every execution through `ToolRegistry` so explicit `auth` (GR-83),
 * `security` (approval/authorization), Standard Schema validation, receipts,
 * and structured `{ type: "error" }` event surfacing are never bypassed.
 */

import type { AuthContext } from "@gonk/auth";
import type { ScopeStore } from "@gonk/scope";
import {
  formatToolDescription,
  makeBaseContext,
  projectToolResultReceipt,
  ToolRegistry,
  type Logger,
  type ToolDefinition,
  type ToolEvent,
  type ToolRegistrySecurityOptions,
  type ToolResultMetadata,
} from "@gonk/tool-registry";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";

interface ToAgentToolBaseOptions {
  /** Principal bound once for every tool call (GR-83: "explicit once, ambient never").
   *  Pass `ownerPrincipal(process.env)` (`@gonk/auth`) for a single-human local
   *  host or a transport-authenticated principal. */
  auth: AuthContext;
  /** Optional scope binding forwarded onto `ctx.scope`. */
  scope?: ScopeStore;
  /** Optional logger forwarded onto `ctx.log`. */
  log?: Logger;
  /** Optional working directory forwarded onto `ctx.cwd`. */
  cwd?: string;
  /** Optional environment map forwarded onto `ctx.env`. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Retained for backwards compatibility with callers that previously supplied
   *  an aux-loop label. */
  invokeContextLabel?: string;
}

export type ToAgentToolOptions = ToAgentToolBaseOptions &
  (
    | {
        /** Approval and authorization policy for the isolated `ToolRegistry`
         *  created to execute `tool`. */
        security: ToolRegistrySecurityOptions;
        registry?: ToolRegistry;
      }
    | {
        /** Pre-configured `ToolRegistry` to route execution through. When
         *  `tool` is not yet registered on it, `toAgentTool` registers it. */
        registry: ToolRegistry;
        security?: ToolRegistrySecurityOptions;
      }
  );

/** @deprecated Pass explicit `{ auth, security }` or `{ auth, registry }` via
 *  `ToAgentToolOptions`. Calling `execute()` on an AgentTool created without
 *  explicit `auth` and `security`/`registry` fails closed instead of bypassing
 *  `ToolRegistry`. */
export interface LegacyToAgentToolOptions {
  invokeContextLabel?: string;
}

const noopLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

/**
 * Translate a `@gonk/tool-registry` ToolDefinition into pi-agent-core's
 * `AgentTool`. Execution routes through `ToolRegistry.invoke(...)` with
 * explicit `auth` + `security` (or a pre-configured `registry`), and surfaces
 * `{ type: "error" }` events as `AgentToolResult` with `isError: true`.
 */
export function toAgentTool(
  tool: ToolDefinition,
  opts: ToAgentToolOptions,
): AgentTool<any, unknown>;
/**
 * @deprecated Migrate callers to `toAgentTool(tool, { auth, security })` or
 * `toAgentTool(tool, { auth, registry })`. Metadata fields (`name`, `label`,
 * `description`, `parameters`) remain readable, but invoking `execute()`
 * without explicit `auth` and `security`/`registry` throws fail-closed.
 */
export function toAgentTool(
  tool: ToolDefinition,
  opts?: LegacyToAgentToolOptions,
): AgentTool<any, unknown>;
export function toAgentTool(
  tool: ToolDefinition,
  opts: Partial<ToAgentToolOptions> = {},
): AgentTool<any, unknown> {
  const parameters = tool.inputJsonSchema
    ? (tool.inputJsonSchema as never)
    : Type.Object({}, { additionalProperties: true });

  const log = opts.log ?? noopLogger;
  const resolvedDescription = resolveAdvertisedDescription(tool, log);

  let resolvedRegistry: ToolRegistry | undefined = opts.registry;
  if (resolvedRegistry) {
    if (!resolvedRegistry.has(tool.name)) {
      resolvedRegistry.register(tool);
    }
  } else if (opts.security !== undefined) {
    resolvedRegistry = new ToolRegistry({ security: opts.security });
    resolvedRegistry.register(tool);
  }

  return {
    name: tool.name,
    label: tool.name,
    description: appendCostLatencyHints(
      tool,
      formatToolDescription({ ...tool, description: resolvedDescription }),
    ),
    parameters,
    async execute(_toolCallId, params, signal, onUpdate) {
      if (!opts.auth) {
        throw new Error(
          `toAgentTool('${tool.name}') requires explicit \`auth\` (AuthContext) to execute through ToolRegistry (GR-83). Pass { auth, security } or { auth, registry }.`,
        );
      }
      if (!resolvedRegistry) {
        throw new Error(
          `toAgentTool('${tool.name}') requires explicit \`security\` (ToolRegistrySecurityOptions) or a pre-configured \`registry\` to execute through ToolRegistry.`,
        );
      }

      const baseCtx = makeBaseContext({
        signal: signal ?? new AbortController().signal,
        log,
        auth: opts.auth,
        ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
        ...(opts.env !== undefined ? { env: opts.env } : {}),
      });

      const ctx = {
        ...baseCtx,
        ...(opts.scope ? { scope: opts.scope } : {}),
        ...(onUpdate
          ? {
              notify: (event: ToolEvent) => {
                if (event.type === "progress") {
                  onUpdate(toProgressUpdate(event.message, event.percent));
                } else if (event.type === "log") {
                  log[event.level](event.message, event.meta);
                }
              },
            }
          : {}),
      };

      let resultData: unknown;
      let resultMetadata: ToolResultMetadata | undefined;
      let errorEvent: { code: string; message: string; details?: unknown } | undefined;

      for await (const ev of resolvedRegistry.invoke(tool.name, params, ctx)) {
        switch (ev.type) {
          case "progress":
            onUpdate?.(toProgressUpdate(ev.message, ev.percent));
            break;
          case "data":
            onUpdate?.({
              content: [{ type: "text", text: stringifyChunk(ev.chunk) }],
              details: { progress: true, chunk: ev.chunk },
            });
            break;
          case "log":
            log[ev.level](ev.message, ev.meta);
            break;
          case "result":
            resultData = ev.data;
            if (ev.metadata !== undefined) resultMetadata = ev.metadata;
            break;
          case "error":
            errorEvent = {
              code: ev.code,
              message: ev.message,
              ...(ev.details !== undefined ? { details: ev.details } : {}),
            };
            break;
        }
      }

      if (errorEvent) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `[${errorEvent.code}] ${errorEvent.message}`,
            },
            ...(errorEvent.details !== undefined
              ? [
                  {
                    type: "text" as const,
                    text: JSON.stringify(errorEvent.details, null, 2),
                  },
                ]
              : []),
          ],
          details: { error: errorEvent },
        };
      }

      const details =
        resultMetadata === undefined
          ? resultData
          : {
              data: resultData,
              metadata: resultMetadata,
              receipt: projectToolResultReceipt(resultMetadata),
            };
      const result: AgentToolResult<unknown> = {
        content: [{ type: "text", text: JSON.stringify(resultData) ?? "" }],
        details,
      };
      return result;
    },
  };
}

/** Append "Cost: <class>. Latency: <class>." to a tool's description when
 *  either field is set on the substrate `ToolDefinition`. Lets the LLM read
 *  the cost/latency budget without extra plumbing — the description is the
 *  one channel every provider preserves. Tools that set neither field are
 *  passed through unchanged so existing fixtures stay byte-stable.
 *
 *  Exported so the index-side `toPiToolSpec` can re-use the same formatting,
 *  keeping the LLM-visible description identical regardless of which adapter
 *  (toAgentTool for `pi-agent-core` aux loops vs registerGonkTools for the
 *  main Pi extension surface) registered the tool. */
export function appendCostLatencyHints(
  tool: ToolDefinition,
  descriptionOverride?: string,
): string {
  const baseDescription = descriptionOverride ?? tool.description;
  const parts: string[] = [];
  if (tool.cost) parts.push(`Cost: ${tool.cost}`);
  if (tool.latency) parts.push(`Latency: ${tool.latency}`);
  if (parts.length === 0) return baseDescription;
  const base = baseDescription.trimEnd();
  const sep = base.endsWith(".") ? " " : ". ";
  return `${base}${sep}${parts.join(". ")}.`;
}

/** Resolve which description to advertise for `tool` given its (optional)
 *  `capabilityFor` predicate. When the predicate returns "degraded" AND a
 *  `degradedDescription` is set, that description wins; otherwise the
 *  default `description` is returned. A throwing predicate falls back to
 *  the full description and emits a warn on `log` so misconfigured hosts
 *  surface. Centralized so `toPiToolSpec` and `toAgentTool` stay in sync. */
export function resolveAdvertisedDescription(
  tool: ToolDefinition,
  log?: { warn(msg: string, meta?: unknown): void },
): string {
  if (tool.capabilityFor && tool.degradedDescription) {
    try {
      const state = tool.capabilityFor();
      if (state === "degraded") return tool.degradedDescription;
    } catch (err) {
      log?.warn(
        `capabilityFor threw for ${tool.name}, falling back to full description`,
        { err },
      );
    }
  }
  return tool.description;
}

function toProgressUpdate(
  message: string | undefined,
  percent: number | undefined,
): AgentToolResult<unknown> {
  const text = message ?? (percent !== undefined ? `${percent}%` : "…");
  return {
    content: [{ type: "text", text }],
    details: {
      progress: true,
      ...(message !== undefined ? { message } : {}),
      ...(percent !== undefined ? { percent } : {}),
    },
  };
}

function stringifyChunk(chunk: unknown): string {
  if (typeof chunk === "string") return chunk;
  try {
    return JSON.stringify(chunk);
  } catch {
    return String(chunk);
  }
}
