import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ExtensionSpec } from "@gonk/extension-spec";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  materializeCodexPlugin,
  readMaterializationManifest,
  unmaterializeCodexPlugin,
} from "../src/index.ts";

const noop = () => {};

function buildFixtureSpec(): ExtensionSpec {
  return {
    id: "memory",
    description: "Persistent memory: recall, store, list.",
    category: "substrate",
    defaultEnabled: true,
    command: {
      name: "memory",
      description: "Persistent memory across scope tiers.",
      subcommands: {
        recall: {
          description: "Semantic search across the scope chain.",
          positional: [{ name: "query", required: true }],
          handler: noop,
        },
        store: {
          description: "Store a curated entry.",
          positional: [{ name: "text", required: true }],
          handler: noop,
        },
        "experimental-summarize": {
          description: "Experimental: summarize a closed session.",
          handler: noop,
          requires: () => false,
        },
      },
    },
  };
}

function buildHookFixtureSpec(): ExtensionSpec {
  return {
    id: "persona",
    description: "Persona lifecycle fixture.",
    hooks: {
      session_start: noop,
      before_provider_request: noop,
      turn_complete: noop,
      unknown_event: noop,
    },
  };
}

let outDir: string;

beforeEach(() => {
  outDir = mkdtempSync(join(tmpdir(), "codex-materialize-"));
});

