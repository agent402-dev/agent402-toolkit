// Google ADK buyer for the Agent402 Bond v2 demo (local mainnet fork only).
//
// The demo seller runs under `demo.ts --serve` (see
// ../../packages/pay-mcp/examples/bond-v2-demo/README.md). That prints an MCP
// server config for the real @agent402-dev/pay-mcp tools; this agent calls
// them through Google ADK's MCPToolset and plays both scenes from issue #26:
//
//   1. no-deliver: the seller never delivers; after the fork clock passes
//      deliver_by + grace the agent settles and gets its deposit (0.2 USDC)
//      plus the seller bond (0.5 USDC) back. Buyer net +0.5 USDC.
//   2. delivered: the seller delivers, the agent verifies the result against
//      the on-chain output hash, accepts, settles, and pays the price.
//      Buyer net -2.5 USDC.
//
// Nothing here touches mainnet: the demo refuses any non-local RPC, the
// wallets are throwaway keys created by the demo in a temp folder, and the
// harness only moves the fork clock through the demo seller's own
// POST /fork/advance endpoint (which the demo README explicitly allows).
// The purchase confirmation the tools ask for through MCP elicitation is
// skipped on this local fork only with X402_BOND_CONFIRM_ABOVE_USD=3, as the
// demo README and issue #26 allow for MCP clients without elicitation.
import { readFileSync } from 'node:fs';
import { InMemoryRunner, LlmAgent, MCPToolset } from '@google/adk';
import type { StdioServerParameters } from '@modelcontextprotocol/sdk/client/stdio.js';

const SELLER_URL = process.env.BOND_SELLER_URL ?? 'http://127.0.0.1:8791';
const MODEL = process.env.MODEL ?? 'gemini-3.1-flash-lite';
// The demo's --serve output prints the path of this file; pass it on the
// command line (--mcp-config <path>) or through BOND_MCP_CONFIG.
const CONFIG_PATH = argvValue('--mcp-config') ?? process.env.BOND_MCP_CONFIG;
if (!CONFIG_PATH) {
  console.error('Usage: npm start -- --mcp-config <path printed by demo.ts --serve>');
  console.error('   or set BOND_MCP_CONFIG to that path.');
  process.exit(1);
}

function argvValue(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : undefined;
}

interface McpConfig {
  mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
}

const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) as McpConfig;
const server = config.mcpServers['agent402-pay'];
if (!server) throw new Error(`no "agent402-pay" server in ${CONFIG_PATH}`);
// Local fork only (see the header): the demo purchase is 2.5 USDC, so this
// keeps the tools from asking for an elicitation form this client cannot show.
const env = { ...server.env, X402_BOND_CONFIRM_ABOVE_USD: '3' };

// Only the tools this example needs; the pay-mcp server advertises more.
const TOOL_NAMES = ['bond_v2_quote', 'bond_v2_start', 'bond_v2_result', 'bond_v2_accept', 'bond_v2_settle', 'wallet_status'];
const serverParams: StdioServerParameters = { command: server.command, args: server.args, env };
const toolset = new MCPToolset(
  { type: 'StdioConnectionParams', serverParams },
  TOOL_NAMES,
);

const agent = new LlmAgent({
  name: 'bond_v2_buyer',
  model: MODEL,
  instruction: [
    'You are the buyer in the Agent402 Bond v2 demo on a local Solana mainnet fork.',
    `The demo seller is at ${SELLER_URL}. Its quote: price 2.5 USDC, seller bond 0.5 USDC, buyer deposit 0.2 USDC.`,
    'Use only these tools: bond_v2_quote, bond_v2_start, bond_v2_result, bond_v2_accept, bond_v2_settle, wallet_status.',
    'wallet_status takes no arguments and reports your USDC balance; call it before and after each scene step so you can report the balance change.',
    'bond_v2_quote takes a url argument. bond_v2_start takes url and input arguments. bond_v2_result and bond_v2_accept take url and deal arguments. bond_v2_settle takes a deal argument.',
    'A deal address is the base58 "deal" string returned by bond_v2_start. Always pass the exact deal address you got back.',
    'Follow the step you are given exactly: do not open a second deal, do not settle before you are told to, and do not call tools from another step.',
    'In your final message report: the quote terms, every tool result you got (result, deal, transaction), and your USDC balance before and after.',
  ].join('\n'),
  tools: [toolset],
});

