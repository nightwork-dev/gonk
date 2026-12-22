import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";
import type { ExtensionSpec } from "@gonk/extension-spec";

import {
  dispatchClaudeHook,
  MAX_CLAUDE_HOOK_CONTEXT_CHARS,
  runClaudeHook,
  type ClaudeHookContext,
} from "../src/run-hook.ts";

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function specWith(handler: (event: unknown, ctx: unknown) => unknown): ExtensionSpec {
  return { id: "t", description: "t", hooks: { session_start: handler } };
}

describe("runClaudeHook", () => {
  it("delivers advisory tool_complete context without a blocking decision", async () => {
    const spec: ExtensionSpec = {
      id: "watch",
      description: "watch",
      hooks: {
        tool_complete: (_event, ctx) =>
          (ctx as ClaudeHookContext).injectContext("Check contribution to the objective."),
      },
    };
    const out = await runClaudeHook(spec, {
      specEvent: "tool_complete",
      payload: { hook_event_name: "PostToolUse" },
    });
    expect(out).toEqual({
      hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: "Check contribution to the objective.",
      },
    });
    expect(out).not.toHaveProperty("decision");
  });

  it("emits injected text as SessionStart additionalContext", async () => {
    const spec = specWith((_e, ctx) => (ctx as ClaudeHookContext).injectContext("hello"));
    const out = await runClaudeHook(spec, { specEvent: "session_start", payload: { cwd: "/tmp" } });
    expect(out.hookSpecificOutput?.hookEventName).toBe("SessionStart");
    expect(out.hookSpecificOutput?.additionalContext).toBe("hello");
  });

  it("passes cwd and source (e.g. 'compact') from the payload to the handler", async () => {
    let seen: { cwd?: string; source?: string | undefined } = {};
    const spec = specWith((_e, ctx) => {
      const c = ctx as ClaudeHookContext;
      seen = { cwd: c.cwd, source: c.source };
      c.injectContext("x");
    });
    await runClaudeHook(spec, {
      specEvent: "session_start",
      payload: { cwd: "/work", source: "compact" },
    });
    expect(seen).toEqual({ cwd: "/work", source: "compact" });
  });

  it("maps before_provider_request to UserPromptSubmit", async () => {
    const spec: ExtensionSpec = {
      id: "t",
      description: "t",
      hooks: {
        before_provider_request: (_e, ctx) => (ctx as ClaudeHookContext).injectContext("turn"),
      },
    };
    const out = await runClaudeHook(spec, { specEvent: "before_provider_request", payload: {} });
    expect(out.hookSpecificOutput?.hookEventName).toBe("UserPromptSubmit");
  });

  it("tells a tool hook that the call failed", async () => {
    const seen: unknown[] = [];
    const out = await runClaudeHook(
      {
        id: "t",
        handlers: {
          after_tool: (ctx) => {
            seen.push(ctx.hostEvent, ctx.toolError);
            ctx.injectContext?.("Try the other path.");
          },
        },
      },
      {
        specEvent: "after_tool",
        authority: "action-context",
        payload: { hook_event_name: "PostToolUseFailure", tool_name: "Bash", error: "exit 1" },
      },
    );
    expect(seen).toEqual(["PostToolUseFailure", "exit 1"]);
    expect(out).toEqual({
      hookSpecificOutput: {
        hookEventName: "PostToolUseFailure",
        additionalContext: "Try the other path.",
      },
    });
  });

  it("keeps a block when the handler also returns an answer", async () => {
    for (const decision of ["allow", "ask"]) {
      const out = await runClaudeHook(
        {
          id: "t",
          description: "t",
          hooks: {
            before_tool: (_event, ctx) => {
              (ctx as ClaudeHookContext).block?.("no");
              return { decision };
            },
          },
        } as ExtensionSpec,
        {
          specEvent: "before_tool",
          authority: "enforcing",
          payload: { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {} },
        },
      );
      expect(out.hookSpecificOutput).toMatchObject({
        permissionDecision: "deny",
        permissionDecisionReason: "no",
      });
    }
  });

  it("refuses a prompt that needs the user's approval", async () => {
    const out = await runClaudeHook(
      { id: "t", handlers: { user_prompt_submit: () => ({ decision: "ask", reason: "Deploys." }) } },
      {
        specEvent: "user_prompt_submit",
        authority: "enforcing",
        payload: { hook_event_name: "UserPromptSubmit" },
      },
    );
    expect(out).toEqual({ decision: "block", reason: "Needs the user's approval. Deploys." });
  });

  it("merges an overwrite into the tool's input", async () => {
    const out = await runClaudeHook(
      { id: "t", handlers: { before_tool: () => ({ decision: "allow", overwrite: { limit: 5 } }) } },
      {
        specEvent: "before_tool",
        authority: "enforcing",
        payload: {
          hook_event_name: "PreToolUse",
          tool_name: "Read",
          tool_input: { file: "a", limit: 900 },
        },
      },
    );
    expect(out.hookSpecificOutput).toMatchObject({
      permissionDecision: "allow",
      updatedInput: { file: "a", limit: 5 },
    });
  });

  it("does not start another turn when a turn_complete handler injects context", async () => {
    let invoked = false;
    const spec: ExtensionSpec = {
      id: "t",
      description: "t",
      hooks: {
        turn_complete: (_event, ctx) => {
          invoked = true;
          (ctx as ClaudeHookContext).injectContext("run the completion check");
        },
      },
    };

    const out = await runClaudeHook(spec, {
      specEvent: "turn_complete",
      payload: { hook_event_name: "Stop" },
    });

    expect(invoked).toBe(true);
    expect(out).toEqual({});
  });

  it("invokes session_end handlers for side effects without emitting unsupported output", async () => {
    let invoked = false;
    const spec: ExtensionSpec = {
      id: "t",
      description: "t",
      hooks: {
        session_end: (_event, ctx) => {
          invoked = true;
          (ctx as ClaudeHookContext).injectContext("cannot be delivered");
          (ctx as ClaudeHookContext).block("cannot block session end");
        },
      },
    };

    const out = await runClaudeHook(spec, {
      specEvent: "session_end",
      payload: { hook_event_name: "SessionEnd", reason: "other" },
    });

    expect(invoked).toBe(true);
    expect(out).toEqual({});
  });

  it("returns {} when nothing is injected", async () => {
    const out = await runClaudeHook(specWith(() => {}), { specEvent: "session_start", payload: {} });
    expect(out).toEqual({});
  });

  it("returns {} for an event with no matching handler", async () => {
    const spec = specWith((_e, ctx) => (ctx as ClaudeHookContext).injectContext("x"));
    expect(await runClaudeHook(spec, { specEvent: "turn_complete", payload: {} })).toEqual({});
    expect(
      await runClaudeHook({ id: "t", description: "t" }, { specEvent: "session_start", payload: {} }),
    ).toEqual({});
  });

  it("ignores empty/whitespace injections", async () => {
    const spec = specWith((_e, ctx) => {
      const c = ctx as ClaudeHookContext;
      c.injectContext("   ");
      c.injectContext("");
    });
    expect(await runClaudeHook(spec, { specEvent: "session_start", payload: {} })).toEqual({});
  });

  it("emits enforcing decision: 'block' via ctx.block() and returned decisions, and guards Stop loops", async () => {
    const spec: ExtensionSpec = {
      id: "guard",
      description: "guard",
      hooks: {
        turn_complete: (_e, ctx) => {
          (ctx as ClaudeHookContext).block("Finish verifying tests before stopping.");
        },
        before_provider_request: () => ({
          decision: "deny",
          reason: "Prompt blocked by policy.",
        }),
        before_tool: () => ({
          decision: "block",
          reason: "Tool vetoed.",
        }),
        session_start: (_e, ctx) => {
          (ctx as ClaudeHookContext).block("ignored on SessionStart");
        },
      },
    };

    await expect(
      runClaudeHook(spec, { specEvent: "turn_complete", payload: { hook_event_name: "Stop" } }),
    ).resolves.toEqual({
      decision: "block",
      reason: "Finish verifying tests before stopping.",
    });

    // Stop loop guard when stop_hook_active === true
    await expect(
      runClaudeHook(spec, {
        specEvent: "turn_complete",
        payload: { hook_event_name: "Stop", stop_hook_active: true },
      }),
    ).resolves.toEqual({});

    await expect(
      runClaudeHook(spec, {
        specEvent: "before_provider_request",
        payload: { hook_event_name: "UserPromptSubmit" },
      }),
    ).resolves.toEqual({
      decision: "block",
      reason: "Prompt blocked by policy.",
    });

    await expect(
      runClaudeHook(spec, { specEvent: "before_tool", payload: { hook_event_name: "PreToolUse" } }),
    ).resolves.toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "Tool vetoed.",
      },
    });

    // Mismatched hook_event_name is rejected without executing the handler
    await expect(
      runClaudeHook(spec, { specEvent: "before_tool", payload: { hook_event_name: "Stop" } }),
    ).resolves.toEqual({});

    // SessionStart does not support decision: "block"
    await expect(
      runClaudeHook(spec, { specEvent: "session_start", payload: {} }),
    ).resolves.toEqual({});
  });

  it("executes a declarative PluginHookRuntime with authority clamping and PreToolUse permissionDecision", async () => {
    const runtime = {
      id: "guard",
      handlers: {
        before_tool(ctx: import("@gonk/extension-spec/plugin").PortableHookContext) {
          expect(ctx.host).toBe("claude");
          expect(ctx.toolCall?.name).toBe("Bash");
          return { decision: "ask" as const, reason: "Confirm shell command" };
        },
        turn_complete() {
          return { decision: "continue" as const, reason: "Check remaining tasks" };
        },
      },
    };

    // Enforcing PreToolUse -> permissionDecision: "ask"
    await expect(
      runClaudeHook(runtime, {
        specEvent: "before_tool",
        authority: "enforcing",
        payload: {
          hook_event_name: "PreToolUse",
          tool_name: "Bash",
          tool_input: { command: "rm -rf /tmp/x" },
        },
      }),
    ).resolves.toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "ask",
        permissionDecisionReason: "Confirm shell command",
      },
    });

    // Side-effect authority clamps returned decisions to {}
    await expect(
      runClaudeHook(runtime, {
        specEvent: "before_tool",
        authority: "side-effect",
        payload: { hook_event_name: "PreToolUse", tool_name: "Bash" },
      }),
    ).resolves.toEqual({});

    // Enforcing Stop `continue` -> Claude top-level `decision: "block"`
    await expect(
      runClaudeHook(runtime, {
        specEvent: "turn_complete",
        authority: "enforcing",
        payload: { hook_event_name: "Stop" },
      }),
    ).resolves.toEqual({
      decision: "block",
      reason: "Check remaining tasks",
    });

    // Invalid per-event authority (`boundary-context` on `PreToolUse`) is rejected -> {}
    const boundaryOnTool = {
      id: "bad-auth",
      handlers: {
        before_tool(ctx: import("@gonk/extension-spec/plugin").PortableHookContext) {
          ctx.injectContext?.("must-not-inject-on-tool");
        },
      },
    };
    await expect(
      runClaudeHook(boundaryOnTool, {
        specEvent: "before_tool",
        authority: "boundary-context",
        payload: { hook_event_name: "PreToolUse", tool_name: "Bash" },
      }),
    ).resolves.toEqual({});

    // Oversized context MUST NOT discard an enforcing deny/block decision
    const denyWithHugeContext = {
      id: "guard",
      handlers: {
        before_tool(ctx: import("@gonk/extension-spec/plugin").PortableHookContext) {
          ctx.injectContext?.("x".repeat(MAX_CLAUDE_HOOK_CONTEXT_CHARS + 50));
          return { decision: "deny" as const, reason: "Denied despite huge note" };
        },
      },
    };
    await expect(
      runClaudeHook(denyWithHugeContext, {
        specEvent: "before_tool",
        authority: "enforcing",
        payload: { hook_event_name: "PreToolUse", tool_name: "Bash" },
      }),
    ).resolves.toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "Denied despite huge note",
      },
    });
  });

  it("suppresses handler stdout and enforces the context size cap", async () => {
    const writes: string[] = [];
    const origWrite = process.stdout.write;
    process.stdout.write = ((chunk: unknown) => {
      writes.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      const noisySpec = specWith((_e, ctx) => {
        console.log("leaked-log");
        process.stdout.write("leaked-raw");
        (ctx as ClaudeHookContext).injectContext("clean");
      });
      const out = await runClaudeHook(noisySpec, { specEvent: "session_start", payload: {} });
      expect(out.hookSpecificOutput?.additionalContext).toBe("clean");
    } finally {
      process.stdout.write = origWrite;
    }
    expect(writes).toEqual([]);

    const oversized = specWith((_e, ctx) => {
      (ctx as ClaudeHookContext).injectContext("x".repeat(MAX_CLAUDE_HOOK_CONTEXT_CHARS + 1));
    });
    await expect(
      runClaudeHook(oversized, { specEvent: "session_start", payload: {} }),
    ).rejects.toThrow(/exceeds 16384 characters/);
  });
});

