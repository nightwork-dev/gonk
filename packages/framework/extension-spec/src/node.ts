/**
 * Shared Node.js materializer and bundled ESM hook-runner primitives for
 * out-of-process Gonk host adapters (Antigravity, Claude Code, Codex).
 *
 * Kept on its own `./node` subpath so `@gonk/extension-spec` and
 * `@gonk/extension-spec/plugin` remain 100% client-safe.
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  type Stats,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import { safeJoin } from "@gonk/utils/path";

import type { MaterializationDiagnostic, MaterializationManifest, PluginSkillSource } from "./plugin.ts";

// =============================================================================
// Constants & validation
// =============================================================================

export const MATERIALIZE_MANIFEST_FILE = ".gonk-materialize.json";
export const DEFAULT_MAX_HOOK_CONTEXT_CHARS = 16_384;

const KEBAB_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function assertValidPluginId(id: string, context = "plugin"): void {
  if (!KEBAB_ID_RE.test(id)) {
    throw new Error(`Invalid ${context} id '${id}': expected lowercase kebab-case`);
  }
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

// =============================================================================
// Filesystem containment (lexical + symlink / realpath verification)
// =============================================================================

function safeLstat(filePath: string): Stats | null {
  try {
    return lstatSync(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/** Verify `relPath` stays strictly inside `pluginRoot` both lexically
 *  (`safeJoin`) and on the real filesystem (no intermediate or target symlink,
 *  including dangling symlinks, may redirect writes or deletes outside
 *  `pluginRoot`). */
export function assertContainedRealPath(pluginRoot: string, relPath: string): string {
  const resolvedRoot = resolve(pluginRoot);
  const abs = safeJoin(resolvedRoot, relPath);

  const rootStat = safeLstat(resolvedRoot);
  if (rootStat) {
    if (rootStat.isSymbolicLink()) {
      throw new Error(`Plugin root must not be a symbolic link: ${resolvedRoot}`);
    }
    if (!rootStat.isDirectory()) {
      throw new Error(`Plugin root must be a directory: ${resolvedRoot}`);
    }
    const realRoot = realpathSync(resolvedRoot);
    const relFromRoot = relative(resolvedRoot, abs);
    if (!relFromRoot) return abs;

    const segments = relFromRoot.split(sep).filter(Boolean);
    let current = resolvedRoot;
    for (let i = 0; i < segments.length; i += 1) {
      current = join(current, segments[i]!);
      const stat = safeLstat(current);
      if (!stat) {
        // Remaining segments do not exist yet, so they cannot be symlinks.
        break;
      }
      if (stat.isSymbolicLink()) {
        throw new Error(`Path traverses a symbolic link inside plugin root: ${current}`);
      }
      const realCurrent = realpathSync(current);
      if (realCurrent !== realRoot && !realCurrent.startsWith(`${realRoot}${sep}`)) {
        throw new Error(`Resolved path escapes plugin root: ${current}`);
      }
      if (i < segments.length - 1 && !stat.isDirectory()) {
        throw new Error(`Cannot traverse non-directory path inside plugin root: ${current}`);
      }
    }
  }

  return abs;
}

// =============================================================================
// Staged filesystem buffer, manifest sidecar, and sweep
// =============================================================================

/** Staged write buffer for plugin materializers.
 *
 *  All writes are validated and buffered in memory first so an error midway
 *  through preparing manifests, hooks, or skills never leaves a partially
 *  updated plugin tree on disk. Call `flush()` (or `finalizeMaterialization`)
 *  to verify realpath containment and commit all staged files atomically with
 *  rollback on mid-flush failure. */
export class PluginWriteBuffer {
  private readonly staged = new Map<string, string | Buffer>();
  readonly pluginRoot: string;

  constructor(pluginRoot: string) {
    this.pluginRoot = resolve(pluginRoot);
  }

  writeText(relPath: string, content: string): void {
    safeJoin(this.pluginRoot, relPath);
    const normalized = normalizeRel(relPath);
    this.staged.set(normalized, content);
  }

  writeBytes(relPath: string, content: Buffer): void {
    safeJoin(this.pluginRoot, relPath);
    const normalized = normalizeRel(relPath);
    this.staged.set(normalized, Buffer.from(content));
  }

  writeJson(relPath: string, value: unknown): void {
    this.writeText(relPath, `${JSON.stringify(value, null, 2)}\n`);
  }

  relativePaths(): string[] {
    return [...this.staged.keys()].sort();
  }

