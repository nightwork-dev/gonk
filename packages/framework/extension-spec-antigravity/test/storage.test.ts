import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FsScopeStore } from "@gonk/scope";
import { acquireDefaultHostStorage } from "@gonk/store/host-storage";

import { acquireAntigravityStorage } from "../src/storage.ts";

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

describe("acquireAntigravityStorage", () => {
  it("shares the same comms state store as the default host storage policy", () => {
    const home = makeTempDir("agy-home-");
    const env = { cwd: home, globalHome: home, sessionId: "antigravity:conv-1" };
    const scope = new FsScopeStore(env);

    const agyLease = acquireAntigravityStorage({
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
      agyLease.state.kv("global", "comms.test").set("ping", { from: "antigravity" });
      expect(peerLease.state.kv("global", "comms.test").get("ping")).toEqual({
        from: "antigravity",
      });
    } finally {
      agyLease.close();
      peerLease.close();
    }
  });
});
