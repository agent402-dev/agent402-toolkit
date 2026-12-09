import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from "@langchain/core/messages";
import { tool } from "@langchain/core/tools";
import { ChatOpenAI } from "@langchain/openai";
import { z } from "zod";
import type { ModelMessage, ToolModel, ToolSpec, ToolTurn } from "./buyer-tools.js";

const SCHEMAS: Record<string, z.ZodObject<z.ZodRawShape>> = {
  bond_v2_quote: z.object({ url: z.string() }),
  bond_v2_start: z.object({ url: z.string(), input: z.string() }),
  bond_v2_result: z.object({ url: z.string(), deal: z.string() }),
  bond_v2_accept: z.object({ url: z.string(), deal: z.string() }),
  bond_v2_settle: z.object({ deal: z.string() }),
};

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => {
    if (typeof part === "string") return part;
    if (part && typeof part === "object" && "text" in part && typeof part.text === "string") return part.text;
    return "";
  }).join("");
}

function argsOf(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return {};
}

/** Some local servers put the tool call in the message text instead of tool_calls. */
function callFromText(text: string, allowed: string[]): { name: string; args: Record<string, unknown> } | null {
  const fenced = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const tagged = fenced.match(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/)?.[1] ?? fenced;
  try {
    const obj = JSON.parse(tagged) as { name?: unknown; arguments?: unknown; args?: unknown };
    if (typeof obj.name === "string" && allowed.includes(obj.name)) {
      return { name: obj.name, args: argsOf(obj.arguments ?? obj.args ?? {}) };
    }
  } catch {
    return null;
  }
  return null;
}

function toLangChain(messages: ModelMessage[]) {
  return messages.map((message) => {
    if (message.role === "user") return new HumanMessage(message.content);
    if (message.role === "tool") {
      return new ToolMessage({ content: message.content, tool_call_id: message.toolCallId ?? "call", name: message.name });
    }
    return new AIMessage({
      content: message.content,
      tool_calls: (message.toolCalls ?? []).map((call) => ({
        id: call.id,
        name: call.name,
        args: call.args,
        type: "tool_call" as const,
      })),
    });
  });
}

/** OpenAI-compatible chat model. `baseURL` points at a local server when set. */
export function openAiCompatibleModel(opts: { model: string; apiKey: string; baseURL?: string }): ToolModel {
  const llm = new ChatOpenAI({
    model: opts.model,
    temperature: 0,
    apiKey: opts.apiKey,
    timeout: 180_000,
    maxRetries: 1,
    ...(opts.baseURL ? { configuration: { baseURL: opts.baseURL } } : {}),
  });
  return {
    id: opts.baseURL ? `${opts.model} @ ${opts.baseURL}` : opts.model,
    async complete({ system, user, messages, tools }): Promise<ToolTurn> {
      const bound = tools.length
        ? llm.bindTools(tools.map((spec) => tool(async () => "", {
          name: spec.name,
          description: spec.description,
          schema: SCHEMAS[spec.name] ?? z.object({}).passthrough(),
        })))
        : llm;
      const history = messages && messages.length ? toLangChain(messages) : [new HumanMessage(user)];
      const message = await bound.invoke([new SystemMessage(system), ...history]);
      const native = (message.tool_calls ?? []).map((call) => ({ name: call.name, args: argsOf(call.args) }));
      const text = textOf(message.content);
      const toolCalls = native.length ? native : tools.length ? [callFromText(text, tools.map((spec: ToolSpec) => spec.name))].filter((call): call is { name: string; args: Record<string, unknown> } => call !== null) : [];
      return { text, toolCalls };
    },
  };
}
