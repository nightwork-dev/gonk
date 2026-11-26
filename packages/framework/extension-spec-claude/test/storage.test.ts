import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FsScopeStore } from "@gonk/scope";
import { acquireDefaultHostStorage } from "@gonk/store/host-storage";

import { acquireClaudeStorage } from "../src/storage.ts";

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

describe("acquireClaudeStorage", () => {
  it("shares the same comms state store as acquireDefaultHostStorage inside isolated homeRoot", () => {
    const home = makeTempDir("claude-home-");
    const env = { cwd: home, homeRoot: home, sessionId: "claude:sess-1" };
    const scope = new FsScopeStore(env);

    const claudeLease = acquireClaudeStorage({
      consumer: "comms",
      scope,
      env,
      defaultTier: "global",
    });
    const peerLease = acquireDefaultHostStorage({
      consumer: "comms",
      scope,
      env,
      defaultTier: "global",
    });

    try {
      claudeLease.state.kv("global", "comms.test").set("ping", { from: "claude" });
      expect(peerLease.state.kv("global", "comms.test").get("ping")).toEqual({
        from: "claude",
      });
      expect(existsSync(join(home, ".agents", "gonk", "global", "state.db"))).toBe(true);
    } finally {
      claudeLease.close();
      peerLease.close();
    }
  });
});
