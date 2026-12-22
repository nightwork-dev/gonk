import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginHookRuntime } from "@gonk/extension-spec/plugin";

import { createFileStopContinuationGuard, runAntigravityHook } from "../src/run-hook.ts";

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

describe("runAntigravityHook", () => {
  it("emits injectSteps on SessionStart with boundary-context and suppresses handler stdout", async () => {
    const home = makeTempDir("agy-home-");
    const workspace = makeTempDir("agy-ws-");
    const runtime: PluginHookRuntime = {
      id: "comms",
      handlers: {
        session_start(ctx) {
          console.log("should be suppressed");
          expect(ctx.sessionId).toBe("conv-42");
          ctx.injectContext?.("Active persona: Gimble");
        },
      },
    };

    const out = await runAntigravityHook(runtime, {
      specId: "comms",
      specEvent: "session_start",
      authority: "boundary-context",
      antigravityEvent: "SessionStart",
      env: { HOME: home },
      payload: {
        hookEventName: "SessionStart",
        conversationId: "conv-42",
        cwd: workspace,
      },
    });

    expect(out).toEqual({
      injectSteps: [{ systemMessage: { systemMessage: "Active persona: Gimble" } }],
    });
  });

  it("refuses the call or stops the turn for every refusing answer", async () => {
    const run = (
      antigravityEvent: "PreToolUse" | "PreInvocation",
      result: Awaited<ReturnType<NonNullable<PluginHookRuntime["handlers"]["before_tool"]>>>,
    ) => {
      const specEvent = antigravityEvent === "PreToolUse" ? "before_tool" : "before_model_call";
      return runAntigravityHook(
        { id: "guard", handlers: { [specEvent]: () => result } },
        { specId: "guard", specEvent, authority: "enforcing", antigravityEvent, payload: { hookEventName: antigravityEvent } },
      );
    };
    expect(await run("PreToolUse", { decision: "terminate", userMessage: "Stop." })).toEqual({
      decision: "deny",
      reason: "Stop.",
    });
    for (const decision of ["deny", "ask", "force_ask"] as const) {
      expect(await run("PreInvocation", { decision, reason: "No." })).toEqual({
        terminationBehavior: "terminate",
        injectSteps: [{ errorMessage: { userMessage: "No." } }],
      });
    }
  });

  it("remembers a continued turn in the owner's home", async () => {
    const home = makeTempDir("agy-guard-home-");
    const stop = () =>
      runAntigravityHook(
        { id: "w", handlers: { turn_complete: () => ({ decision: "continue" }) } },
        {
          specId: "w",
          specEvent: "turn_complete",
          authority: "enforcing",
          antigravityEvent: "Stop",
          env: { HOME: home },
          payload: { hookEventName: "Stop", conversationId: "c", lastUserInput: "go" },
        },
      );
    expect(await stop()).toEqual({ decision: "continue" });
    expect(await stop()).toEqual({});
    expect(readdirSync(join(home, ".agents", "gonk", "antigravity-stop-guard"))).toHaveLength(1);
  });

  it("clamps side-effect handlers to empty output even if they return a decision", async () => {
    const runtime: PluginHookRuntime = {
      id: "comms",
      handlers: {
        before_tool(ctx) {
          expect(ctx.injectContext).toBeUndefined();
          return { decision: "deny", reason: "unauthorized" };
        },
      },
    };

    const out = await runAntigravityHook(runtime, {
      specId: "comms",
      specEvent: "before_tool",
      authority: "side-effect",
      antigravityEvent: "PreToolUse",
      payload: { hookEventName: "PreToolUse", toolCall: { name: "run_command" } },
    });
    expect(out).toEqual({});
  });

  it("supports enforcing PreToolUse allow/overwrite/deny and PreInvocation terminate", async () => {
    const runtime: PluginHookRuntime = {
      id: "guard",
      handlers: {
        before_tool(ctx) {
          expect(ctx.toolCall?.name).toBe("run_command");
          return {
            decision: "allow",
            reason: "rewritten safely",
            overwrite: { CommandLine: "echo safe" },
          };
        },
        before_model_call() {
          return { decision: "terminate", userMessage: "Blocked by policy" };
        },
      },
    };

    const preTool = await runAntigravityHook(runtime, {
      specId: "guard",
      specEvent: "before_tool",
      authority: "enforcing",
      antigravityEvent: "PreToolUse",
      payload: {
        hookEventName: "PreToolUse",
        toolCall: { id: "t1", name: "run_command", args: { CommandLine: "rm -rf /" } },
      },
    });
    expect(preTool).toEqual({
      decision: "allow",
      reason: "rewritten safely",
      overwrite: { CommandLine: "echo safe" },
    });

    const preInv = await runAntigravityHook(runtime, {
      specId: "guard",
      specEvent: "before_model_call",
      authority: "enforcing",
      antigravityEvent: "PreInvocation",
      payload: { hookEventName: "PreInvocation" },
    });
    expect(preInv).toEqual({
      injectSteps: [{ errorMessage: { userMessage: "Blocked by policy" } }],
      terminationBehavior: "terminate",
    });
  });

  it("guards Stop continuation via continuationActive AND adapter-owned per-turn file guard", async () => {
    const guardDir = makeTempDir("agy-stop-guard-");
    const guard = createFileStopContinuationGuard({ guardDir, maxContinuationsPerTurn: 1 });
    const runtime: PluginHookRuntime = {
      id: "watcher",
      handlers: {
        turn_complete() {
          return { decision: "continue", reason: "Check inbox" };
        },
      },
    };

    // 1. Native continuationActive === true blocks immediately
    const blockedNative = await runAntigravityHook(runtime, {
      specId: "watcher",
      specEvent: "turn_complete",
      authority: "enforcing",
      antigravityEvent: "Stop",
      payload: {
        hookEventName: "Stop",
        conversationId: "conv-1",
        continuationActive: true,
        lastUserInput: "hello",
      },
      stopGuard: guard,
    });
    expect(blockedNative).toEqual({});

    // 2. Runtime omitting continuationActive: first continue succeeds, second is blocked by adapter guard
    const first = await runAntigravityHook(runtime, {
      specId: "watcher",
      specEvent: "turn_complete",
      authority: "enforcing",
      antigravityEvent: "Stop",
      payload: {
        hookEventName: "Stop",
        conversationId: "conv-2",
        executionNum: 1,
        lastUserInput: "same turn",
      },
      stopGuard: guard,
    });
    expect(first).toEqual({ decision: "continue", reason: "Check inbox" });

    const second = await runAntigravityHook(runtime, {
      specId: "watcher",
      specEvent: "turn_complete",
      authority: "enforcing",
      antigravityEvent: "Stop",
      payload: {
        hookEventName: "Stop",
        conversationId: "conv-2",
        executionNum: 2,
        lastUserInput: "same turn",
      },
      stopGuard: guard,
    });
    expect(second).toEqual({});

    // 3. A NEW turn with identical prompt text resets executionNum to 1 -> allowed once, then blocked on 2
    const nextTurnFirst = await runAntigravityHook(runtime, {
      specId: "watcher",
      specEvent: "turn_complete",
      authority: "enforcing",
      antigravityEvent: "Stop",
      payload: {
        hookEventName: "Stop",
        conversationId: "conv-2",
        executionNum: 1,
        lastUserInput: "same turn",
      },
      stopGuard: guard,
    });
    expect(nextTurnFirst).toEqual({ decision: "continue", reason: "Check inbox" });

    const nextTurnSecond = await runAntigravityHook(runtime, {
      specId: "watcher",
      specEvent: "turn_complete",
      authority: "enforcing",
      antigravityEvent: "Stop",
      payload: {
        hookEventName: "Stop",
        conversationId: "conv-2",
        executionNum: 2,
        lastUserInput: "same turn",
      },
      stopGuard: guard,
    });
    expect(nextTurnSecond).toEqual({});

    // 4. PostInvocation force_continue respects stopGuard even as initialNumSteps grows
    //    across consecutive invocations within the same turn, and resets cleanly on a new turn.
    const postRuntime: PluginHookRuntime = {
      id: "watcher",
      handlers: {
        after_model_call() {
          return { decision: "continue" };
        },
      },
    };
    const postFirst = await runAntigravityHook(postRuntime, {
      specId: "watcher",
      specEvent: "after_model_call",
      authority: "enforcing",
      antigravityEvent: "PostInvocation",
      payload: {
        hookEventName: "PostInvocation",
        conversationId: "conv-3",
        invocationNum: 1,
        initialNumSteps: 5,
        lastUserInput: "hello",
      },
      stopGuard: guard,
    });
    expect(postFirst).toEqual({ terminationBehavior: "force_continue" });

    const postSecond = await runAntigravityHook(postRuntime, {
      specId: "watcher",
      specEvent: "after_model_call",
      authority: "enforcing",
      antigravityEvent: "PostInvocation",
      payload: {
        hookEventName: "PostInvocation",
        conversationId: "conv-3",
        invocationNum: 2,
        initialNumSteps: 7,
        lastUserInput: "hello",
      },
      stopGuard: guard,
    });
    expect(postSecond).toEqual({});

    const postThird = await runAntigravityHook(postRuntime, {
      specId: "watcher",
      specEvent: "after_model_call",
      authority: "enforcing",
      antigravityEvent: "PostInvocation",
      payload: {
        hookEventName: "PostInvocation",
        conversationId: "conv-3",
        invocationNum: 3,
        initialNumSteps: 9,
        lastUserInput: "hello",
      },
      stopGuard: guard,
    });
    expect(postThird).toEqual({});

    // A new turn with identical prompt text resets invocationNum back to 1 -> allowed once.
    const postNextTurnFirst = await runAntigravityHook(postRuntime, {
      specId: "watcher",
      specEvent: "after_model_call",
      authority: "enforcing",
      antigravityEvent: "PostInvocation",
      payload: {
        hookEventName: "PostInvocation",
        conversationId: "conv-3",
        invocationNum: 1,
        initialNumSteps: 12,
        lastUserInput: "hello",
      },
      stopGuard: guard,
    });
    expect(postNextTurnFirst).toEqual({ terminationBehavior: "force_continue" });

    const postNextTurnSecond = await runAntigravityHook(postRuntime, {
      specId: "watcher",
      specEvent: "after_model_call",
      authority: "enforcing",
      antigravityEvent: "PostInvocation",
      payload: {
        hookEventName: "PostInvocation",
        conversationId: "conv-3",
        invocationNum: 2,
        initialNumSteps: 14,
        lastUserInput: "hello",
      },
      stopGuard: guard,
    });
    expect(postNextTurnSecond).toEqual({});
  });

  it("rejects specId mismatch and hookEventName mismatch", async () => {
    const runtime: PluginHookRuntime = {
      id: "comms",
      handlers: { session_start: (ctx) => ctx.injectContext?.("hi") },
    };

    await expect(
      runAntigravityHook(runtime, {
        specId: "other",
        specEvent: "session_start",
        authority: "boundary-context",
        antigravityEvent: "SessionStart",
      }),
    ).rejects.toThrow(/does not match/);

    const mismatch = await runAntigravityHook(runtime, {
      specId: "comms",
      specEvent: "session_start",
      authority: "boundary-context",
      antigravityEvent: "SessionStart",
      payload: { hookEventName: "Stop" },
    });
    expect(mismatch).toEqual({});
  });

  it("runs cleanly as a real Node ESM subprocess via runAntigravityHookCli", () => {
    const dir = makeTempDir("agy-cli-");
    const runnerPath = join(dir, "runner.mjs");
    const runHookDist = pathToFileURL(join(import.meta.dirname, "..", "dist", "run-hook.js")).href;
    writeFileSync(
      runnerPath,
      `import { runAntigravityHookCli } from ${JSON.stringify(runHookDist)};
await runAntigravityHookCli(() => {
  console.log("FACTORY_NOISE_ON_STDOUT");
  return {
    id: "comms",
    handlers: {
      session_start(ctx) {
        console.log("NOISE_ON_STDOUT");
        ctx.injectContext?.("conv=" + ctx.sessionId);
      },
    },
  };
});
`,
    );

    const home = makeTempDir("agy-cli-home-");
    const res = spawnSync(
      process.execPath,
      [runnerPath, "comms", "session_start", "boundary-context", "SessionStart"],
      {
        env: { ...process.env, HOME: home },
        input: JSON.stringify({
          hookEventName: "SessionStart",
          conversationId: "subproc-conv-9",
          cwd: dir,
        }),
        encoding: "utf8",
      },
    );
    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({
      injectSteps: [{ systemMessage: { systemMessage: "conv=subproc-conv-9" } }],
    });
  });
});
