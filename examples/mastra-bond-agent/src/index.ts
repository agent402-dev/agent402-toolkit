import { readFile } from 'node:fs/promises';
import { Agent } from '@mastra/core/agent';
import { MCPClient } from '@mastra/mcp';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

// ---------------------------------------------------------------------------
// Mastra bond agent: a Mastra agent buys a Bond v2 job from the demo seller
// through the real `@agent402-dev/pay-mcp` MCP tools, on a local mainnet fork.
//
// Prerequisites (see README.md): Surfpool running, and the toolkit demo in
// --serve mode:  npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
// That prints the path of an MCP config JSON; pass it as the only argument:
//
//   npm start -- /tmp/bond-v2-demo-XXXXXX/mcp-config.json
//
// The config's command/args/env are passed to the MCP client unchanged, with
// one addition the demo README allows on the local fork only:
// X402_BOND_CONFIRM_ABOVE_USD=3, because framework MCP clients cannot answer
// the purchase-confirmation elicitation. Everything stays on 127.0.0.1: the
// demo refuses non-local RPCs, and the wallets are throwaway fork wallets.
// ---------------------------------------------------------------------------

const configPath = process.argv[2] ?? process.env.BOND_MCP_CONFIG;
if (!configPath) {
  console.error('Usage: npm start -- <path of the mcp-config.json printed by bond-v2-demo --serve>');
  process.exit(1);
}

const config = JSON.parse(await readFile(configPath, 'utf8'));
const server = config?.mcpServers?.['agent402-pay'];
if (!server?.command || !Array.isArray(server?.args) || !server?.env) {
  console.error(`No "agent402-pay" stdio server (command/args/env) found in ${configPath}`);
  process.exit(1);
}
const env: Record<string, string> = { ...server.env, X402_BOND_CONFIRM_ABOVE_USD: '3' };

const sellerHost = String(env.X402_ALLOWED_DOMAINS ?? '').split(',')[0].trim();
if (!sellerHost) {
  console.error('X402_ALLOWED_DOMAINS is missing from the demo env; cannot find the demo seller.');
  process.exit(1);
}
const sellerUrl = `http://${sellerHost}`;
const rpcUrl = String(env.X402_RPC_URL ?? 'http://127.0.0.1:8899');
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'; // mainnet USDC, as forked

// --- small helpers ----------------------------------------------------------

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58(bytes: Uint8Array): string {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits: number[] = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      const v = digits[i] * 256 + carry;
      digits[i] = v % 58;
      carry = Math.floor(v / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  return '1'.repeat(zeros) + digits.reverse().map((d) => B58[d]).join('');
}

/** The demo buyer's public key: bytes 32..64 of the throwaway keypair file. */
async function buyerAddress(): Promise<string> {
  const secret = JSON.parse(await readFile(String(env.X402_KEYPAIR_PATH), 'utf8')) as number[];
  return base58(new Uint8Array(secret.slice(32, 64)));
}

/** USDC balance (in USDC, exact to 6 decimals) of an owner on the fork RPC. */
async function usdcBalance(owner: string): Promise<number> {
  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getTokenAccountsByOwner',
      params: [owner, { mint: USDC_MINT }, { encoding: 'jsonParsed' }],
    }),
  });
  const body = (await res.json()) as any;
  let raw = 0n;
  for (const entry of body?.result?.value ?? []) {
    raw += BigInt(entry?.account?.data?.parsed?.info?.tokenAmount?.amount ?? '0');
  }
  return Number(raw) / 1e6;
}