const runner = new InMemoryRunner({ agent, appName: 'google-adk-bond-agent' });

interface ToolCall {
  name: string;
  args: unknown;
  response: unknown;
}

interface RunResult {
  text: string;
  calls: ToolCall[];
  timedOut: boolean;
}

const RUN_TIMEOUT_MS = 300_000;
const MAX_EMPTY_RETRIES = 3;
// Free-tier Gemini keys rate-limit at a handful of requests per minute and
// the model call surfaces a 429 as an empty turn, so an empty reply usually
// means "wait out the quota window" rather than a model failure. Back off a
// full minute (growing) before asking again.
const EMPTY_REPLY_BACKOFF_MS = (attempt: number) => 60_000 + 30_000 * (attempt - 1);
// A short pause between steps spreads the ~20 model calls of a full run
// across quota windows instead of bursting them.
const STEP_PAUSE_MS = 10_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function runAgent(prompt: string, label: string): Promise<RunResult> {
  console.log(`\n--- agent: ${label}`);
  console.log(`> ${prompt}`);
  // Gemini sometimes answers a turn with no content at all (no text, no
  // tool call). On a free-tier key that is usually a rate limit (HTTP 429)
  // the model call surfaces as an empty turn, not a task failure: as long as
  // the attempt changed nothing on chain (no start/accept/settle call), it
  // is safe to wait out the quota window and ask again. Only retry such
  // attempts; never replay a step that already opened or settled a deal
  // (that could open a second deal).
  for (let attempt = 1; attempt <= 1 + MAX_EMPTY_RETRIES; attempt++) {
    const calls: ToolCall[] = [];
    const textParts: string[] = [];
    const deadline = Date.now() + RUN_TIMEOUT_MS;
    let timedOut = false;
    for await (const event of runner.runEphemeral({ userId: 'buyer', newMessage: { parts: [{ text: prompt }] } })) {
      for (const part of event.content?.parts ?? []) {
        if (part.functionCall) {
          console.log(`  tool call: ${part.functionCall.name} ${JSON.stringify(part.functionCall.args)}`);
        }
        if (part.functionResponse) {
          const name = part.functionResponse.name ?? '';
          // MCP tools answer as {content: [{type: 'text', text: '<JSON>'}]};
          // parse that JSON so checks can read result/deal/balances directly.
          const raw = (part.functionResponse.response ?? {}) as Record<string, unknown>;
          let response: unknown = raw;
          const content = (raw as { content?: Array<{ type?: string; text?: string }> }).content;
          if (Array.isArray(content) && content[0]?.type === 'text' && typeof content[0].text === 'string') {
            try {
              response = JSON.parse(content[0].text) as unknown;
            } catch {
              response = raw;
            }
          }
          console.log(`  tool result: ${name} ${JSON.stringify(response).slice(0, 500)}`);
          calls.push({ name, args: undefined, response });
        }
        if (part.text) textParts.push(part.text);
      }
      if (Date.now() > deadline) {
        timedOut = true;
        console.log('  (run timed out)');
        break;
      }
    }
    const text = textParts.join('\n').trim();
    // Retry only when the attempt changed nothing on chain (no start/accept/
    // settle call): re-asking is then safe. If the model already opened or
    // settled a deal, an empty finish is a real failure, not a flake.
    const stateChanging = calls.some((c) => ['bond_v2_start', 'bond_v2_accept', 'bond_v2_settle'].includes(c.name));
    if (!stateChanging && text === '' && !timedOut && attempt <= MAX_EMPTY_RETRIES) {
      // An empty reply is often a rate limit (HTTP 429) the model call
      // surfaces as an empty turn; back off so the next attempt does not hit
      // the same window, then ask again.
      const backoffMs = EMPTY_REPLY_BACKOFF_MS(attempt);
      console.log(`  (empty reply from the model, retry ${attempt}/${MAX_EMPTY_RETRIES} after ${backoffMs / 1000}s)`);
      await sleep(backoffMs);
      continue;
    }
    console.log(`--- agent says:\n${text}`);
    return { text, calls, timedOut };
  }
  throw new Error('unreachable');
}

const findCall = (calls: ToolCall[], name: string) => calls.find((c) => c.name === name);
const resultOf = (calls: ToolCall[], name: string) =>
  (findCall(calls, name)?.response as Record<string, unknown> | undefined)?.result as string | undefined;

