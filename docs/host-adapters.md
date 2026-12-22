# How Gonk reaches each host

Decided 2026-12-22, against Claude Code 2.1.354, Codex 0.177.3, Antigravity's
`agy` command, Pi 1.11.0 and pi-durable 1.11.0.

## The decision

A capability is declared once. Each host then gets the form that it loads
natively:

| Host | What Gonk produces | Tools | Hooks run |
| --- | --- | --- | --- |
| Claude Code | a plugin folder | MCP server | a command per event |
| Codex | a plugin folder | MCP server | a command per event |
| Antigravity | a plugin folder | MCP server | a command per event |
| Pi | an extension object | in process | in process |
| pi-durable | an extension object | in process, as durable tasks | not mapped yet |

The three plugin folders come from one `PluginSpec` and share the code that
writes files, turns verbs into skills and runs hooks. Only the parts that
differ between hosts live in the host packages.

## What we looked at and left out

- **Claude Code mods.** A mod runs inside Claude Code and can draw interface,
  but it cannot import Node or npm code, so it cannot hold a Gonk registry. A
  mod can be added to a generated plugin later without changing the rest.
- **Codex app-server tools.** They need a program that drives Codex. Plugins
  work in the ordinary command line and desktop app.
- **One shared plugin format for every host.** Each host reads its own manifest
  first, and hooks, which Gonk depends on, are the least portable part.
- **Mapping Gonk settings to Claude's `userConfig`.** It would store each
  setting twice.

## What each host does that Gonk has to respect

**Claude Code** loads a plugin in place from `~/.claude/skills/<id>` or
`<project>/.claude/skills/<id>`. It does not scan `.claude/plugins`, and
`plugins/cache` is its own. Context added at the end of a turn starts another
turn, so Gonk drops it there; a handler that wants another turn returns
`{ decision: "continue" }`. A failed tool call fires a different event from a
successful one, and `after_tool` covers both. The validator refuses plugin
names that start with `claude-` or `anthropic-`; they still load.

**Codex** loads plugins only from a marketplace, after `codex plugin add`, and
runs their hooks only after the user trusts them in `/hooks`. One symbolic link
anywhere in the folder makes it skip every hook. A hook can deny a call or
rewrite its input. It cannot ask the user, so Gonk turns `ask` into a denial.

**Antigravity** reads its files from the plugin's root. `agy plugin validate
--strict` accepts what Gonk writes.

**Pi** takes any JSON Schema for a tool's parameters.

**pi-durable** keeps every tool call as a task on disk. After a crash it runs a
call again only if the tool is marked safe to repeat, which Gonk takes from
`capabilities.idempotent` or a read-only hint. Its own notes call the API
experimental, so it has its own package.

A hook that crashes or times out decides nothing on any of these hosts, and the
call goes ahead. Use an `enforcing` hook to steer an agent. Use a sandbox to
contain one.

## Checking a generated plugin

```sh
claude plugin validate <folder>
agy plugin validate --strict <folder>
codex plugin marketplace add <folder with a marketplace file>
```

Set `CLAUDE_CONFIG_DIR` or `CODEX_HOME` to an empty folder to try a plugin
without touching your own setup.
