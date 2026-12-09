import { readFileSync } from 'node:fs';
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { MCPClient } from '@mastra/mcp';
import { createOpenAI } from '@ai-sdk/openai';
import { z } from 'zod';

// Usage:
//   1. surfpool start --network mainnet --no-tui
//   2. npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve   (prints an MCP config path)
//   3. cd examples/mastra-bond-agent && npm install
//      RUNCOMPUTER_API_KEY=<your key> npm start -- <mcp-config.json>
//
// The MCP config is printed by demo.ts --serve and points at a throwaway buyer
// key file in a temp folder. The demo creates and deletes that file; do not copy
// it anywhere or commit it.

const configPath = process.argv[2];
if (!configPath) {
  console.error('Usage: npm start -- <mcp-config.json>');
  console.error('  <mcp-config.json> is printed by: npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve');
  process.exit(1);
}

const sellerUrl = process.env.SELLER_URL ?? 'http://127.0.0.1:8791';
const sellerOrigin = new URL(sellerUrl).origin;

const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
  mcpServers?: Record<string, { command: string; args?: string[]; env?: Record<string, string> }>;
};
const server = config.mcpServers?.['agent402-pay'];
if (!server) {
  console.error(`No "agent402-pay" server in ${configPath}. Run demo.ts --serve first.`);
  process.exit(1);
}

// Purchases ask for confirmation through MCP elicitation (a form). This
// framework's MCP client cannot show one, so on this local fork only the
// 2.5 USDC demo purchase is pre-approved, exactly as the demo README allows.
// Keep the other env values unchanged.
const env = { ...server.env, X402_BOND_CONFIRM_ABOVE_USD: '3' };

const mcp = new MCPClient({
  servers: {
    // onToolError 'return': the pay-mcp server reports a not-yet-settleable
    // deal as an in-band tool error (isError: true, result "refused"). With the
    // default 'throw' the model never sees that answer; 'return' hands the
    // full result to the model so it can report the refusal itself.
    'agent402-pay': { command: server.command, args: server.args ?? [], env, onToolError: 'return' },
  },
});

// The fork clock does not move by itself. After the agent opens a no-deliver
// deal, it moves the clock past deliver_by + grace through the demo seller.
// Bound to the seller origin the operator gave: the agent cannot point this
// tool at another host or another service on the same machine.
export const advanceForkClockTool = createTool({
  id: 'advanceForkClock',
  description:
    'Move the local Surfpool fork clock past deliver_by + grace for one open deal, ' +
    'so bond_v2_settle can decide it. Only for the demo seller that served the quote. ' +
    'Call it after opening a no-deliver deal and before calling bond_v2_settle on it.',
  inputSchema: z.object({
    deal: z.string().describe('Deal address returned by bond_v2_start.'),
  }),
  execute: async ({ deal }) => {
    const res = await fetch(`${sellerOrigin}/fork/advance`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deal }),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) return { error: `fork/advance failed (${res.status}): ${body.error ?? 'unknown'}` };
    return body;
  },
});

// Free-tier endpoints rate-limit hard (Pollinations: 1 reply / 45s / IP).
// Retry 402/429 at the transport layer, honouring Retry-After, so the agent
// loop survives the limit instead of failing on the first throttled step.
async function fetchWithRetry(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const maxAttempts = 12;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const res = await fetch(url, init);
    if ((res.status === 402 || res.status === 429) && attempt < maxAttempts) {
      const retryAfter = Number(res.headers.get('retry-after') ?? '45');
      const waitMs = (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 45) * 1000 + 2000;
      console.log(`[model] rate limited (${res.status}), waiting ${Math.round(waitMs / 1000)}s (attempt ${attempt}/${maxAttempts})...`);
      await new Promise((r) => setTimeout(r, waitMs));
      continue;
    }
    return res;
  }
  return fetch(url, init);
}

function resolveModel() {
  // Free model: DeepSeek through Runcomputer's OpenAI-compatible API.
  // Set RUNCOMPUTER_API_KEY to your own Runcomputer key.
  // .chat() forces the Chat Completions API: the default Responses API is not
  // served by every OpenAI-compatible endpoint.
  if (process.env.RUNCOMPUTER_API_KEY) {
    const rc = createOpenAI({
      baseURL: 'https://api.runcomputer.cloud/v1',
      apiKey: process.env.RUNCOMPUTER_API_KEY,
      fetch: fetchWithRetry,
    });
    return rc.chat(process.env.RC_MODEL ?? 'deepseek-v4.1-flash-1017');
  }
  // Any other OpenAI-compatible endpoint (local server, another free host):
  // OPENAI_COMPAT_BASE_URL + OPENAI_COMPAT_MODEL (+ OPENAI_COMPAT_API_KEY).
  if (process.env.OPENAI_COMPAT_BASE_URL) {
    const compat = createOpenAI({
      baseURL: process.env.OPENAI_COMPAT_BASE_URL,
      apiKey: process.env.OPENAI_COMPAT_API_KEY ?? 'placeholder',
      fetch: fetchWithRetry,
    });
    return compat.chat(process.env.OPENAI_COMPAT_MODEL ?? 'openai');
  }
  // Any other provider/model in Mastra provider/model format, e.g. openai/gpt-5-mini.
  if (process.env.MODEL) return process.env.MODEL;
  return 'openai/gpt-5-mini';
}