afterEach(() => {
  if (outDir && existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
});

describe("materializeCodexPlugin", () => {
  it("writes plugin.json with Codex pointers, interface metadata, and no hardcoded author/developerName defaults", () => {
    const spec = buildFixtureSpec();
    const manifest = materializeCodexPlugin({
      spec,
      outDir,
      packageName: "@gonk/codex-memory",
      version: "1.2.3",
      interface: {
        displayName: "gonk Memory for Codex",
        capabilities: ["Interactive", "Write"],
      },
      mcpServerEntry: { command: "node", args: ["./dist/mcp-server.js"], cwd: "." },
    });

    expect(manifest.pluginRoot).toBe(outDir);
    expect(manifest.specId).toBe("memory");
    expect(manifest.packageName).toBe("@gonk/codex-memory");

    const pluginJson = JSON.parse(
      readFileSync(join(outDir, ".codex-plugin", "plugin.json"), "utf8"),
    );
    expect(pluginJson.name).toBe("codex-memory");
    expect(pluginJson.version).toBe("1.2.3");
    expect(pluginJson.skills).toBe("./skills/");
    expect(pluginJson.mcpServers).toBe("./.mcp.json");
    expect(pluginJson.author).toBeUndefined();
    expect(pluginJson.interface.developerName).toBeUndefined();
    expect(pluginJson.interface.displayName).toBe("gonk Memory for Codex");
    expect(pluginJson.interface.capabilities).toEqual(["Interactive", "Write"]);
  });

  it("allows opt-in author and interface.developerName metadata via caller options", () => {
    materializeCodexPlugin({
      spec: buildFixtureSpec(),
      outDir,
      author: { name: "Acme", url: "https://acme.example" },
      interface: { developerName: "Acme Corp" },
    });

    const pluginJson = JSON.parse(
      readFileSync(join(outDir, ".codex-plugin", "plugin.json"), "utf8"),
    );
    expect(pluginJson.author).toEqual({ name: "Acme", url: "https://acme.example" });
    expect(pluginJson.interface.developerName).toBe("Acme Corp");
  });

  it("emits .mcp.json keyed with the gonk-prefixed Codex server identity and normalizes HTTP entries", () => {
    materializeCodexPlugin({
      spec: buildFixtureSpec(),
      outDir,
      mcpServerEntry: { command: "node", args: ["./dist/mcp-server.js"], cwd: "." },
    });

    const parsed = JSON.parse(readFileSync(join(outDir, ".mcp.json"), "utf8")) as {
      mcpServers: Record<string, { command: string; args?: string[]; cwd?: string }>;
    };
    expect(Object.keys(parsed.mcpServers)).toEqual(["gonk-memory"]);
    expect(parsed.mcpServers["gonk-memory"]).toEqual({
      command: "node",
      args: ["./dist/mcp-server.js"],
      cwd: ".",
    });

    materializeCodexPlugin({
      spec: buildFixtureSpec(),
      outDir,
      mcpServerEntry: {
        transport: "http",
        url: "https://mcp.example.com/rpc",
        bearerTokenEnvVar: "MCP_TOKEN",
        headers: { "X-Client": "codex" },
      },
    });
    const httpParsed = JSON.parse(readFileSync(join(outDir, ".mcp.json"), "utf8"));
    expect(httpParsed.mcpServers["gonk-memory"]).toEqual({
      url: "https://mcp.example.com/rpc",
      bearer_token_env_var: "MCP_TOKEN",
      http_headers: { "X-Client": "codex" },
    });
  });

  it("writes a default Codex skill and filters gated verbs from its body", () => {
    materializeCodexPlugin({ spec: buildFixtureSpec(), outDir });

    const files = readdirSync(join(outDir, "skills")).sort();
    expect(files).toEqual(["gonk-memory"]);
    const skill = readFileSync(join(outDir, "skills", "gonk-memory", "SKILL.md"), "utf8");
    expect(skill).toMatch(/^---\n/);
    expect(skill).toContain("name: gonk-memory");
    expect(skill).toContain("description: Persistent memory across scope tiers.");
    expect(skill).toContain("- recall: Semantic search across the scope chain.");
    expect(skill).toContain("- store: Store a curated entry.");
    expect(skill).not.toContain("experimental-summarize");
  });

  it("supports inline skills, canonical PluginSkillSource directories, and YAML frontmatter quoting", () => {
    const srcRoot = mkdtempSync(join(tmpdir(), "codex-skill-src-"));
    try {
      const canonicalDir = join(srcRoot, "gonk-comms");
      mkdirSync(join(canonicalDir, "references"), { recursive: true });
      writeFileSync(
        join(canonicalDir, "SKILL.md"),
        "---\nname: gonk-comms\ndescription: Cross-harness comms\n---\n# Comms\n",
      );
      writeFileSync(join(canonicalDir, "references", "protocol.md"), "Protocol guide\n");

      materializeCodexPlugin({
        spec: { id: "knowledge", description: "Knowledge tools." },
        outDir,
        skills: [
          {
            name: "gonk-knowledge",
            description: "Use knowledge: query, fetch, write.",
            body: "# gonk Knowledge\n\nUse it.",
          },
          {
            kind: "directory",
            dir: canonicalDir,
          },
        ],
      });

      const inlineSkill = readFileSync(join(outDir, "skills", "gonk-knowledge", "SKILL.md"), "utf8");
      expect(inlineSkill).toContain('description: "Use knowledge: query, fetch, write."');

      const copiedSkill = readFileSync(join(outDir, "skills", "gonk-comms", "SKILL.md"), "utf8");
      expect(copiedSkill).toContain("# Comms");
      expect(
        readFileSync(join(outDir, "skills", "gonk-comms", "references", "protocol.md"), "utf8"),
      ).toBe("Protocol guide\n");
    } finally {
      rmSync(srcRoot, { recursive: true, force: true });
    }
  });

  it("materializes cache-safe Codex hook mappings pointing at the bundled ESM hook runner (no codegen)", () => {
    mkdirSync(join(outDir, "dist"), { recursive: true });
    writeFileSync(join(outDir, "dist", "hook-runner.mjs"), "// bundled runner\n");
    const manifest = materializeCodexPlugin({
      spec: buildHookFixtureSpec(),
      outDir,
    });

    const pluginJson = JSON.parse(
      readFileSync(join(outDir, ".codex-plugin", "plugin.json"), "utf8"),
    );
    expect(pluginJson.hooks).toBe("./hooks/hooks.json");

    const hooks = JSON.parse(readFileSync(join(outDir, "hooks", "hooks.json"), "utf8"));
    expect(hooks).toEqual({
      hooks: {
        SessionStart: [
          {
            matcher: "startup|resume|clear|compact|fork",
            hooks: [
              {
                type: "command",
                command: 'node "$PLUGIN_ROOT/dist/hook-runner.mjs" \'persona\' \'session_start\' \'boundary-context\' \'SessionStart\'',
                timeout: 5,
                additionalContextLimit: 0,
              },
            ],
          },
        ],
        Stop: [
          {
            hooks: [
              {
                type: "command",
                command: 'node "$PLUGIN_ROOT/dist/hook-runner.mjs" \'persona\' \'turn_complete\' \'side-effect\' \'Stop\'',
                timeout: 5,
              },
            ],
          },
        ],
        UserPromptSubmit: [
          {
            hooks: [
              {
                type: "command",
                command: 'node "$PLUGIN_ROOT/dist/hook-runner.mjs" \'persona\' \'before_provider_request\' \'side-effect\' \'UserPromptSubmit\'',
                timeout: 5,
              },
            ],
          },
        ],
      },
    });
    expect(manifest.written).toContain("hooks/hooks.json");
    expect(manifest.written).not.toContain("hooks/gonk-codex-hook.mjs");
    expect(manifest.written).not.toContain("hooks/gonk-codex-hook-policy.mjs");
    expect(existsSync(join(outDir, "hooks", "gonk-codex-hook-policy.mjs"))).toBe(false);
    expect(JSON.stringify(hooks)).not.toContain("unknown_event");
  });

  it("refuses to write outside the plugin root when a skill name traverses", () => {
    const escapeTarget = join(tmpdir(), "codex-skill-escape", "SKILL.md");
    if (existsSync(escapeTarget)) rmSync(escapeTarget, { force: true });

    expect(() =>
      materializeCodexPlugin({
        spec: { id: "bad", description: "Bad." },
        outDir,
        skills: [{ name: "../../../../tmp/codex-skill-escape", description: "bad", body: "bad" }],
      }),
    ).toThrow(/Invalid skill id|escapes root/);
    expect(existsSync(escapeTarget)).toBe(false);
  });

  it("emits a self-describing materialization manifest and is idempotent", () => {
    const spec = buildFixtureSpec();
    const first = materializeCodexPlugin({ spec, outDir });
    const before = readFileSync(join(outDir, "skills", "gonk-memory", "SKILL.md"), "utf8");

    const second = materializeCodexPlugin({ spec, outDir });
    const after = readFileSync(join(outDir, "skills", "gonk-memory", "SKILL.md"), "utf8");

    expect(second.written).toEqual(first.written);
    expect(after).toEqual(before);

    const sidecar = readMaterializationManifest(outDir);
    expect(sidecar).toEqual(second);
    expect(sidecar!.written).toContain(".codex-plugin/plugin.json");
    expect(sidecar!.written).toContain("skills/gonk-memory/SKILL.md");
    expect(sidecar!.written).toContain(".gonk-materialize.json");
  });

  it("sweeps obsolete skills and stale .mcp.json across materialization runs", () => {
    const spec = buildFixtureSpec();
    materializeCodexPlugin({
      spec,
      outDir,
      mcpServerEntry: { command: "node", args: ["./dist/mcp-server.js"], cwd: "." },
    });
    expect(existsSync(join(outDir, ".mcp.json"))).toBe(true);
    expect(existsSync(join(outDir, "skills", "gonk-memory", "SKILL.md"))).toBe(true);

    materializeCodexPlugin({
      spec: { id: "headless", description: "No skills or MCP." },
      outDir,
    });

    expect(existsSync(join(outDir, ".mcp.json"))).toBe(false);
    expect(existsSync(join(outDir, "skills", "gonk-memory", "SKILL.md"))).toBe(false);
    expect(existsSync(join(outDir, ".codex-plugin", "plugin.json"))).toBe(true);
  });

  it("sweeps obsolete generated hooks", () => {
    mkdirSync(join(outDir, "dist"), { recursive: true });
    writeFileSync(join(outDir, "dist", "hook-runner.mjs"), "// runner\n");
    materializeCodexPlugin({ spec: buildHookFixtureSpec(), outDir });
    expect(existsSync(join(outDir, "hooks", "hooks.json"))).toBe(true);

    materializeCodexPlugin({ spec: { id: "headless", description: "No hooks." }, outDir });
    expect(existsSync(join(outDir, "hooks", "hooks.json"))).toBe(false);
    const pluginJson = JSON.parse(
      readFileSync(join(outDir, ".codex-plugin", "plugin.json"), "utf8"),
    );
    expect(pluginJson.hooks).toBeUndefined();
  });

  it("refuses to activate hooks without the consumer's bundled hook runner", () => {
    expect(() => materializeCodexPlugin({ spec: buildHookFixtureSpec(), outDir })).toThrow(
      /dist\/hook-runner\.mjs/,
    );
    expect(existsSync(join(outDir, "hooks", "hooks.json"))).toBe(false);
  });

  it("rejects spec ids that could alter the generated shell command", () => {
    expect(() =>
      materializeCodexPlugin({ spec: { id: "bad;echo-pwned", description: "bad" }, outDir }),
    ).toThrow(/Invalid ExtensionSpec id/);
  });

  it("rejects hook dispatch overrides that are not plugin-root anchored", () => {
    mkdirSync(join(outDir, "dist"), { recursive: true });
    writeFileSync(join(outDir, "dist", "hook-runner.mjs"), "// runner\n");
    expect(() =>
      materializeCodexPlugin({
        spec: buildHookFixtureSpec(),
        outDir,
        hookDispatchBinary: "gonk-codex-hook",
      }),
    ).toThrow(/anchored through \$PLUGIN_ROOT/);
  });

  it("rejects hookRunnerPath containing shell metacharacters", () => {
    expect(() =>
      materializeCodexPlugin({
        spec: buildHookFixtureSpec(),
        outDir,
        hookRunnerPath: 'dist/runner$(pwned).mjs',
      }),
    ).toThrow(/disallowed shell characters/);
  });

  it("materializes legacy dist/hook-spec.cjs plugins via the pre-bundled standalone ESM launcher", () => {
    mkdirSync(join(outDir, "dist"), { recursive: true });
    writeFileSync(
      join(outDir, "dist", "hook-spec.cjs"),
      `module.exports = {
  id: "persona",
  description: "Legacy CJS spec",
  hooks: {
    session_start: (_e, ctx) => ctx.injectContext("legacy-codex-ok"),
  },
};
`,
    );

    const manifest = materializeCodexPlugin({
      spec: buildHookFixtureSpec(),
      outDir,
    });
    expect(manifest.written).toContain("hooks/hooks.json");
    expect(manifest.written).toContain("hooks/gonk-codex-hook.mjs");

    const hooks = JSON.parse(readFileSync(join(outDir, "hooks", "hooks.json"), "utf8"));
    const cmd = hooks.hooks.SessionStart[0].hooks[0].command as string;
    const res = spawnSync(cmd, {
      shell: true,
      input: JSON.stringify({ hook_event_name: "SessionStart", source: "startup", cwd: outDir }),
      encoding: "utf8",
      env: { ...process.env, PLUGIN_ROOT: outDir },
    });
    expect(res.status).toBe(0);
    expect(JSON.parse(res.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: "legacy-codex-ok",
      },
    });
  });

  it("materializes enforcing hooks, and refuses to drop one Codex has no event for", () => {
    mkdirSync(join(outDir, "dist"), { recursive: true });
    writeFileSync(join(outDir, "dist", "hook-runner.mjs"), "// runner\n");

    const spec = {
      id: "comms",
      name: "Gonk Comms",
      version: "2.0.0",
      description: "Cross-harness messaging.",
      author: { name: "Gonk Team", url: "https://example.com" },
      homepage: "https://example.com/comms",
      repository: { type: "git" as const, url: "https://github.com/example/comms.git" },
      mcpServers: {
        "gonk-comms": {
          transport: "http" as const,
          url: "https://comms.example.com/mcp",
          bearerTokenEnvVar: "COMMS_TOKEN",
        },
      },
      skills: [
        { kind: "inline" as const, name: "gonk-comms", description: "Comms skill", body: "# Comms" },
      ],
      hooks: [
        { event: "session_start" as const, authority: "boundary-context" as const, timeoutSeconds: 10 },
        { event: "after_tool" as const, authority: "action-context" as const, matcher: "Bash" },
        { event: "before_tool" as const, authority: "enforcing" as const },
        { event: "before_model_call" as const, authority: "side-effect" as const },
      ],
    };

    expect(() =>
      materializeCodexPlugin({
        spec: { ...spec, hooks: [{ event: "session_end" as const, authority: "enforcing" as const }] },
        outDir,
      }),
    ).toThrow(/refused to silently drop enforcing hook/);

    const diagnostics: import("../src/types.ts").MaterializationDiagnostic[] = [];
    const manifest = materializeCodexPlugin({
      spec,
      outDir,
      packageName: "@gonk/codex-comms",
      onDiagnostic: (d) => diagnostics.push(d),
    });

    expect(diagnostics.some((d) => d.code === "UNSUPPORTED_HOOK_EVENT" && d.severity === "warning")).toBe(true);
    expect(manifest.packageName).toBe("@gonk/codex-comms");
    const pluginJson = JSON.parse(
      readFileSync(join(outDir, ".codex-plugin", "plugin.json"), "utf8"),
    );
    expect(pluginJson).toMatchObject({
      name: "codex-comms",
      version: "2.0.0",
      author: { name: "Gonk Team", url: "https://example.com" },
      homepage: "https://example.com/comms",
      repository: "https://github.com/example/comms.git",
      skills: "./skills/",
      mcpServers: "./.mcp.json",
      hooks: "./hooks/hooks.json",
      interface: { displayName: "Gonk Comms" },
    });

    const mcp = JSON.parse(readFileSync(join(outDir, ".mcp.json"), "utf8"));
    expect(mcp.mcpServers["gonk-comms"]).toEqual({
      url: "https://comms.example.com/mcp",
      bearer_token_env_var: "COMMS_TOKEN",
    });

    const hooks = JSON.parse(readFileSync(join(outDir, "hooks", "hooks.json"), "utf8"));
    expect(Object.keys(hooks.hooks).sort()).toEqual(["PostToolUse", "PreToolUse", "SessionStart"]);
    expect(hooks.hooks.SessionStart[0].hooks[0].timeout).toBe(10);
    expect(hooks.hooks.PostToolUse[0].matcher).toBe("Bash");
    expect(hooks.hooks.PreToolUse[0].hooks[0].command).toContain("'enforcing' 'PreToolUse'");
  });

  it("warns about a symlink, which makes Codex skip every hook, and keeps closing hooks short", () => {
    mkdirSync(join(outDir, "dist"), { recursive: true });
    writeFileSync(join(outDir, "dist", "hook-runner.mjs"), "// runner\n");
    mkdirSync(join(outDir, "node_modules"));
    symlinkSync(join(outDir, "dist"), join(outDir, "node_modules", "linked"));
    const spec = {
      id: "tidy",
      description: "Tidy",
      hooks: [
        { event: "session_end" as const, authority: "side-effect" as const, timeoutSeconds: 30 },
      ],
    };
    const messages: string[] = [];
    materializeCodexPlugin({ spec, outDir, onDiagnostic: (d) => messages.push(d.message) });
    expect(messages.join()).toContain("node_modules/linked");
    const hooks = JSON.parse(readFileSync(join(outDir, "hooks", "hooks.json"), "utf8"));
    expect(hooks.hooks.SessionEnd[0].hooks[0].timeout).toBe(3);
    expect(() => materializeCodexPlugin({ spec, outDir, strict: true })).toThrow(/symbolic link/);
  });
});

