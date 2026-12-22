# @gonk/extension-spec

## 0.14.0

### Minor Changes

- 9969839: Plugins for Claude Code, Codex and the new Antigravity package come from one `PluginSpec` (`@gonk/extension-spec/plugin`) and share the code that writes them. Each matches what its host does today.
  
  - Claude Code: `resolveClaudePluginPlacement` returns the `skills/<id>` folder that Claude Code loads plugins from. Verbs are written as skills instead of `commands/*.md`, and a custom `commandPlacement` returns `name` instead of `filename`. The plugin's name no longer includes the npm scope. `after_tool` also runs for failed calls. Context added at `turn_complete` is dropped, because it started another turn. `overwrite` now reaches the tool.
  - Codex: hooks can deny a call, rewrite its input, block a prompt or a result, and continue a turn. MCP headers are written as `http_headers`, which Codex reads. A symbolic link in the plugin folder is reported, because Codex then skips every hook. `SessionEnd` and `Interrupt` hooks get at most three seconds.
  - `PluginSpec.name` is a display name. `id` or `packageName` names the plugin.

### Patch Changes

- Updated dependencies [9969839]
  - @gonk/tool-registry@0.14.0
  - @gonk/scope@0.14.0
  - @gonk/utils@0.14.0

## 0.13.6

### Patch Changes

- Updated dependencies [1f6bd92]
  - @gonk/scope@0.13.6
  - @gonk/tool-registry@0.13.6

## 0.13.5

### Patch Changes

- Updated dependencies []:
  - @gonk/scope@0.13.5
  - @gonk/tool-registry@0.13.5

## 0.13.4

### Patch Changes

- Updated dependencies []:
  - @gonk/scope@0.13.4
  - @gonk/tool-registry@0.13.4

## 0.13.3

### Patch Changes

- Updated dependencies []:
  - @gonk/tool-registry@0.13.3
  - @gonk/scope@0.13.3

## 0.13.2

### Patch Changes

- Updated dependencies []:
  - @gonk/scope@0.13.2
  - @gonk/tool-registry@0.13.2

## 0.13.1

### Patch Changes

- Updated dependencies []:
  - @gonk/scope@0.13.1
  - @gonk/tool-registry@0.13.1

## 0.13.0

### Patch Changes

- Updated dependencies []:
  - @gonk/tool-registry@0.13.0
  - @gonk/scope@0.13.0

## 0.12.0

### Patch Changes

- Updated dependencies []:
  - @gonk/scope@0.12.0
  - @gonk/tool-registry@0.12.0

## 0.11.1

### Patch Changes

- Updated dependencies []:
  - @gonk/scope@0.11.1
  - @gonk/tool-registry@0.11.1

## 0.11.0

### Patch Changes

- Updated dependencies [[`a50ba89`](https://github.com/nightwork-dev/gonk/commit/a50ba89c440e57851696b236c90822e2381ecc18)]:
  - @gonk/scope@0.11.0
  - @gonk/tool-registry@0.11.0

## 0.8.0

### Patch Changes

- @gonk/scope@0.8.0
- @gonk/tool-registry@0.8.0

## 0.7.0

### Patch Changes

- Updated dependencies [5c47c3e]
  - @gonk/tool-registry@0.7.0
  - @gonk/scope@0.7.0

## 0.4.0

### Patch Changes

- Updated dependencies [[`92df856`](https://github.com/nightwork-dev/gonk/commit/92df8563b9907d54978376305f4ad9a642512d33), [`92df856`](https://github.com/nightwork-dev/gonk/commit/92df8563b9907d54978376305f4ad9a642512d33)]:
  - @gonk/tool-registry@0.4.0
  - @gonk/scope@0.4.0

## 0.3.1

### Patch Changes

- Updated dependencies [[`eb4179c`](https://github.com/nightwork-dev/gonk/commit/eb4179cc95ae14732ddc4ac66b398296ca31fdf0)]:
  - @gonk/scope@0.3.1
  - @gonk/tool-registry@0.3.1

## 0.3.0

### Patch Changes

- Updated dependencies []:
  - @gonk/scope@0.3.0
  - @gonk/tool-registry@0.3.0

## 0.2.0

### Patch Changes

- Updated dependencies [[`418a514`](https://github.com/nightwork-dev/gonk/commit/418a514eb67e3fb8dbde6927e9bb4b5f12a00776)]:
  - @gonk/tool-registry@0.2.0
  - @gonk/scope@0.2.0

## 0.1.0

### Patch Changes

- Updated dependencies [369b951]
- Updated dependencies [cd3152e]
- Updated dependencies [4c3e116]
  - @gonk/tool-registry@0.1.0
  - @gonk/scope@0.1.0

## 0.0.19

### Patch Changes

- Updated dependencies [cbfd6a4]
  - @gonk/scope@0.0.19
  - @gonk/tool-registry@0.0.19

## 0.0.12

### Patch Changes

- Updated dependencies []:
  - @gonk/tool-registry@0.0.12
  - @gonk/scope@0.0.12
