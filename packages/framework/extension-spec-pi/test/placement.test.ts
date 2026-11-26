import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { resolvePiPluginPlacement } from "../src/placement.ts";

describe("resolvePiPluginPlacement", () => {
  it("resolves project-scoped workspace placement (.pi/extensions)", () => {
    const placed = resolvePiPluginPlacement({
      pluginId: "pi-comms",
      scope: "project",
      workspaceRoot: "/tmp/my-repo",
    });
    expect(placed).toEqual({
      host: "pi",
      scope: "project",
      discoveryRoot: join(resolve("/tmp/my-repo"), ".pi", "extensions"),
      pluginDir: join(resolve("/tmp/my-repo"), ".pi", "extensions", "pi-comms"),
      enablementPath: join(resolve("/tmp/my-repo"), ".pi", "settings.json"),
    });
  });

  it("resolves user-scoped placement against providerConfigRoot, PI_CODING_AGENT_DIR, and HOME/.pi/agent", () => {
    const fromRoot = resolvePiPluginPlacement({
      pluginId: "pi-comms",
      scope: "user",
      providerConfigRoot: "/tmp/t3/providers/pi/profile-1",
      env: { PI_CODING_AGENT_DIR: "/tmp/ignored" },
    });
    expect(fromRoot).toEqual({
      host: "pi",
      scope: "user",
      discoveryRoot: join(resolve("/tmp/t3/providers/pi/profile-1"), "extensions"),
      pluginDir: join(resolve("/tmp/t3/providers/pi/profile-1"), "extensions", "pi-comms"),
      enablementPath: join(resolve("/tmp/t3/providers/pi/profile-1"), "settings.json"),
    });

    const fromEnv = resolvePiPluginPlacement({
      pluginId: "comms",
      scope: "user",
      env: { PI_CODING_AGENT_DIR: "/tmp/custom-pi" },
    });
    expect(fromEnv.pluginDir).toBe(join(resolve("/tmp/custom-pi"), "extensions", "comms"));

    const fromHome = resolvePiPluginPlacement({
      pluginId: "comms",
      scope: "user",
      env: { HOME: "/tmp/shadow-home" },
    });
    expect(fromHome.pluginDir).toBe(
      join(resolve("/tmp/shadow-home"), ".pi", "agent", "extensions", "comms"),
    );
  });

  it("rejects invalid plugin ids and missing workspaceRoot", () => {
    expect(() =>
      resolvePiPluginPlacement({
        pluginId: "../escape",
        scope: "project",
        workspaceRoot: "/tmp/repo",
      }),
    ).toThrow(/Invalid Pi plugin id/);

    expect(() =>
      resolvePiPluginPlacement({
        pluginId: "comms",
        scope: "project",
      }),
    ).toThrow(/requires `workspaceRoot`/);
  });
});
