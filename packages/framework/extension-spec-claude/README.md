# @gonk/extension-spec-claude

Claude Code materializer, bundled ESM hook runtime, placement resolver, and host storage binding for `@gonk/extension-spec`. Translates either a legacy `ExtensionSpec` or a declarative `PluginSpec` (`@gonk/extension-spec/plugin`) into a Claude Code plugin tree on disk: `.claude-plugin/plugin.json`, `skills/*/SKILL.md`, `hooks/hooks.json`, and `.mcp.json`.

```sh
npm install @gonk/extension-spec-claude @gonk/extension-spec
```

## How Claude Code loads a gonk plugin

Use `resolveClaudePluginPlacement` (`@gonk/extension-spec-claude/placement`) to find the folder Claude Code loads a plugin from, then call `materializeClaudePlugin`. For user scope it is `skills/<pluginId>` under `providerConfigRoot`, `CLAUDE_CONFIG_DIR`, `HOME/.claude` or `~/.claude`. For project scope it is `<workspaceRoot>/.claude/skills/<pluginId>`. Claude Code finds the plugin there at its next start, with no marketplace or install step. A marketplace can also point at any generated folder.

```ts
import {
  materializeClaudePlugin,
  resolveClaudePluginPlacement,
} from "@gonk/extension-spec-claude";

const placement = resolveClaudePluginPlacement({
  pluginId: "gonk-memory",
  scope: "user",
});

const manifest = materializeClaudePlugin({
  spec, // ExtensionSpec or declarative PluginSpec
  outDir: placement.pluginDir,
  packageName: "gonk-memory",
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
| `skills/<name>/SKILL.md` | One skill per verb, run as `/<plugin>:<name>`, and canonical `PluginSkillSource` directories or inline skills |
| `hooks/hooks.json` | Hook event → command dispatch table |
| `.mcp.json` | Stdio and/or Streamable HTTP MCP server entries |
| `.gonk-materialize.json` | Sidecar tracking the write set for idempotent sweeps |

## MCP servers (stdio + Streamable HTTP)

Both stdio entries (`{ command, args?, cwd?, env? }`) and Streamable HTTP entries (`{ transport: "http", url, headers?, bearerTokenEnvVar? }`) are supported via `mcpServerEntry`, `mcpServers`, or `PluginSpec.mcpServers`. `bearerTokenEnvVar` materializes into `headers.Authorization: "Bearer ${<VAR>}"` when no explicit `Authorization` header is set.

## Running hooks & enforcement

Plugins can either bundle an ESM runner at `dist/hook-runner.mjs` calling `runClaudeHookCli(specOrRuntime)` (`@gonk/extension-spec-claude/run-hook`, used when the file exists; `hookRunnerPath` names another one), or use the `gonk-claude-hook` CLI, which has to be on `PATH` (it resolves `dist/hook-spec.mjs` → `dist/hook-spec.js` → `dist/hook-spec.cjs`).

- Verifies `spec.id === argv[2]` and `payload.hook_event_name` before running.
- `after_tool` runs for calls that work and calls that fail; `ctx.toolError` holds the error of a failed one.
- Context injected at `turn_complete` is dropped, because Claude Code would start another turn. Return `{ decision: "continue", reason }` to ask for one.
- Suppresses handler/module stdout and caps `additionalContext` at `MAX_CLAUDE_HOOK_CONTEXT_CHARS` (16,384).
- Supports enforcing decisions via `ctx.block(reason)` or returned `PortableHookResult`:
  - `PreToolUse`: `hookSpecificOutput.permissionDecision` (`"allow" | "deny" | "ask"`). `allow` skips the prompt the user would have seen; return nothing to have no opinion. `overwrite` is merged into the tool's input
  - `Stop`, `UserPromptSubmit`, `PostToolUse`: top-level `{ decision: "block", reason? }` (with native `stop_hook_active` loop guard on `Stop`).

The plugin's name is `packageName` without its npm scope, or the spec's `id`. `claude plugin validate` refuses names that start with `claude-` or `anthropic-`, and the materializer reports those as `RESERVED_PLUGIN_NAME`.

## Shared host storage

Import `acquireClaudeStorage` from `@gonk/extension-spec-claude/storage` (wrapping `acquireDefaultHostStorage`) so Claude Code shares Comms, jobs, memory, and persona state with Pi, Codex, and Antigravity independently of `CLAUDE_CONFIG_DIR`.