  /** Pre-validate filesystem containment and directory/file structure for every
   *  staged target, then commit all buffered entries with automatic rollback on
   *  any mid-flush error (writing `.gonk-materialize.json` last). */
  flush(): void {
    const rootStat = safeLstat(this.pluginRoot);
    if (rootStat) {
      if (rootStat.isSymbolicLink()) {
        throw new Error(`Plugin root must not be a symbolic link: ${this.pluginRoot}`);
      }
      if (!rootStat.isDirectory()) {
        throw new Error(`Plugin root must be a directory: ${this.pluginRoot}`);
      }
    }

    const keys = this.relativePaths();

    // Pre-flight 1: detect file-vs-directory conflicts within the staged batch itself.
    const requiredDirPrefixes = new Set<string>();
    for (const rel of keys) {
      const parts = rel.split("/").filter(Boolean);
      for (let i = 1; i < parts.length; i += 1) {
        requiredDirPrefixes.add(parts.slice(0, i).join("/"));
      }
    }
    for (const rel of keys) {
      if (requiredDirPrefixes.has(rel)) {
        throw new Error(
          `Cannot stage file '${rel}' because another staged entry requires it to be a directory`,
        );
      }
    }

    // Pre-flight 2: verify containment, symlink safety, ancestor directories, and
    // target leaf types for every entry before mutating anything on disk.
    const targets: Array<{ rel: string; abs: string; data: string | Buffer }> = [];
    for (const rel of keys) {
      const abs = assertContainedRealPath(this.pluginRoot, rel);
      const segments = relative(this.pluginRoot, abs).split(sep).filter(Boolean);
      let current = this.pluginRoot;
      for (let i = 0; i < segments.length; i += 1) {
        current = join(current, segments[i]!);
        const stat = safeLstat(current);
        if (!stat) break;
        if (stat.isSymbolicLink()) {
          throw new Error(`Path traverses a symbolic link inside plugin root: ${current}`);
        }
        const isLeaf = i === segments.length - 1;
        if (!isLeaf && !stat.isDirectory()) {
          throw new Error(`Cannot create directory under non-directory path: ${current}`);
        }
        if (isLeaf && !stat.isFile()) {
          throw new Error(`Cannot overwrite non-file path inside plugin root: ${current}`);
        }
      }
      targets.push({ rel, abs, data: this.staged.get(rel)! });
    }

    // Commit phase with transactional rollback so any unexpected mid-flush failure
    // restores previously existing files and prunes newly created directories.
    const createdDirs: string[] = [];
    const backups: Array<{ abs: string; existed: boolean; previousContent?: Buffer }> = [];
    const tempFiles: string[] = [];

    const ensureDirTracked = (dirPath: string): void => {
      const missing: string[] = [];
      let cursor = resolve(dirPath);
      while (!safeLstat(cursor)) {
        missing.push(cursor);
        const parent = dirname(cursor);
        if (parent === cursor) break;
        cursor = parent;
      }
      for (let i = missing.length - 1; i >= 0; i -= 1) {
        mkdirSync(missing[i]!);
        createdDirs.push(missing[i]!);
      }
    };

    try {
      ensureDirTracked(this.pluginRoot);

      // Write regular content files first, sidecar manifest last.
      const regular = targets.filter((t) => t.rel !== MATERIALIZE_MANIFEST_FILE);
      const sidecar = targets.filter((t) => t.rel === MATERIALIZE_MANIFEST_FILE);
      const ordered = [...regular, ...sidecar];

      for (let idx = 0; idx < ordered.length; idx += 1) {
        const entry = ordered[idx]!;
        const parent = dirname(entry.abs);
        if (parent !== this.pluginRoot) {
          assertContainedRealPath(this.pluginRoot, relative(this.pluginRoot, parent));
          ensureDirTracked(parent);
        }
        assertContainedRealPath(this.pluginRoot, entry.rel);

        const existingStat = safeLstat(entry.abs);
        if (existingStat) {
          if (existingStat.isSymbolicLink() || !existingStat.isFile()) {
            throw new Error(`Cannot overwrite non-file path inside plugin root: ${entry.abs}`);
          }
          backups.push({
            abs: entry.abs,
            existed: true,
            previousContent: readFileSync(entry.abs),
          });
        } else {
          backups.push({ abs: entry.abs, existed: false });
        }

        const tmpPath = join(
          parent,
          `.gonk-tmp-${process.pid}-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 8)}`,
        );
        tempFiles.push(tmpPath);
        if (typeof entry.data === "string") {
          writeFileSync(tmpPath, entry.data, "utf8");
        } else {
          writeFileSync(tmpPath, entry.data);
        }
        renameSync(tmpPath, entry.abs);
        tempFiles.pop();
      }
    } catch (err) {
      // Best-effort cleanup of any live temp file.
      for (let i = tempFiles.length - 1; i >= 0; i -= 1) {
        try {
          rmSync(tempFiles[i]!, { force: true });
        } catch {
          // Ignore cleanup errors.
        }
      }
      // Best-effort rollback of modified/created target files in reverse order.
      for (let i = backups.length - 1; i >= 0; i -= 1) {
        const b = backups[i]!;
        try {
          if (b.existed && b.previousContent !== undefined) {
            writeFileSync(b.abs, b.previousContent);
          } else {
            rmSync(b.abs, { force: true });
          }
        } catch {
          // Best-effort rollback.
        }
      }
      // Remove any newly created directories that are now empty.
      for (let i = createdDirs.length - 1; i >= 0; i -= 1) {
        pruneIfEmpty(createdDirs[i]!);
      }
      throw err;
    }
  }
}

