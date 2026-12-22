import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";

import { acquireHostStorage } from "../src/host-storage.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function acquire(home: string) {
  return acquireHostStorage({
    consumer: "memory",
    policy: { layout: { memory: "memory" } },
    env: { cwd: home, homeRoot: home },
  });
}

const formatOf = (path: string): unknown => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return db.prepare("SELECT value FROM _mirk_meta WHERE key = 'schema_version'").get()?.["value"];
  } finally {
    db.close();
  }
};

describe("opening a host database an older Gonk wrote", () => {
  it("upgrades it, keeps its data, and leaves the original beside it", () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "gonk-format-upgrade-")));
    roots.push(home);
    const dir = join(home, ".agents", "gonk", "global");
    const path = join(dir, "state.db");
    mkdirSync(dir, { recursive: true });
    const old = new DatabaseSync(path);
    old.exec(readFileSync(new URL("./fixtures/format-2.sql", import.meta.url), "utf8"));
    old.close();

    const lease = acquire(home);
    expect(lease.source.kv("global").get("note")).toEqual({ by: "0.13.3" });
    expect(lease.source.kv("global").getById("items", "a")).toEqual({ id: "a", n: 1 });
    lease.close();

    const copies = () => readdirSync(dir).filter((name) => name.startsWith("state.db.before-format-4."));
    expect(copies()).toHaveLength(1);
    expect(formatOf(path)).toBe("4");
    expect(formatOf(join(dir, copies()[0]!))).toBe("2");

    acquire(home).source.kv("global");
    expect(copies()).toHaveLength(1);
  });
});
