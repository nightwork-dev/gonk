# @gonk/extension-spec-claude

Claude Code materializer, bundled ESM hook runtime, placement resolver, and host storage binding for `@gonk/extension-spec`. Translates either a legacy `ExtensionSpec` or a declarative `PluginSpec` (`@gonk/extension-spec/plugin`) into a Claude Code plugin tree on disk: `.claude-plugin/plugin.json`, `commands/*.md`, `skills/*/SKILL.md`, `hooks/hooks.json`, and `.mcp.json`.

## How Claude Code loads a gonk plugin

Use `resolveClaudePluginPlacement` (`@gonk/extension-spec-claude/placement`) to resolve the install root for user scope (`providerConfigRoot`, `CLAUDE_CONFIG_DIR`, `HOME/.claude`, or `~/.claude`) or project scope (`<workspaceRoot>/.claude/plugins/<pluginId>`), then call `materializeClaudePlugin`:

```ts
import {
  materializeClaudePlugin,
  resolveClaudePluginPlacement,
} from "@gonk/extension-spec-claude";

const placement = resolveClaudePluginPlacement({
  pluginId: "claude-memory",
  scope: "user",
});

const manifest = materializeClaudePlugin({
  spec, // ExtensionSpec or declarative PluginSpec
  outDir: placement.pluginDir,
  packageName: "@gonk/claude-memory",
  version: "1.2.3",
  hookRunnerPath: "./dist/hook-runner.mjs",
  mcpServerEntry: {
    command: "node",
    args: ["${CLAUDE_PLUGIN_ROOT}/dist/mcp-server.mjs"],
  },
});
```

## What gets written

| Path | Purpose |
|---|---|
| `.claude-plugin/plugin.json` | Plugin manifest (name, version, description, pointers) |
| `commands/<name>.md` | Slash command files with YAML frontmatter |
| `skills/<name>/SKILL.md` | Canonical `PluginSkillSource` directories or inline skills |
| `hooks/hooks.json` | Hook event → command dispatch table |
| `.mcp.json` | Stdio and/or Streamable HTTP MCP server entries |
| `.gonk-materialize.json` | Sidecar tracking the write set for idempotent sweeps |

## MCP servers (stdio + Streamable HTTP)

Both stdio entries (`{ command, args?, cwd?, env? }`) and Streamable HTTP entries (`{ transport: "http", url, headers?, bearerTokenEnvVar? }`) are supported via `mcpServerEntry`, `mcpServers`, or `PluginSpec.mcpServers`. `bearerTokenEnvVar` materializes into `headers.Authorization: "Bearer ${<VAR>}"` when no explicit `Authorization` header is set.

## Running hooks & enforcement

Plugins can either bundle an ESM runner at `dist/hook-runner.mjs` calling `runClaudeHookCli(specOrRuntime)` (`@gonk/extension-spec-claude/run-hook`, referenced via `hookRunnerPath: "./dist/hook-runner.mjs"`), or use the `gonk-claude-hook` CLI (which resolves `dist/hook-spec.mjs` → `dist/hook-spec.js` → `dist/hook-spec.cjs`).

- Verifies `spec.id === argv[2]` and `payload.hook_event_name` before running.
- Suppresses handler/module stdout and caps `additionalContext` at `MAX_CLAUDE_HOOK_CONTEXT_CHARS` (16,384).
- Supports enforcing decisions via `ctx.block(reason)` or returned `PortableHookResult`:
  - `PreToolUse`: `hookSpecificOutput.permissionDecision` (`"allow" | "deny" | "ask"`)
  - `Stop`, `UserPromptSubmit`, `PostToolUse`: top-level `{ decision: "block", reason? }` (with native `stop_hook_active` loop guard on `Stop`).

## Shared host storage

Import `acquireClaudeStorage` from `@gonk/extension-spec-claude/storage` (wrapping `acquireDefaultHostStorage`) so Claude Code shares Comms, jobs, memory, and persona state with Pi, Codex, and Antigravity independently of `CLAUDE_CONFIG_DIR`.
