import type { HostCapabilityProfile } from "@gonk/extension-spec";
import type { HostHookEventDescriptor } from "@gonk/extension-spec/plugin";

import type { AntigravityHookEvent } from "./types.ts";

/** Antigravity's capability profile.
 *
 *  - `enforcement: "enforcing"` — `PreToolUse` supports `allow`/`deny`/`ask`/
 *    `force_ask` decisions and argument `overwrite`; `PreInvocation` and
 *    `PostInvocation` support `terminationBehavior` (`terminate` /
 *    `force_continue`); `Stop` supports `decision: "continue"`.
 *  - `injectionModel: "event-driven"` — `SessionStart`, `PreInvocation`, and
 *    `PostInvocation` accept `injectSteps` (`systemMessage` persists in the
 *    conversation trajectory across turns).
 *  - `commandSurface: "none"` — Antigravity plugins expose MCP tools,
 *    `skills/<name>/SKILL.md`, and `rules/`, not plugin-declared slash commands.
 *  - `scheduling: "none"` — plugins cannot declare manifest-level cron schedules
 *    (Antigravity's agent-level `schedule` tool is not a plugin manifest primitive).
 *  - `executionLocality: "out-of-process"` — hooks execute synchronously as
 *    `type: "command"` child processes with camelCase JSON stdin/stdout. */
export const ANTIGRAVITY_HOST_PROFILE: HostCapabilityProfile = {
  host: "antigravity",
  enforcement: "enforcing",
  injectionModel: "event-driven",
  commandSurface: "none",
  scheduling: "none",
  executionLocality: "out-of-process",
};

/** Native Antigravity hook event descriptors declaring cadence, persistence,
 *  matcher shape, and allowed privilege authorities. */
export const ANTIGRAVITY_HOOK_DESCRIPTORS: Readonly<
  Record<AntigravityHookEvent, HostHookEventDescriptor<AntigravityHookEvent>>
> = {
  SessionStart: {
    event: "SessionStart",
    cadence: "session-boundary",
    persistsInjection: true,
    supportedAuthorities: ["boundary-context", "side-effect"],
    usesMatcher: false,
  },
  PreInvocation: {
    event: "PreInvocation",
    cadence: "per-model-call",
    persistsInjection: true,
    supportedAuthorities: ["action-context", "enforcing", "side-effect"],
    usesMatcher: false,
  },
  PostInvocation: {
    event: "PostInvocation",
    cadence: "per-model-call",
    persistsInjection: true,
    supportedAuthorities: ["action-context", "enforcing", "side-effect"],
    usesMatcher: false,
  },
  PreToolUse: {
    event: "PreToolUse",
    cadence: "per-tool-call",
    persistsInjection: false,
    supportedAuthorities: ["enforcing", "side-effect"],
    usesMatcher: true,
  },
  PostToolUse: {
    event: "PostToolUse",
    cadence: "per-tool-call",
    persistsInjection: false,
    supportedAuthorities: ["side-effect"],
    usesMatcher: true,
  },
  Stop: {
    event: "Stop",
    cadence: "turn-end",
    persistsInjection: false,
    supportedAuthorities: ["enforcing", "side-effect"],
    usesMatcher: false,
  },
};
