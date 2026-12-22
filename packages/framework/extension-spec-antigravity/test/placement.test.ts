import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  resolveAntigravityHookBinding,
  resolveAntigravityPluginPlacement,
} from "../src/placement.ts";

describe("resolveAntigravityPluginPlacement", () => {
  it("resolves project-scoped workspace placement (.agents/plugins + plugins.json)", () => {
    const placed = resolveAntigravityPluginPlacement({
      pluginId: "antigravity-comms",
      scope: "project",
      workspaceRoot: "/tmp/my-repo",
    });
    expect(placed).toEqual({
      host: "antigravity",
      scope: "project",
      discoveryRoot: join(resolve("/tmp/my-repo"), ".agents", "plugins"),
      pluginDir: join(resolve("/tmp/my-repo"), ".agents", "plugins", "antigravity-comms"),
      registryPath: join(resolve("/tmp/my-repo"), ".agents", "plugins.json"),
    });
  });

  it("resolves user-scoped placement against explicit T3 profile providerConfigRoot", () => {
    const placed = resolveAntigravityPluginPlacement({
      pluginId: "antigravity-comms",
      scope: "user",
      providerConfigRoot: "/tmp/t3/providers/antigravity/abc123",
      env: { GEMINI_HOME: "/tmp/should-not-win" },
    });
    expect(placed).toEqual({
      host: "antigravity",
      scope: "user",
      discoveryRoot: join(resolve("/tmp/t3/providers/antigravity/abc123"), "config", "plugins"),
      pluginDir: join(
        resolve("/tmp/t3/providers/antigravity/abc123"),
        "config",
        "plugins",
        "antigravity-comms",
      ),
      enablementPath: join(resolve("/tmp/t3/providers/antigravity/abc123"), "config", "config.json"),
    });
  });

  it("uses HOME/.gemini for standalone agy when providerConfigRoot is omitted (ignoring GEMINI_HOME)", () => {
    const placed = resolveAntigravityPluginPlacement({
      pluginId: "comms",
      scope: "user",
      env: { HOME: "/tmp/standalone-home", GEMINI_HOME: "/tmp/ignored-gemini" },
    });
    expect(placed.pluginDir).toBe(
      join(resolve("/tmp/standalone-home"), ".gemini", "config", "plugins", "comms"),
    );
  });

  it("rejects invalid plugin ids and missing workspaceRoot", () => {
    expect(() =>
      resolveAntigravityPluginPlacement({
        pluginId: "../escape",
        scope: "project",
        workspaceRoot: "/tmp/repo",
      }),
    ).toThrow(/Invalid Antigravity plugin id/);

    expect(() =>
      resolveAntigravityPluginPlacement({
        pluginId: "comms",
        scope: "project",
      }),
    ).toThrow(/requires `workspaceRoot`/);
  });
});

describe("resolveAntigravityHookBinding", () => {
  it("maps supported events and warns on per-model-call persisted injection", () => {
    const session = resolveAntigravityHookBinding({
      event: "session_start",
      authority: "boundary-context",
    });
    expect(session.hostEvent).toBe("SessionStart");
    expect(session.diagnostics).toEqual([]);

    const preInv = resolveAntigravityHookBinding({
      event: "before_model_call",
      authority: "action-context",
    });
    expect(preInv.hostEvent).toBe("PreInvocation");
    expect(preInv.diagnostics.some((d) => d.code === "HOOK_PERSISTS_INJECTION")).toBe(true);
  });

  it("emits explicit diagnostics for user_prompt_submit, session_end, and unsupported authorities", () => {
    const prompt = resolveAntigravityHookBinding({
      event: "user_prompt_submit",
      authority: "enforcing",
    });
    expect(prompt.hostEvent).toBeUndefined();
    expect(prompt.diagnostics[0]?.severity).toBe("error");
    expect(prompt.diagnostics[0]?.code).toBe("UNSUPPORTED_HOOK_EVENT");

    const end = resolveAntigravityHookBinding({
      event: "session_end",
      authority: "side-effect",
    });
    expect(end.hostEvent).toBeUndefined();
    expect(end.diagnostics[0]?.severity).toBe("warning");

    const badAuth = resolveAntigravityHookBinding({
      event: "after_tool",
      authority: "enforcing",
    });
    expect(badAuth.hostEvent).toBeUndefined();
    expect(badAuth.diagnostics[0]?.severity).toBe("error");
    expect(badAuth.diagnostics[0]?.code).toBe("UNSUPPORTED_HOOK_AUTHORITY");
  });
});
