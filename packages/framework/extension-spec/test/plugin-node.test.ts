import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  assertValidPluginId,
  finalizeMaterialization,
  joinAndCapContext,
  materializePluginSkills,
  PluginWriteBuffer,
  readMaterializationManifest,
  readPreviousWrittenPaths,
  renderSkillMarkdown,
  shellQuote,
  unmaterializeWithSidecar,
  withSuppressedHandlerStdout,
} from "../src/node.ts";
import { pluginSpecFromExtensionSpec } from "../src/plugin.ts";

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

describe("@gonk/extension-spec/plugin & /node", () => {
  it("lifts legacy ExtensionSpec into declarative PluginSpec", () => {
    const lifted = pluginSpecFromExtensionSpec({
      id: "comms",
      description: "Cross-harness messaging",
      defaultEnabled: false,
      hooks: { session_start: () => {}, turn_complete: () => {} },
    });
    expect(lifted.id).toBe("comms");
    expect(lifted.disabled).toBe(true);
    expect(lifted.hooks).toEqual([
      { event: "session_start", authority: "boundary-context" },
      { event: "turn_complete", authority: "side-effect" },
    ]);
  });

  it("validates kebab-case ids and quotes shell arguments safely", () => {
    expect(() => assertValidPluginId("gonk-comms")).not.toThrow();
    expect(() => assertValidPluginId("../escape")).toThrow();
    expect(shellQuote("a'b")).toBe("'a'\\''b'");
  });

  it("sweeps obsolete owned files without touching unmanaged files", () => {
    const outDir = makeTempDir("gonk-plugin-node-");
    mkdirSync(join(outDir, "dist"), { recursive: true });
    writeFileSync(join(outDir, "dist", "mcp-server.mjs"), "// consumer bundle\n");

    const ownership = {
      ownedDirs: new Set(["skills"]),
      ownedRootFiles: new Set(["plugin.json", "hooks.json"]),
    };

    const buf1 = new PluginWriteBuffer(outDir);
    buf1.writeJson("plugin.json", { name: "demo" });
    buf1.writeJson("hooks.json", {});
    buf1.writeText("skills/old-skill/SKILL.md", renderSkillMarkdown({ name: "old-skill", description: "old", body: "body" }));
    finalizeMaterialization({
      pluginRoot: outDir,
      specId: "demo",
      packageName: "@gonk/demo",
      buffer: buf1,
      previous: readPreviousWrittenPaths(outDir),
      ownership,
    });

    expect(existsSync(join(outDir, "skills/old-skill/SKILL.md"))).toBe(true);
    expect(readMaterializationManifest(outDir)?.specId).toBe("demo");

    // Re-materialize without hooks.json or old-skill
    const buf2 = new PluginWriteBuffer(outDir);
    buf2.writeJson("plugin.json", { name: "demo" });
    finalizeMaterialization({
      pluginRoot: outDir,
      specId: "demo",
      packageName: "@gonk/demo",
      buffer: buf2,
      previous: readPreviousWrittenPaths(outDir),
      ownership,
    });

    expect(existsSync(join(outDir, "hooks.json"))).toBe(false);
    expect(existsSync(join(outDir, "skills/old-skill/SKILL.md"))).toBe(false);
    expect(existsSync(join(outDir, "dist", "mcp-server.mjs"))).toBe(true);

    const { removed } = unmaterializeWithSidecar({ outDir, ownedDirs: ownership.ownedDirs });
    expect(removed).toContain("plugin.json");
    expect(existsSync(join(outDir, "dist", "mcp-server.mjs"))).toBe(true);
  });

  it("copies canonical skill directories verbatim and rejects symlinks", () => {
    const srcRoot = makeTempDir("gonk-skill-src-");
    const skillDir = join(srcRoot, "gonk-comms");
    mkdirSync(join(skillDir, "references"), { recursive: true });
    writeFileSync(join(skillDir, "SKILL.md"), "---\nname: gonk-comms\ndescription: Comms\n---\n# Comms\n");
    writeFileSync(join(skillDir, "references", "guide.md"), "Guide\n");

    const outDir = makeTempDir("gonk-skill-out-");
    const buf = new PluginWriteBuffer(outDir);
    materializePluginSkills(buf, [{ kind: "directory", dir: skillDir }]);

    expect(readFileSync(join(outDir, "skills/gonk-comms/SKILL.md"), "utf8")).toContain("# Comms");
    expect(readFileSync(join(outDir, "skills/gonk-comms/references/guide.md"), "utf8")).toBe("Guide\n");

    // Symlink inside skill directory is rejected
    const badSkill = join(srcRoot, "bad-skill");
    mkdirSync(badSkill, { recursive: true });
    writeFileSync(join(badSkill, "SKILL.md"), "---\nname: bad-skill\n---\n");
    symlinkSync(join(skillDir, "SKILL.md"), join(badSkill, "link.md"));
    expect(() =>
      materializePluginSkills(new PluginWriteBuffer(outDir), [{ kind: "directory", dir: badSkill }]),
    ).toThrow(/Symlinks/);
  });

  it("suppresses handler stdout and enforces context size cap", async () => {
    const writes: string[] = [];
    const origWrite = process.stdout.write;
    process.stdout.write = ((chunk: unknown) => {
      writes.push(String(chunk));
      return true;
    }) as typeof process.stdout.write;
    try {
      await withSuppressedHandlerStdout(() => {
        console.log("leaked log");
        process.stdout.write("leaked write");
      });
    } finally {
      process.stdout.write = origWrite;
    }
    expect(writes).toEqual([]);

    expect(joinAndCapContext(["  hello ", "", "world"], 100)).toBe("hello\n\nworld");
    expect(() => joinAndCapContext(["123456"], 5)).toThrow(/exceeds 5 characters/);
  });
});
