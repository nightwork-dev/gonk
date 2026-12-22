import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { canonicalPath, ensureSubstrateDir, resolveTierHomes, type ScopeEnvironment, type ScopeName, type ScopeStore } from "@gonk/scope";
import { InMemoryKv, type SyncStore } from "@mirk/store";
import { SqliteAdapter } from "@mirk/store/sqlite";
import type { VectorStore } from "@mirk/store/vector";

import { formatBackupPath } from "./format-upgrade.ts";
import { bindGonkSyncState, type GonkSyncState, type GonkSyncStateSource, type GonkSyncStateTier } from "./state.ts";

export type LegacyStorageLayout = "memory" | "pi-flat" | "pi-tiered" | "skills";

export interface HostStorageSource extends GonkSyncStateSource {
  vector(tier: ScopeName): VectorStore;
}

export interface HostStorageLease {
  readonly source: HostStorageSource;
  close(): void;
}

export interface HostBoundStorageLease extends HostStorageLease {
  readonly state: GonkSyncState;
}

export interface HostStoragePolicy<Consumer extends string> {
  readonly layout: Readonly<Record<Consumer, LegacyStorageLayout>>;
  readonly allowUnboundMemoryFor?: ReadonlySet<Consumer>;
}

/** Canonical Gonk capability storage consumers shared across hosts (Pi, Codex,
 *  Claude, Antigravity). Hosts that follow the established compatibility layout
 *  can reuse `DEFAULT_HOST_STORAGE_POLICY` directly instead of duplicating it. */
export type DefaultStorageConsumer =
  | "memory" | "persona" | "knowing" | "introspect" | "probe"
  | "autotune" | "image" | "jobs" | "persist" | "rlm" | "comms"
  | "curator" | "handoff" | "reflector" | "subagent" | "work-items" | "skill-creator";

export const DEFAULT_HOST_STORAGE_POLICY: HostStoragePolicy<DefaultStorageConsumer> = {
  layout: {
    memory: "memory", persona: "memory", knowing: "memory", introspect: "memory", probe: "memory",
    autotune: "pi-flat", image: "pi-flat", jobs: "pi-flat", persist: "pi-flat", rlm: "pi-flat",
    comms: "pi-tiered", curator: "pi-tiered", handoff: "pi-tiered", reflector: "pi-tiered",
    subagent: "pi-tiered", "work-items": "pi-tiered", "skill-creator": "skills",
  },
  allowUnboundMemoryFor: new Set<DefaultStorageConsumer>(["skill-creator"]),
};

export interface AcquireDefaultHostStorageOptions
  extends Omit<AcquireHostStorageOptions<DefaultStorageConsumer>, "policy"> {
  env: ScopeEnvironment;
}

export interface AcquireBoundDefaultHostStorageOptions
  extends Omit<AcquireBoundHostStorageOptions<DefaultStorageConsumer>, "policy"> {
  scope: ScopeStore;
}

/** Acquire a host-owned storage lease using Gonk's shared default layout policy. */
export function acquireDefaultHostStorage(options: AcquireBoundDefaultHostStorageOptions): HostBoundStorageLease;
export function acquireDefaultHostStorage(options: AcquireDefaultHostStorageOptions): HostStorageLease;
export function acquireDefaultHostStorage(options: AcquireDefaultHostStorageOptions): HostStorageLease {
  return acquireHostStorage({ ...options, policy: DEFAULT_HOST_STORAGE_POLICY });
}

export interface AcquireHostStorageOptions<Consumer extends string> {
  consumer: Consumer;
  policy: HostStoragePolicy<Consumer>;
  scope?: ScopeStore;
  env: ScopeEnvironment;
  defaultTier?: ScopeName;
}

export interface AcquireBoundHostStorageOptions<Consumer extends string>
  extends AcquireHostStorageOptions<Consumer> {
  scope: ScopeStore;
}

interface PoolEntry { readonly adapter: SqliteAdapter; leases: number; }

/**
 * Acquires a host-owned Mirk lease using the established Gonk compatibility
 * paths. A host supplies its finite consumer-to-layout policy; capability code
 * only receives the resulting source or bound state.
 */
