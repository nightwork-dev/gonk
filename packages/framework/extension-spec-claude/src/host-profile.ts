import type { HostCapabilityProfile } from "@gonk/extension-spec";
import type { HostHookEventDescriptor } from "@gonk/extension-spec/plugin";

import type { ClaudeHookEvent } from "./types.ts";

/** Claude's capability profile (GR-85 Half A).
 *
 *  - `enforcement: "enforcing"` — Claude Code's native hook protocol lets a
 *    hook veto `Stop`, `UserPromptSubmit`, and `PostToolUse` with top-level
 *    `{ decision: "block", reason? }` and gate `PreToolUse` with
 *    `hookSpecificOutput.permissionDecision` (`"allow" | "deny" | "ask"`).
 *    `runClaudeHook` supports both `ctx.block(reason)` and returned decisions
 *    while guarding `Stop` against `stop_hook_active` continuation loops.
 *  - `injectionModel: "scoped"` — injection is restricted to the mapped
 *    events in `CLAUDE_HOOK_DESCRIPTORS`, validated per event authority, and
 *    capped at `MAX_CLAUDE_HOOK_CONTEXT_CHARS` without dropping enforcing
 *    decisions.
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

/** Native Claude Code hook event descriptors declaring cadence, matcher shape,
 *  and allowed privilege authorities per event. */
export const CLAUDE_HOOK_DESCRIPTORS: Readonly<
  Partial<Record<ClaudeHookEvent, HostHookEventDescriptor<ClaudeHookEvent>>>
> = {
  SessionStart: {
    event: "SessionStart",
    cadence: "session-boundary",
    persistsInjection: false,
    supportedAuthorities: ["boundary-context", "side-effect"],
    usesMatcher: true,
  },
  UserPromptSubmit: {
    event: "UserPromptSubmit",
    cadence: "per-user-turn",
    persistsInjection: false,
    supportedAuthorities: ["action-context", "enforcing", "side-effect"],
    usesMatcher: false,
  },
  PreToolUse: {
    event: "PreToolUse",
    cadence: "per-tool-call",
    persistsInjection: false,
    supportedAuthorities: ["action-context", "enforcing", "side-effect"],
    usesMatcher: true,
  },
  PostToolUse: {
    event: "PostToolUse",
    cadence: "per-tool-call",
    persistsInjection: false,
    supportedAuthorities: ["action-context", "enforcing", "side-effect"],
    usesMatcher: true,
  },
  Stop: {
    event: "Stop",
    cadence: "turn-end",
    persistsInjection: false,
    supportedAuthorities: ["action-context", "enforcing", "side-effect"],
    usesMatcher: false,
  },
  SessionEnd: {
    event: "SessionEnd",
    cadence: "session-end",
    persistsInjection: false,
    supportedAuthorities: ["side-effect"],
    usesMatcher: false,
  },
};
