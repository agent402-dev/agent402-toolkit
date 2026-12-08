import { generateText, stepCountIs, tool } from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

// Vercel AI SDK example: a buyer agent drives the real @agent402-dev/pay-mcp
// Bond v2 tools against the local Surfpool fork served by
// `packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve`.
//
//   1. surfpool start --network mainnet --no-tui            (another terminal)
//   2. npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve   (another terminal)
//   3. GROQ_API_KEY=<your Groq API key> npm start -- /tmp/bond-v2-demo-XXXX/mcp-config.json
//
// The demo prints the MCP config path when it starts serving. The config's env
// points at a throwaway buyer key the demo creates and deletes; do not copy it
// anywhere or commit it. This example adds X402_BOND_CONFIRM_ABOVE_USD=3 to the
// printed env, which the bounty issue allows for this local fork only, so the
// purchase confirmation the MCP server would otherwise ask for through
// elicitation does not block a client that cannot show the form.
//
// The driver is a REAL MODEL: the Bond v2 tools are defined once with the
// Vercel AI SDK's tool() (below) and a language model served by Groq
// (free tier, OpenAI-compatible endpoint) decides every step through the AI
// SDK's generateText tool-calling loop. The harness only sets the scene goals,
// moves the fork clock between the two halves of scene 1 (the fork clock does
// not move by itself), and — after every phase — reads the buyer's USDC
// balance straight from the fork RPC and checks it against the expected value;
// the process exits non-zero if any check fails.

const configPath = process.argv[2] ?? process.env.MCP_CONFIG;
if (!configPath) {
  console.error('Usage: npm start -- <path to the mcp-config.json printed by demo.ts --serve>');
  process.exit(1);
}

const llmKey = process.env.GROQ_API_KEY ?? process.env.LLM_API_KEY;
if (!llmKey) {
  console.error('Set GROQ_API_KEY to a Groq API key (free tier at console.groq.com).');
  process.exit(1);
}
const llm = createOpenAICompatible({
  name: 'groq',
  baseURL: process.env.LLM_BASE_URL ?? 'https://api.groq.com/openai/v1',
  apiKey: llmKey,
  headers: {
    // api.groq.com sits behind Cloudflare, which rejects some default HTTP
    // client user-agents; a browser UA passes with our own key.
    'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  },
});
const MODEL_ID = process.env.MODEL_ID ?? 'openai/gpt-oss-120b';
const model = llm(MODEL_ID);

const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
  mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
};
const server = config.mcpServers['agent402-pay'];
if (!server) throw new Error('mcp-config.json has no agent402-pay server entry');

// The demo seller runs on the same machine as the fork. Every tool call and the
// fork-advance call below are bound to this one origin.
const SELLER_URL = 'http://127.0.0.1:8791';
const sellerOrigin = new URL(SELLER_URL).origin;

const rpcUrl = server.env.X402_RPC_URL ?? 'http://127.0.0.1:8899';
if (new URL(rpcUrl).hostname !== '127.0.0.1' && new URL(rpcUrl).hostname !== 'localhost') {
  throw new Error(`refusing non-local RPC: ${rpcUrl}`);
}

// --- buyer's USDC balance, read straight from the fork ----------------------
// The buyer pubkey is the second half of the throwaway keypair the demo wrote
// (read locally at run time only; never committed).
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58Encode(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits: number[] = [];
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  return '1'.repeat(zeros) + digits.reverse().map((d) => BASE58[d]).join('');
}

const keypairBytes = JSON.parse(readFileSync(server.env.X402_KEYPAIR_PATH, 'utf8')) as number[];
const buyerPubkey = base58Encode(new Uint8Array(keypairBytes.slice(32, 64)));
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'; // mainnet USDC, as forked

async function buyerUsdc(): Promise<number> {
  const r = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getTokenAccountsByOwner',
      params: [buyerPubkey, { mint: USDC_MINT }, { encoding: 'jsonParsed' }],
    }),
  });
  const j = (await r.json()) as any;
  let total = 0;
  for (const acc of j.result?.value ?? []) {
    total += acc.account.data.parsed.info.tokenAmount.uiAmount ?? 0;
  }
  return total;
}

