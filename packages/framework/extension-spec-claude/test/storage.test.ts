import { existsSync, mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { FsScopeStore } from "@gonk/scope";
import { acquireDefaultHostStorage } from "@gonk/store/host-storage";
import { acquirePiStorage } from "../../extension-spec-pi/src/storage.ts";

import { acquireClaudeStorage } from "../src/storage.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "gonk-claude-host-storage-"));
  roots.push(root);
  const homeRoot = join(root, "home");
  const cwd = join(root, "project");
  mkdirSync(cwd, { recursive: true });
  const env = { cwd, homeRoot, sessionId: "same-project" };
  return { env, scope: new FsScopeStore(env) };
}

describe("Claude host storage", () => {
  it("shares Pi's knowing memory file for the same home", () => {
    const { env } = fixture();
    const pi = acquirePiStorage({ consumer: "knowing", env });
    pi.source.kv("global").set("memory:k", { text: "from pi" });
    const claude = acquireClaudeStorage({ consumer: "knowing", env });
    expect(claude.source.kv("global")).toBe(pi.source.kv("global"));
    expect(claude.source.kv("global").get("memory:k")).toEqual({ text: "from pi" });
    claude.close();
    pi.close();
  });

  it("binds state to a scope when one is given", () => {
    const { env, scope } = fixture();
    const claude = acquireClaudeStorage({ consumer: "knowing", scope, env });
    claude.state.kv("notes").set("a", 1);
    expect(claude.state.kv("notes").get("a")).toBe(1);
    claude.close();
  });

  it("refuses a tier with no home", () => {
    const { env } = fixture();
    const claude = acquireClaudeStorage({ consumer: "knowing", env });
    expect(() => claude.source.kv("persona")).toThrow(/no configured home for tier 'persona'/);
    claude.close();
  });

  it("shares comms state with every host that uses the default policy", () => {
    const { env, scope } = fixture();
    const claude = acquireClaudeStorage({ consumer: "comms", scope, env, defaultTier: "global" });
    const peer = acquireDefaultHostStorage({ consumer: "comms", scope, env, defaultTier: "global" });
    claude.state.kv("global", "comms.test").set("ping", { from: "claude" });
    expect(peer.state.kv("global", "comms.test").get("ping")).toEqual({ from: "claude" });
    expect(existsSync(join(env.homeRoot, ".agents", "gonk", "global", "state.db"))).toBe(true);
    claude.close();
    peer.close();
  });
});
