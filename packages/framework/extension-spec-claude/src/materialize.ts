import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import type { ExtensionSpec } from "@gonk/extension-spec";
import {
  assertValidPluginId,
  finalizeMaterialization,
  materializePluginSkills,
  packageNameToPluginName,
  pluginPath,
  PluginWriteBuffer,
  readMaterializationManifest,
  readPreviousWrittenPaths,
  serializeFrontmatterValue,
  shellQuote,
  unmaterializeWithSidecar,
  type SweepOwnership,
  reportUnplacedHooks,
} from "@gonk/extension-spec/node";
import type {
  MaterializationDiagnostic,
  PluginSpec,
  PortableHookBinding,
} from "@gonk/extension-spec/plugin";
import { safeJoin } from "@gonk/utils/path";

import {
  defaultCommandPlacement,
  defaultHookPlacement,
  resolveClaudeHookBinding,
} from "./placement.ts";
import type {
  ClaudeHookMatcher,
  ClaudeHooksFile,
  ClaudePluginManifest,
  CommandFrontmatter,
  CommandPlacementResult,
  MaterializationManifest,
  MaterializeClaudeOptions,
  McpServerEntry,
} from "./types.ts";

// =============================================================================
// Constants
// =============================================================================

const MANIFEST_DIR = ".claude-plugin";
const MANIFEST_FILE = "plugin.json";
const COMMANDS_DIR = "commands";
const SKILLS_DIR = "skills";
const HOOKS_DIR = "hooks";
const HOOKS_FILE = "hooks.json";
const MCP_FILE = ".mcp.json";
const DEFAULT_DISPATCH_BINARY = "gonk-claude-hook";
const DEFAULT_HOOK_RUNNER = "dist/hook-runner.mjs";
const UNSAFE_RUNNER_PATH_RE = /["`$\\\r\n]/;

/** Names `claude plugin validate` refuses. Claude Code still loads them. */
const RESERVED_NAME_RE =
  /^(claude|anthropic|anthropics|cc-plugin)-|^(claude|anthropic|anthropics)$/;

// `commands` stays owned so a rebuild removes the files older versions wrote.
const OWNERSHIP: SweepOwnership = {
  ownedDirs: new Set([MANIFEST_DIR, COMMANDS_DIR, SKILLS_DIR, HOOKS_DIR]),
  ownedRootFiles: new Set([MCP_FILE]),
};

// =============================================================================
// Entry point
// =============================================================================

/** Materialize an `ExtensionSpec` or declarative `PluginSpec` into a Claude Code
 *  plugin tree.
 *
 *  Idempotent: re-running with the same spec produces the same files. Any
 *  files previously written by gonk that the new spec no longer needs are
 *  removed (tracked via the `.gonk-materialize.json` sidecar). */
export function materializeClaudePlugin(opts: MaterializeClaudeOptions): MaterializationManifest {
  const pluginRoot = resolve(opts.outDir);
  assertValidPluginId(opts.spec.id, "ExtensionSpec");

  const pluginSpec = isPluginSpec(opts.spec) ? opts.spec : undefined;
  const legacySpec = !pluginSpec ? (opts.spec as ExtensionSpec) : undefined;
  const packageName = opts.packageName ?? opts.spec.id;
  const pluginName = packageNameToPluginName(packageName);
  const version = opts.version ?? pluginSpec?.version ?? "0.0.0";
  const dispatchBinary = resolveDispatchBinary(opts, pluginRoot);
  const commandPlacement = opts.commandPlacement ?? defaultCommandPlacement;
  const hookPlacement = opts.hookPlacement ?? defaultHookPlacement;

  const mcpServers = buildMcpServersPayload(opts, pluginSpec);
  const skills = opts.skills ?? pluginSpec?.skills;
  if (RESERVED_NAME_RE.test(pluginName)) {
    const diagnostic: MaterializationDiagnostic = {
      severity: "warning",
      code: "RESERVED_PLUGIN_NAME",
      message: `'claude plugin validate' refuses the plugin name '${pluginName}': the prefix is reserved.`,
    };
    opts.onDiagnostic?.(diagnostic);
    if (opts.strict === true) throw new Error(diagnostic.message);
  }
  const hooksFile = buildHooksFile(opts, hookPlacement, opts.spec.id, dispatchBinary);

  const previous = readPreviousWrittenPaths(pluginRoot);
  const buffer = new PluginWriteBuffer(pluginRoot);

  // 1. plugin.json
  const manifest = buildPluginManifest({
    spec: opts.spec,
    pluginName,
    version,
    pluginSpec,
    hasSkills: Boolean(skills?.length || legacySpec?.command),
    hasMcp: mcpServers !== undefined,
  });
  buffer.writeJson(join(MANIFEST_DIR, MANIFEST_FILE), manifest);

  // 1b. .mcp.json (stdio and/or Streamable HTTP MCP servers)
  if (mcpServers) {
    buffer.writeJson(MCP_FILE, { mcpServers });
  }

  // 2. the command and its verbs, one skill each
  if (legacySpec?.command) {
    const cmd = legacySpec.command;
    const bare = commandPlacement({ command: cmd, verb: null, subcommand: null, pluginName });
    if (bare !== "drop") {
      writeCommandSkill(buffer, bare);
    }
    const subs = Object.entries(cmd.subcommands ?? {})
      .filter(([, sub]) => sub.requires?.() !== false)
      .sort(([a], [b]) => a.localeCompare(b));
    for (const [verb, subcommand] of subs) {
      const result = commandPlacement({ command: cmd, verb, subcommand, pluginName });
      if (result === "drop") continue;
      writeCommandSkill(buffer, result);
    }
  }

  // 2b. skills/<name>/SKILL.md (canonical directories or inline skills)
  if (skills && skills.length > 0) {
    materializePluginSkills(buffer, skills, SKILLS_DIR);
  }

  // 3. hooks/hooks.json
  if (hasAnyHook(hooksFile)) {
    buffer.writeJson(join(HOOKS_DIR, HOOKS_FILE), hooksFile);
  }

  // 4. Sidecar + flush + sweep obsolete owned files
  return finalizeMaterialization({
    pluginRoot,
    specId: opts.spec.id,
    packageName,
    buffer,
    previous,
    ownership: OWNERSHIP,
  });
}

/** Inverse: remove every file the manifest claims gonk wrote. Leaves the
 *  directory itself in place when other files are present. */
export function unmaterializeClaudePlugin(opts: { outDir: string }): { removed: string[] } {
  return unmaterializeWithSidecar({
    outDir: opts.outDir,
    ownership: OWNERSHIP,
  });
}

export { pluginPath, readMaterializationManifest };

// =============================================================================
// Pieces
// =============================================================================

function isPluginSpec(spec: ExtensionSpec | PluginSpec): spec is PluginSpec {
  return (
    Array.isArray(spec.hooks) ||
    "name" in spec ||
    "disabled" in spec ||
    "mcpServers" in spec ||
    "skills" in spec ||
    "rules" in spec ||
    "author" in spec ||
    "homepage" in spec ||
    "repository" in spec ||
    "version" in spec
  );
}

function resolveDispatchBinary(opts: MaterializeClaudeOptions, pluginRoot: string): string {
  if (opts.hookDispatchBinary !== undefined) return opts.hookDispatchBinary;
  const hookRunnerPath =
    opts.hookRunnerPath ??
    (existsSync(join(pluginRoot, DEFAULT_HOOK_RUNNER)) ? DEFAULT_HOOK_RUNNER : undefined);
  if (hookRunnerPath !== undefined) {
    const cleanRel = hookRunnerPath.replace(/^\.\//, "");
    if (!cleanRel || UNSAFE_RUNNER_PATH_RE.test(cleanRel)) {
      throw new Error(
        `Invalid Claude hookRunnerPath '${hookRunnerPath}': contains disallowed shell characters`,
      );
    }
    safeJoin(pluginRoot, cleanRel);
    return `node "\${CLAUDE_PLUGIN_ROOT}/${cleanRel}"`;
  }
  return DEFAULT_DISPATCH_BINARY;
}

function buildPluginManifest(args: {
  spec: MaterializeClaudeOptions["spec"];
  pluginName: string;
  version: string;
  pluginSpec: PluginSpec | undefined;
  hasSkills: boolean;
  hasMcp: boolean;
}): ClaudePluginManifest {
  const { pluginSpec } = args;
  const { author, repository } = pluginSpec ?? {};
  const manifest: ClaudePluginManifest = {
    name: args.pluginName,
    version: args.version,
    description: args.spec.description,
    ...(pluginSpec?.name !== undefined ? { displayName: pluginSpec.name } : {}),
    ...(author !== undefined ? { author: typeof author === "string" ? { name: author } : author } : {}),
    ...(pluginSpec?.homepage !== undefined ? { homepage: pluginSpec.homepage } : {}),
    ...(repository !== undefined
      ? { repository: typeof repository === "string" ? repository : repository.url }
      : {}),
    ...(pluginSpec?.disabled ? { defaultEnabled: false } : {}),
  };
  if (args.hasSkills) manifest.skills = `./${SKILLS_DIR}/`;
  // NB: do NOT set manifest.hooks for the standard hooks/hooks.json — Claude Code
  // auto-loads that file, so referencing it here is a DUPLICATE and makes the
  // whole hook load FAIL (the entire SessionStart hook silently stops firing).
  if (args.hasMcp) manifest.mcpServers = `./${MCP_FILE}`;
  return manifest;
}

function buildMcpServersPayload(
  opts: MaterializeClaudeOptions,
  pluginSpec: PluginSpec | undefined,
): Record<string, Record<string, unknown>> | undefined {
  const combined: Record<string, McpServerEntry> = {
    ...(pluginSpec?.mcpServers ?? {}),
    ...(opts.mcpServers ?? {}),
    ...(opts.mcpServerEntry ? { [opts.spec.id]: opts.mcpServerEntry } : {}),
  };
  const keys = Object.keys(combined).sort();
  if (keys.length === 0) return undefined;

  const out: Record<string, Record<string, unknown>> = {};
  for (const key of keys) {
    out[key] = serializeMcpEntry(combined[key]!);
  }
  return out;
}

function serializeMcpEntry(entry: McpServerEntry): Record<string, unknown> {
  if (isHttpEntry(entry)) {
    const headers: Record<string, string> = { ...(entry.headers ?? {}) };
    if (entry.bearerTokenEnvVar && !hasHeaderCaseInsensitive(headers, "authorization")) {
      headers.Authorization = `Bearer \${${entry.bearerTokenEnvVar}}`;
    }
    return {
      type: "http",
      url: entry.url,
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    };
  }

  return {
    ...(entry.type ? { type: entry.type } : {}),
    command: entry.command,
    ...(entry.args !== undefined ? { args: [...entry.args] } : {}),
    ...(entry.cwd !== undefined ? { cwd: entry.cwd } : {}),
    ...(entry.env !== undefined ? { env: { ...entry.env } } : {}),
  };
}

function isHttpEntry(
  entry: McpServerEntry,
): entry is import("./types.ts").HttpClaudeMcpServerEntry {
  return (
    entry.transport === "http" ||
    entry.type === "http" ||
    ("url" in entry && typeof entry.url === "string")
  );
}

function hasHeaderCaseInsensitive(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === lower);
}

function buildHooksFile(
  opts: MaterializeClaudeOptions,
  policy: NonNullable<MaterializeClaudeOptions["hookPlacement"]>,
  specId: string,
  dispatchBinary: string,
): ClaudeHooksFile {
  const { spec } = opts;
  const grouped: Partial<Record<string, ClaudeHookMatcher[]>> = {};

  if (Array.isArray(spec.hooks)) {
    const bindings: PortableHookBinding[] = [...spec.hooks].sort((a, b) => {
      const ev = a.event.localeCompare(b.event);
      if (ev !== 0) return ev;
      const auth = a.authority.localeCompare(b.authority);
      if (auth !== 0) return auth;
      return (a.matcher ?? "").localeCompare(b.matcher ?? "");
    });
    const diagnostics: MaterializationDiagnostic[] = [];
    for (const binding of bindings) {
      const resolved = resolveClaudeHookBinding(binding);
      diagnostics.push(...resolved.diagnostics);
      for (const hostEvent of resolved.hostEvents) {
        (grouped[hostEvent] ??= []).push({
          matcher: binding.matcher ?? "*",
          hooks: [
            {
              type: "command",
              command: [
                dispatchBinary,
                shellQuote(specId),
                shellQuote(binding.event),
                shellQuote(binding.authority),
              ].join(" "),
              timeout: binding.timeoutSeconds ?? 5,
            },
          ],
        });
      }
    }
    for (const d of diagnostics) {
      opts.onDiagnostic?.(d);
    }
    const errors = diagnostics.filter((d) => d.severity === "error");
    if (errors.length > 0 && !(opts.strict === false && opts.onDiagnostic !== undefined)) {
      throw new Error(
        `Claude materialization refused to silently drop enforcing hook binding(s) for '${spec.id}':\n${errors.map((e) => `- [${e.code}] ${e.message}`).join("\n")}`,
      );
    }
    if (opts.strict === true && diagnostics.length > 0) {
      throw new Error(
        `Claude materialization failed in strict mode for '${spec.id}':\n${diagnostics.map((d) => `- [${d.code}] ${d.message}`).join("\n")}`,
      );
    }
  } else {
    const specEvents = Object.keys(spec.hooks ?? {}).sort();
    const unplaced: string[] = [];
    for (const specEvent of specEvents) {
      const placements = policy({ specEvent, specId, dispatchBinary });
      if (placements.length === 0) unplaced.push(specEvent);
      for (const { event, command } of placements) {
        const list = (grouped[event] ??= []);
        list.push({ matcher: "*", hooks: [command] });
      }
    }
    if (opts.hookPlacement === undefined) {
      reportUnplacedHooks("Claude Code", unplaced, opts);
    }
  }

  const hooks: ClaudeHooksFile["hooks"] = {};
  for (const key of Object.keys(grouped).sort()) {
    hooks[key as keyof ClaudeHooksFile["hooks"]] = grouped[key]!;
  }
  return { description: `gonk-materialized hooks for ${spec.id}`, hooks };
}

function writeCommandSkill(
  buffer: PluginWriteBuffer,
  skill: Exclude<CommandPlacementResult, "drop">,
): void {
  assertValidPluginId(skill.name, "skill");
  buffer.writeText(
    join(SKILLS_DIR, skill.name, "SKILL.md"),
    renderMarkdown({ ...skill.frontmatter, name: skill.name }, skill.body),
  );
}

function hasAnyHook(file: ClaudeHooksFile): boolean {
  return Object.keys(file.hooks).length > 0;
}

function renderMarkdown(frontmatter: CommandFrontmatter & { name: string }, body: string): string {
  const lines: string[] = ["---"];
  for (const [key, value] of Object.entries(frontmatter).sort(([a], [b]) => a.localeCompare(b))) {
    if (value === undefined) continue;
    lines.push(`${key}: ${serializeFrontmatterValue(value)}`);
  }
  lines.push("---", "", body.replace(/\n+$/, ""), "");
  return lines.join("\n");
}
