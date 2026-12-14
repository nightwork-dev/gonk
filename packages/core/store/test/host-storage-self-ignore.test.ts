import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveTierHomes } from "@gonk/scope";

import { acquireHostStorage } from "../src/host-storage.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function root(prefix: string): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(path);
  return path;
}

describe("host storage in a repository", () => {
  it("a directory-tier database leaves git status clean", () => {
    const repo = root("gonk-host-storage-repo-");
    const home = root("gonk-host-storage-home-");
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const env = { cwd: repo, homeRoot: home };
    expect(resolveTierHomes(env).get("directory")).toBe(repo);

    const lease = acquireHostStorage({
      consumer: "memory",
      policy: { layout: { memory: "memory" } },
      env,
    });
    lease.source.kv("directory").set("k", { v: 1 });
    lease.close();

    expect(existsSync(join(repo, ".agents", "gonk", "directory", "state.db"))).toBe(true);
    expect(execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: repo, encoding: "utf8" })).toBe("");
  });
});