const failures: string[] = [];
function check(label: string, actual: number, expected: number) {
  const ok = Math.abs(actual - expected) < 1e-6;
  console.log(`  [check] ${label}: ${actual.toFixed(2)} USDC (expected ${expected.toFixed(2)}) ${ok ? 'ok' : 'MISMATCH'}`);
  if (!ok) failures.push(`${label}: got ${actual}, expected ${expected}`);
}
function expectText(label: string, output: unknown, needle: string) {
  // Tool results arrive as MCP content whose text is pretty-printed JSON;
  // after JSON.stringify the inner quotes are escaped (\"). Unescape before
  // matching so needles can be written plainly ('"refused"'). Callers pass
  // the already-stringified results, so only stringify non-strings.
  const raw = typeof output === 'string' ? output : JSON.stringify(output);
  const haystack = raw.replace(/\\"/g, '"');
  const ok = haystack.includes(needle);
  console.log(`  [check] ${label}: ${ok ? 'ok' : `MISMATCH (wanted ${needle})`}`);
  if (!ok) failures.push(`${label}: output did not contain ${needle}`);
}

// --- MCP connection ----------------------------------------------------------
const client = new Client({ name: 'vercel-ai-sdk-bond-agent', version: '0.2.0' });
await client.connect(
  new StdioClientTransport({
    command: server.command,
    args: server.args,
    env: { ...server.env, X402_BOND_CONFIRM_ABOVE_USD: '3' },
  }),
);

const { tools: allMcpTools } = await client.listTools();
// Only the Bond v2 tools are wrapped: the pay server's other tools (wallet
// admin, trust lists, the older bond flow) are not part of this example.
const mcpTools = allMcpTools.filter((t) => t.name.startsWith('bond_v2_'));
console.log('MCP tools wrapped:', mcpTools.map((t) => t.name).join(', '));

// The bond tools take a fixed shape (url, and deal where relevant); the schema
// below covers every one of them (quote: url; start: url + input;
// result/accept: url + deal; settle: deal). Fields are nullable so a bad call
// comes back as a plain error message, never as a crash.
const bondArgsSchema = z.object({
  url: z.string().nullable().optional().describe('Seller URL (must be the demo seller).'),
  input: z.string().nullable().optional().describe('Job input for bond_v2_start.'),
  deal: z.string().nullable().optional().describe('Deal address for bond_v2_result, bond_v2_accept, bond_v2_settle.'),
});
type BondArgs = z.infer<typeof bondArgsSchema>;

const NEEDS_URL = new Set(['bond_v2_quote', 'bond_v2_start', 'bond_v2_result', 'bond_v2_accept']);
const NEEDS_DEAL = new Set(['bond_v2_result', 'bond_v2_accept', 'bond_v2_settle']);

// A buyer must never pay twice for the same job: deals opened by
// bond_v2_start in this run are remembered by job input, and a repeat start
// for the same input returns the first deal instead of opening a second one.
// The map stores the in-flight promise, set synchronously before the first
// await, so even two starts emitted together cannot both execute.
const openedDeals = new Map<string, Promise<unknown>>();

const sdkTools: Record<string, any> = {};
for (const t of mcpTools) {
  sdkTools[t.name] = tool({
    // First line only: the server's full descriptions are long.
    description: (t.description ?? `MCP tool ${t.name}`).split('\n')[0].slice(0, 300),
    inputSchema: bondArgsSchema,
    execute: async (args: BondArgs) => {
      if (args.url && new URL(args.url).origin !== sellerOrigin) {
        return { error: `only ${sellerOrigin} may be used` };
      }
      // This demo has exactly one seller; a missing url means that seller.
      if (NEEDS_URL.has(t.name) && !args.url) args.url = SELLER_URL;
      if (NEEDS_DEAL.has(t.name) && (!args.deal || args.deal.length < 32)) {
        return {
          error:
            `${t.name} needs the exact 44-character deal address returned by bond_v2_start. ` +
            `Copy it character for character — never null, never a placeholder, never an invented address.`,
        };
      }
      const clean: Record<string, string> = {};
      if (args.url) clean.url = args.url;
      if (args.input) clean.input = args.input;
      if (args.deal) clean.deal = args.deal;
      if (t.name === 'bond_v2_start' && args.input) {
        const existing = openedDeals.get(args.input);
        if (existing) {
          return {
            note: 'This job was already opened in this run; not opening a second deal. The first result was:',
            firstResult: await existing,
          };
        }
        const opening = client.callTool({ name: t.name, arguments: clean }).then((r) => r.content);
        openedDeals.set(args.input, opening);
        return await opening;
      }
      const result = await client.callTool({ name: t.name, arguments: clean });
      return result.content;
    },
  });
}

// The fork clock does not move by itself. After the no-deliver deal is open,
// the harness moves the clock past deliver_by + grace so a settle can happen
// (on mainnet this would be a real wait of about 65 minutes).
async function advanceFork(deal: string) {
  const r = await fetch(`${SELLER_URL}/fork/advance`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deal }),
  });
  const body = await r.text();
  console.log(`  [harness] POST /fork/advance -> ${r.status} ${body}`);
  if (r.status !== 200) failures.push(`fork advance failed: ${r.status} ${body}`);
  return body;
}

