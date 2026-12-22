# `@gonk/extension-spec-antigravity`

Antigravity host adapter for `@gonk/extension-spec` — materializes a declarative `PluginSpec` into Antigravity's native root-level plugin layout, runs bundled ESM lifecycle hooks with camelCase stdin/stdout translation, resolves conversation/workspace identity across hooks and MCP, and binds shared Gonk host storage.

```sh
npm install @gonk/extension-spec-antigravity @gonk/extension-spec
```

## What it materializes

Native Antigravity plugins place `plugin.json`, `mcp_config.json`, and `hooks.json` directly at the plugin root:

```text
<pluginDir>/
├── plugin.json               # manifest
├── mcp_config.json           # stdio and/or Streamable HTTP MCP servers
├── hooks.json                # named hook group (flat turn events + matcher tool groups)
├── rules/AGENTS.md           # optional rules
├── skills/<name>/SKILL.md    # canonical skill bundles
└── .gonk-materialize.json    # deterministic sweep sidecar
```

`PluginSpec.id` is the plugin's name and `PluginSpec.name` its display name. Check a
result with `agy plugin validate --strict <pluginDir>`.

## Subpaths

- `.` — full surface (`materializeAntigravityPlugin`, `runAntigravityHook`, `resolveAntigravityPluginPlacement`, `resolveAntigravityConversationIdentity`, `ANTIGRAVITY_HOST_PROFILE`, `acquireAntigravityStorage`)
- `./materialize` — plugin tree materializer + sidecar sweep
- `./placement` — provider-specific placement (`GEMINI_HOME`, isolated T3 profile, or workspace `.agents/plugins/`) and portable hook binding diagnostics
- `./identity` — workspace & `conversationId` resolution shared between hooks and MCP
- `./run-hook` — bundled ESM hook runner, authority clamping, stdout suppression, and adapter-owned `Stop` loop guard
- `./storage` — host-owned storage lease over `@gonk/store/host-storage`'s shared default policy
