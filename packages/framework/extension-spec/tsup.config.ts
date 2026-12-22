import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    types: "src/types.ts",
    plugin: "src/plugin.ts",
    node: "src/node.ts",
    "parse-args": "src/parse-args.ts",
    "keyed-by": "src/keyed-by.ts",
    presets: "src/presets.ts",
    settings: "src/settings.ts",
    command: "src/command.ts",
    "process-registry": "src/process-registry.ts",
  },
  format: ["esm"],
  dts: true,
  sourcemap: true,
  clean: true,
  target: "es2022",
  splitting: true,
});
