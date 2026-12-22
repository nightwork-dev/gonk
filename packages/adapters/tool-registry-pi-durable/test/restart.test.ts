import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SESSION = fileURLToPath(new URL("./fixtures/session.ts", import.meta.url));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "gonk-durable-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Runs one process on the session, killing it as soon as the tool has started
 *  when `mode` is "hang". */
function run(tool: string, mode: "hang" | "work"): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = [SESSION, join(dir, "session.sqlite"), tool, mode];
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (mode === "hang" && out.includes("run ")) child.kill("SIGKILL");
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      if (code === 0 || signal === "SIGKILL") resolve(out);
      else reject(new Error(err));
    });
  });
}

describe("a session killed inside a Gonk tool call", () => {
  it("runs an idempotent tool again under the same task ID and finishes the answer", async () => {
    const before = await run("lookup", "hang");
    const after = await run("lookup", "work");
    expect(before).toMatch(/^run lookup \S+\n$/);
    expect(after.split("\n")[0]).toBe(before.trim());
    expect(after).toContain("settled done");
    expect(after).toContain("model saw");
    expect(after).toContain("lookup done");
  });

  it("does not run any other tool twice, and tells the model it was interrupted", async () => {
    expect(await run("charge", "hang")).toContain("run charge");
    const after = await run("charge", "work");
    expect(after).not.toContain("run charge");
    expect(after).toContain("settled done");
    expect(after).toMatch(/interrupted/i);
  });
});
