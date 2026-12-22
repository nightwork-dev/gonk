import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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

    const { removed } = unmaterializeWithSidecar({ outDir, ownership });
    expect(removed).toContain("plugin.json");
    expect(existsSync(join(outDir, "dist", "mcp-server.mjs"))).toBe(true);
  });

  it("stages writes in memory so errors never leave partial updates on disk, and blocks symlink escapes", () => {
    const outDir = makeTempDir("gonk-staged-");
    const ownership = {
      ownedDirs: new Set(["skills"]),
      ownedRootFiles: new Set(["plugin.json"]),
    };

    const initial = new PluginWriteBuffer(outDir);
    initial.writeJson("plugin.json", { name: "v1" });
    finalizeMaterialization({
      pluginRoot: outDir,
      specId: "demo",
      packageName: "@gonk/demo",
      buffer: initial,
      previous: readPreviousWrittenPaths(outDir),
      ownership,
    });

    // Attempt a failing update (missing skill dir): disk must remain untouched at v1
    const failed = new PluginWriteBuffer(outDir);
    failed.writeJson("plugin.json", { name: "v2" });
    expect(() =>
      materializePluginSkills(failed, [{ kind: "directory", dir: join(outDir, "does-not-exist") }]),
    ).toThrow();
    expect(JSON.parse(readFileSync(join(outDir, "plugin.json"), "utf8"))).toEqual({ name: "v1" });

    // Symlinked directory inside pluginRoot must be rejected on write and unmaterialize
    const outside = makeTempDir("gonk-outside-");
    const victimFile = join(outside, "victim.txt");
    writeFileSync(victimFile, "untouched");
    symlinkSync(outside, join(outDir, "skills"));

    const symlinkBuf = new PluginWriteBuffer(outDir);
    symlinkBuf.writeText("skills/x/SKILL.md", "pwned");
    expect(() => symlinkBuf.flush()).toThrow(/symbolic link/);
    expect(readFileSync(victimFile, "utf8")).toBe("untouched");

    // Tampered sidecar listing an unowned file must not be deleted by unmaterializeWithSidecar
    const keepFile = join(outDir, "keep-me.txt");
    writeFileSync(keepFile, "important");
    const sidecarPath = join(outDir, ".gonk-materialize.json");
    const sidecar = JSON.parse(readFileSync(sidecarPath, "utf8")) as { written: string[] };
    sidecar.written.push("keep-me.txt", "skills/victim.txt");
    writeFileSync(sidecarPath, JSON.stringify(sidecar));

    unmaterializeWithSidecar({ outDir, ownership });
    expect(existsSync(keepFile)).toBe(true);
    expect(existsSync(victimFile)).toBe(true);
  });

  it("rejects file-vs-directory collisions before mutating disk and rolls back mid-flush write errors", () => {
    const outDir = makeTempDir("gonk-atomic-flush-");
    const ownership = {
      ownedDirs: new Set(["skills"]),
      ownedRootFiles: new Set(["plugin.json"]),
    };

    const v1 = new PluginWriteBuffer(outDir);
    v1.writeJson("plugin.json", { name: "v1" });
    finalizeMaterialization({
      pluginRoot: outDir,
      specId: "demo",
      packageName: "@gonk/demo",
      buffer: v1,
      previous: readPreviousWrittenPaths(outDir),
      ownership,
    });
    const sidecarBefore = readFileSync(join(outDir, ".gonk-materialize.json"), "utf8");

    // 1. Existing regular file named `skills` blocks creating `skills/foo/SKILL.md`.
    //    `plugin.json` and `.gonk-materialize.json` must remain completely untouched at v1.
    writeFileSync(join(outDir, "skills"), "not-a-directory", "utf8");

    const v2 = new PluginWriteBuffer(outDir);
    v2.writeJson("plugin.json", { name: "v2" });
    v2.writeText("skills/foo/SKILL.md", renderSkillMarkdown({ name: "foo", description: "Foo", body: "body" }));
    expect(() =>
      finalizeMaterialization({
        pluginRoot: outDir,
        specId: "demo",
        packageName: "@gonk/demo",
        buffer: v2,
        previous: readPreviousWrittenPaths(outDir),
        ownership,
      }),
    ).toThrow(/non-directory/);

    expect(JSON.parse(readFileSync(join(outDir, "plugin.json"), "utf8"))).toEqual({ name: "v1" });
    expect(readFileSync(join(outDir, ".gonk-materialize.json"), "utf8")).toBe(sidecarBefore);
    expect(readFileSync(join(outDir, "skills"), "utf8")).toBe("not-a-directory");

    // 2. Dangling symlink at a target path must also be rejected before any writes.
    rmSync(join(outDir, "skills"));
    const outsideNonexistent = join(makeTempDir("gonk-dangling-"), "created-outside.txt");
    symlinkSync(outsideNonexistent, join(outDir, "dangling.txt"));

    const danglingBuf = new PluginWriteBuffer(outDir);
    danglingBuf.writeJson("plugin.json", { name: "v2-dangling" });
    danglingBuf.writeText("dangling.txt", "should-not-write");
    expect(() => danglingBuf.flush()).toThrow(/symbolic link/);
    expect(existsSync(outsideNonexistent)).toBe(false);
    expect(JSON.parse(readFileSync(join(outDir, "plugin.json"), "utf8"))).toEqual({ name: "v1" });
    rmSync(join(outDir, "dangling.txt"));

    // 3. Mid-flush write failure (read-only target subdirectory) rolls back earlier writes.
    if (process.getuid?.() !== 0) {
      const roSubdir = join(outDir, "skills", "locked");
      mkdirSync(roSubdir, { recursive: true });
      chmodSync(roSubdir, 0o555);
      try {
        const v3 = new PluginWriteBuffer(outDir);
        v3.writeJson("plugin.json", { name: "v3" });
        v3.writeText("skills/locked/SKILL.md", "cannot write here");
        expect(() =>
          finalizeMaterialization({
            pluginRoot: outDir,
            specId: "demo",
            packageName: "@gonk/demo",
            buffer: v3,
            previous: readPreviousWrittenPaths(outDir),
            ownership,
          }),
        ).toThrow();

        expect(JSON.parse(readFileSync(join(outDir, "plugin.json"), "utf8"))).toEqual({ name: "v1" });
        expect(readFileSync(join(outDir, ".gonk-materialize.json"), "utf8")).toBe(sidecarBefore);
      } finally {
        chmodSync(roSubdir, 0o755);
      }
    }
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
    buf.flush();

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

  it("keeps a file after a rename that only changes case", () => {
    const pluginRoot = makeTempDir("case-rename-");
    const write = (file: string) => {
      const previous = readPreviousWrittenPaths(pluginRoot);
      const buffer = new PluginWriteBuffer(pluginRoot);
      buffer.writeText(join("skills", file), file);
      finalizeMaterialization({
        pluginRoot,
        specId: "s",
        packageName: "s",
        buffer,
        previous,
        ownership: { ownedDirs: new Set(["skills"]), ownedRootFiles: new Set() },
      });
    };
    write("Ref.md");
    write("ref.md");
    expect(readFileSync(join(pluginRoot, "skills", "ref.md"), "utf8")).toBe("ref.md");
  });

  it("quotes a description that YAML would cut short or read as another type", () => {
    const line = (description: string) =>
      renderSkillMarkdown({ name: "s", description, body: "" }).split("\n")[2];
    for (const text of ["Fix issue #123", "42", "null", "yes", "Note: read", "ends with:"]) {
      expect(line(text)).toBe(`description: ${JSON.stringify(text)}`);
    }
    expect(line("Send a message, then wait.")).toBe("description: Send a message, then wait.");
  });
});