function usdcBalance(calls: ToolCall[], which: 'first' | 'last' = 'first'): number | null {
  const found = calls.filter((c) => c.name === 'wallet_status');
  const call = which === 'last' ? found[found.length - 1] : found[0];
  const raw = (call?.response as { balances?: { USDC?: string } } | undefined)?.balances?.USDC;
  if (!raw) return null;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n : null;
}

// Harness-side balance read, independent of how often the agent calls
// wallet_status. Reads the buyer's USDC token account straight from the fork
// RPC (the same getTokenAccountsByOwner query pay-mcp's balances() uses).
// Right after a deal transaction the fork can briefly answer with an empty
// account list, which reads as 0 USDC; that is a read race, not a real spend
// (the buyer never legitimately drops to 0 here: it starts at 5 and the
// largest single move is the 2.5 price), so a 0 while the previous balance
// was positive is retried.
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const RPC_URL = server.env.X402_RPC_URL ?? 'http://127.0.0.1:8899';

interface TokenAccountsResult {
  result?: {
    value: Array<{
      account: { data: { parsed: { info: { tokenAmount: { uiAmountString: string } } } } };
    }>;
  };
}

async function readBuyerBalance(buyer: string, previous: number | null): Promise<number | null> {
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(RPC_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'getTokenAccountsByOwner',
          params: [buyer, { mint: USDC_MINT }, { encoding: 'jsonParsed' }],
        }),
      });
      const j = (await res.json()) as TokenAccountsResult;
      const raw = j.result?.value[0]?.account.data.parsed.info.tokenAmount.uiAmountString;
      const n = raw === undefined ? null : Number.parseFloat(raw);
      if (n !== null && Number.isFinite(n)) {
        if (n === 0 && previous !== null && previous > 0 && attempt < 4) {
          console.log('  (balance read 0 after a positive balance; fork read race, retrying)');
          await sleep(2000);
          continue;
        }
        return n;
      }
    } catch {
      // fall through to retry
    }
    if (attempt < 4) await sleep(2000);
  }
  return null;
}

const buyerAddress = (calls: ToolCall[]): string | undefined =>
  (findCall(calls, 'wallet_status')?.response as { address?: string } | undefined)?.address;

let failed = 0;
const check = (ok: boolean, label: string) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
};

async function advanceClock(deal: string): Promise<void> {
  const res = await fetch(`${SELLER_URL}/fork/advance`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ deal }),
  });
  if (!res.ok) throw new Error(`POST /fork/advance failed: ${res.status} ${await res.text()}`);
  console.log(`  fork clock moved past deliver_by + grace for ${deal}`);
}

