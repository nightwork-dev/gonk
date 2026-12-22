import { describe, expect, it } from "vitest";
import type { StandardSchemaV1 } from "@standard-schema/spec";

import { ownerPrincipal, type AuthContext } from "@gonk/auth";
import { MemoryScopeStore } from "@gonk/scope";
import {
  ToolRegistry,
  type ToolDefinition,
  type ToolEvent,
} from "@gonk/tool-registry";

import { toAgentTool } from "../src/to-agent-tool.ts";

const OWNER_AUTH: AuthContext = ownerPrincipal({ USER: "to-agent-tool-test" });
const EXPLICIT_OPTS = {
  auth: OWNER_AUTH,
  security: { approvalMode: "bypass" as const },
};

function passthrough<T>(): StandardSchemaV1<unknown, T> {
  return {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (value: unknown) => ({ value: value as T }),
    },
  };
}

function makeTool(overrides: Partial<ToolDefinition>): ToolDefinition {
  return {
    name: "test_tool",
    description: "Base description.",
    input: passthrough(),
    handler: async () => ({ data: 1 }),
    ...overrides,
  };
}

describe("toAgentTool — cost / latency hints", () => {
  it("appends 'Cost: <class>' when only `cost` is set", () => {
    const tool = makeTool({ cost: "high" });
    const agent = toAgentTool(tool, EXPLICIT_OPTS);
    expect(agent.description).toBe("Base description. Cost: high.");
  });

  it("appends 'Latency: <class>' when only `latency` is set", () => {
    const tool = makeTool({ latency: "minutes" });
    const agent = toAgentTool(tool, EXPLICIT_OPTS);
    expect(agent.description).toBe("Base description. Latency: minutes.");
  });

  it("appends both 'Cost: <class>. Latency: <class>.' when both are set", () => {
    const tool = makeTool({ cost: "high", latency: "minutes" });
    const agent = toAgentTool(tool, EXPLICIT_OPTS);
    expect(agent.description).toBe("Base description. Cost: high. Latency: minutes.");
  });

  it("leaves the description unchanged when neither field is set", () => {
    const tool = makeTool({});
    const agent = toAgentTool(tool, EXPLICIT_OPTS);
    expect(agent.description).toBe("Base description.");
  });

  it("handles a description not ending in a period (adds the separator)", () => {
    const tool = makeTool({
      description: "No trailing period",
      cost: "low",
      latency: "instant",
    });
    const agent = toAgentTool(tool, EXPLICIT_OPTS);
    expect(agent.description).toBe(
      "No trailing period. Cost: low. Latency: instant.",
    );
  });

  it("handles every cost/latency combination cleanly", () => {
    const costs = ["low", "moderate", "high"] as const;
    const latencies = ["instant", "seconds", "minutes"] as const;
    for (const cost of costs) {
      for (const latency of latencies) {
        const tool = makeTool({ cost, latency, description: "X." });
        const agent = toAgentTool(tool, EXPLICIT_OPTS);
        expect(agent.description).toBe(`X. Cost: ${cost}. Latency: ${latency}.`);
      }
    }
  });
});

describe("toAgentTool — parameters schema", () => {
  it("falls back to a permissive object schema when the ToolDefinition has no inputJsonSchema", () => {
    const tool = makeTool({ name: "echo-no-schema" });
    const converted = toAgentTool(tool, EXPLICIT_OPTS);
    expect(converted.parameters).toBeDefined();
    expect((converted.parameters as { type?: string }).type).toBe("object");
  });

  it("passes the declared inputJsonSchema through as parameters when present", () => {
    const inputJsonSchema = {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
      additionalProperties: false,
    };
    const tool = makeTool({ name: "echo", inputJsonSchema });
    const converted = toAgentTool(tool, EXPLICIT_OPTS);
    expect(converted.parameters).toEqual(inputJsonSchema);
  });
});