describe("dispatchClaudeHook & CLI subprocess", () => {
  it("loads ESM dist/hook-spec.mjs, enforces spec.id match, and suppresses stdout", async () => {
    const root = makeTempDir("claude-dispatch-");
    mkdirSync(join(root, "dist"), { recursive: true });
    writeFileSync(
      join(root, "dist", "hook-spec.mjs"),
      `console.log("module-load-noise");
export default () => ({
  id: "comms",
  description: "Comms",
  hooks: {
    session_start: (_e, ctx) => {
      console.log("handler-noise");
      ctx.injectContext("hello-esm");
    },
  },
});
`,
    );

    const ok = await dispatchClaudeHook({
      root,
      specId: "comms",
      specEvent: "session_start",
      payload: { cwd: root },
    });
    expect(ok).toEqual({
      hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "hello-esm" },
    });

    await expect(
      dispatchClaudeHook({
        root,
        specId: "wrong-id",
        specEvent: "session_start",
        payload: { cwd: root },
      }),
    ).rejects.toThrow(/does not match expected 'wrong-id'/);
  });

  it("runs gonk-claude-hook bin subprocess enforcing specId and suppressing stdout noise", () => {
    const root = makeTempDir("claude-bin-");
    mkdirSync(join(root, "dist"), { recursive: true });
    writeFileSync(
      join(root, "dist", "hook-spec.mjs"),
      `console.log("TOPLEVEL_NOISE");
export default {
  id: "comms",
  description: "Comms",
  hooks: {
    turn_complete: () => {
      console.log("HANDLER_NOISE");
      return { decision: "block", reason: "Check inbox first." };
    },
  },
};
`,
    );

    const binPath = join(import.meta.dirname, "..", "dist", "bin", "gonk-claude-hook.js");
    const okRun = spawnSync(process.execPath, [binPath, "comms", "turn_complete"], {
      input: JSON.stringify({ hook_event_name: "Stop", cwd: root }),
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PLUGIN_ROOT: root },
    });
    expect(okRun.status).toBe(0);
    expect(JSON.parse(okRun.stdout)).toEqual({
      decision: "block",
      reason: "Check inbox first.",
    });

    // Mismatched argv[2] specId fails soft to {} with a stderr diagnostic
    const badIdRun = spawnSync(process.execPath, [binPath, "other-plugin", "turn_complete"], {
      input: JSON.stringify({ hook_event_name: "Stop", cwd: root }),
      encoding: "utf8",
      env: { ...process.env, CLAUDE_PLUGIN_ROOT: root },
    });
    expect(badIdRun.status).toBe(0);
    expect(badIdRun.stdout).toBe("{}");
    expect(badIdRun.stderr).toContain("does not match expected 'other-plugin'");
  });

  it("runs runClaudeHookCli as a bundled ESM subprocess", () => {
    const root = makeTempDir("claude-cli-");
    const runnerPath = join(root, "hook-runner.mjs");
    const runHookDist = pathToFileURL(join(import.meta.dirname, "..", "dist", "run-hook.js")).href;
    writeFileSync(
      runnerPath,
      `import { runClaudeHookCli } from ${JSON.stringify(runHookDist)};
await runClaudeHookCli({
  id: "comms",
  description: "Comms",
  hooks: {
    session_start: (_e, ctx) => {
      console.log("NOISE");
      ctx.injectContext("bundled-claude-ok");
    },
  },
});
`,
    );

    const run = spawnSync(process.execPath, [runnerPath, "comms", "session_start"], {
      input: JSON.stringify({ cwd: root }),
      encoding: "utf8",
    });
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: "bundled-claude-ok",
      },
    });
  });
});
