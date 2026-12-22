#!/usr/bin/env node
/** Self-contained ESM launcher copied into `hooks/gonk-codex-hook.mjs` only
 *  for legacy Codex plugins that ship `dist/hook-spec.{mjs,js,cjs}` instead of
 *  a bundled `dist/hook-runner.mjs`. Compiled as a normal TypeScript bundle by
 *  tsup — zero `fn.toString()` codegen and no `minify: false` workaround. */

import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { readStdinJson } from "@gonk/extension-spec/node";

import { dispatchCodexHook } from "./run-hook.ts";
import type { CodexHookPlacementAuthorization } from "./types.ts";

async function main(): Promise<void> {
  const specId = process.argv[2];
  const specEvent = process.argv[3];
  const placementKind = process.argv[4];
  const codexEvent = process.argv[5];
  const root =
    process.env.PLUGIN_ROOT ||
    process.env.CLAUDE_PLUGIN_ROOT ||
    dirname(dirname(fileURLToPath(import.meta.url)));

  if (!specId || !specEvent || !placementKind || !codexEvent || !root) {
    process.stdout.write("{}");
    return;
  }

  const payload = await readStdinJson();

  try {
    const out = await dispatchCodexHook({
      root,
      specId,
      specEvent,
      placement: { kind: placementKind, event: codexEvent } as CodexHookPlacementAuthorization,
      payload,
    });
    process.stdout.write(JSON.stringify(out));
  } catch (error) {
    process.stderr.write(
      `[gonk-codex-hook] ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`,
    );
    process.stdout.write("{}");
  }
}

void main();
