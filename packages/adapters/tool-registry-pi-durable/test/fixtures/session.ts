// One process of a durable session: `node session.ts <database> <tool> <hang|work>`.
// "hang" stops inside the tool so the test can kill the process there.
import { ownerPrincipal } from "@gonk/auth";
import { ToolRegistry } from "@gonk/tool-registry";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { AssistantEntry, createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

import type { DurableToolHost } from "../../src/index.js";

// Node runs the built file. The types come from the source, so a typecheck needs no build.
const { toDurableExtension } = (await import(
  new URL("../../dist/index.js", import.meta.url).href
)) as typeof import("../../src/index.js");

const [, , database, toolName, mode] = process.argv as [string, string, string, string, string];
const say = (line: string) => process.stdout.write(`${line}\n`);

const gonk = new ToolRegistry({ security: { approvalMode: "bypass" } });
for (const name of ["lookup", "charge"]) {
  gonk.register({
    name,
    description: name,
    input: {
      "~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value }) },
    },
    ...(name === "lookup" ? { capabilities: { idempotent: true } } : {}),
    async handler(_input, ctx) {
      ctx.notify?.({ type: "progress", message: "started" });
      say(`run ${name} ${(ctx.host as DurableToolHost).taskId}`);
      if (mode === "hang") await new Promise((resolve) => setTimeout(resolve, 60_000));
      return { data: `${name} done` };
    },
  });
}

const faux = fauxProvider();
const model = faux.getModel();
const models = createModels();
models.setProvider(faux.provider);
faux.setResponses(
  Array.from({ length: 3 }, () => (request: { messages: readonly object[] }) => {
    const last = request.messages.at(-1) as { role: string; content: unknown };
    return last.role === "toolResult"
      ? fauxAssistantMessage(`model saw ${JSON.stringify(last.content)}`)
      : fauxAssistantMessage(fauxToolCall(toolName, {}), { stopReason: "toolUse" });
  }) as never,
);

const registry = createRegistry();
registry.install(
  toDurableExtension({ name: "gonk", source: gonk, auth: ownerPrincipal({ USER: "test" }) }),
);
const harness = await Harness.open(
  await openNodeSqliteStorage(database),
  { models, registry },
  context,
);
const root = await harness.root(context, {
  agent: { model: { provider: model.provider, modelId: model.id } },
});
harness.resume();
// The same request ID finds the submission the killed process made.
const submission = await root.submit({ type: "input", content: "go", requestId: "r1" }, context);
const settled = await submission.wait(context);
say(`settled ${settled.status}`);
if (settled.status === "done" && settled.type === "input") {
  const answer = await root.commit((tx) => tx.entry(AssistantEntry, settled.answer), context);
  say(JSON.stringify(answer?.model));
}
await harness.close(context);
