# @gonk/extension-spec-codex

Codex materializer, bundled ESM hook runtime, placement resolver, and host storage binding for `@gonk/extension-spec`. It translates either an `ExtensionSpec` or a declarative `PluginSpec` (`@gonk/extension-spec/plugin`) into a Codex plugin tree on disk: `.codex-plugin/plugin.json`, optional `.mcp.json`, `skills/*/SKILL.md`, optional `hooks/hooks.json`, and `.gonk-materialize.json`.

## How Codex loads a gonk plugin

Use `resolveCodexPluginPlacement` (`@gonk/extension-spec-codex/placement`) to resolve the plugin install directory for user scope (`providerConfigRoot`, `CODEX_HOME`, shadow `HOME/.codex`, or `~/.codex`) or project scope (`<workspaceRoot>/.codex/plugins/<pluginId>`), then call `materializeCodexPlugin`:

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

The default mapping is deliberately narrow:

| Portable event | Codex event | Context contract |
|---|---|---|
| `session_start` | `SessionStart` (`startup\|resume\|clear\|compact\|fork`) | Deterministic instruction floor, capped at 16,384 characters |
| `before_provider_request` / `user_prompt_submit` | `UserPromptSubmit` | Side effects only by default; `action-context` is opt-in |
| `turn_complete` | `Stop` | Side effects only; runtime output is always `{}` |

Handler stdout (`console.log`, `console.info`, `console.debug`, `process.stdout.write`) is suppressed during evaluation and execution so Codex's JSON hook channel stays clean; stderr remains available for diagnostics.

## Shared host storage

Import `acquireCodexStorage` from `@gonk/extension-spec-codex/storage` (delegating to `acquireDefaultHostStorage` from `@gonk/store/host-storage`) so Codex sessions share Comms, jobs, memory, and persona state with Pi, Claude Code, and Antigravity independently of `CODEX_HOME`.
