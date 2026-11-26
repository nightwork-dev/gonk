#!/usr/bin/env node
/** General Claude Code hook dispatch binary.
 *
 *  Invoked by a materialized `hooks.json` as:
 *    gonk-claude-hook <specId> <specEvent>
 *  with the Claude hook payload on stdin and `CLAUDE_PLUGIN_ROOT` set to the
 *  plugin directory. It loads that plugin's bundled spec
 *  (`dist/hook-spec.mjs`, falling back to `.js` then `.cjs`), verifies
 *  `spec.id === specId`, runs the requested hook with stdout suppressed, and
 *  writes Claude's hook output JSON to stdout.
 *
 *  Fails soft: any error prints `{}` so a misconfigured hook never breaks the
 *  session. */

import { readStdinJson } from "@gonk/extension-spec/node";
import type { HookAuthority } from "@gonk/extension-spec/plugin";

import { dispatchClaudeHook } from "../run-hook.ts";

async function main(): Promise<void> {
  const specId = process.argv[2];
  const specEvent = process.argv[3];
  const authority = process.argv[4] as HookAuthority | undefined;
  const root = process.env.CLAUDE_PLUGIN_ROOT;
  if (!specId || !specEvent || !root) {
    process.stdout.write("{}");
    return;
  }

  const payload = await readStdinJson();

  try {
    const out = await dispatchClaudeHook({
      root,
      specId,
      specEvent,
      ...(authority !== undefined ? { authority } : {}),
      payload,
    });
    process.stdout.write(JSON.stringify(out));
  } catch (err) {
    process.stderr.write(
      `[gonk-claude-hook] ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`,
    );
    process.stdout.write("{}");
  }
}

void main();
