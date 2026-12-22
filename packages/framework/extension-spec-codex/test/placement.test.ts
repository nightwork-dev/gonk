import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { resolveCodexPluginPlacement } from "../src/placement.ts";

describe("resolveCodexPluginPlacement", () => {
  it("resolves project-scoped workspace placement (.codex/plugins + .agents/plugins/marketplace.json)", () => {
    const placed = resolveCodexPluginPlacement({
      pluginId: "codex-comms",
      scope: "project",
      workspaceRoot: "/tmp/my-repo",
    });
    expect(placed).toEqual({
      host: "codex",
      scope: "project",
      discoveryRoot: join(resolve("/tmp/my-repo"), ".codex", "plugins"),
      pluginDir: join(resolve("/tmp/my-repo"), ".codex", "plugins", "codex-comms"),
      enablementPath: join(resolve("/tmp/my-repo"), ".codex", "config.toml"),
      registryPath: join(resolve("/tmp/my-repo"), ".agents", "plugins", "marketplace.json"),
    });
  });

  it("resolves user-scoped placement against explicit providerConfigRoot", () => {
    const placed = resolveCodexPluginPlacement({
      pluginId: "codex-comms",
      scope: "user",
      providerConfigRoot: "/tmp/t3/providers/codex/profile-1",
      env: { CODEX_HOME: "/tmp/should-not-win" },
    });
    expect(placed).toEqual({
      host: "codex",
      scope: "user",
      discoveryRoot: join(resolve("/tmp/t3/providers/codex/profile-1"), "plugins"),
      pluginDir: join(resolve("/tmp/t3/providers/codex/profile-1"), "plugins", "codex-comms"),
      enablementPath: join(resolve("/tmp/t3/providers/codex/profile-1"), "config.toml"),
      registryPath: join(
        resolve("/tmp/t3/providers/codex/profile-1"),
        ".agents",
        "plugins",
        "marketplace.json",
      ),
    });
  });

  it("falls back to CODEX_HOME and shadow HOME/.codex layout", () => {
    const fromCodexHome = resolveCodexPluginPlacement({
      pluginId: "comms",
      scope: "user",
      env: { CODEX_HOME: "/tmp/custom-codex" },
    });
    expect(fromCodexHome.pluginDir).toBe(join(resolve("/tmp/custom-codex"), "plugins", "comms"));
    expect(fromCodexHome.enablementPath).toBe(join(resolve("/tmp/custom-codex"), "config.toml"));

    const fromShadowHome = resolveCodexPluginPlacement({
      pluginId: "comms",
      scope: "user",
      env: { HOME: "/tmp/shadow-home" },
    });
    expect(fromShadowHome).toEqual({
      host: "codex",
      scope: "user",
      discoveryRoot: join(resolve("/tmp/shadow-home"), ".codex", "plugins"),
      pluginDir: join(resolve("/tmp/shadow-home"), ".codex", "plugins", "comms"),
      enablementPath: join(resolve("/tmp/shadow-home"), ".codex", "config.toml"),
      registryPath: join(resolve("/tmp/shadow-home"), ".agents", "plugins", "marketplace.json"),
    });
  });

  it("rejects invalid plugin ids and missing workspaceRoot", () => {
    expect(() =>
      resolveCodexPluginPlacement({
        pluginId: "../escape",
        scope: "project",
        workspaceRoot: "/tmp/repo",
      }),
    ).toThrow(/Invalid Codex plugin id/);

    expect(() =>
      resolveCodexPluginPlacement({
        pluginId: "comms",
        scope: "project",
      }),
    ).toThrow(/requires `workspaceRoot`/);
  });
});
