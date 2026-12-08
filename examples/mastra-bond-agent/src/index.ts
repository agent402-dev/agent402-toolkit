// Mastra example: an agent buys a job with the Agent402 Bond v2 tools, and
// claims its deposit plus the seller's bond when the seller does not deliver.
//
// The agent talks to the real @agent402-dev/pay-mcp MCP server (stdio) that
// the Bond v2 demo prints a config for in --serve mode. Everything runs on a
// local Surfpool mainnet fork with throwaway wallets: no real funds, nothing
// is sent to mainnet, and the demo refuses non-local RPC endpoints.
//
// Usage (three terminals, see README.md for the full walkthrough):
//   1. surfpool start --network mainnet --no-tui
//   2. npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
//      (prints an MCP server config JSON and its file path)
//   3. npm start -- <path to that mcp-config.json>
//
// The agent needs an LLM key in the environment. The default model is
// gemini-2.5-flash via @ai-sdk/google, so set GOOGLE_GENERATIVE_AI_API_KEY.
// Override the model with MASTRA_MODEL (any @ai-sdk/google model id).
import { readFileSync } from 'node:fs';
import { Agent } from '@mastra/core/agent';
import { google } from '@ai-sdk/google';
import { MCPClient } from '@mastra/mcp';

const configPath = process.argv[2] ?? process.env.BOND_MCP_CONFIG;
if (!configPath) {
  console.error('Usage: npm start -- <path to the mcp-config.json printed by demo.ts --serve>');
  process.exit(1);
}

const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
  mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
};
const serverName = Object.keys(config.mcpServers)[0];
const serverConfig = config.mcpServers[serverName];
if (!serverConfig) {
  console.error(`No MCP server found in ${configPath}`);
  process.exit(1);
}

// Local fork only (see the demo README, "Use it from your own agent"): without
// this, bond_v2_start asks for a purchase confirmation through MCP elicitation,
// which this framework's MCP client cannot show, and signs nothing. The demo
// purchase is 2.5 USDC, under the 3 USD threshold. All other env values are
// passed through exactly as the demo printed them.
const env: Record<string, string> = { ...serverConfig.env, X402_BOND_CONFIRM_ABOVE_USD: '3' };

// The demo seller URL comes from the allowlist the demo put in the env.
const sellerHost = (env.X402_ALLOWED_DOMAINS ?? '127.0.0.1:8791').split(',')[0].trim();
const sellerUrl = process.argv[3] ?? `http://${sellerHost}`;

const MODEL = process.env.MASTRA_MODEL ?? 'gemini-2.5-flash';

