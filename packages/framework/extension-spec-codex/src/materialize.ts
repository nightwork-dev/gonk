import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
  MaterializationDiagnostic,
  PluginAuthor,
  PluginSkillSource,
  PluginSpec,
  PortableHookBinding,
} from "@gonk/extension-spec/plugin";
import { safeJoin } from "@gonk/utils/path";

import { defaultCodexHookPlacement, resolveCodexHookBinding } from "./placement.ts";
import type {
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
const LEGACY_HOOK_LAUNCHER_FILE = "gonk-codex-hook.mjs";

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
 *  Idempotent and staged: all manifests, hooks, and skills are validated and
 *  buffered in memory before touching disk, so a validation error never leaves
 *  a partially updated plugin tree. */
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
  const { hooks, hasHooks, legacyLauncherSource } = buildHooksFile(opts, pluginRoot);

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
    if (legacyLauncherSource !== undefined) {
      buffer.writeText(join(HOOKS_DIR, LEGACY_HOOK_LAUNCHER_FILE), legacyLauncherSource);
    }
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
    ownership: OWNERSHIP,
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

function mapPortableBindingToCodex(
  binding: PortableHookBinding,
  specId: string,
  dispatchBinary: string,
  diagnostics: MaterializationDiagnostic[],
): CodexHookPlacement | undefined {
  const resolved = resolveCodexHookBinding(binding);
  diagnostics.push(...resolved.diagnostics);
  if (!resolved.hostEvent) return undefined;

  const codexEvent = resolved.hostEvent;
  if (binding.authority === "boundary-context") {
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
): { hooks: CodexHooksFile; hasHooks: boolean; legacyLauncherSource?: string } {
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
    const diagnostics: MaterializationDiagnostic[] = [];
    const preliminaryBinary =
      opts.hookDispatchBinary ?? 'node "$PLUGIN_ROOT/dist/hook-runner.mjs"';
    const mappedBindings: PortableHookBinding[] = [];
    for (const binding of bindings) {
      const probe = mapPortableBindingToCodex(binding, opts.spec.id, preliminaryBinary, diagnostics);
      if (probe) mappedBindings.push(binding);
    }

    for (const d of diagnostics) {
      opts.onDiagnostic?.(d);
    }
    const errors = diagnostics.filter((d) => d.severity === "error");
    // Never silently drop enforcing hook policies unless the caller explicitly
    // opted out with `strict: false` AND registered a diagnostic handler.
    if (errors.length > 0 && !(opts.strict === false && opts.onDiagnostic !== undefined)) {
      throw new Error(
        `Codex materialization refused to silently drop enforcing hook binding(s) for '${opts.spec.id}':\n${errors.map((e) => `- [${e.code}] ${e.message}`).join("\n")}`,
      );
    }
    if (opts.strict === true && diagnostics.length > 0) {
      throw new Error(
        `Codex materialization failed in strict mode for '${opts.spec.id}':\n${diagnostics.map((d) => `- [${d.code}] ${d.message}`).join("\n")}`,
      );
    }

    if (mappedBindings.length === 0) {
      return { hooks: { hooks: {} }, hasHooks: false };
    }

    const { dispatchBinary, legacyLauncherSource } = resolveHookDispatch(opts, pluginRoot);
    const grouped: CodexHooksFile["hooks"] = {};
    for (const binding of mappedBindings) {
      const placement = mapPortableBindingToCodex(binding, opts.spec.id, dispatchBinary, []);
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
    return {
      hooks: { hooks },
      hasHooks: Object.keys(hooks).length > 0,
      ...(legacyLauncherSource !== undefined ? { legacyLauncherSource } : {}),
    };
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

  const { dispatchBinary, legacyLauncherSource } = resolveHookDispatch(opts, pluginRoot);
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
  return {
    hooks: { hooks },
    hasHooks: Object.keys(hooks).length > 0,
    ...(legacyLauncherSource !== undefined ? { legacyLauncherSource } : {}),
  };
}

function resolveHookDispatch(
  opts: MaterializeCodexOptions,
  pluginRoot: string,
): { dispatchBinary: string; legacyLauncherSource?: string } {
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
    return { dispatchBinary: opts.hookDispatchBinary };
  }

  if (opts.hookRunnerPath !== undefined) {
    const cleanRel = validateHookRunnerRel(opts.hookRunnerPath);
    const abs = safeJoin(pluginRoot, cleanRel);
    if (!existsFile(abs)) {
      throw new Error(`Codex hooks require ${cleanRel} to exist before materialization`);
    }
    return { dispatchBinary: `node "$PLUGIN_ROOT/${cleanRel}"` };
  }

  for (const rel of DEFAULT_HOOK_RUNNER_CANDIDATES) {
    if (existsFile(join(pluginRoot, rel))) {
      return { dispatchBinary: `node "$PLUGIN_ROOT/${rel}"` };
    }
  }

  // Backward-compatible fallback for existing plugins (such as codex-comms)
  // that ship `dist/hook-spec.{mjs,js,cjs}` rather than `dist/hook-runner.mjs`:
  // emit the pre-bundled TypeScript standalone launcher (zero fn.toString()).
  if (LEGACY_HOOK_SPEC_CANDIDATES.some((rel) => existsFile(join(pluginRoot, rel)))) {
    return {
      dispatchBinary: `node "$PLUGIN_ROOT/${HOOKS_DIR}/${LEGACY_HOOK_LAUNCHER_FILE}"`,
      legacyLauncherSource: loadStandaloneHookRunnerBundle(),
    };
  }

  throw new Error(
    "Codex hooks require dist/hook-runner.mjs (or legacy dist/hook-spec.{mjs,js,cjs}) to exist before materialization",
  );
}

function loadStandaloneHookRunnerBundle(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, "standalone-hook-runner.js"),
    join(here, "..", "dist", "standalone-hook-runner.js"),
  ];
  for (const candidate of candidates) {
    if (existsFile(candidate)) {
      return readFileSync(candidate, "utf8");
    }
  }
  throw new Error(
    "Missing pre-bundled standalone-hook-runner.js in @gonk/extension-spec-codex/dist; run `pnpm build` first or bundle dist/hook-runner.mjs in the plugin.",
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
