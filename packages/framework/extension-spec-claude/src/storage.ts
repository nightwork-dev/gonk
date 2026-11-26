import {
  acquireDefaultHostStorage,
  type AcquireBoundDefaultHostStorageOptions,
  type AcquireDefaultHostStorageOptions,
  type DefaultStorageConsumer,
  type HostBoundStorageLease,
  type HostStorageLease,
} from "@gonk/store/host-storage";

export type ClaudeStorageConsumer = DefaultStorageConsumer;
export type ClaudeStorageLease = HostStorageLease;
export type ClaudeBoundStorageLease = HostBoundStorageLease;
export type AcquireClaudeStorageOptions = AcquireDefaultHostStorageOptions;
export type AcquireBoundClaudeStorageOptions = AcquireBoundDefaultHostStorageOptions;

/** Acquire host-owned Gonk storage using the shared compatibility layout so
 *  Claude Code sessions share Comms, jobs, memory, and persona state with Pi,
 *  Codex, and Antigravity — completely independent of `CLAUDE_CONFIG_DIR`
 *  plugin placement directories. */
export function acquireClaudeStorage(
  options: AcquireBoundClaudeStorageOptions,
): ClaudeBoundStorageLease;
export function acquireClaudeStorage(options: AcquireClaudeStorageOptions): ClaudeStorageLease;
export function acquireClaudeStorage(options: AcquireClaudeStorageOptions): ClaudeStorageLease {
  return acquireDefaultHostStorage(options);
}
