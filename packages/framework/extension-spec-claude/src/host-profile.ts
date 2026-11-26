import type { HostCapabilityProfile } from "@gonk/extension-spec";

/** Claude's capability profile (GR-85 Half A).
 *
 *  - `enforcement: "enforcing"` — Claude Code's native hook protocol lets a
 *    hook veto `Stop`, `UserPromptSubmit`, and `PostToolUse` with top-level
 *    `{ decision: "block", reason? }` and gate `PreToolUse` with
 *    `hookSpecificOutput.permissionDecision` (`"allow" | "deny" | "ask"`).
 *    `runClaudeHook` supports both `ctx.block(reason)` and returned decisions
 *    while guarding `Stop` against `stop_hook_active` continuation loops.
 *  - `injectionModel: "scoped"` — injection is restricted to the mapped
 *    events in `CONTEXT_OUTPUT_EVENTS` (`SessionStart`, `Stop`,
 *    `UserPromptSubmit`, `PreToolUse`, `PostToolUse`), capped at
 *    `MAX_CLAUDE_HOOK_CONTEXT_CHARS`.
 *  - `commandSurface: "native"` — the materializer's `commands/*.md`
 *    files are Claude Code's own native plugin slash-command mechanism
 *    (see `materialize.ts` / `placement.ts`), alongside optional canonical
 *    `skills/<name>/SKILL.md` directories.
 *  - `scheduling: "none"` — no host-side cron/schedule primitive is
 *    materialized or consumed here.
 *  - `executionLocality: "out-of-process"` — each hook invocation spawns
 *    `gonk-claude-hook` or a plugin's bundled ESM `runClaudeHookCli` runner
 *    as a separate process. */
export const CLAUDE_HOST_PROFILE: HostCapabilityProfile = {
  host: "claude",
  enforcement: "enforcing",
  injectionModel: "scoped",
  commandSurface: "native",
  scheduling: "none",
  executionLocality: "out-of-process",
};
