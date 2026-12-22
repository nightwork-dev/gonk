import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginSpec } from "@gonk/extension-spec/plugin";

import {
  materializeAntigravityPlugin,
  unmaterializeAntigravityPlugin,
} from "../src/materialize.ts";
import type { AntigravityHooksFile, AntigravityMcpConfigFile, AntigravityPluginManifest } from "../src/types.ts";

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

describe("materializeAntigravityPlugin", () => {
  it("materializes native root-level plugin.json, mcp_config.json, hooks.json, skills, and rules", () => {
    const outDir = makeTempDir("agy-mat-");
    mkdirSync(join(outDir, "dist"), { recursive: true });
    writeFileSync(join(outDir, "dist", "hook-runner.mjs"), "// bundled runner\n");

    const spec: PluginSpec = {
      id: "comms",
      name: "Gonk Comms",
      description: "Cross-harness messaging",
      mcpServers: {
        "gonk-comms": {
          command: "node",
          args: [join(outDir, "dist", "mcp-server.mjs")],
          cwd: outDir,
          env: { GONK_HOST: "antigravity" },
        },
        "remote-comms": {
          transport: "http",
          url: "http://127.0.0.1:4123/mcp",
        },
      },
      skills: [
        {
          kind: "inline",
          name: "gonk-comms",
          description: "Use Gonk comms tools",
          body: "# Gonk Comms\n\nCall `message_inbox` and `message_send`.",
        },
      ],
      rules: [{ filename: "AGENTS.md", content: "# Comms rules" }],
      hooks: [
        { event: "session_start", authority: "side-effect" },
        { event: "before_tool", authority: "enforcing", matcher: "mcp_gonk-comms_.*" },
        { event: "turn_complete", authority: "side-effect" },
      ],
    };

    const result = materializeAntigravityPlugin({ spec, outDir, packageName: "@gonk/antigravity-comms" });
    expect(result.diagnostics).toEqual([]);

    const manifest = JSON.parse(readFileSync(join(outDir, "plugin.json"), "utf8")) as AntigravityPluginManifest;
    expect(manifest).toEqual({
      name: "comms",
      displayName: "Gonk Comms",
      description: "Cross-harness messaging",
    });
    expect("author" in manifest).toBe(false); // never hardcoded

    const mcp = JSON.parse(readFileSync(join(outDir, "mcp_config.json"), "utf8")) as AntigravityMcpConfigFile;
    expect(mcp.mcpServers["gonk-comms"]).toEqual({
      command: "node",
      args: [join(outDir, "dist", "mcp-server.mjs")],
      cwd: outDir,
      env: { GONK_HOST: "antigravity" },
    });
    expect(mcp.mcpServers["remote-comms"]).toEqual({ url: "http://127.0.0.1:4123/mcp" });

    const hooks = JSON.parse(readFileSync(join(outDir, "hooks.json"), "utf8")) as AntigravityHooksFile;
    const group = hooks["gonk-comms"];
    expect(group?.SessionStart).toHaveLength(1);
    expect(group?.Stop).toHaveLength(1);
    expect(group?.PreToolUse).toHaveLength(1);
    expect(group?.PreToolUse?.[0]?.matcher).toBe("mcp_gonk-comms_.*");
    expect(group?.SessionStart?.[0]?.command).toBe(
      "node './dist/hook-runner.mjs' 'comms' 'session_start' 'side-effect' 'SessionStart'",
    );

    expect(readFileSync(join(outDir, "skills/gonk-comms/SKILL.md"), "utf8")).toContain("name: gonk-comms");
    expect(readFileSync(join(outDir, "rules/AGENTS.md"), "utf8")).toBe("# Comms rules\n");

    // Re-materializing without rules/hooks sweeps obsolete owned files but keeps dist/
    materializeAntigravityPlugin({
      spec: { id: "comms", description: "Minimal" },
      outDir,
    });
    expect(existsSync(join(outDir, "hooks.json"))).toBe(false);
    expect(existsSync(join(outDir, "mcp_config.json"))).toBe(false);
    expect(existsSync(join(outDir, "rules/AGENTS.md"))).toBe(false);
    expect(existsSync(join(outDir, "dist", "hook-runner.mjs"))).toBe(true);

    unmaterializeAntigravityPlugin({ outDir });
    expect(existsSync(join(outDir, "plugin.json"))).toBe(false);
    expect(existsSync(join(outDir, "dist", "hook-runner.mjs"))).toBe(true);
  });

  it("refuses to leave out an enforcing hook unless the caller opts out", () => {
    const outDir = makeTempDir("agy-strict-");
    const spec: PluginSpec = {
      id: "guard",
      description: "Guard",
      hooks: [{ event: "user_prompt_submit", authority: "enforcing" }],
    };

    expect(() => materializeAntigravityPlugin({ spec, outDir })).toThrow(/UNSUPPORTED_HOOK_EVENT/);
    expect(() => materializeAntigravityPlugin({ spec, outDir, strict: true })).toThrow();
    expect(existsSync(join(outDir, "plugin.json"))).toBe(false);

    const optedOut = materializeAntigravityPlugin({ spec, outDir, strict: false });
    expect(optedOut.diagnostics.some((d) => d.severity === "error" && d.code === "UNSUPPORTED_HOOK_EVENT")).toBe(true);
  });

  it("reports MISSING_HOOK_RUNNER when declared hooks lack a built runner and fails in strict mode without partial writes", () => {
    const outDir = makeTempDir("agy-missing-runner-");
    const spec: PluginSpec = {
      id: "comms",
      description: "Comms",
      hooks: [{ event: "session_start", authority: "side-effect" }],
    };

    expect(() => materializeAntigravityPlugin({ spec, outDir, strict: true })).toThrow(
      /MISSING_HOOK_RUNNER/,
    );
    expect(existsSync(join(outDir, "plugin.json"))).toBe(false);
    expect(existsSync(join(outDir, "hooks.json"))).toBe(false);

    const nonStrict = materializeAntigravityPlugin({ spec, outDir });
    expect(nonStrict.diagnostics.some((d) => d.code === "MISSING_HOOK_RUNNER")).toBe(true);
  });

  it("does not leave a partial update on disk when a skill directory is missing", () => {
    const outDir = makeTempDir("agy-atomic-");
    materializeAntigravityPlugin({
      spec: { id: "comms", name: "v1", description: "Version 1" },
      outDir,
    });

    expect(() =>
      materializeAntigravityPlugin({
        spec: {
          id: "comms",
          name: "v2",
          description: "Version 2",
          skills: [{ kind: "directory", dir: join(outDir, "missing-skill") }],
        },
        outDir,
      }),
    ).toThrow();

    const manifest = JSON.parse(readFileSync(join(outDir, "plugin.json"), "utf8"));
    expect(manifest.displayName).toBe("v1");
  });
});