export function acquireHostStorage<Consumer extends string>(options: AcquireBoundHostStorageOptions<Consumer>): HostBoundStorageLease;
export function acquireHostStorage<Consumer extends string>(options: AcquireHostStorageOptions<Consumer>): HostStorageLease;
export function acquireHostStorage<Consumer extends string>(options: AcquireHostStorageOptions<Consumer>): HostStorageLease {
  const entries = registry();
  const adapters = new Map<string, PoolEntry>();
  const unbound = new Map<ScopeName, InMemoryKv>();
  let closed = false;
  const canUseUnboundMemory = options.policy.allowUnboundMemoryFor?.has(options.consumer) ?? false;

  const source: HostStorageSource = {
    kv(tier) { return kvFor(tier); },
    vector(tier) { return vectorFor(tier); },
    transaction(tier, work) {
      if (closed) throw new Error("host storage lease is closed");
      const home = resolveTierHomes(options.env).get(tier);
      if (!home) {
        throw new Error(`host ${options.consumer} storage has no transactional store for unbound tier '${tier}'`);
      }
      return adapterFor(tier, home).transaction(work, "immediate");
    },
  };
  const state = options.scope ? dynamicBoundState(options.scope, source, options.defaultTier) : undefined;

  function kvFor(tier: ScopeName): SyncStore {
    if (closed) throw new Error("host storage lease is closed");
    const home = resolveTierHomes(options.env).get(tier);
    if (!home && canUseUnboundMemory) {
      let memory = unbound.get(tier);
      if (!memory) unbound.set(tier, memory = new InMemoryKv());
      return memory;
    }
    return adapterFor(tier, home).kv;
  }

  function vectorFor(tier: ScopeName): VectorStore {
    if (closed) throw new Error("host storage lease is closed");
    const home = resolveTierHomes(options.env).get(tier);
    if (!home && canUseUnboundMemory) {
      throw new Error(`host storage has no vector port for unbound tier '${tier}'`);
    }
    return adapterFor(tier, home).vector;
  }

  function adapterFor(tier: ScopeName, home: string | undefined): SqliteAdapter {
    if (!home) throw new Error(`host ${options.consumer} storage has no configured home for tier '${tier}'`);
    const path = physicalDbPath(resolveHostStoragePath(options.policy.layout[options.consumer], tier, home));
    const leased = adapters.get(path);
    if (leased) return leased.adapter;
    let entry = entries.get(path);
    if (!entry) {
      entry = { adapter: new SqliteAdapter({ path, backupPath: formatBackupPath(path) }), leases: 0 };
      entries.set(path, entry);
    }
    entry.leases += 1;
    adapters.set(path, entry);
    return entry.adapter;
  }

  const lease: HostStorageLease = {
    source,
    close() {
      if (closed) return;
      closed = true;
      for (const [path, entry] of adapters) {
        entry.leases -= 1;
        if (entry.leases === 0) { entry.adapter.close(); entries.delete(path); }
      }
      adapters.clear();
      unbound.clear();
    },
  };
  return state === undefined ? lease : ({ ...lease, state } as HostBoundStorageLease);
}

/**
 * An existing compatibility database always wins, per layout. A home with none
 * gets `{runtime-root}/{tier}/state.db`, the same file for every layout.
 * Consumers that share it keep their records apart by namespace, and two
 * consumers on one file already shared an adapter before this helper existed
 * (every memory-layout consumer used `memory-state/state.db`, every pi-flat
 * consumer `pi-state/state.db`). The fresh path is not split by layout: homes
 * created by 0.13.0 already hold data there, and a new subfolder would orphan it.
 */
export function resolveHostStoragePath(layout: LegacyStorageLayout, tier: ScopeName, home: string): string {
  for (const legacy of legacyPaths(layout, tier, home)) if (existsSync(legacy)) return legacy;
  return join(resolveHostRuntimeRoot(tier, home), tier, "state.db");
}

/** Gonk-owned runtime root for a resolved scope home. */
export function resolveHostRuntimeRoot(tier: ScopeName, home: string): string {
  return isPureSubstrateHome(tier, home) ? join(home, "gonk") : join(home, ".agents", "gonk");
}

function legacyPaths(layout: LegacyStorageLayout, tier: ScopeName, home: string): string[] {
  const roots = isPureSubstrateHome(tier, home)
    ? [home, join(home, ".agents"), join(home, ".gonk")]
    : [join(home, ".agents"), join(home, ".gonk"), home];
  switch (layout) {
    case "memory": return roots.map((root) => join(root, "memory-state", "state.db"));
    case "pi-flat": return roots.map((root) => join(root, "pi-state", "state.db"));
    case "pi-tiered": return roots.map((root) => join(root, "pi-state", tier, "state.db"));
    case "skills": return roots.map((root) => join(root, "store", "skills", "state.db"));
  }
}

function isPureSubstrateHome(tier: ScopeName, home: string): boolean {
  if (tier === "session") return true;
  const parts = home.split(/[\\/]/);
  const index = parts.indexOf(".agents");
  return index >= 0 && parts[index + 1] === "native";
}

function dynamicBoundState(scope: ScopeStore, source: HostStorageSource, defaultTier?: ScopeName): GonkSyncState {
  const resolvedDefault = defaultTier ?? "global";
  const tier = (name: ScopeName): GonkSyncStateTier => {
    source.kv(name);
    return {
      tier: name,
      transaction(work) { return bindGonkSyncState(scope, source, { defaultTier: name }).transaction(work); },
      kv(namespace) { return bindGonkSyncState(scope, source, { defaultTier: name }).kv(namespace); },
      vector(namespace) { return bindGonkSyncState(scope, source, { defaultTier: name }).vector(namespace); },
    };
  };
  const defaultView = tier(resolvedDefault);
  return {
    scope, tier: resolvedDefault, at: tier,
    transaction: (work) => defaultView.transaction(work),
    kv(tierOrNamespace: string, namespace?: string): SyncStore {
      return namespace === undefined ? defaultView.kv(tierOrNamespace) : tier(tierOrNamespace as ScopeName).kv(namespace);
    },
    vector(tierOrNamespace: string, namespace?: string): VectorStore {
      return namespace === undefined ? defaultView.vector(tierOrNamespace) : tier(tierOrNamespace as ScopeName).vector(namespace);
    },
  };
}

function physicalDbPath(requested: string): string {
  ensureSubstrateDir(dirname(requested));
  return canonicalPath(requested);
}

function registry(): Map<string, PoolEntry> {
  // One pool per adapter shape. v1 pools hold Mirk 0.14 adapters, whose vectors
  // have no named spaces.
  const symbol = Symbol.for("gonk.host-storage.v2");
  const global = globalThis as typeof globalThis & { [key: symbol]: Map<string, PoolEntry> | undefined };
  return global[symbol] ??= new Map();
}
