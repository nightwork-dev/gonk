import {
  acquireDefaultHostStorage,
  type AcquireBoundDefaultHostStorageOptions,
  type AcquireDefaultHostStorageOptions,
  type DefaultStorageConsumer,
  type HostBoundStorageLease,
  type HostStorageLease,
} from "@gonk/store/host-storage";

/** The Codex host shares Gonk's default host-storage compatibility policy so
 *  Codex sessions share Comms, jobs, memory, and persona state with Pi,
 *  Claude Code, and Antigravity — independent of `CODEX_HOME` plugin placement. */
export type CodexStorageConsumer = DefaultStorageConsumer;

export type CodexStorageLease = HostStorageLease;
export type CodexBoundStorageLease = HostBoundStorageLease;

export type AcquireCodexStorageOptions = AcquireDefaultHostStorageOptions;
export type AcquireBoundCodexStorageOptions = AcquireBoundDefaultHostStorageOptions;

export function acquireCodexStorage(
  options: AcquireBoundCodexStorageOptions,
): CodexBoundStorageLease;
export function acquireCodexStorage(options: AcquireCodexStorageOptions): CodexStorageLease;
export function acquireCodexStorage(options: AcquireCodexStorageOptions): CodexStorageLease {
  return acquireDefaultHostStorage(options);
}
