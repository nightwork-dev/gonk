import {
  acquireDefaultHostStorage,
  resolveHostRuntimeRoot,
  type AcquireBoundDefaultHostStorageOptions,
  type AcquireDefaultHostStorageOptions,
  type DefaultStorageConsumer,
  type HostBoundStorageLease,
  type HostStorageLease,
} from "@gonk/store/host-storage";
import type { ScopeName, ScopeStore } from "@gonk/scope";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** Pi's host-owned compatibility policy delegates to Gonk's shared default
 *  host storage policy so Pi, Codex, Claude, and Antigravity stay aligned. */
export type PiStorageConsumer = DefaultStorageConsumer;

export type PiStorageSource = HostStorageLease["source"];
export type PiStorageLease = HostStorageLease;
export type PiBoundStorageLease = HostBoundStorageLease;

export type AcquirePiStorageOptions = AcquireDefaultHostStorageOptions;
export type AcquireBoundPiStorageOptions = AcquireBoundDefaultHostStorageOptions;

export function acquirePiStorage(options: AcquireBoundPiStorageOptions): PiBoundStorageLease;
export function acquirePiStorage(options: AcquirePiStorageOptions): PiStorageLease;
export function acquirePiStorage(options: AcquirePiStorageOptions): PiStorageLease {
  return acquireDefaultHostStorage(options);
}

/** Autotune keeps its cross-process `wx` claim algorithm, but Pi's host policy
 *  decides its compatibility location. */
export function resolvePiAutotuneClaimsDir(scope: ScopeStore, tier: ScopeName): string {
  const home = scope.home(tier);
  if (!home) throw new Error(`Pi autotune claims have no configured home for tier '${tier}'`);
  const legacy = join(home, ".gonk", "autotune-claims");
  if (existsSync(legacy)) return legacy;
  return join(resolveHostRuntimeRoot(tier, home), tier, "autotune-claims");
}