describe("unmaterializeCodexPlugin", () => {
  it("removes materialized files while leaving unrelated files alone", () => {
    materializeCodexPlugin({ spec: buildFixtureSpec(), outDir });

    const foreign = join(outDir, "foreign.txt");
    writeFileSync(foreign, "keep");

    const { removed } = unmaterializeCodexPlugin({ outDir });
    expect(removed).toContain(".codex-plugin/plugin.json");
    expect(removed).toContain("skills/gonk-memory/SKILL.md");
    expect(existsSync(foreign)).toBe(true);
    expect(existsSync(join(outDir, ".codex-plugin", "plugin.json"))).toBe(false);
  });

  it("reports a hook the default mapping leaves out, and refuses it in strict mode", () => {
    const outDir = mkdtempSync(join(tmpdir(), "codex-unplaced-"));
    mkdirSync(join(outDir, "dist"));
    writeFileSync(join(outDir, "dist", "hook-runner.mjs"), "");
    const spec = {
      id: "guard",
      description: "Guard",
      hooks: { before_tool: () => {}, session_start: () => {} },
    };
    const reported: string[] = [];
    const opts = { spec, outDir, onDiagnostic: (d: { message: string }) => reported.push(d.message) };
    materializeCodexPlugin(opts);
    expect(reported).toHaveLength(1);
    expect(reported[0]).toContain("'before_tool'");
    expect(() => materializeCodexPlugin({ ...opts, strict: true })).toThrow(/before_tool/);
    rmSync(outDir, { recursive: true, force: true });
  });
});