/** First symbolic link under `pluginRoot`, relative to it. Codex skips every
 *  hook of a plugin whose folder holds one, so an installed plugin must be
 *  bundled or copied with links resolved. */
export function findPluginSymlink(pluginRoot: string): string | undefined {
  const root = resolve(pluginRoot);
  const pending = [root];
  while (pending.length > 0) {
    const dir = pending.pop()!;
    if (!safeLstat(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      if (entry.isSymbolicLink()) return normalizeRel(relative(root, abs));
      if (entry.isDirectory()) pending.push(abs);
    }
  }
  return undefined;
}

/** A host plugin name for an npm package name: `@gonk/claude-x` → `claude-x`. */
export function packageNameToPluginName(packageName: string): string {
  return packageName.replace(/^@[^/]+\//, "");
}

export function pluginPath(pluginRoot: string, ...parts: string[]): string {
  return safeJoin(resolve(pluginRoot), join(...parts));
}

export function readMaterializationManifest(pluginRoot: string): MaterializationManifest | null {
  const sidecar = safeJoin(resolve(pluginRoot), MATERIALIZE_MANIFEST_FILE);
  try {
    const stat = lstatSync(sidecar);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    const parsed = JSON.parse(readFileSync(sidecar, "utf8")) as Partial<MaterializationManifest>;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.written)) return null;
    return parsed as MaterializationManifest;
  } catch {
    return null;
  }
}

export function readPreviousWrittenPaths(pluginRoot: string): Set<string> {
  const manifest = readMaterializationManifest(pluginRoot);
  if (!manifest) return new Set();
  return new Set(manifest.written.filter((entry) => typeof entry === "string"));
}

export interface SweepOwnership {
  readonly ownedDirs: ReadonlySet<string>;
  readonly ownedRootFiles: ReadonlySet<string>;
}

/** Report hooks the default mapping has no host event for. A custom mapping
 *  that returns nothing has decided to leave the hook out. */
export function reportUnplacedHooks(
  host: string,
  specEvents: readonly string[],
  opts: { onDiagnostic?: (diagnostic: MaterializationDiagnostic) => void; strict?: boolean },
): void {
  for (const specEvent of specEvents) {
    const diagnostic: MaterializationDiagnostic = {
      severity: "warning",
      code: "UNSUPPORTED_HOOK_EVENT",
      message: `The '${specEvent}' hook will not run: the default ${host} mapping has no event for it. Pass 'hookPlacement' or declare the hook in a PluginSpec.`,
    };
    opts.onDiagnostic?.(diagnostic);
    if (opts.strict === true) throw new Error(diagnostic.message);
  }
}

export function sweepObsoleteFiles(args: {
  readonly pluginRoot: string;
  readonly previous: ReadonlySet<string>;
  readonly current: ReadonlySet<string>;
  readonly ownership: SweepOwnership;
}): void {
  const root = resolve(args.pluginRoot);
  // After a rename that only changes case, both names reach one file here.
  const currentFiles = new Set(
    [...args.current].map((rel) => fileIdentity(join(root, rel))).filter(Boolean),
  );
  for (const rel of args.previous) {
    if (args.current.has(rel) || rel === MATERIALIZE_MANIFEST_FILE) continue;
    if (!isOwnedPath(rel, args.ownership)) continue;
    let abs: string;
    try {
      abs = assertContainedRealPath(root, rel);
    } catch {
      continue;
    }
    try {
      if (
        existsSync(abs) &&
        !lstatSync(abs).isSymbolicLink() &&
        !currentFiles.has(fileIdentity(abs))
      ) {
        rmSync(abs);
      }
    } catch {
      // Already absent.
    }
    pruneEmptyParents(root, dirname(abs));
  }
}

