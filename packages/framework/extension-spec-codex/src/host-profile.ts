import type { HostCapabilityProfile } from "@gonk/extension-spec";

/** Codex's capability profile (GR-85 Half A).
 *
 *  - `enforcement: "enforcing"` — a hook can refuse a tool call, a prompt or a
 *    tool result, rewrite a tool's input, and keep a turn going. It cannot ask
 *    the user, and Codex runs no hook for its hosted tools (web search).
 *  - `injectionModel: "scoped"` — the default placement emits context only
 *    at `SessionStart`; `PreToolUse`, `PostToolUse` and `UserPromptSubmit` context requires
 *    an explicit `action-context` placement. Every context output is bound to
 *    the exact event encoded in the materialized command.
 *  - `commandSurface: "none"` — Codex plugins here expose verbs as
 *    `skills/*\/SKILL.md`, run as `$<plugin>:<skill>`. The model's skill list
 *    holds names only, so a skill's name has to say what it does.
 *  - `scheduling: "none"` — no host-side cron/schedule primitive is
 *    materialized or consumed here.
 *  - `executionLocality: "out-of-process"` — each hook invocation spawns
 *    the plugin's bundled ESM `dist/hook-runner.mjs` runner as a separate
 *    process (`runCodexHookCli`). */
export const CODEX_HOST_PROFILE: HostCapabilityProfile = {
  host: "codex",
  enforcement: "enforcing",
  injectionModel: "scoped",
  commandSurface: "none",
  scheduling: "none",
  executionLocality: "out-of-process",
};
