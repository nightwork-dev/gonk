import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalPath } from "@gonk/scope";

import {
  antigravityScopeSessionId,
  extractAntigravityConversationId,
  isAntigravityChildConversation,
  resolveAntigravityConversationIdentity,
  resolveAntigravityWorkspace,
} from "../src/identity.ts";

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

describe("Antigravity conversation & workspace identity", () => {
  it("never resolves pluginRoot as the workspace and falls back to workspacePaths[0]", () => {
    const pluginRoot = makeTempDir("agy-plugin-");
    const workspace = makeTempDir("agy-ws-");

    const resolved = resolveAntigravityWorkspace({
      cwd: pluginRoot,
      workspacePaths: [workspace],
      pluginRoot,
    });
    expect(resolved).toBe(canonicalPath(workspace));

    const none = resolveAntigravityWorkspace({
      cwd: pluginRoot,
      workspacePaths: [pluginRoot],
      pluginRoot,
    });
    expect(none).toBeUndefined();
  });

  it("extracts conversationId from payload, native Antigravity MCP _meta, and ANTIGRAVITY_SOURCE_METADATA", () => {
    expect(extractAntigravityConversationId({ payload: { conversationId: "conv-1" } })).toBe("conv-1");
    expect(
      extractAntigravityConversationId({
        meta: {
          "antigravity.google/conversation_id": "conv-meta-native",
          "antigravity.google/root_conversation_id": "conv-meta-native",
        },
        env: { ANTIGRAVITY_CONVERSATION_ID: "inherited-parent-should-not-win" },
      }),
    ).toBe("conv-meta-native");
    expect(extractAntigravityConversationId({ meta: { conversationId: "conv-2" } })).toBe("conv-2");
    expect(
      extractAntigravityConversationId({
        env: {
          ANTIGRAVITY_SOURCE_METADATA: JSON.stringify({
            tool: { conversationId: "conv-3", stepIndex: 1 },
          }),
        },
      }),
    ).toBe("conv-3");
  });

  it("distinguishes two concurrent conversations in the same workspace", () => {
    const workspace = makeTempDir("agy-ws-");
    const a = resolveAntigravityConversationIdentity({
      payload: { conversationId: "conv-a", cwd: workspace },
    });
    const b = resolveAntigravityConversationIdentity({
      payload: { conversationId: "conv-b", cwd: workspace },
    });
    expect(a?.identityKind).toBe("session");
    expect(b?.identityKind).toBe("session");
    expect(a?.conversationId).toBe("conv-a");
    expect(b?.conversationId).toBe("conv-b");
    expect(a?.scopeSessionId).toBe(antigravityScopeSessionId("conv-a"));
    expect(a?.scopeSessionId).not.toBe(b?.scopeSessionId);
  });

  it("degrades explicitly to workspace identity when conversationId is absent", () => {
    const workspace = makeTempDir("agy-ws-");
    const id = resolveAntigravityConversationIdentity({
      payload: { workspacePaths: [workspace] },
    });
    expect(id?.identityKind).toBe("workspace");
    expect(id?.workspaceRoot).toBe(canonicalPath(workspace));
  });

  it("returns undefined when neither conversationId nor non-plugin workspace is known", () => {
    const pluginRoot = makeTempDir("agy-plugin-");
    const id = resolveAntigravityConversationIdentity({
      payload: { cwd: pluginRoot },
      pluginRoot,
    });
    expect(id).toBeUndefined();
  });

  it("detects child/subagent conversations from payload, MCP _meta, or env", () => {
    expect(isAntigravityChildConversation({ isSubagent: true })).toBe(true);
    expect(isAntigravityChildConversation({ parentConversationId: "parent-1" })).toBe(true);
    expect(
      isAntigravityChildConversation(undefined, undefined, {
        "antigravity.google/conversation_id": "child-conv",
        "antigravity.google/root_conversation_id": "root-conv",
      }),
    ).toBe(true);
    expect(
      isAntigravityChildConversation(undefined, undefined, {
        "antigravity.google/conversation_id": "root-conv",
        "antigravity.google/root_conversation_id": "root-conv",
      }),
    ).toBe(false);
    expect(isAntigravityChildConversation({}, { ANTIGRAVITY_IS_SUBAGENT: "true" })).toBe(true);
    expect(isAntigravityChildConversation({ conversationId: "conv-top" }, {})).toBe(false);
  });
});
