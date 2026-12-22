# @gonk/extension-spec-codex

Codex materializer, bundled ESM hook runtime, placement resolver, and host storage binding for `@gonk/extension-spec`. It translates either an `ExtensionSpec` or a declarative `PluginSpec` (`@gonk/extension-spec/plugin`) into a Codex plugin tree on disk: `.codex-plugin/plugin.json`, optional `.mcp.json`, `skills/*/SKILL.md`, optional `hooks/hooks.json`, and `.gonk-materialize.json`.

```sh
npm install @gonk/extension-spec-codex @gonk/extension-spec
```

## How Codex loads a gonk plugin

Use `resolveCodexPluginPlacement` (`@gonk/extension-spec-codex/placement`) to resolve where to write the plugin, for user scope (`providerConfigRoot`, `CODEX_HOME`, shadow `HOME/.codex`, or `~/.codex`) or project scope (`<workspaceRoot>/.codex/plugins/<pluginId>`), then call `materializeCodexPlugin`. Writing the folder does not install it: list it in a marketplace file, then run `codex plugin add <name>@<marketplace>`, and review its hooks with `/hooks`. Ship a folder without symbolic links, because Codex skips every hook of a plugin that holds one. The materializer warns with `SYMLINK_DISABLES_HOOKS`.


```ts
import {
  materializeCodexPlugin,
  resolveCodexPluginPlacement,
} from "@gonk/extension-spec-codex";

const placement = resolveCodexPluginPlacement({
  pluginId: "codex-memory",
  scope: "user",
});

const manifest = materializeCodexPlugin({
  spec, // ExtensionSpec or declarative PluginSpec
  outDir: placement.pluginDir,
  packageName: "@gonk/codex-memory",
  version: "1.2.3",
  mcpServerEntry: {
    command: "node",
    args: ["./dist/mcp-server.js"],
    cwd: ".",
  },
});
```

`author` and `interface.developerName` are opt-in via caller options (`author`, `manifest.author`, `interface.developerName`) or `PluginSpec.author`.

## What gets written

| Path | Purpose |
|---|---|
| `.codex-plugin/plugin.json` | Plugin manifest and interface metadata |
| `.mcp.json` | Stdio or Streamable HTTP MCP server entry(s) |
| `skills/<name>/SKILL.md` | Canonical `PluginSkillSource` directories or inline Codex skills |
| `hooks/hooks.json` | Cache-safe lifecycle dispatch referencing `$PLUGIN_ROOT/dist/hook-runner.mjs` |
| `.gonk-materialize.json` | Sidecar tracking the write set for idempotent sweeps |

## Hook convention and bundled ESM runner

Plugins that use hooks bundle an ESM entrypoint at `dist/hook-runner.mjs` calling `runCodexHookCli(specOrRuntime)` from `@gonk/extension-spec-codex/run-hook`:

```ts
import { runCodexHookCli } from "@gonk/extension-spec-codex/run-hook";

await runCodexHookCli(runtime); // PluginHookRuntime or ExtensionSpec (or factory)
```

Materialization checks that `dist/hook-runner.mjs` (or an explicit `hookRunnerPath` / `$PLUGIN_ROOT`-anchored `hookDispatchBinary`) exists before activating `hooks/hooks.json`. For legacy packages using `gonk-codex-hook` / `dispatchCodexHook`, `resolveCodexHookSpecPath` resolves `dist/hook-spec.mjs` → `dist/hook-spec.js` → `dist/hook-spec.cjs`.

The default mapping of an `ExtensionSpec` is deliberately narrow:

| Portable event | Codex event | Context contract |
|---|---|---|
| `session_start` | `SessionStart` (`startup\|resume\|clear\|compact\|fork`) | Deterministic instruction floor, capped at 16,384 characters |
| `before_provider_request` / `user_prompt_submit` | `UserPromptSubmit` | Side effects only by default; `action-context` is opt-in |
| `turn_complete` | `Stop` | Side effects only; runtime output is always `{}` |

A `PluginSpec` can also bind `enforcing` hooks. The handler returns a decision:

| Codex event | `deny` | `allow` with `overwrite` | `ask` | `continue` |
|---|---|---|---|---|
| `PreToolUse` | refuses the call | rewrites the tool's input | refuses the call | nothing |
| `UserPromptSubmit` | blocks the prompt | nothing | blocks the prompt | nothing |
| `PostToolUse` | blocks the result | nothing | nothing | nothing |
| `Stop` | nothing | nothing | nothing | keeps the turn going, once |

A plain `allow` leaves the decision to Codex. A Codex hook cannot ask, so `ask` refuses. `SessionEnd` hooks get at most three seconds.

Handler stdout (`console.log`, `console.info`, `console.debug`, `process.stdout.write`) is suppressed during evaluation and execution so Codex's JSON hook channel stays clean; stderr remains available for diagnostics.

## Shared host storage

Import `acquireCodexStorage` from `@gonk/extension-spec-codex/storage` (delegating to `acquireDefaultHostStorage` from `@gonk/store/host-storage`) so Codex sessions share Comms, jobs, memory, and persona state with Pi, Claude Code, and Antigravity independently of `CODEX_HOME`.