const toolsets = await mcp.listToolsets();
const allBondTools = toolsets['agent402-pay'];
if (!allBondTools) {
  console.error('No tools discovered from the agent402-pay MCP server.');
  await mcp.disconnect();
  process.exit(1);
}

// The server exposes more tools than this example needs (v1 job tools, x402
// tools, wallet/status tools, bond_v2_job_status, bond_v2_reject). Each run
// below wires only the tools its scene needs; that keeps the prompt small
// enough for free-tier models.
function pickTools(names: string[]) {
  const picked: Record<string, (typeof allBondTools)[string]> = {};
  for (const name of names) {
    if (!allBondTools[name]) {
      console.error(`MCP server is missing expected tool ${name}.`);
      process.exit(1);
    }
    picked[name] = allBondTools[name];
  }
  return picked;
}

const commonInstructions = [
  'You buy jobs from the demo seller through the Bond v2 MCP tools and report the buyer USDC balance changes.',
  `The seller is at ${sellerUrl}. Use exactly this URL for every bond_v2_* call.`,
  'Quote terms: price 2.5 USDC, seller bond 0.5 USDC, buyer deposit 0.2 USDC. USDC amounts are base units (1,000,000 = 1 USDC).',
  'A bond_v2_settle answer with result "refused" (reported as a tool error) means the deal is not settleable yet. That is the expected answer before the deadline, not a failure.',
  'Report the deal address and transaction signature of every step.',
  'Only call tools against the demo seller above. Never use a different URL, host, or deal address than the ones from this run.',
].join('\n');

async function runScene(id: string, title: string, tools: Record<string, unknown>, instructions: string, prompt: string) {
  console.log(`\n===== ${title} =====`);
  const agent = new Agent({
    id,
    name: 'Mastra Bond Agent',
    instructions,
    model: resolveModel(),
    tools: tools as never,
  });
  const response = await agent.generate(prompt, { maxSteps: 25 });
  // Print the full trace (every tool call and result) plus the final answer,
  // so the run output shows the agent really drove the tools itself.
  for (const [i, step] of (response.steps ?? []).entries()) {
    console.log(`\n--- step ${i + 1} ---`);
    for (const tc of step.toolCalls ?? []) {
      console.log(`tool call: ${JSON.stringify(tc).slice(0, 1500)}`);
    }
    for (const tr of step.toolResults ?? []) {
      console.log(`tool result: ${JSON.stringify(tr).slice(0, 1500)}`);
    }
    if (step.text) console.log(step.text);
  }
  console.log('\n=== agent final answer ===');
  console.log(response.text);
}

await runScene(
  'mastra-bond-agent-run-1',
  'RUN 1: seller does not deliver',
  { ...pickTools(['bond_v2_quote', 'bond_v2_start', 'bond_v2_settle']), advanceForkClock: advanceForkClockTool },
  commonInstructions +
    '\nCall bond_v2_settle once before the deadline and report that it answers refused. ' +
    'Then call advanceForkClock with the deal, and call bond_v2_settle again.',
  'Buy a job the seller will not deliver: call bond_v2_quote, then bond_v2_start with input "no-deliver demo job". ' +
    'Report the buyer balance change at open (expected: -0.2 USDC, the deposit locked). ' +
    'After the clock advance and the second settle, report the buyer balance change at settle ' +
    '(expected: +0.7 USDC, deposit plus seller bond back) and the net change (expected: +0.5 USDC).',
);

await runScene(
  'mastra-bond-agent-run-2',
  'RUN 2: seller delivers',
  pickTools(['bond_v2_quote', 'bond_v2_start', 'bond_v2_result', 'bond_v2_accept', 'bond_v2_settle']),
  commonInstructions,
  'Buy a job the seller will deliver: call bond_v2_quote, then bond_v2_start with input "delivered demo job". ' +
    'Call bond_v2_result and check the result is verified against the on-chain output hash. ' +
    'Call bond_v2_accept, then bond_v2_settle. ' +
    'Report the buyer net balance change (expected: -2.5 USDC, the full price) and the seller net change (expected: +2.5 USDC).',
);

await mcp.disconnect();
