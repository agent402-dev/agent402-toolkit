import { Mastra } from "@mastra/core";
import { Agent } from "@mastra/core/agent";
import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import { runCheck402 } from "@agent402-dev/ai-sdk-tools";

const check402 = createTool({
  id: "check402",
  description: "Check an x402 paid endpoint before paying. Returns fixes, findings, amounts.",
  inputSchema: z.object({ url: z.string() }),
  execute: async ({ context }) => {
    const { url } = context;
    if (!url.startsWith("https://")) {
      return "Error: only https URLs are allowed; the check was not started.";
    }
    const result = await runCheck402({ url });
    return JSON.stringify(result);
  },
});

const agent = new Agent({
  name: "x402-prepay-checker",
  instructions: "Run the x402 pre-pay check exactly once. If fixes > 0, say you will NOT pay. Otherwise report the price and state fixes: 0.",
  model: "openai/gpt-4o-mini",
  tools: { check402 },
});

const mastra = new Mastra({ agents: { checker: agent } });

async function main() {
  const url = process.argv[2] ?? "https://example.com";
  const result = await mastra.getAgent("checker").generate(
    `Run the x402 pre-pay check on ${url}. If fixes > 0, say you will not pay. Otherwise report the price and fixes: 0.`
  );
  console.log(result.text);
}

main();
