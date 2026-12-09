// An agent built with the Vercel AI SDK (v7) on the buyer side of Agent402 Bond v2, on a local Surfpool fork.
//
// It calls the real @agent402-dev/pay-mcp tools over stdio MCP - the same server and the same guard rails the
// demo seller in packages/pay-mcp/examples/bond-v2-demo hands to any agent framework:
//
//   surfpool start --network mainnet --no-tui                                  (terminal 1)
//   npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve             (terminal 2, prints an MCP config)
//   cd examples/ai-sdk-bond-agent && npm install && npm start -- /tmp/.../mcp-config.json   (terminal 3)
//
// Run 1: the seller never delivers ("no-deliver" job input). The agent opens the deal (buyer deposit -0.2 USDC),
//        the harness moves the fork clock past deliver_by + grace with POST /fork/advance (on mainnet that is a real
//        wait of ~65 minutes), and the agent's own bond_v2_settle gets the deposit plus the seller bond back (+0.7 USDC
//        at settle, net +0.5 for the buyer).
// Run 2: the seller delivers. The agent verifies the work against the output hash the seller wrote on chain,
//        accepts (balance paid) and settles to close the deal: the buyer nets -2.5 USDC, the price it agreed to.
//
// Nothing here signs, pays or decides anything by itself: every state change is a bond_v2_* tool call made by the
// model, and the only thing the harness does is move the fork clock and print what the model did.
// Keys stay in the demo's temp folder (the stdio server reads them from the env the demo printed); the agent never
// sees a key and this file never touches mainnet.
import { readFileSync } from 'node:fs';
import https from 'node:https';
import { createMCPClient } from '@ai-sdk/mcp';
import { StdioMCPTransport } from '@ai-sdk/mcp/mcp-stdio';
import { createOpenAI } from '@ai-sdk/openai';
import { stepCountIs, generateText, type ModelMessage, type StepResult } from 'ai';

const USDC = 1_000_000n;

// --- the MCP server the demo seller printed (command, args and env as printed; nothing else is needed) ------------
type StdioServer = { command: string; args?: string[]; env?: Record<string, string> };
const configPath = process.argv[2] ?? process.env.MCP_CONFIG ?? 'mcp-config.json';
const config = JSON.parse(readFileSync(configPath, 'utf8')) as { mcpServers: Record<string, StdioServer> };
const serverName = process.env.MCP_SERVER ?? Object.keys(config.mcpServers)[0];
const server = config.mcpServers[serverName];
if (!server) throw new Error(`no MCP server "${serverName}" in ${configPath}`);

// The seller URL for the prompts: the demo seller listens on 127.0.0.1:8791 (BOND_DEMO_PORT in the demo).
const SELLER = process.env.BOND_SELLER_URL ?? 'http://127.0.0.1:8791';

// --- model: any tool-calling model behind the OpenAI Responses API ------------------------------------------------
const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) throw new Error('set OPENAI_API_KEY (see .env.example)');
const modelId = process.env.MODEL ?? 'gpt-5-mini';

// Some OpenAI-compatible gateways only serve known coding clients: they look at the User-Agent, and a few of them
// also answer 400 to a request that arrives with `Connection: keep-alive`. Both are worked around here and both are
// opt-in - leave OPENAI_USER_AGENT and OPENAI_H1_CLOSE unset for OpenAI itself.
const userAgent = process.env.OPENAI_USER_AGENT;
const closeEachRequest = process.env.OPENAI_H1_CLOSE === '1';