const fmt = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(6)}`;
const bal = (n: number) => n.toFixed(6);

/** Print every tool call/result of a generate() run, then the agent's text. */
function printRun(label: string, result: any) {
  console.log(`\n----- ${label}: tool calls -----`);
  const steps: any[] = Array.isArray(result?.steps) ? result.steps : [];
  let printed = false;
  for (const step of steps) {
    for (const tr of step?.toolResults ?? []) {
      const name = tr?.payload?.toolName ?? tr?.toolName ?? 'tool';
      const out = tr?.payload?.result ?? tr?.result;
      console.log(`[tool] ${name} -> ${JSON.stringify(out)}`);
      printed = true;
    }
  }
  if (!printed && Array.isArray(result?.toolResults)) {
    for (const tr of result.toolResults) {
      console.log(`[tool] ${tr?.toolName ?? 'tool'} -> ${JSON.stringify(tr?.result)}`);
    }
  }
  console.log(`----- ${label}: agent report -----`);
  console.log(result?.text ?? '(no text)');
}

/** Find the deal address a bond_v2_start call returned inside a run result. */
function findDeal(result: any): string | null {
  // Tool results arrive as MCP content text: JSON embedded (and escaped)
  // inside a string, so the quotes around "deal" may carry backslashes.
  const text = JSON.stringify(result ?? {});
  const matches = [...text.matchAll(/\\?"deal\\?"\s*:\s*\\?"([1-9A-HJ-NP-Za-km-z]{32,44})\\?"/g)];
  return matches.length ? matches[matches.length - 1][1] : null;
}

type ProviderModel = `${string}/${string}`;
/**
 * MODEL accepts Mastra provider/model strings (anthropic/…, openai/…, google/…)
 * and ollama/<model> for a local Ollama server (OpenAI-compatible endpoint,
 * OLLAMA_BASE_URL overrides http://127.0.0.1:11434/v1).
 */
function resolveModel(): ProviderModel | ReturnType<ReturnType<typeof createOpenAICompatible>> {
  if (process.env.MODEL) {
    const m = process.env.MODEL;
    if (m.startsWith('ollama/')) {
      const ollama = createOpenAICompatible({
        name: 'ollama',
        baseURL: process.env.OLLAMA_BASE_URL ?? 'http://127.0.0.1:11434/v1',
      });
      return ollama(m.slice('ollama/'.length));
    }
    if (!m.includes('/')) {
      console.error('MODEL must use Mastra provider/model format, e.g. anthropic/claude-haiku-4-5, or ollama/<model> for a local model');
      process.exit(1);
    }
    return m as ProviderModel;
  }
  if (process.env.ANTHROPIC_API_KEY && !process.env.OPENAI_API_KEY) return 'anthropic/claude-haiku-4-5';
  if ((process.env.GOOGLE_GENERATIVE_AI_API_KEY || process.env.GOOGLE_API_KEY) && !process.env.OPENAI_API_KEY) {
    return 'google/gemini-2.5-flash';
  }
  return 'openai/gpt-5-mini';
}

// --- the agent ---------------------------------------------------------------

const mcp = new MCPClient({
  servers: {
    'agent402-pay': { command: server.command, args: server.args, env },
  },
});

try {
  const allTools = await mcp.listTools();
  // Only the five Bond v2 tools are given to the agent: it is a bond buyer,
  // and a short tool list keeps small local models inside their context.
  const tools = Object.fromEntries(
    Object.entries(allTools).filter(([name]) =>
      ['bond_v2_quote', 'bond_v2_start', 'bond_v2_result', 'bond_v2_accept', 'bond_v2_settle'].some((t) =>
        name.endsWith(t),
      ),
    ),
  );
  if (Object.keys(tools).length !== 5) {
    throw new Error(`expected the 5 bond_v2_* tools, got: ${Object.keys(tools).join(', ')}`);
  }
  console.log(`MCP tools given to the agent: ${Object.keys(tools).join(', ')}`);

  const model = resolveModel();
  const modelLabel = typeof model === 'string' ? model : (process.env.MODEL ?? 'local model');
  const agent = new Agent({
    id: 'bond-v2-buyer-agent',
    name: 'Bond v2 Buyer Agent',
    instructions: [
      'You are a buyer agent. You buy jobs from Agent402 Bond v2 sellers using only the five tools given to you:',
      'agent402-pay_bond_v2_quote, agent402-pay_bond_v2_start, agent402-pay_bond_v2_result, agent402-pay_bond_v2_accept, agent402-pay_bond_v2_settle.',
      'Always quote first with agent402-pay_bond_v2_quote, then open the deal with agent402-pay_bond_v2_start using the exact url and input you were given.',
      'Report the deal address and every amount exactly as the tools return them (deposit, balanceOnAccept, balancePaid, results). Do not invent balances or round amounts.',
      'Never settle a deal before you are told the deadline has passed. When a delivered result is ready, check it with agent402-pay_bond_v2_result; only accept with agent402-pay_bond_v2_accept when the result is "verified", then close with agent402-pay_bond_v2_settle.',
      'When you are told to perform a step, call the tool immediately in the same reply. Never write advice about what should be done instead of doing it, and never stop after describing a next step: do the step.',
    ].join('\n'),
    model,
    tools,
  });

  const buyer = await buyerAddress();
  console.log(`demo seller: ${sellerUrl} | buyer wallet: ${buyer} | model: ${modelLabel}`);

  // -- Scene 1: the seller does not deliver; the buyer claims deposit + bond.
  console.log('\n================ SCENE 1: no delivery (input "no-deliver") ================');
  const s1Before = await usdcBalance(buyer);
  console.log(`buyer USDC before scene 1: ${bal(s1Before)}`);

  const run1 = await agent.generate(
    `Buy a job from the demo seller at ${sellerUrl}. First call agent402-pay_bond_v2_quote with url "${sellerUrl}", ` +
      `then call agent402-pay_bond_v2_start with url "${sellerUrl}" and input "no-deliver". ` +
      'Report the deal address, the deposit you paid and the balanceOnAccept, exactly as the tools return them. Do not settle yet.',
    { maxSteps: 10 },
  );
  printRun('scene 1, open', run1);
  const deal1 = findDeal(run1);
  if (!deal1) throw new Error('scene 1: no deal address found in the bond_v2_start result');
  const s1Opened = await usdcBalance(buyer);
  console.log(`buyer USDC after opening deal ${deal1}: ${bal(s1Opened)} (change ${fmt(s1Opened - s1Before)}, expected -0.200000)`);

  console.log(`\nharness: POST ${sellerUrl}/fork/advance {"deal":"${deal1}"} (moves the fork clock past deliver_by + grace)`);
  const adv = await fetch(`${sellerUrl}/fork/advance`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deal: deal1 }),
  });
  console.log(`harness: /fork/advance answered ${adv.status}: ${await adv.text()}`);

  const run1b = await agent.generate(
    `The delivery deadline plus grace period has now passed for deal ${deal1} and the seller delivered nothing. ` +
      `Call agent402-pay_bond_v2_settle with deal "${deal1}" and report the result and the transaction, exactly as the tool returns them.`,
    { maxSteps: 6 },
  );
  printRun('scene 1, settle', run1b);
  const s1Final = await usdcBalance(buyer);
  console.log(
    `buyer USDC after settle: ${bal(s1Final)} (settle change ${fmt(s1Final - s1Opened)}, expected +0.700000; scene net ${fmt(s1Final - s1Before)}, expected +0.500000)`,
  );

  // -- Scene 2: the seller delivers; the buyer checks, accepts and settles.
  console.log('\n================ SCENE 2: delivered (input "deliver this job") ================');
  const s2Before = await usdcBalance(buyer);
  console.log(`buyer USDC before scene 2: ${bal(s2Before)}`);

  const run2 = await agent.generate(
    `Buy the same job again from the demo seller at ${sellerUrl}. Call agent402-pay_bond_v2_quote with url "${sellerUrl}", ` +
      `then call agent402-pay_bond_v2_start with url "${sellerUrl}" and input "deliver this job". ` +
      'Report the deal address, the deposit you paid and the balanceOnAccept, exactly as the tools return them. Do not check the result yet.',
    { maxSteps: 10 },
  );
  printRun('scene 2, open', run2);
  const deal2 = findDeal(run2);
  if (!deal2) throw new Error('scene 2: no deal address found in the bond_v2_start result');
  const s2Opened = await usdcBalance(buyer);
  console.log(`buyer USDC after opening deal ${deal2}: ${bal(s2Opened)} (change ${fmt(s2Opened - s2Before)}, expected -0.200000)`);

  const run2b = await agent.generate(
    `Perform these two tool calls now, in order, for deal ${deal2}: ` +
      `(1) call agent402-pay_bond_v2_result with url "${sellerUrl}" and deal "${deal2}". ` +
      `(2) If its result is "verified", immediately call agent402-pay_bond_v2_accept with url "${sellerUrl}" and deal "${deal2}". ` +
      'Do both calls in this reply; do not just describe them. Afterwards report the work delivered and the balancePaid, exactly as the tools return them.',
    { maxSteps: 10 },
  );
  printRun('scene 2, result + accept', run2b);
  let s2Accepted = await usdcBalance(buyer);
  if (Math.abs(s2Accepted - s2Opened + 2.3) > 1e-9) {
    // The accept pays the 2.3 USDC balance; if the balance did not move, the
    // agent narrated instead of calling it — ask once more, with nothing else.
    console.log('harness: buyer balance did not drop by the 2.3 USDC balance; asking the agent to accept now');
    const run2bRetry = await agent.generate(
      `Call agent402-pay_bond_v2_accept with url "${sellerUrl}" and deal "${deal2}" now. The result was already verified. Report the balancePaid exactly as the tool returns it.`,
      { maxSteps: 6 },
    );
    printRun('scene 2, accept (retry)', run2bRetry);
    s2Accepted = await usdcBalance(buyer);
  }
  console.log(`buyer USDC after accept: ${bal(s2Accepted)} (change ${fmt(s2Accepted - s2Opened)}, expected -2.300000)`);

  const run2c = await agent.generate(
    `Now close deal ${deal2}: call agent402-pay_bond_v2_settle with deal "${deal2}" and report the result and the transaction, exactly as the tool returns them.`,
    { maxSteps: 6 },
  );
  printRun('scene 2, settle', run2c);
  const s2Final = await usdcBalance(buyer);
  console.log(
    `buyer USDC after scene 2 (deal ${deal2}): ${bal(s2Final)} (scene net ${fmt(s2Final - s2Before)}, expected -2.500000)`,
  );

  console.log('\n================ SUMMARY ================');
  console.log(`scene 1 (no delivery): open ${fmt(s1Opened - s1Before)}, settle ${fmt(s1Final - s1Opened)}, net ${fmt(s1Final - s1Before)} USDC (expected -0.2 / +0.7 / +0.5)`);
  console.log(`scene 2 (delivered):   net ${fmt(s2Final - s2Before)} USDC (expected -2.5)`);
} finally {
  await mcp.disconnect();
}