function fileIdentity(path: string): string | undefined {
  const stat = safeLstat(path);
  return stat ? `${stat.dev}:${stat.ino}` : undefined;
}

export function finalizeMaterialization(args: {
  readonly pluginRoot: string;
  readonly specId: string;
  readonly packageName: string;
  readonly buffer: PluginWriteBuffer;
  readonly previous: ReadonlySet<string>;
  readonly ownership: SweepOwnership;
}): MaterializationManifest {
  const written = [...args.buffer.relativePaths(), MATERIALIZE_MANIFEST_FILE].sort();
  const manifest: MaterializationManifest = {
    pluginRoot: resolve(args.pluginRoot),
    specId: args.specId,
    packageName: args.packageName,
    written,
    manifestPath: MATERIALIZE_MANIFEST_FILE,
  };
  args.buffer.writeJson(MATERIALIZE_MANIFEST_FILE, manifest);
  args.buffer.flush();
  sweepObsoleteFiles({
    pluginRoot: args.pluginRoot,
    previous: args.previous,
    current: new Set(args.buffer.relativePaths()),
    ownership: args.ownership,
  });
  return manifest;
}

export function unmaterializeWithSidecar(args: {
  readonly outDir: string;
  readonly ownedDirs?: Iterable<string>;
  readonly ownedRootFiles?: Iterable<string>;
  readonly ownership?: SweepOwnership;
}): { removed: string[] } {
  const pluginRoot = resolve(args.outDir);
  const ownership: SweepOwnership = args.ownership ?? {
    ownedDirs: new Set(args.ownedDirs ?? []),
    ownedRootFiles: new Set(args.ownedRootFiles ?? []),
  };
  const previous = readPreviousWrittenPaths(pluginRoot);
  const removed: string[] = [];

  for (const rel of [...previous].sort()) {
    if (rel === MATERIALIZE_MANIFEST_FILE) continue;
    if (!isOwnedPath(rel, ownership)) continue;
    let abs: string;
    try {
      abs = assertContainedRealPath(pluginRoot, rel);
    } catch {
      continue;
    }
    try {
      if (existsSync(abs) && !lstatSync(abs).isSymbolicLink()) {
        rmSync(abs);
        removed.push(rel);
      }
    } catch {
      // Already removed.
    }
    pruneEmptyParents(pluginRoot, dirname(abs));
  }

  try {
    const sidecar = assertContainedRealPath(pluginRoot, MATERIALIZE_MANIFEST_FILE);
    if (existsSync(sidecar) && !lstatSync(sidecar).isSymbolicLink()) {
      rmSync(sidecar);
    }
  } catch {
    // Best-effort.
  }

  for (const dir of ownership.ownedDirs) {
    try {
      const absDir = assertContainedRealPath(pluginRoot, dir);
      pruneIfEmpty(absDir);
    } catch {
      // Ignore invalid or symlinked dir.
    }
  }
  return { removed };
}

// =============================================================================
// YAML frontmatter & canonical SKILL.md materialization
// =============================================================================