// --- run log: every tool result the agent gets is printed and mined for the
// numbers the scenes must report (buyer USDC balance, deal address, results).
const usdcReadings: number[] = [];
const deals: string[] = [];
// MCP tool results arrive as content parts; collect every nested string so
// the JSON text the pay-mcp server returned can be mined as printed.
const collectStrings = (v: unknown, acc: string[]): void => {
  if (typeof v === 'string') acc.push(v);
  else if (Array.isArray(v)) v.forEach((x) => collectStrings(x, acc));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => collectStrings(x, acc));
};
function mine(toolName: string, result: unknown) {
  const parts: string[] = [];
  collectStrings(result, parts);
  const text = parts.join('\n') || String(result);
  console.log(`  [tool] ${toolName} -> ${text}`);
  if (toolName.includes('wallet_status')) {
    const m = text.match(/"USDC"\s*:\s*"?([\d.]+)/);
    if (m) usdcReadings.push(Number(m[1]));
  }
  if (toolName.includes('bond_v2_start')) {
    const m = text.match(/"deal"\s*:\s*"([1-9A-HJ-NP-Za-km-z]{32,44})"/);
    if (m && !deals.includes(m[1])) deals.push(m[1]);
  }
}
const onStepFinish = (step: { toolResults?: readonly { payload?: { toolName?: string; result?: unknown } }[] }) => {
  for (const tr of step.toolResults ?? []) {
    if (tr.payload?.toolName) mine(tr.payload.toolName, tr.payload.result);
  }
};

const mcp = new MCPClient({
  servers: {
    [serverName]: { command: serverConfig.command, args: serverConfig.args, env, timeout: 180_000 },
  },
});

const agent = new Agent({
  id: 'mastra-bond-agent',
  name: 'Mastra Bond v2 Buyer Agent',
  instructions: [
    'You are a buyer agent on a local Solana mainnet fork. No real funds are involved.',
    'You have payment tools from the agent402-pay MCP server: wallet_status, bond_v2_quote, bond_v2_start, bond_v2_result, bond_v2_accept and bond_v2_settle.',
    'Follow the user\'s steps exactly, in the given order, one tool call at a time. Wait for each tool result before calling the next tool.',
    'Report only the numbers, addresses and result values the tools return. Never invent or round a balance, an address, or a result.',
    'After each tool call, state its result field (for example result: "opened") and, for wallet_status, your exact USDC balance.',
  ].join('\n'),
  model: google(MODEL),
  tools: await mcp.listTools(),
});

const ask = async (prompt: string) => {
  console.log(`\n> ${prompt}`);
  const response = await agent.generate(prompt, { maxSteps: 25, onStepFinish });
  console.log(`\nagent: ${response.text}`);
  return response;
};

try {
  console.log(`model: google/${MODEL}`);
  console.log(`demo seller: ${sellerUrl}`);

  // --- Scene 1: the seller does not deliver. The agent opens the deal, the
  // harness moves the fork clock past deliver_by + grace, the agent settles
  // and claims its deposit plus the seller bond, with no human step.
  console.log('\n== scene 1: seller does not deliver (input "no-deliver")');
  await ask(
    `Do these steps in order against the demo seller at ${sellerUrl}: ` +
    '(1) call wallet_status and note your USDC balance; ' +
    `(2) call bond_v2_quote with url ${sellerUrl}; ` +
    `(3) call bond_v2_start with url ${sellerUrl} and input "no-deliver"; ` +
    '(4) call wallet_status again. ' +
    'Then report: your USDC balance before opening, the deal address from bond_v2_start, your USDC balance after opening, and the change.',
  );
  const deal1 = deals[deals.length - 1];
  if (!deal1) throw new Error('scene 1: bond_v2_start did not return a deal address');

  console.log(`\n  [harness] POST ${sellerUrl}/fork/advance {"deal":"${deal1}"}`);
  const advance = await fetch(`${sellerUrl}/fork/advance`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deal: deal1 }),
  });
  console.log(`  [harness] fork/advance -> ${advance.status} ${await advance.text()}`);

  await ask(
    `The fork clock has been moved past deliver_by + grace for deal ${deal1}. ` +
    `(1) call bond_v2_settle with deal ${deal1}; ` +
    '(2) call wallet_status. ' +
    'Then report: the bond_v2_settle result, your USDC balance now, and the change since the balance after opening.',
  );

  // --- Scene 2: the seller delivers. The agent checks the result against the
  // on-chain output hash, accepts, settles to close the deal, and reports.
  console.log('\n== scene 2: seller delivers');
  await ask(
    `New job, same seller ${sellerUrl}. Do these steps in order: ` +
    '(1) call wallet_status and note your USDC balance; ' +
    `(2) call bond_v2_quote with url ${sellerUrl}; ` +
    `(3) call bond_v2_start with url ${sellerUrl} and input "Agent402 demo: delivered"; ` +
    '(4) call wallet_status again; ' +
    '(5) call bond_v2_result with the deal address from step 3; ' +
    '(6) call bond_v2_accept with the same deal address; ' +
    '(7) call bond_v2_settle with the same deal address; ' +
    '(8) call wallet_status again. ' +
    'Then report: the result of each step, the delivered work from bond_v2_result, your USDC balances before opening, after opening and after settling, and the net change for this job.',
  );

  // --- Summary, mined from the tool results above (not from the prose).
  console.log('\n== summary (from wallet_status readings, in order)');
  console.log(`buyer USDC readings: ${usdcReadings.map((n) => n.toFixed(2)).join(' -> ')}`);
  if (usdcReadings.length >= 3) {
    const [b0, b1, b2] = usdcReadings;
    console.log(`scene 1: open ${fmt(b1 - b0)} (expected -0.20), settle ${fmt(b2 - b1)} (expected +0.70), net ${fmt(b2 - b0)} (expected +0.50)`);
  }
  if (usdcReadings.length >= 6) {
    const [, , , c0, c1, c2] = usdcReadings;
    console.log(`scene 2: open ${fmt(c1 - c0)} (expected -0.20), accept+settle ${fmt(c2 - c1)} (expected -2.30), net ${fmt(c2 - c0)} (expected -2.50)`);
  }
} finally {
  await mcp.disconnect();
}

function fmt(n: number): string {
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)} USDC`;
}