try {
  // --- scene 1, step 1: open a no-deliver deal
  const open1 = await runAgent(
    `Call wallet_status. Then call bond_v2_quote with url ${SELLER_URL}. Then call bond_v2_start with url ${SELLER_URL} and input "Agent402 demo: no-deliver". Then call wallet_status again. Report the quote terms, the deal address, and your USDC balance before and after opening. Do NOT call bond_v2_settle in this step.`,
    'scene 1: open a no-deliver deal',
  );
  check(!open1.timedOut, 'scene 1 open: agent finished');
  check(resultOf(open1.calls, 'bond_v2_quote') === 'ok', 'scene 1 open: quote accepted');
  check(resultOf(open1.calls, 'bond_v2_start') === 'opened', 'scene 1 open: deal opened');
  const deal1 = (findCall(open1.calls, 'bond_v2_start')?.response as { deal?: string } | undefined)?.deal;
  check(typeof deal1 === 'string' && deal1.length > 30, `scene 1 open: deal address returned (${deal1 ?? 'none'})`);
  if (!deal1) throw new Error('no deal address from bond_v2_start; cannot continue');
  const balBefore1 = usdcBalance(open1.calls);
  const buyer = buyerAddress(open1.calls);
  if (!buyer) throw new Error('no buyer address from wallet_status; cannot verify balances');
  // Ground-truth balance from the fork, not the agent's last wallet_status
  // call (that read can race the deal transaction and come back 0).
  const afterOpen1 = await readBuyerBalance(buyer, balBefore1);
  console.log(`  buyer USDC: before open ${balBefore1 ?? '?'} -> after open ${afterOpen1 ?? '?'}`);
  if (balBefore1 !== null && afterOpen1 !== null) {
    check(Math.abs(afterOpen1 - (balBefore1 - 0.2)) < 1e-6, 'scene 1 open: buyer -0.2 USDC (deposit locked)');
  }

  // --- scene 1, step 2: settle after the deadline (harness moves the fork clock)
  await sleep(STEP_PAUSE_MS);
  await advanceClock(deal1);
  const settle1 = await runAgent(
    `The fork clock has passed deliver_by + grace for deal ${deal1}. Call bond_v2_settle with deal ${deal1}. Then call wallet_status. Report the settle result and your USDC balance. Do not open a new deal.`,
    'scene 1: settle the no-deliver deal',
  );
  check(!settle1.timedOut, 'scene 1 settle: agent finished');
  check(resultOf(settle1.calls, 'bond_v2_settle') === 'done', 'scene 1 settle: settled and claimed');
  const balAfterSettle1 = await readBuyerBalance(buyer, afterOpen1);
  console.log(`  buyer USDC: after settle ${balAfterSettle1 ?? '?'}`);
  if (balBefore1 !== null && balAfterSettle1 !== null) {
    check(Math.abs(balAfterSettle1 - (balBefore1 + 0.5)) < 1e-6, 'scene 1 settle: buyer net +0.5 USDC (deposit + seller bond)');
  }

  // --- scene 2, step 1: open a delivered deal
  await sleep(STEP_PAUSE_MS);
  const open2 = await runAgent(
    `Call wallet_status. Then call bond_v2_quote with url ${SELLER_URL}. Then call bond_v2_start with url ${SELLER_URL} and input "Agent402 demo: delivered". Then call wallet_status again. Report the quote terms, the deal address, and your USDC balance before and after opening. Do NOT call bond_v2_result, bond_v2_accept or bond_v2_settle in this step.`,
    'scene 2: open a delivered deal',
  );
  check(!open2.timedOut, 'scene 2 open: agent finished');
  check(resultOf(open2.calls, 'bond_v2_quote') === 'ok', 'scene 2 open: quote accepted');
  check(resultOf(open2.calls, 'bond_v2_start') === 'opened', 'scene 2 open: deal opened');
  const deal2 = (findCall(open2.calls, 'bond_v2_start')?.response as { deal?: string } | undefined)?.deal;
  check(typeof deal2 === 'string' && deal2.length > 30, `scene 2 open: deal address returned (${deal2 ?? 'none'})`);
  if (!deal2) throw new Error('no deal address from bond_v2_start; cannot continue');
  const balBefore2 = usdcBalance(open2.calls);

  // --- scene 2, step 2: verify, accept, settle
  await sleep(STEP_PAUSE_MS);
  const close2 = await runAgent(
    `The seller delivered for deal ${deal2}. Call bond_v2_result with url ${SELLER_URL} and deal ${deal2}. Then call bond_v2_accept with url ${SELLER_URL} and deal ${deal2}. Then call bond_v2_settle with deal ${deal2}. Then call wallet_status. Report each result, the delivered work, and your USDC balance.`,
    'scene 2: verify, accept, settle',
  );
  check(!close2.timedOut, 'scene 2 close: agent finished');
  check(resultOf(close2.calls, 'bond_v2_result') === 'verified', 'scene 2 close: result verified against the on-chain output hash');
  const work = (findCall(close2.calls, 'bond_v2_result')?.response as { work?: string } | undefined)?.work;
  check(work === 'AGENT402 DEMO: DELIVERED', `scene 2 close: delivered work is the upper-cased input (${work ?? 'none'})`);
  check(resultOf(close2.calls, 'bond_v2_accept') === 'accepted', 'scene 2 close: accepted, balance paid');
  check(resultOf(close2.calls, 'bond_v2_settle') === 'done', 'scene 2 close: settled, deal closed');
  const balAfter2 = await readBuyerBalance(buyer, balBefore2);
  console.log(`  buyer USDC: before scene 2 ${balBefore2 ?? '?'} -> after ${balAfter2 ?? '?'}`);
  if (balBefore2 !== null && balAfter2 !== null) {
    check(Math.abs(balAfter2 - (balBefore2 - 2.5)) < 1e-6, 'scene 2 close: buyer net -2.5 USDC (price paid)');
  }
} finally {
  await toolset.close().catch(() => undefined);
}

console.log(failed ? `\n${failed} check(s) FAILED` : '\nall checks passed');
process.exit(failed ? 1 : 0);
