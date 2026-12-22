# @gonk/tool-registry-pi-durable

## 0.14.0

### Minor Changes

- 9969839: `@gonk/tool-registry-pi-durable` is new. It runs a Gonk registry inside a pi-durable harness, where a session continues after its process dies. The Pi adapter is tested against Pi 1.11.0 and offers a tool's schema when it is attached to `input`. `toAgentTool` now requires `auth`, and `security` or `registry`, so a call cannot skip Gonk's checks. `@gonk/tool-registry` exports `describeToolForModel` and `renderToolContent`, which the adapters share.

### Patch Changes

- Updated dependencies [9969839]
  - @gonk/tool-registry@0.14.0
  - @gonk/tool-orchestrator@0.14.0
  - @gonk/auth@0.14.0
  - @gonk/scope@0.14.0
