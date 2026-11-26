import { existsSync } from "node:fs";
import { join } from "node:path";

const HOOK_SPEC_CANDIDATES = [
  join("dist", "hook-spec.mjs"),
  join("dist", "hook-spec.js"),
  join("dist", "hook-spec.cjs"),
] as const;

/**
 * Resolve a materialized Claude plugin's hook runtime.
 *
 * ESM (`.mjs`, then `.js`) is preferred because adapters may depend on modules
 * that use top-level await. CommonJS (`.cjs`) remains a fallback for existing
 * plugin packages.
 */
export function resolveClaudeHookSpecPath(root: string): string {
  for (const rel of HOOK_SPEC_CANDIDATES) {
    const candidate = join(root, rel);
    if (existsSync(candidate)) return candidate;
  }
  return join(root, HOOK_SPEC_CANDIDATES[0]);
}