describe("toAgentTool — ToolRegistry execution, security, and error surfacing", () => {
  it("routes execution through ToolRegistry, propagating auth and scope", async () => {
    const scope = new MemoryScopeStore();
    scope.set("k", "scoped-val", "session");
    let seenPrincipal: string | undefined;
    let seenScope: unknown;

    const tool = makeTool({
      name: "echo_ctx",
      handler: async (input, ctx) => {
        const { msg } = input as { msg: string };
        seenPrincipal = ctx.auth.principal.id;
        seenScope = ctx.scope?.get("k");
        return { data: { echoed: msg } };
      },
    });

    const agent = toAgentTool(tool, {
      auth: OWNER_AUTH,
      security: { approvalMode: "bypass" },
      scope,
    });
    const res = await agent.execute("call-1", { msg: "hi" }, new AbortController().signal);
    expect(res.isError).toBeUndefined();
    expect(res.details).toEqual({ echoed: "hi" });
    expect(res.content).toEqual([{ type: "text", text: JSON.stringify({ echoed: "hi" }) }]);
    expect(seenPrincipal).toBe(OWNER_AUTH.principal.id);
    expect(seenScope).toBe("scoped-val");
  });

  it("surfaces { type: 'error' } events as isError: true instead of swallowing them", async () => {
    const tool = makeTool({
      name: "failing_stream",
      handler: async function* () {
        yield {
          type: "error",
          code: "UPSTREAM_FAILED",
          message: "service unavailable",
          details: { retryable: true },
        } as ToolEvent;
      },
    });

    const agent = toAgentTool(tool, EXPLICIT_OPTS);
    const res = await agent.execute("call-err", {}, new AbortController().signal);
    expect(res.isError).toBe(true);
    expect(res.content[0]).toEqual({
      type: "text",
      text: "[UPSTREAM_FAILED] service unavailable",
    });
    expect(res.details).toEqual({
      error: {
        code: "UPSTREAM_FAILED",
        message: "service unavailable",
        details: { retryable: true },
      },
    });
  });

  it("enforces ToolRegistry approval policy and surfaces denial as isError: true", async () => {
    let executed = false;
    const tool = makeTool({
      name: "dangerous_exec",
      approval: { tier: "exec" },
      handler: async () => {
        executed = true;
        return { data: "should-not-run" };
      },
    });

    const agent = toAgentTool(tool, {
      auth: OWNER_AUTH,
      security: {
        approvalProvider: {
          decide: async () => ({ outcome: "denied", reason: "operator denied" }),
        },
      },
    });
    const res = await agent.execute("call-deny", {}, new AbortController().signal);
    expect(executed).toBe(false);
    expect(res.isError).toBe(true);
    expect((res.content[0] as { text: string }).text).toContain("operator denied");
  });

  it("supports a pre-configured registry and forwards progress updates", async () => {
    const registry = new ToolRegistry({ security: { approvalMode: "bypass" } });
    const helper = makeTool({
      name: "helper",
      handler: async () => ({ data: "from-helper" }),
    });
    const caller = makeTool({
      name: "caller",
      handler: async function* (_input, ctx) {
        yield { type: "progress", message: "invoking helper" } as ToolEvent;
        let helperOut: unknown;
        for await (const ev of ctx.invoke("helper", {})) {
          if (ev.type === "result") helperOut = ev.data;
        }
        yield { type: "result", data: { helperOut } } as ToolEvent;
      },
    });
    registry.register([helper, caller]);

    const updates: unknown[] = [];
    const agent = toAgentTool(caller, { auth: OWNER_AUTH, registry });
    const res = await agent.execute(
      "call-chain",
      {},
      new AbortController().signal,
      (u) => updates.push(u),
    );
    expect(res.isError).toBeUndefined();
    expect(res.details).toEqual({ helperOut: "from-helper" });
    expect(updates.length).toBeGreaterThan(0);
  });

  it("produces a string text block even when a handler returns undefined data", async () => {
    const tool = makeTool({
      name: "void_result",
      handler: async () => ({ data: undefined }),
    });
    const agent = toAgentTool(tool, EXPLICIT_OPTS);
    const res = await agent.execute("call-void", {}, new AbortController().signal);
    expect(res.isError).toBeUndefined();
    expect(res.content).toEqual([{ type: "text", text: "" }]);
  });

  it("fails eagerly at construction time when auth or security/registry is missing", () => {
    const tool = makeTool({ name: "unconfigured" });
    expect(() => toAgentTool(tool, {} as never)).toThrow(/requires explicit `auth`/);
    expect(() => toAgentTool(tool, { auth: OWNER_AUTH } as never)).toThrow(
      /requires explicit `security`/,
    );
  });

  it("refuses a registry that would run another tool, or a policy it would ignore", () => {
    const registry = new ToolRegistry({ security: { approvalMode: "bypass" } });
    registry.register(makeTool({ name: "same" }));
    expect(() => toAgentTool(makeTool({ name: "same" }), { auth: OWNER_AUTH, registry })).toThrow(
      /different tool/,
    );
    expect(() =>
      toAgentTool(makeTool({ name: "other" }), {
        auth: OWNER_AUTH,
        registry,
        security: { approvalMode: "ask" },
      } as never),
    ).toThrow(/pass one of them/);
  });
});