// Minimal fetch replacement over node:https that sends "Connection: close" and returns the whole body as a Response.
const fetchCloseEachRequest: typeof fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((value, key) => {
    headers[key] = value;
  });
  const body = typeof init?.body === 'string' ? init.body : init?.body ? String(init.body) : undefined;
  const extra: Record<string, string> = { Connection: 'close', 'Accept-Encoding': 'identity' };
  if (body !== undefined) extra['Content-Length'] = String(Buffer.byteLength(body));
  return await new Promise<Response>((resolve, reject) => {
    const req = https.request(
      { host: url.hostname, port: url.port || 443, path: `${url.pathname}${url.search}`, method: init?.method ?? 'GET', headers: { ...headers, ...extra } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve(new Response(text, { status: res.statusCode ?? 0, headers: res.headers as Record<string, string> }));
        });
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
};

const fetchWithUserAgent: typeof fetch | undefined = userAgent || closeEachRequest
  ? (async (input: RequestInfo | URL, init?: RequestInit) => {
      const base = closeEachRequest ? fetchCloseEachRequest : fetch;
      const headers = new Headers(init?.headers);
      if (userAgent) headers.set('User-Agent', userAgent);
      return base(input, { ...init, headers });
    })
  : undefined;
const provider = createOpenAI({
  apiKey,
  baseURL: process.env.OPENAI_BASE_URL,
  headers: process.env.OPENAI_EXTRA_HEADERS ? (JSON.parse(process.env.OPENAI_EXTRA_HEADERS) as Record<string, string>) : undefined,
  fetch: fetchWithUserAgent,
});
// .responses() keeps the model on POST /v1/responses, where OpenAI and OpenAI-compatible gateways accept tool calls.
// OPENAI_API=chat sends POST /v1/chat/completions instead, for servers that do not implement the Responses API
// (Ollama; a llama.cpp server serves both).
const apiStyle = process.env.OPENAI_API ?? 'responses';
const model = apiStyle === 'chat' ? provider.chat(modelId) : provider.responses(modelId);

let failed = 0;
const check = (ok: boolean, label: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
};
const usd = (n: bigint) => `${n / USDC}.${String(n % USDC).padStart(6, '0').replace(/0+$/, '') || '0'}`;

// --- MCP: the pay-mcp stdio server, with the tool set the model is allowed to call --------------------------------
const transport = new StdioMCPTransport({
  command: server.command,
  args: server.args ?? [],
  env: {
    ...server.env,
    // Local fork only, as the demo README allows: the 2.5 USDC demo purchase should not need the MCP elicitation form
    // (this client cannot show one). Every other env value the demo printed - seller allowlist, caps, allowed domain,
    // bond v2 program, throwaway key path, local RPC - is passed through unchanged.
    X402_BOND_CONFIRM_ABOVE_USD: process.env.X402_BOND_CONFIRM_ABOVE_USD ?? '3',
  },
  stderr: 'inherit',
});
const mcp = await createMCPClient({ transport, clientName: 'ai-sdk-bond-agent', version: '0.1.0' });
// The agent may only use the tools the system prompt names. The demo server also exposes token checks and the bond v1
// tools, which this example never calls; leaving them out keeps every request's tool schema to the handful of tools the
// job actually needs (a small local model notices the difference).
const allTools = await mcp.tools();
const tools = Object.fromEntries(Object.entries(allTools).filter(([name]) => name === 'wallet_status' || name.startsWith('bond_v2_')));
console.log(`MCP tools available to the agent: ${Object.keys(tools).filter((n) => n.startsWith('bond_v2') || n === 'wallet_status').join(', ')}`);

// --- reading what the model did from the tool records -------------------------------------------------------------
type ToolRecord = { toolName: string; output: unknown };
const toolRecords: ToolRecord[] = [];

function textOf(output: unknown): string {
  if (typeof output === 'string') return output;
  const o = output as { content?: { type?: string; text?: string }[]; structuredContent?: unknown; text?: string };
  if (o && Array.isArray(o.content)) return o.content.map((c) => c.text ?? '').join('');
  if (o && typeof o.text === 'string') return o.text;
  return JSON.stringify(output);
}

function jsonOf(output: unknown): Record<string, unknown> | null {
  const text = textOf(output).trim();
  try {
    const parsed = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// wallet_status reports balances as { "USDC": "4.8 USDC", ... } and the SOL balance separately.
function usdcBalance(record: ToolRecord): bigint | null {
  if (record.toolName !== 'wallet_status') return null;
  const json = jsonOf(record.output) as { balances?: Record<string, string> } | null;
  const raw = json?.balances?.USDC;
  if (typeof raw !== 'string') return null;
  const value = raw.trim().split(/\s+/)[0];
  if (!/^\d+(\.\d+)?$/.test(value)) return null;
  const [whole, frac = ''] = value.split('.');
  return BigInt(whole) * USDC + BigInt(frac.padEnd(6, '0').slice(0, 6));
}

const balanceSequence = () => toolRecords.map(usdcBalance).filter((b): b is bigint => b !== null);
const lastBalance = (): bigint | null => balanceSequence().at(-1) ?? null;
// The agent may read the wallet more than once around a step, so each check is anchored on the step's own place in
// the tool records: the last wallet_status before that tool call, and the first one after it.
const firstIndex = (toolName: string, want?: (json: Record<string, unknown> | null) => boolean): number =>
  toolRecords.findIndex((r) => r.toolName === toolName && (!want || want(jsonOf(r.output))));
const doneSettleCount = () =>
  toolRecords.filter((r) => r.toolName === 'bond_v2_settle' && jsonOf(r.output)?.result === 'done').length;
const balanceAround = (index: number): { before: bigint | null; after: bigint | null } => {
  let before: bigint | null = null;
  let after: bigint | null = null;
  for (let k = index - 1; k >= 0 && before === null; k--) before = usdcBalance(toolRecords[k]);
  for (let k = index + 1; k < toolRecords.length && after === null; k++) after = usdcBalance(toolRecords[k]);
  return { before, after };
};
const dealFromStart = (): string | null => {
  for (const r of [...toolRecords].reverse()) {
    if (r.toolName !== 'bond_v2_start') continue;
    const json = jsonOf(r.output) as { deal?: string } | null;
    if (json?.deal) return json.deal;
  }
  return null;
};

// --- the agent conversation --------------------------------------------------------------------------------------
// AI SDK 7 passes the system prompt as `instructions`; the conversation below carries only the turns.
const instructions = [
  'You are the buyer-side agent of an Agent402 Bond v2 job.',
  'You act only through the Agent402 payment tools you have been given over MCP: wallet_status (read-only balances),',
  'bond_v2_quote, bond_v2_start, bond_v2_result, bond_v2_accept and bond_v2_settle. Never invent a deal address,',
  'never claim a step you did not call, and never accept work you have not verified with bond_v2_result.',
  'Call wallet_status before and after every step that moves money so the balances you report are the tool\'s own',
  'numbers, and quote them exactly as returned (for example "4.8 USDC"). Do what the user asks, then answer in at',
  'most five short lines with the deal address, each tool result, and the USDC balance you saw before and after.',
].join(' ');
const messages: ModelMessage[] = [];

// Some OpenAI-compatible gateways fail a tool-calling request now and then (400 upstream_error) and serve the next one;
// MODEL_RETRIES keeps a run going through that without changing what the agent does.
async function generateWithRetry() {
  const attempts = Number(process.env.MODEL_RETRIES ?? 8);
  for (let attempt = 1; ; attempt++) {
    try {
      // reasoningEffort is a Responses API knob; a chat-completions server (normally a local model) only gets it when
      // REASONING_EFFORT is set explicitly.
      const reasoningEffort = process.env.REASONING_EFFORT ?? (apiStyle === 'chat' ? undefined : 'medium');
      // generateText keeps the tool loop and gives the same steps. The example never uses a token stream, and a plain
      // request also works with a server that streams fewer event types than OpenAI does (llama.cpp's /v1/responses).
      const run = await generateText({ model, instructions, tools, stopWhen: stepCountIs(12), messages,
        providerOptions: reasoningEffort ? { openai: { reasoningEffort } } : undefined });
      const text = await run.text;
      const steps: StepResult<typeof tools>[] = await run.steps;
      const response = await run.response;
      return { text, steps, response };
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (attempt >= attempts) throw error;
      console.log(`     model call failed${status ? ` (HTTP ${status})` : ''}: ${(error as Error).message.split('\n')[0]} - retry ${attempt}/${attempts - 1}`);
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
}

async function turn(instruction: string): Promise<string> {
  messages.push({ role: 'user', content: instruction });
  const result = await generateWithRetry();
  for (const step of result.steps) {
    for (const call of step.toolCalls) console.log(`     agent -> ${call.toolName} ${JSON.stringify(call.input ?? {})}`);
    for (const record of step.toolResults) {
      const output = (record as { output: unknown }).output;
      toolRecords.push({ toolName: record.toolName, output });
      const text = textOf(output);
      console.log(`     tool  -> ${record.toolName}: ${text.length > 700 ? `${text.slice(0, 700)}...` : text}`);
    }
  }
  messages.push(...result.response.messages);
  const answer = result.text.trim();
  console.log(`     agent says: ${answer.replace(/\n/g, '\n                 ')}`);
  if (answer) messages.push({ role: 'assistant', content: answer });
  return answer;
}

// The harness only moves the fork clock (the demo README's POST /fork/advance); it never signs or calls a tool itself.
async function advanceForkClock(deal: string) {
  const r = await fetch(`${SELLER}/fork/advance`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deal }) });
  const body = (await r.json()) as { clock?: string; markDeadline?: string; error?: string };
  if (!r.ok) throw new Error(`POST /fork/advance: ${body.error ?? r.status}`);
  console.log(`     harness: fork clock moved to ${body.clock} (settlement opens at ${body.markDeadline} = deliver_by + grace)`);
}

console.log(`model ${modelId} | seller ${SELLER} | MCP server "${serverName}" from ${configPath}`);
console.log('\n== run 1: the seller does not deliver');
const openBefore = await turn(
  `The seller ${SELLER} offers a job. Read its quote and open it for me with the job input "Agent402 demo: not delivered". ` +
    'Start by reading my wallet status, then quote and open the deal.',
);
check(openBefore.length > 0, 'the agent opened a no-deliver deal through bond_v2_start');
const deal1 = dealFromStart();
check(deal1 !== null, `deal address came from the agent's bond_v2_start result (${deal1 ?? 'missing'})`);
const openIndex = firstIndex('bond_v2_start');
const openBalances = openIndex >= 0 ? balanceAround(openIndex) : { before: null, after: null };
check(
  openBalances.before !== null && openBalances.after !== null && openBalances.before - openBalances.after === USDC / 5n,
  `buyer deposit locked at open: ${openBalances.before !== null && openBalances.after !== null ? `${usd(openBalances.before)} -> ${usd(openBalances.after)} USDC (-0.2)` : 'no wallet_status readings around bond_v2_start'}`,
);

if (deal1) {
  await advanceForkClock(deal1);
  await turn(
    `The delivery deadline and its grace period have passed and the seller never delivered. Deal ${deal1}. ` +
      'Settle it now with bond_v2_settle so I get my deposit and the seller\'s bond back, and report the USDC balance you saw before and after.',
  );
  const settleIndex = firstIndex('bond_v2_settle', (j) => j?.result === 'done');
  const settleBalances = settleIndex >= 0 ? balanceAround(settleIndex) : { before: null, after: null };
  check(
    settleBalances.before !== null && settleBalances.after !== null && settleBalances.after - settleBalances.before === (USDC * 7n) / 10n,
    `settle returned deposit + seller bond: ${settleBalances.before !== null && settleBalances.after !== null ? `${usd(settleBalances.before)} -> ${usd(settleBalances.after)} USDC (+0.7)` : 'no wallet_status readings around bond_v2_settle'}`,
  );
  check(
    openBalances.before !== null && settleBalances.after !== null && settleBalances.after - openBalances.before === USDC / 2n,
    `net for the buyer after run 1: ${openBalances.before !== null && settleBalances.after !== null ? `${usd(openBalances.before)} -> ${usd(settleBalances.after)} USDC (+0.5)` : 'missing readings'}`,
  );
  check(settleIndex >= 0, 'the agent closed the deal itself, no human step after the purchase');
}

console.log('\n== run 2: the seller delivers, the agent verifies and pays');
const before2 = lastBalance();
await turn(
  `The seller ${SELLER} offers the same job again. Open it with the job input "Agent402 demo: delivered". ` +
    'After opening, call bond_v2_result on the new deal and check the work against the output hash the seller committed on chain; ' +
    'only if it verifies, accept it with bond_v2_accept and then close the deal with bond_v2_settle.',
);
const verified = toolRecords.some((r) => r.toolName === 'bond_v2_result' && jsonOf(r.output)?.result === 'verified');
check(verified, 'bond_v2_result verified the delivered work against the on-chain output hash');
const accepted = toolRecords.some((r) => r.toolName === 'bond_v2_accept' && jsonOf(r.output)?.result === 'accepted');
check(accepted, 'bond_v2_accept paid the balance to the seller');
check(doneSettleCount() >= 2, 'the agent settled and closed the delivered deal too');
const after2 = lastBalance();
check(before2 !== null && after2 !== null && before2 - after2 === (USDC * 5n) / 2n, `buyer paid the price: ${before2 !== null && after2 !== null ? `${usd(before2)} -> ${usd(after2)} USDC (-2.5)` : 'missing readings'}`);

await mcp.close();
if (failed) console.log(`\n${failed} check(s) FAILED`);
else console.log('\nall checks passed');
process.exit(failed ? 1 : 0);
