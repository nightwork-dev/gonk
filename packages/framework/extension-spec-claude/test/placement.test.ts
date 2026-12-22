import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { resolveClaudePluginPlacement } from "../src/placement.ts";

describe("resolveClaudePluginPlacement", () => {
  it("resolves project scope to the skills folder Claude Code loads plugins from", () => {
    const placed = resolveClaudePluginPlacement({
      pluginId: "claude-comms",
      scope: "project",
      workspaceRoot: "/tmp/my-repo",
    });
    const expectedPluginDir = join(resolve("/tmp/my-repo"), ".claude", "skills", "claude-comms");
    expect(placed).toEqual({
      host: "claude",
      scope: "project",
      discoveryRoot: join(resolve("/tmp/my-repo"), ".claude", "skills"),
      pluginDir: expectedPluginDir,
      enablementPath: join(resolve("/tmp/my-repo"), ".claude", "settings.json"),
    });
  });

  it("resolves user-scoped placement against providerConfigRoot, CLAUDE_CONFIG_DIR, and HOME/.claude", () => {
    const fromRoot = resolveClaudePluginPlacement({
      pluginId: "claude-comms",
      scope: "user",
      providerConfigRoot: "/tmp/t3/providers/claude/p1",
      env: { CLAUDE_CONFIG_DIR: "/tmp/ignored" },
    });
    expect(fromRoot).toEqual({
      host: "claude",
      scope: "user",
      discoveryRoot: join(resolve("/tmp/t3/providers/claude/p1"), "skills"),
      pluginDir: join(resolve("/tmp/t3/providers/claude/p1"), "skills", "claude-comms"),
      enablementPath: join(resolve("/tmp/t3/providers/claude/p1"), "settings.json"),
    });

    const fromEnv = resolveClaudePluginPlacement({
      pluginId: "comms",
      scope: "user",
      env: { CLAUDE_CONFIG_DIR: "/tmp/custom-claude" },
    });
    expect(fromEnv.pluginDir).toBe(join(resolve("/tmp/custom-claude"), "skills", "comms"));
  });

  it("rejects invalid plugin ids and missing workspaceRoot", () => {
    expect(() =>
      resolveClaudePluginPlacement({
        pluginId: "../escape",
        scope: "project",
        workspaceRoot: "/tmp/repo",
      }),
    ).toThrow(/Invalid Claude plugin id/);

    expect(() =>
      resolveClaudePluginPlacement({
        pluginId: "comms",
        scope: "project",
      }),
    ).toThrow(/requires `workspaceRoot`/);
  });
});
