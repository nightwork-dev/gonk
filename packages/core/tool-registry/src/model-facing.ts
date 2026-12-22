import { formatToolDescription } from "./lifecycle.ts";
import type { Display, DisplayBlock, Logger, ToolDefinition } from "./types.ts";

/** The description a host shows its model: the degraded text when the tool
 *  reports itself degraded, then any deprecation notice, then cost and latency. */
export function describeToolForModel(tool: ToolDefinition, log?: Pick<Logger, "warn">): string {
  const description = resolveAdvertisedDescription(tool, log);
  return appendCostLatencyHints(tool, formatToolDescription({ ...tool, description }));
}

/** Append "Cost: <class>. Latency: <class>." when the tool sets either, so a
 *  model can weigh a call. The description is the one field every provider
 *  passes on. */
export function appendCostLatencyHints(tool: ToolDefinition, descriptionOverride?: string): string {
  const baseDescription = descriptionOverride ?? tool.description;
  const parts: string[] = [];
  if (tool.cost) parts.push(`Cost: ${tool.cost}`);
  if (tool.latency) parts.push(`Latency: ${tool.latency}`);
  if (parts.length === 0) return baseDescription;
  const base = baseDescription.trimEnd();
  const sep = base.endsWith(".") ? " " : ". ";
  return `${base}${sep}${parts.join(". ")}.`;
}

/** `degradedDescription` when `capabilityFor()` answers "degraded", else
 *  `description`. A predicate that throws counts as fully capable and warns. */
export function resolveAdvertisedDescription(
  tool: ToolDefinition,
  log?: Pick<Logger, "warn">,
): string {
  if (tool.capabilityFor && tool.degradedDescription) {
    try {
      if (tool.capabilityFor() === "degraded") return tool.degradedDescription;
    } catch (err) {
      log?.warn(`capabilityFor threw for ${tool.name}, falling back to full description`, { err });
    }
  }
  return tool.description;
}

export type ModelContent =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; data: string };

/** What a model reads as a tool's result: its display, or its data as text. */
export function renderToolContent(display: Display | undefined, data: unknown): ModelContent[] {
  if (display === undefined) {
    return [{ type: "text", text: typeof data === "string" ? data : (JSON.stringify(data) ?? "") }];
  }
  if (typeof display === "string") return [{ type: "text", text: display }];
  return display.map(renderBlock);
}

function renderBlock(block: DisplayBlock): ModelContent {
  switch (block.type) {
    case "text":
      return { type: "text", text: block.text };
    case "markdown":
      return { type: "text", text: block.markdown };
    case "code":
      return { type: "text", text: `\`\`\`${block.language}\n${block.code}\n\`\`\`` };
    case "json":
      return { type: "text", text: JSON.stringify(block.value, null, 2) };
    case "link":
      return { type: "text", text: block.title ? `${block.title}: ${block.url}` : block.url };
    case "image":
      return { type: "image", mimeType: block.mimeType, data: block.data };
  }
}
