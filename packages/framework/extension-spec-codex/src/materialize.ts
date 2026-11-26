import { mkdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import type { ExtensionSpec } from "@gonk/extension-spec";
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
  PluginAuthor,
  PluginSkillSource,
  PluginSpec,
  PortableHookBinding,
  PortableHookEvent,
} from "@gonk/extension-spec/plugin";
import { safeJoin } from "@gonk/utils/path";

import { defaultCodexHookPlacement } from "./placement.ts";
import type {
  CodexHookEvent,
  CodexHookPlacement,
  CodexHookPlacementAuthorization,
  CodexHookPlacementInput,
  CodexHooksFile,
  CodexPluginInterface,
  CodexPluginManifest,
  CodexSkill,
  MaterializationManifest,
  MaterializeCodexOptions,
  McpServerEntry,
  SkillPlacementPolicy,
} from "./types.ts";

const MANIFEST_DIR = ".codex-plugin";
const MANIFEST_FILE = "plugin.json";
const SKILLS_DIR = "skills";
const MCP_FILE = ".mcp.json";
const HOOKS_DIR = "hooks";
const HOOKS_FILE = "hooks.json";

const UNSAFE_RUNNER_PATH_RE = /["`$\\\r\n]/;

const DEFAULT_HOOK_RUNNER_CANDIDATES = [
  "dist/hook-runner.mjs",
  "dist/hook-runner.js",
] as const;

const LEGACY_HOOK_SPEC_CANDIDATES = [
  "dist/hook-spec.mjs",
  "dist/hook-spec.js",
  "dist/hook-spec.cjs",
] as const;

const OWNERSHIP: SweepOwnership = {
  ownedDirs: new Set([MANIFEST_DIR, SKILLS_DIR, HOOKS_DIR]),
  ownedRootFiles: new Set([MCP_FILE]),
};

/** Materialize an `ExtensionSpec` or declarative `PluginSpec` into a Codex
 *  plugin tree.
 *
 *  Idempotent: re-running with the same spec produces the same files. Files
 *  previously written by this materializer that the new spec no longer needs
 *  are removed via the `.gonk-materialize.json` sidecar. */
export function materializeCodexPlugin(opts: MaterializeCodexOptions): MaterializationManifest {
  const pluginRoot = resolve(opts.outDir);
  assertValidPluginId(opts.spec.id, "ExtensionSpec");

  const pluginSpec = isPluginSpec(opts.spec) ? opts.spec : undefined;
  const packageName = opts.packageName ?? pluginSpec?.name ?? opts.spec.id;
  const version = opts.version ?? pluginSpec?.version ?? "0.0.0";
  const mcpServerKey = opts.mcpServerKey ?? `gonk-${opts.spec.id}`;

  const skillSources = normalizeSkills(
    opts.skills ??
      (pluginSpec?.skills
        ? pluginSpec.skills
        : buildDefaultSkills(opts.spec as ExtensionSpec, opts.skillPlacement)),
  );
  const mcpServers = buildMcpServersPayload(opts, pluginSpec, mcpServerKey);
  const { hooks, hasHooks } = buildHooksFile(opts, pluginRoot);

  mkdirSync(pluginRoot, { recursive: true });

  const previous = readPreviousWrittenPaths(pluginRoot);
  const buffer = new PluginWriteBuffer(pluginRoot);

  const manifest = buildPluginManifest({
    opts,
    pluginSpec,
    packageName,
    version,
    hasSkills: skillSources.length > 0,
    hasMcp: mcpServers !== undefined,
    hasHooks,
  });
  buffer.writeJson(join(MANIFEST_DIR, MANIFEST_FILE), manifest);

  if (mcpServers) {
    buffer.writeJson(MCP_FILE, { mcpServers });
  }
  if (hasHooks) {
    buffer.writeJson(join(HOOKS_DIR, HOOKS_FILE), hooks);
  }

  if (skillSources.length > 0) {
    materializePluginSkills(buffer, skillSources, SKILLS_DIR);
  }

  return finalizeMaterialization({
    pluginRoot,
    specId: opts.spec.id,
    packageName,
    buffer,
    previous,
    ownership: OWNERSHIP,
  });
}

/** Remove every file this materializer previously wrote. Leaves unrelated files
 *  inside the plugin root alone. */
export function unmaterializeCodexPlugin(opts: { outDir: string }): { removed: string[] } {
  return unmaterializeWithSidecar({
    outDir: opts.outDir,
    ownedDirs: OWNERSHIP.ownedDirs,
  });
}

export { pluginPath, readMaterializationManifest };

// =============================================================================
// Builders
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

function buildPluginManifest(args: {
  opts: MaterializeCodexOptions;
  pluginSpec: PluginSpec | undefined;
  packageName: string;
  version: string;
  hasSkills: boolean;
  hasMcp: boolean;
  hasHooks: boolean;
}): CodexPluginManifest {
  const { opts, pluginSpec } = args;
  const iface = buildInterface(opts, args.hasMcp);
  const author = opts.manifest?.author ?? normalizeAuthor(opts.author ?? pluginSpec?.author);
  const repository =
    opts.manifest?.repository ??
    (typeof pluginSpec?.repository === "string"
      ? pluginSpec.repository
      : pluginSpec?.repository?.url);
  const homepage = opts.manifest?.homepage ?? pluginSpec?.homepage;

  const manifest: CodexPluginManifest = {
    name: packageNameToManifestName(args.packageName),
    version: args.version,
    description: opts.spec.description,
    license: "Apache-2.0",
    interface: iface,
    ...(homepage !== undefined ? { homepage } : {}),
    ...(repository !== undefined ? { repository } : {}),
    ...opts.manifest,
    ...(author !== undefined ? { author } : {}),
  };
  if (args.hasSkills) manifest.skills = `./${SKILLS_DIR}/`;
  if (args.hasMcp) manifest.mcpServers = `./${MCP_FILE}`;
  if (args.hasHooks) manifest.hooks = `./${HOOKS_DIR}/${HOOKS_FILE}`;
  return manifest;
}

function normalizeAuthor(
  author: string | PluginAuthor | undefined,
): CodexPluginManifest["author"] {
  if (author === undefined) return undefined;
  if (typeof author === "string") return { name: author };
  return {
    name: author.name,
    ...(author.email !== undefined ? { email: author.email } : {}),
    ...(author.url !== undefined ? { url: author.url } : {}),
  };
}

function buildMcpServersPayload(
  opts: MaterializeCodexOptions,
  pluginSpec: PluginSpec | undefined,
  mcpServerKey: string,
): Record<string, Record<string, unknown>> | undefined {
  const combined: Record<string, McpServerEntry> = {
    ...(pluginSpec?.mcpServers ?? {}),
    ...(opts.mcpServerEntry ? { [mcpServerKey]: opts.mcpServerEntry } : {}),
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
  const isHttp = entry.transport === "http" || entry.type === "http" || entry.url !== undefined;
  if (isHttp) {
    const bearer = entry.bearer_token_env_var ?? entry.bearerTokenEnvVar;
    return dropUndefined({
      ...(entry.type ? { type: entry.type } : {}),
      url: entry.url,
      ...(bearer !== undefined ? { bearer_token_env_var: bearer } : {}),
      ...(entry.headers && Object.keys(entry.headers).length > 0
        ? { headers: { ...entry.headers } }
        : {}),
    });
  }
  return dropUndefined({
    ...(entry.type ? { type: entry.type } : {}),
    command: entry.command,
    ...(entry.args !== undefined ? { args: [...entry.args] } : {}),
    ...(entry.cwd !== undefined ? { cwd: entry.cwd } : {}),
    ...(entry.env !== undefined ? { env: { ...entry.env } } : {}),
  });
}

const PORTABLE_TO_CODEX_EVENT: Readonly<Partial<Record<PortableHookEvent, CodexHookEvent>>> = {
  session_start: "SessionStart",
  user_prompt_submit: "UserPromptSubmit",
  before_tool: "PreToolUse",
  after_tool: "PostToolUse",
  turn_complete: "Stop",
  session_end: "SessionEnd",
};

const CODEX_ACTION_CONTEXT_EVENTS = new Set<CodexHookEvent>([
  "PreToolUse",
  "PostToolUse",
  "UserPromptSubmit",
]);

function mapPortableBindingToCodex(
  binding: PortableHookBinding,
  specId: string,
  dispatchBinary: string,
): CodexHookPlacement | undefined {
  const codexEvent = PORTABLE_TO_CODEX_EVENT[binding.event];
  if (!codexEvent) return undefined;

  // Codex adapter is observe-only: never silently downgrade or emit enforcing bindings.
  if (binding.authority === "enforcing") return undefined;

  if (binding.authority === "boundary-context") {
    if (codexEvent !== "SessionStart") return undefined;
    const auth: CodexHookPlacementAuthorization = {
      kind: "boundary-context",
      event: "SessionStart",
    };
    return {
      ...auth,
      matcher: binding.matcher ?? "startup|resume|clear|compact|fork",
      command: buildHookDispatchCommand({
        dispatchBinary,
        specId,
        specEvent: binding.event,
        placement: auth,
        ...(binding.timeoutSeconds !== undefined ? { timeout: binding.timeoutSeconds } : {}),
      }),
    };
  }

  if (binding.authority === "action-context") {
    if (!CODEX_ACTION_CONTEXT_EVENTS.has(codexEvent)) return undefined;
    const auth = {
      kind: "action-context",
      event: codexEvent as "PreToolUse" | "PostToolUse" | "UserPromptSubmit",
    } as const;
    return {
      ...auth,
      ...(binding.matcher !== undefined ? { matcher: binding.matcher } : {}),
      command: buildHookDispatchCommand({
        dispatchBinary,
        specId,
        specEvent: binding.event,
        placement: auth,
        ...(binding.timeoutSeconds !== undefined ? { timeout: binding.timeoutSeconds } : {}),
      }),
    };
  }

  const auth: CodexHookPlacementAuthorization = { kind: "side-effect", event: codexEvent };
  return {
    ...auth,
    ...(binding.matcher !== undefined ? { matcher: binding.matcher } : {}),
    command: buildHookDispatchCommand({
      dispatchBinary,
      specId,
      specEvent: binding.event,
      placement: auth,
      ...(binding.timeoutSeconds !== undefined ? { timeout: binding.timeoutSeconds } : {}),
    }),
  };
}

function buildHooksFile(
  opts: MaterializeCodexOptions,
  pluginRoot: string,
): { hooks: CodexHooksFile; hasHooks: boolean } {
  if (opts.hookDispatchBinary !== undefined && !opts.hookDispatchBinary.includes("$PLUGIN_ROOT")) {
    throw new Error("Codex hook dispatch commands must be anchored through $PLUGIN_ROOT");
  }

  // Declarative PluginSpec path (`hooks: PortableHookBinding[]`)
  if (Array.isArray(opts.spec.hooks)) {
    const bindings = [...opts.spec.hooks].sort((a, b) => {
      const ev = a.event.localeCompare(b.event);
      if (ev !== 0) return ev;
      const auth = a.authority.localeCompare(b.authority);
      if (auth !== 0) return auth;
      return (a.matcher ?? "").localeCompare(b.matcher ?? "");
    });
    const preliminaryBinary =
      opts.hookDispatchBinary ?? 'node "$PLUGIN_ROOT/dist/hook-runner.mjs"';
    const hasMapped = bindings.some(
      (b) => mapPortableBindingToCodex(b, opts.spec.id, preliminaryBinary) !== undefined,
    );
    if (!hasMapped) return { hooks: { hooks: {} }, hasHooks: false };

    const dispatchBinary = resolveHookDispatchBinary(opts, pluginRoot);
    const grouped: CodexHooksFile["hooks"] = {};
    for (const binding of bindings) {
      const placement = mapPortableBindingToCodex(binding, opts.spec.id, dispatchBinary);
      if (!placement) continue;
      const entries = (grouped[placement.event] ??= []);
      entries.push({
        ...(placement.matcher !== undefined ? { matcher: placement.matcher } : {}),
        hooks: [placement.command],
      });
    }
    const hooks: CodexHooksFile["hooks"] = {};
    for (const event of Object.keys(grouped).sort() as Array<keyof typeof grouped>) {
      const entries = grouped[event];
      if (entries) hooks[event] = entries;
    }
    return { hooks: { hooks }, hasHooks: Object.keys(hooks).length > 0 };
  }

  // Legacy ExtensionSpec path (`hooks: Record<string, HookHandler>`)
  const policy = opts.hookPlacement ?? defaultCodexHookPlacement;
  const specEvents = Object.keys(opts.spec.hooks ?? {}).sort();
  if (specEvents.length === 0) {
    return { hooks: { hooks: {} }, hasHooks: false };
  }

  const preliminaryBinary =
    opts.hookDispatchBinary ?? 'node "$PLUGIN_ROOT/dist/hook-runner.mjs"';

  let anyPlacement = false;
  for (const specEvent of specEvents) {
    const placements = policy({
      specEvent,
      specId: opts.spec.id,
      dispatchBinary: preliminaryBinary,
      dispatchCommand: (placement) =>
        buildHookDispatchCommand({
          dispatchBinary: preliminaryBinary,
          specId: opts.spec.id,
          specEvent,
          placement,
        }),
    });
    if (placements.length > 0) {
      anyPlacement = true;
      break;
    }
  }

  if (!anyPlacement) {
    return { hooks: { hooks: {} }, hasHooks: false };
  }

  const dispatchBinary = resolveHookDispatchBinary(opts, pluginRoot);
  const grouped: CodexHooksFile["hooks"] = {};
  for (const specEvent of specEvents) {
    const placementInput: CodexHookPlacementInput = {
      specEvent,
      specId: opts.spec.id,
      dispatchBinary,
      dispatchCommand: (placement) =>
        buildHookDispatchCommand({
          dispatchBinary,
          specId: opts.spec.id,
          specEvent,
          placement,
        }),
    };
    for (const placement of policy(placementInput)) {
      const entries = (grouped[placement.event] ??= []);
      entries.push({
        ...(placement.matcher !== undefined ? { matcher: placement.matcher } : {}),
        hooks: [placement.command],
      });
    }
  }

  const hooks: CodexHooksFile["hooks"] = {};
  for (const event of Object.keys(grouped).sort() as Array<keyof typeof grouped>) {
    const entries = grouped[event];
    if (entries) hooks[event] = entries;
  }
  return { hooks: { hooks }, hasHooks: Object.keys(hooks).length > 0 };
}

function resolveHookDispatchBinary(opts: MaterializeCodexOptions, pluginRoot: string): string {
  if (opts.hookDispatchBinary !== undefined) {
    if (!opts.hookDispatchBinary.includes("$PLUGIN_ROOT")) {
      throw new Error("Codex hook dispatch commands must be anchored through $PLUGIN_ROOT");
    }
    const hasArtifact =
      DEFAULT_HOOK_RUNNER_CANDIDATES.some((rel) => existsFile(join(pluginRoot, rel))) ||
      LEGACY_HOOK_SPEC_CANDIDATES.some((rel) => existsFile(join(pluginRoot, rel))) ||
      (opts.hookRunnerPath !== undefined &&
        existsFile(safeJoin(pluginRoot, validateHookRunnerRel(opts.hookRunnerPath))));
    if (!hasArtifact) {
      throw new Error(
        "Codex hooks require dist/hook-runner.mjs (or dist/hook-spec.{mjs,js,cjs}) to exist before materialization",
      );
    }
    return opts.hookDispatchBinary;
  }

  if (opts.hookRunnerPath !== undefined) {
    const cleanRel = validateHookRunnerRel(opts.hookRunnerPath);
    const abs = safeJoin(pluginRoot, cleanRel);
    if (!existsFile(abs)) {
      throw new Error(`Codex hooks require ${cleanRel} to exist before materialization`);
    }
    return `node "$PLUGIN_ROOT/${cleanRel}"`;
  }

  for (const rel of DEFAULT_HOOK_RUNNER_CANDIDATES) {
    if (existsFile(join(pluginRoot, rel))) {
      return `node "$PLUGIN_ROOT/${rel}"`;
    }
  }

  throw new Error(
    "Codex hooks require dist/hook-runner.mjs (or hookRunnerPath / hookDispatchBinary) to exist before materialization",
  );
}

function validateHookRunnerRel(p: string): string {
  const cleanRel = p.replace(/^\.\//, "");
  if (!cleanRel || UNSAFE_RUNNER_PATH_RE.test(cleanRel)) {
    throw new Error(`Invalid Codex hookRunnerPath '${p}': contains disallowed shell characters`);
  }
  return cleanRel;
}

function buildHookDispatchCommand(args: {
  dispatchBinary: string;
  specId: string;
  specEvent: string;
  placement: CodexHookPlacementAuthorization;
  timeout?: number;
}): import("./types.ts").CodexHookCommand {
  return {
    type: "command",
    command: [
      args.dispatchBinary,
      shellQuote(args.specId),
      shellQuote(args.specEvent),
      shellQuote(args.placement.kind),
      shellQuote(args.placement.event),
    ].join(" "),
    timeout: args.timeout ?? 5,
  };
}

function existsFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function buildInterface(opts: MaterializeCodexOptions, hasMcp: boolean): CodexPluginInterface {
  const legacySpec = !isPluginSpec(opts.spec) ? opts.spec : undefined;
  const category = legacySpec?.category ?? "Productivity";
  const defaults: CodexPluginInterface = {
    displayName: toDisplayName(opts.spec.id),
    shortDescription: opts.spec.description,
    longDescription: opts.spec.description,
    category: toCategory(category),
    defaultPrompt: legacySpec?.command
      ? [`Use gonk ${legacySpec.command.name} in Codex.`]
      : [`Use gonk ${opts.spec.id} in Codex.`],
    brandColor: "#4F7CAC",
  };
  if (hasMcp) defaults.capabilities = ["Interactive"];
  return dropUndefined({ ...defaults, ...opts.interface });
}

function normalizeSkills(
  skills: readonly (CodexSkill | PluginSkillSource)[],
): PluginSkillSource[] {
  return skills.map((skill) => {
    if ("kind" in skill) return skill;
    return {
      kind: "inline",
      name: skill.name,
      description: skill.description,
      body: skill.body,
    };
  });
}

function buildDefaultSkills(
  spec: ExtensionSpec,
  placement?: SkillPlacementPolicy,
): CodexSkill[] {
  if (!spec.command) return [];
  const subcommands = Object.entries(spec.command.subcommands ?? {})
    .filter(([, subcommand]) => subcommand.requires?.() !== false)
    .sort(([a], [b]) => a.localeCompare(b)) as Parameters<SkillPlacementPolicy>[0]["subcommands"];
  const result =
    placement?.({ spec, command: spec.command, subcommands }) ??
    defaultSkillPlacement({ spec, command: spec.command, subcommands });
  return result === "drop" ? [] : [result];
}

const defaultSkillPlacement: SkillPlacementPolicy = ({ spec, command, subcommands }) => {
  const name = `gonk-${command.name}`;
  const verbs = subcommands.map(([verb, subcommand]) => `- ${verb}: ${subcommand.description}`);
  const body = [
    `# ${toDisplayName(command.name)}`,
    "",
    `Use this skill when Codex should work with the gonk ${command.name} capability.`,
    "",
    spec.description,
    "",
    ...(verbs.length > 0 ? ["Available verbs:", "", ...verbs, ""] : []),
    "This plugin is materialized from the shared gonk extension spec and exposes its runtime through the bundled MCP server when one is configured.",
  ].join("\n");
  return {
    name,
    description: command.description || spec.description,
    body,
  };
};

function packageNameToManifestName(packageName: string): string {
  return packageName.startsWith("@gonk/") ? packageName.slice("@gonk/".length) : packageName;
}

function toDisplayName(id: string): string {
  return id
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function toCategory(category: string): string {
  if (category === "operator") return "Developer Tools";
  if (category === "substrate") return "Productivity";
  return category.charAt(0).toUpperCase() + category.slice(1);
}

function dropUndefined<T extends Record<string, unknown>>(input: T): T {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as T;
}
