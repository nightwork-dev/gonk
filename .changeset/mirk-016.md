---
"@gonk/store": minor
---

Uses `@mirk/store` 0.16.0. An SQLite state file is upgraded to Mirk's format 4 the first time this version opens it, and an older Gonk cannot open it afterwards. The file is copied to `<file>.before-format-4.<time>` first. Move every program that shares a state file together. Vectors now live in named spaces: call `ensureSpace` before `upsert`, and pass `{ space, vector }` to `search`.
