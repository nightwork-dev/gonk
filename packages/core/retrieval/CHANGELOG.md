# @gonk/retrieval

## 0.14.0

### Patch Changes

- Updated dependencies [9969839]
  - @gonk/store@0.14.0
  - @gonk/auth@0.14.0
  - @gonk/context@0.14.0

## 0.13.6

### Patch Changes

- Updated dependencies [1f6bd92]
  - @gonk/store@0.13.6
  - @gonk/auth@0.13.6
  - @gonk/context@0.13.6

## 0.13.5

### Patch Changes

- Updated dependencies []:
  - @gonk/store@0.13.5
  - @gonk/auth@0.13.5
  - @gonk/context@0.13.5

## 0.13.4

### Patch Changes

- Updated dependencies []:
  - @gonk/auth@0.13.4
  - @gonk/context@0.13.4
  - @gonk/store@0.13.4

## 0.13.3

### Patch Changes

- Updated dependencies []:
  - @gonk/store@0.13.3
  - @gonk/auth@0.13.3
  - @gonk/context@0.13.3

## 0.13.2

### Patch Changes

- Updated dependencies []:
  - @gonk/auth@0.13.2
  - @gonk/context@0.13.2
  - @gonk/store@0.13.2

## 0.13.1

### Patch Changes

- Updated dependencies []:
  - @gonk/store@0.13.1
  - @gonk/auth@0.13.1
  - @gonk/context@0.13.1

## 0.13.0

### Patch Changes

- Updated dependencies []:
  - @gonk/auth@0.13.0
  - @gonk/context@0.13.0
  - @gonk/store@0.13.0

## 0.12.0

### Patch Changes

- Updated dependencies []:
  - @gonk/auth@0.12.0
  - @gonk/context@0.12.0
  - @gonk/store@0.12.0

## 0.11.1

### Patch Changes

- Updated dependencies []:
  - @gonk/store@0.11.1
  - @gonk/auth@0.11.1
  - @gonk/context@0.11.1

## 0.11.0

### Patch Changes

- [#10](https://github.com/nightwork-dev/gonk/pull/10) [`3dbb981`](https://github.com/nightwork-dev/gonk/commit/3dbb981d7f01f45ffa61a911221325dfe453586e) Thanks [@abrisene](https://github.com/abrisene)! - Depend on `@mirk/store` 0.13.0. `@gonk/store` accepts better-sqlite3 11, 12 or 13 and no longer passes the removed `forceJsCosine` option; exact cosine is now Mirk's only vector search path.
- Updated dependencies [[`85e4729`](https://github.com/nightwork-dev/gonk/commit/85e472961d209b5fa1aeb0dad352bf7607b9636d), [`3dbb981`](https://github.com/nightwork-dev/gonk/commit/3dbb981d7f01f45ffa61a911221325dfe453586e)]:
  - @gonk/store@0.11.0
  - @gonk/auth@0.11.0
  - @gonk/context@0.11.0

## 0.8.0

### Patch Changes

- @gonk/auth@0.8.0
- @gonk/context@0.8.0
- @gonk/store@0.8.0

## 0.7.0

### Minor Changes

- 5c47c3e: `@gonk/store` adds `bindGonkSyncState`, which binds scope tiers and
  namespaces to Mirk stores that the host provides, and an explicit legacy
  importer at `@gonk/store/legacy-import`. `@gonk/retrieval`, `@gonk/temporal`
  and `@gonk/skills` now keep their state in a host-provided Mirk store. The
  skills registry needs a `stateSource` unless you inject a lifecycle journal.
  `@gonk/tool-registry` adds result metadata (provenance, freshness, cache
  policy and truncation), tool lifecycle and composition declarations, and
  redacted receipt projections. The orchestrator and host adapters pass these
  through.

  All `@gonk/*` packages share one version number, so every package moves to
  `0.7.0`, including packages with no change of their own.

### Patch Changes

- Updated dependencies [5c47c3e]
  - @gonk/store@0.7.0
  - @gonk/auth@0.7.0
  - @gonk/context@0.7.0

## 0.6.0

### Minor Changes

- Add the shared retrieval evidence coordinator contract for cross-source evidence packets, global prompt-budget selection, and contributor receipts.

## 0.4.0

### Patch Changes

- Updated dependencies [[`92df856`](https://github.com/nightwork-dev/gonk/commit/92df8563b9907d54978376305f4ad9a642512d33)]:
  - @gonk/store@0.4.0
  - @gonk/auth@0.4.0
  - @gonk/context@0.4.0

## 0.3.1

### Patch Changes

- Updated dependencies []:
  - @gonk/store@0.3.1
  - @gonk/auth@0.3.1
  - @gonk/context@0.3.1

## 0.3.0

### Minor Changes

- [`ac9d728`](https://github.com/nightwork-dev/gonk/commit/ac9d7284e9155a6dc30cdbad0404f6a8d01badea) Thanks [@abrisene](https://github.com/abrisene)! - Add the optional `@gonk/retrieval/context` adapter for projecting explicitly selected retrieval hits into `@gonk/context` candidates and for projecting authorized source health/freshness from the existing retrieval registry without a second source registry.

### Patch Changes

- Updated dependencies []:
  - @gonk/auth@0.3.0
  - @gonk/context@0.3.0
  - @gonk/store@0.3.0

## 0.2.0

### Minor Changes

- [`8d2339d`](https://github.com/nightwork-dev/gonk/commit/8d2339dc7c851a4e20e41b2c1622a1aaf7751666) Thanks [@abrisene](https://github.com/abrisene)! - Add authorized retrieval contracts and a deterministic lexical baseline with
  in-process native/coordinated sources, immutable index generations, tombstones,
  three authorization gates, authorization-before-filtering for coordinated
  sources, an explicit native authorized-corpus ranking contract, metadata-only
  hits, authoritative content resolution, stable citations, redacted domain
  receipts, and reusable conformance cases.

### Patch Changes

- Updated dependencies [[`418a514`](https://github.com/nightwork-dev/gonk/commit/418a514eb67e3fb8dbde6927e9bb4b5f12a00776)]:
  - @gonk/auth@0.2.0
  - @gonk/store@0.2.0
