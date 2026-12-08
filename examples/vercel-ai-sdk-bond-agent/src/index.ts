/**
 * A Vercel AI SDK agent that buys jobs through the Agent402 Bond v2 MCP server.
 *
 * It connects to the pay-mcp server over stdio (using the config printed by
 * `demo.ts --serve`), exposes every MCP tool to the model, and runs two scenes:
 *
 *   1. the seller never delivers  -> bond_v2_settle returns the deposit + bond
 *   2. the seller delivers        -> bond_v2_result/accept/settle pay the seller
 *
 * Local fork only. No real funds.
 */
import { readFileSync } from "node:fs";
import { generateText, jsonSchema, stepCountIs, tool } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const ollama = createOpenAICompatible({
  name: "ollama",
  baseURL: process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434/v1",
  apiKey: "ollama",
});

type McpServer = {
  command: string;
  args?: string[];
  env?: Record<string, string>;
};

const MODEL = process.env.BOND_AGENT_MODEL ?? "qwen3.5:9b-opencode";
const SELLER = process.env.BOND_SELLER_URL ?? "http://127.0.0.1:8791";
const FORK_ADVANCE = `${SELLER}/fork/advance`;

const SYSTEM = `You are a buyer agent that uses Agent402 Bond v2 tools over MCP.
You MUST act by calling tools, not by describing them. Never print a tool call as JSON text.
Read each JSON result before the next step. Never invent a deal address: use the one
returned by bond_v2_start. Report balances in USDC.`;

const WANTED_TOOLS = new Set([
  "wallet_status",
  "bond_v2_quote",
  "bond_v2_start",
  "bond_v2_result",
  "bond_v2_accept",
  "bond_v2_settle",
  "bond_v2_job_status",
]);

type McpConfigFile = { mcpServers: Record<string, McpServer> };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function loadServer(): McpServer {
  const path = process.argv[2] ?? process.env.MCP_CONFIG;
  if (!path) {
    throw new Error(
      "Pass the MCP config printed by `demo.ts --serve` (npm start -- /tmp/.../mcp-config.json)",
    );
  }
  const raw = JSON.parse(readFileSync(path, "utf8")) as McpConfigFile;
  const server = Object.values(raw.mcpServers)[0];
  if (!server) throw new Error("No mcpServers entry in the config");
  return {
    ...server,
    // The demo is local-only; the README allows this to skip MCP elicitation.
    env: { ...server.env, X402_BOND_CONFIRM_ABOVE_USD: "3" },
  };
}

function textOf(result: { content?: Array<{ type: string; text?: string }> }): string {
  return (result.content ?? [])
    .map((c) => (c.type === "text" ? c.text ?? "" : JSON.stringify(c)))
    .join("\n");
}

