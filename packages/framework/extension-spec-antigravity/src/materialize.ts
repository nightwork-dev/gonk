import { statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import {
  assertValidPluginId,
  finalizeMaterialization,
  materializePluginSkills,
  pluginPath,
  PluginWriteBuffer,
  readMaterializationManifest,
  readPreviousWrittenPaths,
  shellQuote,
  unmaterializeWithSidecar,
  type SweepOwnership,
} from "@gonk/extension-spec/node";
import type {
  MaterializationDiagnostic,
  McpServerEntry,
  PluginAuthor,
} from "@gonk/extension-spec/plugin";
import { safeJoin } from "@gonk/utils/path";

import { ANTIGRAVITY_HOOK_DESCRIPTORS } from "./host-profile.ts";
import { resolveAntigravityHookBinding } from "./placement.ts";
import type {
  AntigravityFlatHookEvent,
  AntigravityHookEvent,
  AntigravityHookHandler,
  AntigravityHooksFile,
  AntigravityMaterializationResult,
  AntigravityMcpConfigFile,
  AntigravityMcpServerEntry,
  AntigravityNamedHookSpec,
  AntigravityPluginManifest,
  AntigravityToolHookEvent,
  MaterializeAntigravityOptions,
} from "./types.ts";

// =============================================================================
// Constants
// =============================================================================

const MANIFEST_FILE = "plugin.json";
const MCP_CONFIG_FILE = "mcp_config.json";
const HOOKS_FILE = "hooks.json";
const SKILLS_DIR = "skills";
const RULES_DIR = "rules";
const DEFAULT_HOOK_RUNNER_PATH = "./dist/hook-runner.mjs";
const DEFAULT_HOOK_TIMEOUT_SECONDS = 10;

const OWNERSHIP: SweepOwnership = {
  ownedDirs: new Set([SKILLS_DIR, RULES_DIR]),
  ownedRootFiles: new Set([MANIFEST_FILE, MCP_CONFIG_FILE, HOOKS_FILE]),
};

// =============================================================================
// Entry points
// =============================================================================

/** Materialize a declarative `PluginSpec` into a native Antigravity plugin
 *  directory (`plugin.json`, `mcp_config.json`, `hooks.json` directly at plugin
 *  root, plus optional `skills/<name>/SKILL.md` and `rules/<file>`).
 *
 *  Idempotent: obsolete files from prior materializations inside owned paths
 *  are swept via `.gonk-materialize.json`, while consumer-built bundles under
 *  `dist/` and unrelated files are left untouched. */
export function materializeAntigravityPlugin(
  opts: MaterializeAntigravityOptions,
): AntigravityMaterializationResult {
  const { spec } = opts;
  assertValidPluginId(spec.id, "Antigravity plugin");

  const pluginRoot = resolve(opts.outDir);
  const packageName = opts.packageName ?? spec.id;
  const hookRunnerPath = opts.hookRunnerPath ?? DEFAULT_HOOK_RUNNER_PATH;
  const nodeCommand = opts.nodeCommand ?? "node";
  const hookGroupName = opts.hookGroupName ?? `gonk-${spec.id}`;
  const defaultTimeout = opts.defaultHookTimeoutSeconds ?? DEFAULT_HOOK_TIMEOUT_SECONDS;

  const diagnostics: MaterializationDiagnostic[] = [];

  // 1. Validate & build hooks.json before writing so `strict: true` fails cleanly.
  const hooksFile = buildHooksFile({
    spec,
    pluginRoot,
    hookGroupName,
    nodeCommand,
    hookRunnerPath,
    defaultTimeout,
    diagnostics,
  });

  // 2. Build mcp_config.json (stdio and/or Streamable HTTP).
  const mcpConfig = buildMcpConfig(spec.mcpServers, diagnostics);

  if (opts.strict !== false) {
    // The runner is often bundled after this step, so only `strict: true`
    // refuses a missing one. A policy that cannot run always stops the build.
    const errors = diagnostics.filter(
      (d) => d.severity === "error" && (opts.strict || d.code !== "MISSING_HOOK_RUNNER"),
    );
    if (errors.length > 0) {
      throw new Error(
        `Antigravity materialization failed for '${spec.id}':\n${errors.map((e) => `- [${e.code}] ${e.message}`).join("\n")}`,
      );
    }
  }

  const previous = readPreviousWrittenPaths(pluginRoot);
  const buffer = new PluginWriteBuffer(pluginRoot);

  // 3. plugin.json at plugin root
  buffer.writeJson(MANIFEST_FILE, buildManifest(spec, opts.author));

  // 4. mcp_config.json at plugin root
  if (mcpConfig) {
    buffer.writeJson(MCP_CONFIG_FILE, mcpConfig);
  }

  // 5. hooks.json at plugin root
  if (hooksFile) {
    buffer.writeJson(HOOKS_FILE, hooksFile);
  }

  // 6. skills/<name>/SKILL.md (canonical directories or inline skills)
  if (spec.skills && spec.skills.length > 0) {
    materializePluginSkills(buffer, spec.skills, SKILLS_DIR);
  }

  // 7. rules/<filename>
  if (spec.rules && spec.rules.length > 0) {
    const sortedRules = [...spec.rules].sort((a, b) => a.filename.localeCompare(b.filename));
    for (const rule of sortedRules) {
      buffer.writeText(join(RULES_DIR, rule.filename), ensureTrailingNewline(rule.content));
    }
  }

  const manifest = finalizeMaterialization({
    pluginRoot,
    specId: spec.id,
    packageName,
    buffer,
    previous,
    ownership: OWNERSHIP,
  });

  return {
    ...manifest,
    diagnostics,
  };
}

/** Remove every file previously written by `materializeAntigravityPlugin`. */
export function unmaterializeAntigravityPlugin(opts: { outDir: string }): { removed: string[] } {
  return unmaterializeWithSidecar({
    outDir: opts.outDir,
    ownership: OWNERSHIP,
  });
}

export { readMaterializationManifest, pluginPath };

// =============================================================================
// Builders
// =============================================================================

function buildManifest(
  spec: MaterializeAntigravityOptions["spec"],
  authorOverride?: string | PluginAuthor,
): AntigravityPluginManifest {
  const author = normalizeAuthor(authorOverride ?? spec.author);
  return {
    name: spec.id,
    ...(spec.name !== undefined ? { displayName: spec.name } : {}),
    ...(spec.version !== undefined ? { version: spec.version } : {}),
    ...(spec.description ? { description: spec.description } : {}),
    ...(author !== undefined ? { author } : {}),
    ...(spec.homepage !== undefined ? { homepage: spec.homepage } : {}),
    ...(spec.repository !== undefined ? { repository: spec.repository } : {}),
    ...(spec.disabled !== undefined ? { disabled: spec.disabled } : {}),
  };
}

function normalizeAuthor(
  author: string | PluginAuthor | undefined,
): AntigravityPluginManifest["author"] {
  if (author === undefined) return undefined;
  if (typeof author === "string") return author;
  return {
    name: author.name,
    ...(author.url !== undefined ? { url: author.url } : {}),
  };
}

function buildMcpConfig(
  servers: Readonly<Record<string, McpServerEntry>> | undefined,
  diagnostics: MaterializationDiagnostic[],
): AntigravityMcpConfigFile | undefined {
  if (!servers) return undefined;
  const keys = Object.keys(servers).sort();
  if (keys.length === 0) return undefined;

  const mcpServers: Record<string, AntigravityMcpServerEntry> = {};
  for (const key of keys) {
    const entry = servers[key]!;
    if (entry.transport === "http") {
      if (entry.bearerTokenEnvVar) {
        diagnostics.push({
          severity: "warning",
          code: "UNSUPPORTED_MCP_FIELD",
          message: `Antigravity mcp_config.json Streamable HTTP entry '${key}' does not support 'bearerTokenEnvVar'; omitting it (use explicit headers if needed).`,
        });
      }
      mcpServers[key] = {
        url: entry.url,
        ...(entry.headers && Object.keys(entry.headers).length > 0
          ? { headers: { ...entry.headers } }
          : {}),
      };
    } else {
      mcpServers[key] = {
        command: entry.command,
        ...(entry.args && entry.args.length > 0 ? { args: [...entry.args] } : {}),
        ...(entry.cwd !== undefined ? { cwd: entry.cwd } : {}),
        ...(entry.env && Object.keys(entry.env).length > 0 ? { env: { ...entry.env } } : {}),
      };
    }
  }

  return { mcpServers };
}

function buildHooksFile(args: {
  readonly spec: MaterializeAntigravityOptions["spec"];
  readonly pluginRoot: string;
  readonly hookGroupName: string;
  readonly nodeCommand: string;
  readonly hookRunnerPath: string;
  readonly defaultTimeout: number;
  readonly diagnostics: MaterializationDiagnostic[];
}): AntigravityHooksFile | undefined {
  const bindings = args.spec.hooks ?? [];
  if (bindings.length === 0) return undefined;

  const group: AntigravityNamedHookSpec = {};
  let count = 0;

  const sortedBindings = [...bindings].sort((a, b) => {
    const evCmp = a.event.localeCompare(b.event);
    if (evCmp !== 0) return evCmp;
    const authCmp = a.authority.localeCompare(b.authority);
    if (authCmp !== 0) return authCmp;
    return (a.matcher ?? "").localeCompare(b.matcher ?? "");
  });

  for (const binding of sortedBindings) {
    const resolved = resolveAntigravityHookBinding(binding);
    args.diagnostics.push(...resolved.diagnostics);
    if (!resolved.hostEvent) continue;

    const handler: AntigravityHookHandler = {
      type: "command",
      command: [
        args.nodeCommand,
        shellQuote(args.hookRunnerPath),
        shellQuote(args.spec.id),
        shellQuote(binding.event),
        shellQuote(binding.authority),
        shellQuote(resolved.hostEvent),
      ].join(" "),
      timeout: binding.timeoutSeconds ?? args.defaultTimeout,
    };

    const descriptor = ANTIGRAVITY_HOOK_DESCRIPTORS[resolved.hostEvent];
    if (descriptor.usesMatcher) {
      const toolEvent = resolved.hostEvent as AntigravityToolHookEvent;
      const list = (group[toolEvent] ??= []);
      list.push({
        matcher: binding.matcher ?? "*",
        hooks: [handler],
      });
    } else {
      const flatEvent = resolved.hostEvent as AntigravityFlatHookEvent;
      const list = (group[flatEvent] ??= []);
      list.push(handler);
    }
    count += 1;
  }

  if (count === 0) return undefined;

  // Verify the referenced hook runner artifact exists on disk so unloadable
  // hooks are surfaced explicitly (and rejected in `strict: true` mode).
  if (!hookRunnerExists(args.pluginRoot, args.hookRunnerPath)) {
    args.diagnostics.push({
      severity: "error",
      code: "MISSING_HOOK_RUNNER",
      message: `Antigravity hook runner '${args.hookRunnerPath}' does not exist under '${args.pluginRoot}'; hooks.json commands will fail with MODULE_NOT_FOUND until it is built.`,
    });
  }

  // Deterministic key order inside the hook group.
  const orderedGroup: AntigravityNamedHookSpec = {};
  const eventOrder: readonly AntigravityHookEvent[] = [
    "SessionStart",
    "PreInvocation",
    "PostInvocation",
    "PreToolUse",
    "PostToolUse",
    "Stop",
  ];
  for (const event of eventOrder) {
    if (event === "PreToolUse" || event === "PostToolUse") {
      if (group[event]) orderedGroup[event] = group[event];
    } else if (group[event]) {
      orderedGroup[event] = group[event];
    }
  }

  return { [args.hookGroupName]: orderedGroup };
}

function hookRunnerExists(pluginRoot: string, hookRunnerPath: string): boolean {
  try {
    const abs = isAbsolute(hookRunnerPath)
      ? hookRunnerPath
      : safeJoin(pluginRoot, hookRunnerPath.replace(/^\.\//, ""));
    return statSync(abs).isFile();
  } catch {
    return false;
  }
}

function ensureTrailingNewline(content: string): string {
  return content.endsWith("\n") ? content : `${content}\n`;
}
