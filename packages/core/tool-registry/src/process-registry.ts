/**
 * Process-wide registry of `ToolDefinition`s and loaded Gonk extensions across
 * hosts (Pi, CLI, MCP, etc.).
 *
 * Uses a `globalThis` singleton keyed by
 * `Symbol.for("@gonk/tool-registry-pi:process-registry")` so multiple bundled
 * copies or separate packages (`@gonk/tool-registry`, `@gonk/tool-registry-pi`,
 * `@gonk/extension-spec`) always observe the exact same store.
 */

import type {
  CapabilityReadiness,
  CapabilityState,
  ToolDefinition,
} from "./types.ts";

const REGISTRY_KEY = Symbol.for("@gonk/tool-registry-pi:process-registry");

/** Record of a gonk extension that has been wired into the host. Recorded
 *  by `registerSpecExtension` (and CLI / MCP equivalents) at extension
 *  setup time. */
export interface GonkExtensionRecord {
  /** Stable spec id (e.g. "introspect", "memory", "gonk"). Comes from
   *  `ExtensionSpec.id`. */
  specId: string;
  /** npm package name (e.g. "@gonk/pi-introspect"). Optional because
   *  some hosts may not have a package identity (e.g. tests). */
  packageName?: string;
  /** Wall-clock timestamp at registration. Useful for "loaded at" output. */
  loadedAt: number;
  /** Capability readiness descriptors declared on the extension's spec.
   *  Recorded here so status surfaces (`harness_status`, `doctor`) can report
   *  a capability even when its tool was dropped by a false `requires()`. */
  readiness?: CapabilityReadiness[];
}

interface ProcessRegistryStore {
  /** Tools keyed by name. Last-write-wins on duplicate registration. */
  tools: Map<string, ToolDefinition>;
  /** Loaded extensions keyed by package name (when known) or spec id.
   *  Last-write-wins on duplicate registration — matches the tools rule. */
  extensions: Map<string, GonkExtensionRecord>;
}

interface GlobalWithRegistry {
  [REGISTRY_KEY]?: ProcessRegistryStore;
}

function store(): ProcessRegistryStore {
  const g = globalThis as unknown as GlobalWithRegistry;
  let s = g[REGISTRY_KEY];
  if (!s) {
    s = { tools: new Map(), extensions: new Map() };
    g[REGISTRY_KEY] = s;
  }
  if (!s.extensions) s.extensions = new Map();
  if (!s.tools) s.tools = new Map();
  return s;
}

/** Record a `ToolDefinition` in the process-wide gonk registry. Idempotent
 *  — repeat calls with the same `tool.name` overwrite the prior entry. */
export function recordGonkTool(tool: ToolDefinition): void {
  store().tools.set(tool.name, tool);
}

/** Return the live ToolDefinition list as a snapshot. */
export function listGonkTools(): ToolDefinition[] {
  return Array.from(store().tools.values());
}

/** Look up a single ToolDefinition by name. */
export function findGonkTool(name: string): ToolDefinition | undefined {
  return store().tools.get(name);
}

/** Drop every recorded tool. Intended for test isolation. */
export function clearGonkTools(): void {
  store().tools.clear();
}

/** Record a gonk extension load in the process-wide registry. Keyed by
 *  `packageName` when provided, otherwise by `specId`. Repeat calls overwrite
 *  the prior entry. */
export function recordGonkExtension(
  record: Omit<GonkExtensionRecord, "loadedAt"> & { loadedAt?: number },
): void {
  const key = record.packageName ?? record.specId;
  const full: GonkExtensionRecord = {
    specId: record.specId,
    ...(record.packageName !== undefined ? { packageName: record.packageName } : {}),
    ...(record.readiness !== undefined ? { readiness: record.readiness } : {}),
    loadedAt: record.loadedAt ?? Date.now(),
  };
  store().extensions.set(key, full);
}

/** Return the live extension list as a snapshot in insertion order. */
export function listGonkExtensions(): GonkExtensionRecord[] {
  return Array.from(store().extensions.values());
}

/** Look up an extension record by package name or spec id. Package name takes
 *  precedence; falls back to scanning by `specId`. */
export function findGonkExtension(nameOrId: string): GonkExtensionRecord | undefined {
  const exts = store().extensions;
  const direct = exts.get(nameOrId);
  if (direct) return direct;
  for (const ext of exts.values()) {
    if (ext.specId === nameOrId) return ext;
  }
  return undefined;
}

/** Drop every recorded extension. Intended for test isolation. */
export function clearGonkExtensions(): void {
  store().extensions.clear();
}

/** A capability's resolved readiness — `CapabilityState` flattened with its
 *  id + label. The shared shape both `harness_status` (agent) and `doctor`
 *  (human) render. */
export interface CapabilityReport {
  id: string;
  label: string;
  status: "ready" | "degraded" | "needs-setup";
  detail?: string;
  fix?: string;
  settingsKeys?: string[];
}

/** Run every recorded extension's readiness probes and flatten to a sorted
 *  report. Reads the process-wide registry by default; tests inject a fake
 *  provider. */
export function probeReadiness(
  provider: () => GonkExtensionRecord[] = listGonkExtensions,
): CapabilityReport[] {
  const out: CapabilityReport[] = [];
  for (const ext of provider()) {
    for (const r of ext.readiness ?? []) {
      let state: CapabilityState;
      try {
        state = r.probe();
      } catch {
        state = {
          status: "needs-setup",
          detail: "readiness probe threw",
          fix: "check the extension's configuration wiring",
        };
      }
      const report: CapabilityReport = { id: r.id, label: r.label, status: state.status };
      if ("detail" in state && state.detail !== undefined) report.detail = state.detail;
      if ("fix" in state) report.fix = state.fix;
      if ("settingsKeys" in state && state.settingsKeys !== undefined) {
        report.settingsKeys = state.settingsKeys;
      }
      out.push(report);
    }
  }
  out.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}
