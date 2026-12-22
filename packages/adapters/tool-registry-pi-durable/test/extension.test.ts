import { ownerPrincipal } from "@gonk/auth";
import { ToolRegistry, type ToolDefinition, type ToolEvent } from "@gonk/tool-registry";
import { BACKGROUND_CONTEXT, withCancel } from "@earendil-works/chord/context";
import type { ToolExecutionApi } from "@earendil-works/pi-durable";
import { describe, expect, it } from "vitest";

import { toDurableExtension } from "../src/index.ts";

const input: ToolDefinition["input"] = {
  "~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value }) },
};

function extension(tools: Partial<ToolDefinition>[], instructions?: string) {
  const source = new ToolRegistry({
    security: { approvalMode: "bypass" },
    ...(instructions ? { instructions } : {}),
  });
  for (const tool of tools) {
    source.register({
      name: "t",
      description: "T.",
      input,
      handler: async () => ({ data: 1 }),
      ...tool,
    } as ToolDefinition);
  }
  return toDurableExtension({ name: "gonk", source, auth: ownerPrincipal({ USER: "test" }) });
}

function call(tool: Partial<ToolDefinition>, context = BACKGROUND_CONTEXT) {
  const streamed: string[] = [];
  const api = {
    conversationId: "c1",
    taskId: "t1",
    callId: "call1",
    agent: async () => ({ cwd: "/work" }),
    output: (chunk: string) => streamed.push(chunk),
  } as unknown as ToolExecutionApi;
  const result = extension([tool]).tools![0]!.execute({}, api, context);
  return { result, streamed };
}

describe("toDurableExtension", () => {
  it("reruns only tools that say it is harmless, and leaves out live-input tools", () => {
    const { tools } = extension([
      { name: "plain" },
      { name: "idempotent", capabilities: { idempotent: true } },
      { name: "read", hints: { mcp: { annotations: { readOnly: true } } } },
      { name: "voice", capabilities: { duplex: true } },
    ]);
    expect(tools?.map((tool) => [tool.name, tool.replay])).toEqual([
      ["plain", "unsafe"],
      ["idempotent", "safe"],
      ["read", "safe"],
    ]);
  });

  it("puts the registry's instructions in the system prompt", () => {
    const { sections } = extension([{}], "Prefer lookup.");
    expect(sections?.[0]?.render({} as never, BACKGROUND_CONTEXT)).toBe("Prefer lookup.");
    expect(extension([{}]).sections).toBeUndefined();
  });

  it("gives the tool its folder and call IDs, and the model its display", async () => {
    const { result, streamed } = call({
      handler: async (_input, ctx) => {
        ctx.notify?.({ type: "progress", message: "half way" });
        return { data: { cwd: ctx.cwd, host: ctx.host }, display: `in ${ctx.cwd}` };
      },
    });
    expect((await result).output).toEqual([{ type: "text", text: "in /work" }]);
    expect(streamed).toEqual(["half way\n"]);
  });

  it("reports a failure as an error result with its code", async () => {
    const { result } = call({
      handler: async function* (): AsyncIterable<ToolEvent> {
        yield { type: "error", code: "NOT_FOUND", message: "No such note." };
        yield { type: "result", data: "partial" };
      } as ToolDefinition["handler"],
    });
    expect(await result).toMatchObject({
      isError: true,
      output: [{ type: "text", text: "[NOT_FOUND] No such note." }],
    });
  });

  it("aborts the tool when the call is cancelled", async () => {
    const { context, cancel } = withCancel(BACKGROUND_CONTEXT);
    let aborted = false;
    const { result } = call(
      {
        handler: async (_input, ctx) => {
          cancel();
          aborted = ctx.signal.aborted;
          return { data: 1 };
        },
      },
      context,
    );
    await Promise.resolve(result).catch(() => {});
    expect(aborted).toBe(true);
  });
});