// --- model driver --------------------------------------------------------------
// The model picks every tool call. The harness gives it one scene goal at a
// time, then inspects the steps it actually took: the tool results are logged
// verbatim and the balance checks below stay the hard gate.
const SYSTEM = [
  'You are a buyer agent in a local demo. You act only through the bond_v2_* tools provided.',
  `The only seller is ${SELLER_URL}; always pass that exact url where a tool takes one.`,
  'When a tool result contains a deal address, copy it character for character into later calls — never invent, shorten, or placeholder an address.',
  'Follow the step order in the task exactly. Make one tool call at a time and wait for its result before deciding the next call.',
  'When the task is complete, stop calling tools and reply with one short line.',
].join('\n');

interface AgentRun {
  calledTools: string[];
  resultsJson: string;
  dealFromStart: string | null;
}

async function runAgent(label: string, prompt: string, maxSteps: number): Promise<AgentRun> {
  console.log(`  [agent] ${label}: asking model ${MODEL_ID} (${maxSteps} steps max)`);
  const res = await generateText({
    model,
    system: SYSTEM,
    prompt,
    tools: sdkTools,
    stopWhen: stepCountIs(maxSteps),
    temperature: 0,
  });
  const calledTools: string[] = [];
  const resultChunks: string[] = [];
  let dealFromStart: string | null = null;
  for (const step of res.steps) {
    for (const tc of step.toolCalls ?? []) {
      calledTools.push(tc.toolName);
      console.log(`  [tool call]   ${tc.toolName}(${JSON.stringify((tc as any).input ?? {})})`);
    }
    for (const tr of step.toolResults ?? []) {
      const out = (tr as any).output;
      resultChunks.push(JSON.stringify(out));
      console.log(`  [tool result] ${tr.toolName} -> ${JSON.stringify(out).slice(0, 700)}`);
      if (tr.toolName === 'bond_v2_start' && !dealFromStart) {
        const m = JSON.stringify(out).match(/"deal\\?":\s*\\?"([1-9A-HJ-NP-Za-km-z]{32,44})\\?"/);
        if (m) dealFromStart = m[1];
      }
    }
  }
  console.log(`  [agent] ${label}: model called [${calledTools.join(', ')}]; final text: ${res.text.trim().slice(0, 200)}`);
  return { calledTools, resultsJson: resultChunks.join('\n'), dealFromStart };
}

function expectCalls(label: string, run: AgentRun, expected: string[]) {
  const ok = JSON.stringify(run.calledTools) === JSON.stringify(expected);
  console.log(`  [check] ${label}: ${ok ? 'ok' : `MISMATCH (called ${JSON.stringify(run.calledTools)}, wanted ${JSON.stringify(expected)})`}`);
  if (!ok) failures.push(`${label}: model called ${JSON.stringify(run.calledTools)}, wanted ${JSON.stringify(expected)}`);
}