async function main(): Promise<void> {
  const server = loadServer();
  const transport = new StdioClientTransport({
    command: server.command,
    args: server.args ?? [],
    env: { ...process.env, ...server.env } as Record<string, string>,
    stderr: "inherit",
  });

  const client = new Client({ name: "vercel-ai-sdk-bond-agent", version: "1.0.0" });
  await client.connect(transport);
  const { tools: allTools } = await client.listTools();
  const mcpTools = allTools.filter((t) => WANTED_TOOLS.has(t.name));

  let currentDeal: string | null = null;

  const callTool = async (name: string, args: Record<string, unknown>) => {
    let result = await client.callTool({ name, arguments: args });
    let text = textOf(result);
    // The seller may still be working; retry the read-only result tool.
    if (name === "bond_v2_result") {
      for (let i = 0; i < 8 && /"(working|not_delivered|not_marked)"/.test(text); i++) {
        await sleep(2500);
        result = await client.callTool({ name, arguments: args });
        text = textOf(result);
      }
    }
    return text;
  };

  const usdc = async (): Promise<string | null> => {
    const text = await callTool("wallet_status", {});
    const match = text.match(/"USDC":\s*"([0-9.]+)(?:\s*USDC)?"/);
    return match ? match[1] : null;
  };

  const aiTools = Object.fromEntries(
    mcpTools.map((t) => [
      t.name,
      tool({
        description: t.description ?? t.name,
        inputSchema: jsonSchema(t.inputSchema as Record<string, unknown>),
        execute: async (args: Record<string, unknown>) => {
          console.log(`\n→ ${t.name} ${JSON.stringify(args)}`);
          const text = await callTool(t.name, args);
          if (t.name === "bond_v2_start") {
            try {
              const parsed = JSON.parse(text) as { deal?: string };
              if (parsed.deal) currentDeal = parsed.deal;
            } catch {
              /* keep the previous deal */
            }
          }
          console.log(`← ${text.slice(0, 1500)}`);
          return text;
        },
      }),
    ]),
  );

  const agent = async (prompt: string): Promise<string> => {
    const result = await generateText({
      model: ollama(MODEL),
      system: SYSTEM,
      tools: aiTools,
      stopWhen: stepCountIs(12),
      temperature: 0,
      toolChoice: "auto",
      prompt,
    });
    console.log(`\n=== agent ===\n${result.text}\n`);
    return result.text;
  };

  const advance = async (deal: string) => {
    console.log(`\n[harness] POST ${FORK_ADVANCE} {deal: ${deal}}`);
    const res = await fetch(FORK_ADVANCE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deal }),
    });
    console.log(`[harness] fork advance -> ${res.status} ${await res.text()}`);
  };

  console.log(`model: ${MODEL}`);
  console.log(`seller: ${SELLER}`);
  console.log(`MCP tools: ${mcpTools.map((t) => t.name).join(", ")}`);

  // -------------------------------------------------------------------------
  console.log("\n\n########## SCENE 1: the seller does not deliver ##########");
  const before1 = await usdc();
  console.log(`[harness] buyer USDC before open: ${before1 ?? "unknown"}`);

  await agent(`Buyer task: the seller will NOT deliver.
1. Call bond_v2_quote with url "${SELLER}".
2. Call bond_v2_start with url "${SELLER}" and input "no-deliver".
3. Report the deal address and the buyer USDC balance after opening.
Do not call bond_v2_settle yet.`);

  if (!currentDeal) throw new Error("bond_v2_start did not return a deal address");
  const deal1 = currentDeal;
  const afterOpen1 = await usdc();
  console.log(`[harness] buyer USDC after open: ${afterOpen1 ?? "unknown"}`);

  await advance(deal1);
  await agent(`The fork clock has been advanced past deliver_by + grace for deal "${deal1}".
1. Call bond_v2_settle with deal "${deal1}".
2. Call wallet_status.
3. Report the buyer USDC before and after settlement (expected: deposit + seller bond returned).`);

  const afterSettle1 = await usdc();
  console.log(`[harness] buyer USDC after settle: ${afterSettle1 ?? "unknown"}`);

  // -------------------------------------------------------------------------
  console.log("\n\n########## SCENE 2: the seller delivers ##########");
  const before2 = await usdc();
  console.log(`[harness] buyer USDC before open: ${before2 ?? "unknown"}`);

  await agent(`Buyer task: the seller WILL deliver.
1. Call bond_v2_quote with url "${SELLER}".
2. Call bond_v2_start with url "${SELLER}" and input "deliver".
3. Call bond_v2_result with url "${SELLER}" and the returned deal until it says "verified".
4. Call bond_v2_accept with url "${SELLER}" and the same deal.
5. Call bond_v2_settle with the same deal.
6. Call wallet_status and report the buyer USDC before and after (expected net -2.5 USDC).`);

  const afterSettle2 = await usdc();
  console.log(`[harness] buyer USDC after accept+settle: ${afterSettle2 ?? "unknown"}`);

  // -------------------------------------------------------------------------
  console.log("\n\n########## SUMMARY ##########");
  console.log(`scene 1 (no deliver): buyer USDC ${before1} -> ${afterOpen1} (open) -> ${afterSettle1} (settle)`);
  console.log(`scene 2 (deliver):    buyer USDC ${before2} -> ${afterSettle2} (accept + settle)`);

  await client.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
