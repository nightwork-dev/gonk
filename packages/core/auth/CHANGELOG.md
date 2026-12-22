# @gonk/auth

## 0.14.0

No changes in this release.

## 0.13.6

No changes in this release.

## 0.13.5

No changes in this release.

## 0.13.4

No changes in this release.

## 0.13.3

No changes in this release.

## 0.13.2

### Patch Changes

- Rewrite the README for a developer who meets the package for the first time: what it is, how it fits with the other `@gonk/*` packages, how to install it, the shortest real first use, then the main features. Correct README claims that no longer matched the code. Remove internal notes from source comments, which ship in the sourcemaps. The README and comment changes do not change code behaviour.

## 0.13.1

No changes in this release.

## 0.13.0

No changes in this release.

## 0.12.0

No changes in this release.

## 0.11.1

No changes in this release.

## 0.11.0

No changes in this release.

## 0.8.0

## 0.7.0

## 0.4.0

## 0.3.1

## 0.3.0

## 0.2.0

### Patch Changes

- [`418a514`](https://github.com/nightwork-dev/gonk/commit/418a514eb67e3fb8dbde6927e9bb4b5f12a00776) Thanks [@abrisene](https://github.com/abrisene)! - Add authorized deterministic context compilation with closed Standard Schema
  boundaries, in-process contributors, discovery/use authorization gates,
  canonical deduplication, token budgeting, blocked required-context outcomes,
  and redacted domain receipts. Add shared request-bound `AuthContext` capture so
  context compilation and tool dispatch use immutable principal snapshots and a
  once-bound authorization policy.

## 0.1.0

### Minor Changes

- 369b951: Add transport-independent authenticated principals, delegation-aware session
  and persistent-grant keys, registry-level discovery and invocation
  authorization, authoritative resource resolution, approval providers, and
  separate redacted authorization/approval receipts.

  Secure orchestrator meta-tool discovery and streamable-HTTP MCP sessions,
  including principal-filtered tool lists, structured approval-required results,
  and session binding across POST, GET, and DELETE.

  The short-lived MCP `authorize({ tool, input, request, approval })` callback has
  been removed. Authenticated MCP consumers must provide `makeAuthContext`;
  consent and risk decisions belong in the registry `ApprovalProvider`.

  Fail authenticated write and exec approvals closed when no provider is
  configured, treat missing or malformed approval declarations as exec, and
  support only an explicit registry approval bypass for trusted hosts.

  Make `makeAuthContext` the sole MCP authorization seam, classify write-tier
  tools for MCP allowlisting, require approval for orchestrator pin mutations,
  and filter hidden tools before computing search scores.
