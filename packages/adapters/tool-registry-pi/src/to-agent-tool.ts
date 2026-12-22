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
  describeToolForModel,
  makeBaseContext,
  resolveInputJsonSchema,
  projectToolResultReceipt,
  ToolRegistry,
  type Logger,
  type ToolDefinition,
  type ToolEvent,
  type ToolRegistrySecurityOptions,
  type ToolResultMetadata,
} from "@gonk/tool-registry";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";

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
 *
 * Fails eagerly at construction time if `auth` or `security`/`registry` is
 * omitted so unmigrated callers never advertise dead tools to the model.
 */
export function toAgentTool(
  tool: ToolDefinition,
  opts: ToAgentToolOptions,
): AgentTool<any, unknown> {
  if (!opts || !opts.auth) {
    throw new Error(
      `toAgentTool('${tool.name}') requires explicit \`auth\` (AuthContext) to execute through ToolRegistry (GR-83). Pass { auth, security } or { auth, registry }.`,
    );
  }
  const inputSchema = resolveInputJsonSchema(tool);
  const parameters =
    "type" in inputSchema ? inputSchema : { type: "object", additionalProperties: true };

  const log = opts.log ?? noopLogger;

  let resolvedRegistry: ToolRegistry | undefined = opts.registry;
  if (resolvedRegistry) {
    if (!resolvedRegistry.has(tool.name)) {
      resolvedRegistry.register(tool);
    }
  } else if (opts.security !== undefined) {
    resolvedRegistry = new ToolRegistry({ security: opts.security });
    resolvedRegistry.register(tool);
  }
  if (!resolvedRegistry) {
    throw new Error(
      `toAgentTool('${tool.name}') requires explicit \`security\` (ToolRegistrySecurityOptions) or a pre-configured \`registry\` to execute through ToolRegistry.`,
    );
  }

  return {
    name: tool.name,
    label: tool.name,
    description: describeToolForModel(tool, log),
    parameters,
    async execute(_toolCallId, params, signal, onUpdate) {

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
