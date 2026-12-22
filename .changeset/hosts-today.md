---
"@gonk/extension-spec": minor
"@gonk/extension-spec-claude": minor
"@gonk/extension-spec-codex": minor
"@gonk/extension-spec-antigravity": minor
---

Plugins for Claude Code, Codex and the new Antigravity package come from one `PluginSpec` (`@gonk/extension-spec/plugin`) and share the code that writes them. Each matches what its host does today.

- Claude Code: `resolveClaudePluginPlacement` returns the `skills/<id>` folder that Claude Code loads plugins from. Verbs are written as skills instead of `commands/*.md`, and a custom `commandPlacement` returns `name` instead of `filename`. The plugin's name no longer includes the npm scope. `after_tool` also runs for failed calls. Context added at `turn_complete` is dropped, because it started another turn. `overwrite` now reaches the tool.
- Codex: hooks can deny a call, rewrite its input, block a prompt or a result, and continue a turn. MCP headers are written as `http_headers`, which Codex reads. A symbolic link in the plugin folder is reported, because Codex then skips every hook. `SessionEnd` and `Interrupt` hooks get at most three seconds.
- `PluginSpec.name` is a display name. `id` or `packageName` names the plugin.
