import {
  acquireHostStorage,
  type AcquireBoundHostStorageOptions,
  type AcquireHostStorageOptions,
  type HostBoundStorageLease,
  type HostStorageLease,
  type HostStoragePolicy,
} from "@gonk/store/host-storage";
import type { ScopeEnvironment, ScopeStore } from "@gonk/scope";

/** The Claude host shares Pi's established storage for knowing memory, so a
 * memory one host writes is the memory the other reads. This mapping belongs
 * to the host, never to a capability. */
export type ClaudeStorageConsumer = "knowing";

const CLAUDE_STORAGE_POLICY: HostStoragePolicy<ClaudeStorageConsumer> = {
  layout: { knowing: "memory" },
};

export type ClaudeStorageLease = HostStorageLease;
export type ClaudeBoundStorageLease = HostBoundStorageLease;

export interface AcquireClaudeStorageOptions extends Omit<AcquireHostStorageOptions<ClaudeStorageConsumer>, "policy"> {
  env: ScopeEnvironment;
}
export interface AcquireBoundClaudeStorageOptions extends Omit<AcquireBoundHostStorageOptions<ClaudeStorageConsumer>, "policy"> {
  scope: ScopeStore;
}

export function acquireClaudeStorage(options: AcquireBoundClaudeStorageOptions): ClaudeBoundStorageLease;
export function acquireClaudeStorage(options: AcquireClaudeStorageOptions): ClaudeStorageLease;
export function acquireClaudeStorage(options: AcquireClaudeStorageOptions): ClaudeStorageLease {
  return acquireHostStorage({ ...options, policy: CLAUDE_STORAGE_POLICY });
}
