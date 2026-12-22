import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: {
      index: "src/index.ts",
      types: "src/types.ts",
      materialize: "src/materialize.ts",
      placement: "src/placement.ts",
      "run-hook": "src/run-hook.ts",
      storage: "src/storage.ts",
      "bin/gonk-codex-hook": "src/bin/gonk-codex-hook.ts",
    },
    format: ["esm"],
    dts: true,
    sourcemap: true,
    clean: true,
    target: "es2022",
    splitting: true,
  },
  {
    // Pre-bundled, self-contained ESM launcher copied into legacy plugins
    // that ship `dist/hook-spec.{mjs,js,cjs}` rather than `dist/hook-runner.mjs`.
    entry: {
      "standalone-hook-runner": "src/standalone-hook-runner.ts",
    },
    format: ["esm"],
    dts: false,
    sourcemap: false,
    clean: false,
    splitting: false,
    target: "es2022",
    platform: "node",
    noExternal: [/^@gonk\//],
  },
]);
