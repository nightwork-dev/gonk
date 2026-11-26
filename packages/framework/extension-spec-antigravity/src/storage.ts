import {
  acquireDefaultHostStorage,
  type AcquireBoundDefaultHostStorageOptions,
  type AcquireDefaultHostStorageOptions,
  type DefaultStorageConsumer,
  type HostBoundStorageLease,
  type HostStorageLease,
} from "@gonk/store/host-storage";

export type AntigravityStorageConsumer = DefaultStorageConsumer;
export type AntigravityStorageLease = HostStorageLease;
export type AntigravityBoundStorageLease = HostBoundStorageLease;
export type AcquireAntigravityStorageOptions = AcquireDefaultHostStorageOptions;
export type AcquireBoundAntigravityStorageOptions = AcquireBoundDefaultHostStorageOptions;

/** Acquire host-owned Gonk storage using the shared compatibility layout so
 *  Antigravity sessions share Comms, jobs, memory, and persona state with Pi,
 *  Codex, and Claude Code — completely independent of isolated `GEMINI_HOME`
 *  plugin placement directories. */
export function acquireAntigravityStorage(
  options: AcquireBoundAntigravityStorageOptions,
): AntigravityBoundStorageLease;
export function acquireAntigravityStorage(
  options: AcquireAntigravityStorageOptions,
): AntigravityStorageLease;
export function acquireAntigravityStorage(
  options: AcquireAntigravityStorageOptions,
): AntigravityStorageLease {
  return acquireDefaultHostStorage(options);
}
