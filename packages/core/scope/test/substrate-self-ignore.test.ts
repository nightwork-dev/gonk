import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ensureSubstrateDir, substrateDir } from "../src/index.ts";

let repo: string;

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" });
}

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "gonk-self-ignore-")));
  git("init", "-q");
  // The repository tracks authored files under .agents/ on purpose.
  mkdirSync(join(repo, ".agents"), { recursive: true });
  writeFileSync(join(repo, ".agents", "index.md"), "# index\n");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("a directory-tier substrate folder ignores itself in git", () => {
  it("state written in a repository leaves git status clean, and .agents/ stays tracked", () => {
    const watch = ensureSubstrateDir(substrateDir("directory", repo, "objective-watch"));
    writeFileSync(join(watch, "state.db"), "sqlite");
    mkdirSync(join(watch, "abc.lock"));
    writeFileSync(join(watch, "abc.lock", "pid"), "1");
    const db = ensureSubstrateDir(join(substrateDir("directory", repo, "gonk"), "directory"));
    writeFileSync(join(db, "state.db"), "sqlite");

    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(readFileSync(join(watch, ".gitignore"), "utf8")).toBe("*\n");

    // Authored files beside the substrate still show up.
    mkdirSync(join(repo, ".agents", "skills", "x"), { recursive: true });
    writeFileSync(join(repo, ".agents", "skills", "x", "SKILL.md"), "---\n");
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe("?? .agents/skills/x/SKILL.md\n");
  });

  it("keeps an existing .gitignore and never marks authored or legacy bare folders", () => {
    const memory = join(repo, ".agents", "memory");
    mkdirSync(memory, { recursive: true });
    writeFileSync(join(memory, ".gitignore"), "*.db\n");
    ensureSubstrateDir(memory);
    expect(readFileSync(join(memory, ".gitignore"), "utf8")).toBe("*.db\n");

    // A bare legacy <home>/memory resolves as the substrate dir, but it may be
    // authored content, so it gets no ignore file.
    const bare = join(repo, "notes", "memory");
    mkdirSync(bare, { recursive: true });
    ensureSubstrateDir(substrateDir("directory", join(repo, "notes"), "memory"));
    ensureSubstrateDir(join(repo, ".agents", "skills", "y"));
    writeFileSync(join(bare, "a.md"), "a\n");
    writeFileSync(join(repo, ".agents", "skills", "y", "SKILL.md"), "---\n");
    expect(git("status", "--porcelain", "--untracked-files=all")).toBe(
      "?? .agents/memory/.gitignore\n?? .agents/skills/y/SKILL.md\n?? notes/memory/a.md\n",
    );
  });
});
