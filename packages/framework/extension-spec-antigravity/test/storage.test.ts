import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FsScopeStore } from "@gonk/scope";
import { acquireDefaultHostStorage } from "@gonk/store/host-storage";

import {
  ANTIGRAVITY_META_CONVERSATION_ID,
  ANTIGRAVITY_META_ROOT_CONVERSATION_ID,
  resolveAntigravityConversationIdentity,
} from "../src/identity.ts";
import { runAntigravityHook } from "../src/run-hook.ts";
import { acquireAntigravityStorage } from "../src/storage.ts";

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

describe("acquireAntigravityStorage", () => {
  it("shares the same comms state store as the default host storage policy inside isolated homeRoot", () => {
    const home = makeTempDir("agy-home-");
    const env = { cwd: home, homeRoot: home, sessionId: "antigravity:conv-1" };
    const scope = new FsScopeStore(env);

    const agyLease = acquireAntigravityStorage({
      consumer: "comms",
      scope,
      env,
      defaultTier: "global",
    });
    const peerLease = acquireDefaultHostStorage({
      consumer: "comms",
      scope,
      env,
      defaultTier: "global",
    });

    try {
      agyLease.state.kv("global", "comms.test").set("ping", { from: "antigravity" });
      expect(peerLease.state.kv("global", "comms.test").get("ping")).toEqual({
        from: "antigravity",
      });
      // Confirm DB lives inside our temporary homeRoot, never the user's real home.
      expect(existsSync(join(home, ".agents", "gonk", "global", "state.db"))).toBe(true);
    } finally {
      agyLease.close();
      peerLease.close();
    }
  });

  it("joins hook workspace binding with MCP _meta conversationId across differing PLUGIN_DATA envs and isolates two conversations in one workspace", async () => {
    const home = makeTempDir("agy-comms-home-");
    const pluginData = makeTempDir("agy-comms-plugin-data-");
    const workspace = makeTempDir("agy-comms-ws-");
    mkdirSync(join(workspace, ".git"), { recursive: true });

    const runtime = {
      id: "comms",
      handlers: {
        session_start() {},
      },
    };

    // 1. Hooks run WITHOUT PLUGIN_DATA (and without an explicit bindingDir override),
    //    while MCP runs WITH PLUGIN_DATA set — matching real Antigravity runtime env split.
    await runAntigravityHook(runtime, {
      specId: "comms",
      specEvent: "session_start",
      authority: "side-effect",
      antigravityEvent: "SessionStart",
      payload: { hookEventName: "SessionStart", conversationId: "conv-alpha", cwd: workspace },
      env: { HOME: home },
    });
    await runAntigravityHook(runtime, {
      specId: "comms",
      specEvent: "session_start",
      authority: "side-effect",
      antigravityEvent: "SessionStart",
      payload: { hookEventName: "SessionStart", conversationId: "conv-beta", cwd: workspace },
      env: { HOME: home, PLUGIN_DATA: pluginData },
    });

    // 2. Subsequent MCP tool calls carry ONLY `_meta` conversation_id (no cwd/workspacePaths,
    //    no explicit bindingDir), with PLUGIN_DATA set on alpha and omitted on beta.
    //    Both must resolve the exact same workspaceRoot and distinct per-conversation session IDs.
    const alphaId = resolveAntigravityConversationIdentity({
      meta: {
        [ANTIGRAVITY_META_CONVERSATION_ID]: "conv-alpha",
        [ANTIGRAVITY_META_ROOT_CONVERSATION_ID]: "conv-alpha",
      },
      env: { HOME: home, PLUGIN_DATA: pluginData },
    });
    const betaId = resolveAntigravityConversationIdentity({
      meta: {
        [ANTIGRAVITY_META_CONVERSATION_ID]: "conv-beta",
        [ANTIGRAVITY_META_ROOT_CONVERSATION_ID]: "conv-beta",
      },
      env: { HOME: home },
    });

    expect(alphaId?.identityKind).toBe("session");
    expect(betaId?.identityKind).toBe("session");
    expect(alphaId?.workspaceRoot).toBeTruthy();
    expect(alphaId?.workspaceRoot).toBe(betaId?.workspaceRoot);
    expect(alphaId?.scopeSessionId).not.toBe(betaId?.scopeSessionId);
    // Confirm bindings were persisted under the shared home dir, never split into PLUGIN_DATA.
    expect(existsSync(join(home, ".agents", "gonk", "antigravity-workspaces"))).toBe(true);
    expect(existsSync(join(pluginData, "workspace-bindings"))).toBe(false);

    const alphaEnv = {
      cwd: alphaId!.workspaceRoot!,
      homeRoot: home,
      sessionId: alphaId!.scopeSessionId,
    };
    const betaEnv = {
      cwd: betaId!.workspaceRoot!,
      homeRoot: home,
      sessionId: betaId!.scopeSessionId,
    };

    const alphaLease = acquireAntigravityStorage({
      consumer: "comms",
      scope: new FsScopeStore(alphaEnv),
      env: alphaEnv,
      defaultTier: "global",
    });
    const betaLease = acquireAntigravityStorage({
      consumer: "comms",
      scope: new FsScopeStore(betaEnv),
      env: betaEnv,
      defaultTier: "global",
    });

    try {
      // Shared project-level registry visible to both conversations in the workspace:
      alphaLease.state.kv("project", "presence").set(alphaId!.conversationId, { active: true });
      betaLease.state.kv("project", "presence").set(betaId!.conversationId, { active: true });
      expect(alphaLease.state.kv("project", "presence").get("conv-beta")).toEqual({ active: true });

      // Separate per-conversation session inboxes: alpha sends to beta, beta replies to alpha.
      betaLease.state.kv("session", "inbox").set("msg-1", {
        from: alphaId!.conversationId,
        body: "hello beta",
      });
      expect(alphaLease.state.kv("session", "inbox").get("msg-1")).toBeNull();
      expect(betaLease.state.kv("session", "inbox").get("msg-1")).toEqual({
        from: "conv-alpha",
        body: "hello beta",
      });

      alphaLease.state.kv("session", "inbox").set("reply-1", {
        from: betaId!.conversationId,
        body: "ack from beta",
      });
      expect(betaLease.state.kv("session", "inbox").get("reply-1")).toBeNull();
      expect(alphaLease.state.kv("session", "inbox").get("reply-1")).toEqual({
        from: "conv-beta",
        body: "ack from beta",
      });
    } finally {
      alphaLease.close();
      betaLease.close();
    }
  });
});
