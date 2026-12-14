---
"@gonk/scope": minor
"@gonk/store": patch
"@gonk/skills": patch
"@gonk/core": patch
---

A generated substrate folder now ignores itself in git. `ensureSubstrateDir(dir)` creates the folder and writes a `.gitignore` of `*` into every `.agents/<kind>` (or legacy `.gonk/<kind>`) folder on the path whose kind is generated state (`memory`, `knowledge`, `sessions`, `store`, `gonk`, `pi-state`, `memory-state`, `autotune-claims`, `objective-watch`), only when absent. Host storage, the filesystem and Mirk store backends, and skill transactions use it, so a session started inside a repository leaves `git status` clean. `.agents/` itself stays visible for authored files such as `index.md` and `skills/`.
