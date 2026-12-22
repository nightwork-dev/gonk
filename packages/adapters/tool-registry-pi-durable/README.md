# @gonk/tool-registry-pi-durable

Runs a Gonk tool registry inside a
[pi-durable](https://github.com/earendil-works/pi) harness. pi-durable keeps
each tool call on disk, so a session continues after its process dies.

```sh
npm install @gonk/tool-registry-pi-durable @earendil-works/pi-durable
```

```ts
import { ownerPrincipal } from "@gonk/auth";
import { toDurableExtension } from "@gonk/tool-registry-pi-durable";
import { createRegistry } from "@earendil-works/pi-durable";

const registry = createRegistry();
registry.install(
  toDurableExtension({
    name: "gonk",
    source: gonkRegistry, // a ToolRegistry or an Orchestrator
    auth: ownerPrincipal(process.env),
  }),
);
```

Every call goes through the Gonk registry, so its approval, authorization and
validation apply. The registry's instructions become a section of the system
prompt.

## After a crash

When a process dies inside a tool call, pi-durable reopens the session and
decides what to do with that call:

- A tool that is safe to repeat runs again. Gonk marks a tool safe when it
  declares `capabilities.idempotent`, or an `idempotent` or `readOnly` MCP
  hint. Pass `replaySafe` to decide yourself.
- Any other tool does not run again. The model reads that the call was
  interrupted and may have partly run.

`ctx.host` holds `{ kind: "pi-durable", conversationId, taskId, callId }`. The
`taskId` is the same when a call runs again, so a tool can use it as an
idempotency key.

## What is left out

- Tools that need a live input stream (`capabilities.duplex`).
- Lifecycle hooks of an `ExtensionSpec`. Write those as pi-durable hooks.
- pi-durable describes its API as experimental. This package is tested against
  1.11.0.