export function needsFrontmatterQuoting(value: string): boolean {
  // Plain only when YAML can read it as nothing but this text: `a #1` would
  // lose its end, and `42`, `null` or `yes` would change type.
  if (!/^[A-Za-z/<][^\r\n]*$/.test(value) || /\s$/.test(value)) return true;
  if (/:(\s|$)/.test(value) || /\s#/.test(value)) return true;
  return /^(null|true|false|yes|no|on|off|y|n)$/i.test(value);
}

export function serializeFrontmatterValue(value: unknown): string {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  const str = String(value);
  return needsFrontmatterQuoting(str) ? JSON.stringify(str) : str;
}

export function renderSkillMarkdown(skill: {
  readonly name: string;
  readonly description: string;
  readonly body: string;
}): string {
  const frontmatter = [
    "---",
    `name: ${serializeFrontmatterValue(skill.name)}`,
    `description: ${serializeFrontmatterValue(skill.description)}`,
    "---",
    "",
  ].join("\n");
  return `${frontmatter}${skill.body.replace(/\n+$/, "")}\n`;
}

/** Materialize canonical `skills/<name>/SKILL.md` directories (and sibling
 *  files) or inline skill definitions into `skillsDir` (default `"skills"`). */
export function materializePluginSkills(
  buffer: PluginWriteBuffer,
  skills: readonly PluginSkillSource[],
  skillsDir = "skills",
): void {
  const sorted = [...skills].sort((a, b) => skillTargetName(a).localeCompare(skillTargetName(b)));
  for (const skill of sorted) {
    const name = skillTargetName(skill);
    assertValidPluginId(name, "skill");
    if (skill.kind === "inline") {
      buffer.writeText(join(skillsDir, name, "SKILL.md"), renderSkillMarkdown(skill));
      continue;
    }
    copySkillTree(buffer, resolve(skill.dir), join(skillsDir, name));
  }
}

function skillTargetName(skill: PluginSkillSource): string {
  return skill.kind === "inline" ? skill.name : (skill.name ?? basename(resolve(skill.dir)));
}

function copySkillTree(buffer: PluginWriteBuffer, sourceRoot: string, destPrefix: string): void {
  const rootStat = lstatSync(sourceRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error(`Skill directory must be a real directory: ${sourceRoot}`);
  }
  const hasSkillMd = readdirSync(sourceRoot).some((entry) => entry.toLowerCase() === "skill.md");
  if (!hasSkillMd) {
    throw new Error(`Skill directory is missing SKILL.md: ${sourceRoot}`);
  }
  walkAndCopy(buffer, sourceRoot, sourceRoot, destPrefix);
}

function walkAndCopy(
  buffer: PluginWriteBuffer,
  sourceRoot: string,
  currentDir: string,
  destPrefix: string,
): void {
  for (const entry of readdirSync(currentDir).sort()) {
    const abs = safeJoin(currentDir, entry);
    const stat = lstatSync(abs);
    if (stat.isSymbolicLink()) {
      throw new Error(`Symlinks are not allowed inside skill directory: ${abs}`);
    }
    const relFromSkill = abs.slice(sourceRoot.length + 1);
    const destRel = join(destPrefix, relFromSkill);
    if (stat.isDirectory()) {
      walkAndCopy(buffer, sourceRoot, abs, destPrefix);
    } else if (stat.isFile()) {
      buffer.writeBytes(destRel, readFileSync(abs));
    }
  }
}

// =============================================================================
// Hook process protocol helpers (stdout guard, stdin reader, context cap)
// =============================================================================

/** Hook stdout is a host-owned JSON protocol channel. Discard handler stdout
 *  while preserving stderr for diagnostics so accidental `console.log` calls
 *  never corrupt the envelope returned by the dispatcher. */
export async function withSuppressedHandlerStdout<T>(run: () => T | Promise<T>): Promise<T> {
  const originalWrite = process.stdout.write;
  const originalLog = console.log;
  const originalInfo = console.info;
  const originalDebug = console.debug;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  console.log = () => {};
  console.info = () => {};
  console.debug = () => {};
  try {
    return await run();
  } finally {
    process.stdout.write = originalWrite;
    console.log = originalLog;
    console.info = originalInfo;
    console.debug = originalDebug;
  }
}

export async function readStdinText(): Promise<string> {
  if (process.stdin.isTTY) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function readStdinJson(): Promise<Record<string, unknown>> {
  try {
    const raw = await readStdinText();
    if (!raw.trim()) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function joinAndCapContext(
  chunks: readonly string[],
  maxChars = DEFAULT_MAX_HOOK_CONTEXT_CHARS,
): string | undefined {
  const combined = chunks
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .join("\n\n");
  if (!combined) return undefined;
  if (combined.length > maxChars) {
    throw new Error(`Hook context exceeds ${maxChars} characters; refusing injection`);
  }
  return combined;
}

// =============================================================================
// Internal helpers
// =============================================================================

function normalizeRel(relPath: string): string {
  return relPath.split(sep).join("/");
}

function isOwnedPath(rel: string, ownership: SweepOwnership): boolean {
  const normalized = normalizeRel(rel);
  const top = normalized.split("/")[0] ?? "";
  if (ownership.ownedDirs.has(top)) return true;
  return ownership.ownedRootFiles.has(normalized);
}

function pruneIfEmpty(dir: string): void {
  try {
    const stat = lstatSync(dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return;
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {
    // Best-effort.
  }
}

function pruneEmptyParents(pluginRoot: string, dir: string): void {
  const normalizedRoot = resolve(pluginRoot);
  const normalizedDir = resolve(dir);
  if (normalizedDir === normalizedRoot || !normalizedDir.startsWith(`${normalizedRoot}${sep}`)) {
    return;
  }
  try {
    const stat = lstatSync(normalizedDir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return;
    if (readdirSync(normalizedDir).length === 0) {
      rmdirSync(normalizedDir);
      pruneEmptyParents(normalizedRoot, dirname(normalizedDir));
    }
  } catch {
    // Best-effort.
  }
}
