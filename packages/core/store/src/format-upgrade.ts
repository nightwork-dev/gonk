/**
 * Where to copy a Mirk SQLite file before its format is upgraded.
 *
 * Mirk 0.16 upgrades a format 2 or 3 file when it opens it, and an older Mirk
 * cannot open the file afterwards. Every file Gonk opens itself passes this
 * path, so the original is kept beside the upgraded one. Mirk writes the copy
 * only when an upgrade happens, and refuses to overwrite a file: the time in
 * the name keeps a second upgrade (after restoring a copy) from failing.
 */
export function formatBackupPath(dbPath: string, now: Date = new Date()): string {
  return `${dbPath}.before-format-4.${now.toISOString().replace(/[:.]/g, "-")}`;
}