console.log(`\n=== Vercel AI SDK Bond v2 example (local Surfpool fork, model-driven via Groq) ===`);
console.log(`model:  ${MODEL_ID} (Groq, Vercel AI SDK generateText)`);
console.log(`seller: ${SELLER_URL}`);
console.log(`rpc:    ${rpcUrl}`);
console.log(`buyer:  ${buyerPubkey}`);

// --- Scene 1: the seller does not deliver ------------------------------------
const startBalance = await buyerUsdc();
console.log(`\n=== Scene 1: seller does not deliver ===`);
console.log(`  buyer USDC before open: ${startBalance.toFixed(2)}`);

const s1a = await runAgent(
  'scene 1 part 1',
  `Task, in this exact order: (1) call bond_v2_quote for the seller; (2) call bond_v2_start with input "no-deliver"; (3) call bond_v2_settle with the deal address returned by step 2. The settle in step 3 is expected to be refused because the delivery deadline has not passed — that refusal is the correct outcome. Then stop.`,
  6,
);
expectCalls('scene 1 part 1 tool sequence', s1a, ['bond_v2_quote', 'bond_v2_start', 'bond_v2_settle']);
if (!s1a.dealFromStart) throw new Error('scene 1: model never produced a deal address from bond_v2_start');
const deal1 = s1a.dealFromStart;
const afterOpen = await buyerUsdc();
console.log(`  buyer USDC after open: ${afterOpen.toFixed(2)}`);
check('scene 1 deposit locked at open (-0.2)', afterOpen, startBalance - 0.2);
expectText('scene 1 early settle is refused', s1a.resultsJson, '"refused"');
check('scene 1 refused settle moved nothing', await buyerUsdc(), afterOpen);

await advanceFork(deal1);
const s1b = await runAgent(
  'scene 1 part 2',
  `Task: call bond_v2_settle once with deal "${deal1}". The delivery deadline has now passed, so this settle should succeed. Then stop.`,
  3,
);
expectCalls('scene 1 part 2 tool sequence', s1b, ['bond_v2_settle']);
expectText('scene 1 settle after the deadline succeeds', s1b.resultsJson, '"done"');
const afterSettle1 = await buyerUsdc();
console.log(`  buyer USDC after settle: ${afterSettle1.toFixed(2)}`);
check('scene 1 settle returns deposit + seller bond (+0.7)', afterSettle1, afterOpen + 0.7);
check('scene 1 net (+0.5)', afterSettle1, startBalance + 0.5);

// --- Scene 2: the seller delivers; verify, accept, settle --------------------
const beforeScene2 = await buyerUsdc();
console.log(`\n=== Scene 2: seller delivers — verify, accept, settle ===`);
console.log(`  buyer USDC before scene 2: ${beforeScene2.toFixed(2)}`);

const s2 = await runAgent(
  'scene 2',
  `Task, in this exact order: (1) call bond_v2_quote for the seller; (2) call bond_v2_start with input "hello"; (3) call bond_v2_result with the deal address returned by step 2; (4) call bond_v2_accept with the same deal address; (5) call bond_v2_settle with the same deal address. Then stop.`,
  8,
);
expectCalls('scene 2 tool sequence', s2, ['bond_v2_quote', 'bond_v2_start', 'bond_v2_result', 'bond_v2_accept', 'bond_v2_settle']);
expectText('scene 2 result verified against the on-chain output hash', s2.resultsJson, '"verified"');
expectText('scene 2 accept pays the balance', s2.resultsJson, '"accepted"');
expectText('scene 2 settle closes the deal', s2.resultsJson, '"done"');
const afterScene2 = await buyerUsdc();
console.log(`  buyer USDC after scene 2: ${afterScene2.toFixed(2)}`);
check('scene 2 net (buyer pays the 2.5 USDC price)', afterScene2, beforeScene2 - 2.5);

await client.close();

if (failures.length > 0) {
  console.error(`\nFAILED checks:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('\nall checks passed');
