import type { AuthContext } from "@gonk/auth";
import type { ScopeStore } from "@gonk/scope";
import type { Orchestrator } from "@gonk/tool-orchestrator";
import {
  describeToolForModel,
  makeBaseContext,
  projectToolResultReceipt,
  renderToolContent,
  resolveInputJsonSchema,
  type Logger,
  type ToolDefinition,
  type ToolEvent,
  type ToolRegistry,
} from "@gonk/tool-registry";
import {
  defineExtension,
  section,
  type Extension,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";

type Json = NonNullable<ToolExecutionResult["details"]>;
type ToolSource = ToolRegistry | Orchestrator;

export interface DurableExtensionOptions {
  /** Extension name. pi-durable stores it with each conversation, so keep it
   *  the same across releases. */
  name: string;
  /** Tools to offer: an Orchestrator's active set, or every tool of a registry.
   *  Read once, so install a new extension after the set changes. */
  source: ToolSource;
  /** Who every call acts as. */
  auth: AuthContext;
  /** Settings and state for `ctx.scope`. */
  scope?: ScopeStore;
  log?: Logger;
  filter?: (tool: ToolDefinition) => boolean;
  /** May an interrupted call run again after a restart? Defaults to
   *  `isReplaySafe`. A call that may not ends as an `interrupted` error. */
  replaySafe?: (tool: ToolDefinition) => boolean;
}

/** `ctx.host` inside a tool that pi-durable runs. `taskId` stays the same when
 *  a call runs again after a restart, so it can serve as an idempotency key. */
export interface DurableToolHost {
  readonly kind: "pi-durable";
  readonly conversationId: string;
  readonly taskId: string;
  readonly callId: string;
}

/** True when a tool says that running it twice does no harm. */
export function isReplaySafe(tool: ToolDefinition): boolean {
  const hints = tool.hints?.mcp?.annotations;
  return (
    tool.capabilities?.idempotent === true || hints?.idempotent === true || hints?.readOnly === true
  );
}

/** Turn a Gonk tool registry into a pi-durable extension. Every call goes
 *  through the registry, so its approval, authorization and validation apply.
 *  Tools that need a live input stream are left out. */
export function toDurableExtension(options: DurableExtensionOptions): Extension {
  const { name, source } = options;
  const tools = "activeSet" in source ? source.activeSet() : source.list();
  const { instructions } = source;
  return defineExtension({
    name,
    tools: tools
      .filter((tool) => !tool.capabilities?.duplex && options.filter?.(tool) !== false)
      .map((tool) => toDurableTool(tool, options)),
    ...(instructions ? { sections: [section(name, () => instructions)] } : {}),
  });
}

function toDurableTool(tool: ToolDefinition, options: DurableExtensionOptions): ToolRegistration {
  const { source, auth, scope, log } = options;
  const schema = resolveInputJsonSchema(tool);
  return {
    name: tool.hints?.pi?.piName ?? tool.name,
    description: describeToolForModel(tool, log),
    parameters: "type" in schema ? schema : { type: "object", additionalProperties: true },
    replay: (options.replaySafe ?? isReplaySafe)(tool) ? "safe" : "unsafe",
    async execute(args, api, context) {
      const { cwd } = await api.agent(context);
      const host: DurableToolHost = {
        kind: "pi-durable",
        conversationId: String(api.conversationId),
        taskId: String(api.taskId),
        callId: api.callId,
      };
      const report = (event: ToolEvent) => {
        if (event.type === "log") log?.[event.level](event.message, event.meta);
        if (event.type === "data") api.output(asText(event.chunk));
        if (event.type === "progress") {
          api.output(`${event.message ?? `${event.percent ?? 0}%`}\n`);
        }
      };
      const ctx = makeBaseContext({
        auth,
        host,
        notify: report,
        ...(context.abortSignal ? { signal: context.abortSignal } : {}),
        ...(cwd !== undefined ? { cwd } : {}),
        ...(log ? { log } : {}),
        ...(scope ? { scope } : {}),
      });

      // Without a result event the model reads what the tool streamed.
      let result: ToolExecutionResult = {};
      for await (const event of source.invoke(tool.name, args, ctx)) {
        report(event);
        if (result.isError) continue; // an error is final, as in the Pi adapter
        if (event.type === "result") {
          result = {
            output: renderToolContent(event.display, event.data),
            ...(event.metadata
              ? { details: toJson({ receipt: projectToolResultReceipt(event.metadata) }) }
              : {}),
          };
        }
        if (event.type === "error") {
          const { code, message, details } = event;
          const more = details === undefined ? "" : `\n${JSON.stringify(details, null, 2)}`;
          result = {
            isError: true,
            output: [{ type: "text", text: `[${code}] ${message}${more}` }],
            details: toJson({ error: { code, message } }),
          };
        }
      }
      return result;
    },
  };
}

function asText(chunk: unknown): string {
  return typeof chunk === "string" ? chunk : (JSON.stringify(chunk) ?? "");
}

function toJson(value: unknown): Json {
  return JSON.parse(JSON.stringify(value)) as Json;
}
