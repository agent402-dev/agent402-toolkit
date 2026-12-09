// A LangGraph buyer for Agent402 Bond v2 jobs.
//
// The agent gets the five bond_v2_* tools of @agent402-dev/pay-mcp over a stdio
// MCP connection (provided by the bond-v2-demo `--serve` mode) and decides when
// to quote, open, verify, accept and settle. This file is the harness around it:
// it pins the seller, the job input and the opened deal, reads the buyer's USDC
// straight from the local fork, advances the fork clock for the missed-delivery
// job, and checks the balances the program must produce. It never signs and it
// never touches the throwaway key file.
import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChatOpenAI } from '@langchain/openai';
import { tool } from '@langchain/core/tools';
import { createReactAgent } from '@langchain/langgraph/prebuilt';
import { MCPAdapter } from '@langchain/mcp-adapters';
import { Connection, PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';

const [configFile, buyerAddress] = process.argv.slice(2);
assert(
  configFile && buyerAddress,
  'Pass the MCP config path and the demo buyer public address printed by demo.ts --serve',
);

// ---- guards: the demo seller config, a loopback fork, nothing else ----------
const configDir = dirname(realpathSync(configFile));
assert.equal(dirname(configDir), realpathSync(tmpdir()));
assert.match(basename(configDir), /^bond-v2-demo-/);
const { command, args, env } = JSON.parse(readFileSync(configFile, 'utf8')).mcpServers['agent402-pay'];
const root = fileURLToPath(new URL('../../', import.meta.url));
assert.equal(command, 'npx');
assert.deepEqual(args, ['tsx', join(root, 'packages/pay-mcp/src/server.ts')]);
assert.equal(realpathSync(env.X402_KEYPAIR_PATH), join(configDir, 'buyer.json'));
assert.equal(env.X402_HISTORY_PATH, join(configDir, 'history.jsonl'));

function localHttp(value) {
  const url = new URL(value);
  assert(
    url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname),
    'This example only accepts loopback HTTP endpoints',
  );
  assert(!url.username && !url.password && !url.search && !url.hash);
  return url;
}

const seller = localHttp('http://' + env.X402_ALLOWED_DOMAINS).origin;
const rpc = new Connection(localHttp(env.X402_RPC_URL).href, 'confirmed');
const mint = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
const buyerToken = getAssociatedTokenAddressSync(mint, new PublicKey(buyerAddress));
async function balance() {
  const { value } = await rpc.getTokenAccountBalance(buyerToken);
  assert.equal(value.decimals, 6);
  return BigInt(value.amount);
}
const usdc = (amount) => (Number(amount) / 1e6).toFixed(6);

// ---- model: any OpenAI-compatible endpoint with tool calling ----------------
// MODEL_BASE_URL / MODEL / MODEL_API_KEY point at the model (default: a local
// llama-server on 127.0.0.1:8080, as in examples/qwen-local-bond-buyer).
// MODEL_DELAY_MS spaces model calls, for free endpoints that allow one reply
// per minute.
const baseURL = process.env.MODEL_BASE_URL ?? 'http://127.0.0.1:8080/v1';
const modelName = process.env.MODEL ?? 'qwen3-4b-instruct';
const modelDelay = Number(process.env.MODEL_DELAY_MS ?? 0);
let lastModelCall = 0;
async function pacedFetch(url, init) {
  const wait = modelDelay - (Date.now() - lastModelCall);
  if (wait > 0) {
    console.log(`Model endpoint pacing: waiting ${Math.ceil(wait / 1000)}s`);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  lastModelCall = Date.now();
  return fetch(url, init);
}
const llm = new ChatOpenAI({
  model: modelName,
  apiKey: process.env.MODEL_API_KEY ?? 'unused',
  configuration: { baseURL, fetch: pacedFetch },
  temperature: 0,
  maxRetries: 0,
  maxTokens: 700,
});

// ---- MCP: the real pay-mcp server, over stdio ------------------------------
const mcp = new MCPAdapter({
  prefixToolNameWithServerName: false,
  servers: {
    agent402: {
      transport: 'stdio',
      command,
      args,
      cwd: root,
      env: { ...env, X402_BOND_CONFIRM_ABOVE_USD: '3' },
    },
  },
});
const rawTools = await mcp.listTools();
console.log('MCP tools:', rawTools.map((t) => t.name).join(', '));
const byName = Object.fromEntries(rawTools.map((t) => [t.name, t]));
for (const name of ['bond_v2_quote', 'bond_v2_start', 'bond_v2_result', 'bond_v2_accept', 'bond_v2_settle']) {
  assert(byName[name], 'Missing MCP tool ' + name);
}

function textOf(result) {
  if (typeof result === 'string') return result;
  if (Array.isArray(result?.content)) return result.content.map((c) => c?.text ?? '').join('');
  return JSON.stringify(result);
}
function parsedOf(result) {
  try {
    return JSON.parse(textOf(result));
  } catch {
    return { raw: textOf(result) };
  }
}

// ---- one scene: the model chooses the calls, the harness checks the money ---
async function runScene(input) {
  const missing = input === 'no-deliver';
  const before = await balance();
  let previous = before;
  let deal;
  let closed = false;
  const observed = new Set();
  console.log('\n=== Job input:', input, '| buyer before:', usdc(before), 'USDC');

  const guard = {
    quote: 'Read the job terms, the price and the seller bond. Never signs.',
    start: 'Open the quoted job. Locks the buyer deposit and the seller bond, returns the deal address.',
    result: 'Fetch the delivered work and verify it against the hash committed on chain.',
    accept: 'Accept verified work and pay the rest of the price to the seller.',
    settle: 'Settle the deal, claim what the buyer is owed and close the deal account.',
  };

  const tools = {};
  for (const action of ['quote', 'start', 'result', 'accept', 'settle']) {
    const name = 'bond_v2_' + action;
    const raw = byName[name];
    tools[name] = tool(
      async (params) => {
        console.log('Model call:', name, JSON.stringify(params));
        if ('url' in params && params.url !== seller)
          return { error: 'url must be exactly ' + seller, seller };
        if ('input' in params && params.input !== input)
          return { error: 'input must be exactly ' + JSON.stringify(input), input };
        if ('deal' in params && deal && params.deal !== deal)
          return { error: 'deal must be exactly the opened deal ' + deal, deal };
        const response = await raw.invoke(params);
        const output = parsedOf(response);
        console.log('MCP:', JSON.stringify(output));
        if (action === 'start' && output.result === 'opened') deal = new PublicKey(output.deal).toBase58();
        if (action === 'result' && output.result === 'verified')
          assert.equal(output.work, input.toUpperCase(), 'Verified work must match the delivered result');
        const current = await balance();
        const change = current - previous;
        console.log('Buyer:', usdc(current), 'USDC | change:', usdc(change));
        if (action === 'start' && output.result === 'opened') {
          assert.equal(change, -200000n, 'Opening the deal must lock exactly 0.2 USDC');
          if (missing) {
            const move = await fetch(seller + '/fork/advance', {
              method: 'POST',
              redirect: 'error',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ deal }),
            });
            assert(move.ok, 'Could not advance the local fork clock');
            const clock = await move.json();
            assert(BigInt(clock.clock) > BigInt(clock.markDeadline));
            console.log('Fork advanced:', JSON.stringify(clock));
          }
        }
        if (action === 'settle' && output.result === 'done') {
          if (missing) assert.equal(change, 700000n, 'A default must return deposit + seller bond (0.7 USDC)');
          assert.equal(current - before, missing ? 500000n : -2500000n);
          assert.equal(await rpc.getAccountInfo(new PublicKey(deal)), null, 'Deal account must be closed');
          closed = true;
        }
        observed.add(action + ':' + output.result);
        previous = current;
        return { ...output, deal, buyerUSDC: usdc(current), changeUSDC: usdc(change), netUSDC: usdc(current - before) };
      },
      { name, description: raw.description ?? guard[action], schema: raw.schema },
    );
  }

  const agent = createReactAgent({
    llm,
    tools: Object.values(tools),
    prompt: [
      'You are a buyer agent paying through MCP tools on a local test fork of Solana mainnet.',
      `The only seller is ${seller}. Use the exact deal address a tool returns, never a guessed one.`,
      'Read the quote before you buy. Verify delivered work before you accept it. Settle to close every deal.',
      'If a job defaults, skip the result check and settle it once the clock has moved.',
      'Make one tool call at a time, then report the starting balance, the final balance and the net change.',
    ].join(' '),
  });

  const result = await agent.invoke(
    {
      messages: [
        {
          role: 'user',
          content: [
            `Buy exactly one job from ${seller} with the exact input ${JSON.stringify(input)}.`,
            'It is a bonded job: the buyer pays a 0.2 USDC deposit at open and the seller posts a 0.5 USDC bond.',
            'Quote and open can be two calls in the same turn: opening only needs the seller URL and the input.',
            missing
              ? 'The seller may miss the delivery window. Do not wait for work that never arrives: the harness moves the local fork clock past deliver_by + grace, then settle to claim the deposit and the seller bond and close the deal.'
              : 'If the work verifies, accept it, then settle to claim and close the deal.',
            `The buyer starts with ${usdc(before)} USDC. Finish by reporting the starting balance, the final balance and the net change.`,
          ].join(' '),
        },
      ],
    },
    { recursionLimit: 30 },
  );

  for (const message of result.messages) {
    const text = typeof message.content === 'string' ? message.content : '';
    if (text && message.getType?.() === 'ai') console.log('Model:', text);
  }

  assert(closed, 'The agent did not close the deal');
  const expected = ['quote:ok', 'start:opened', 'settle:done'];
  if (!missing) expected.push('result:verified', 'accept:accepted');
  for (const item of expected) assert(observed.has(item), 'Missing observed tool result: ' + item);
  console.log('Verified buyer net:', usdc(previous - before), 'USDC. Deal closed.');
}

const scenes = process.argv[4] ? [process.argv[4]] : ['no-deliver', 'hello bond'];
try {
  console.log(`LangGraph | model ${modelName} via ${baseURL} | local RPC ${rpc.rpcEndpoint}`);
  for (const scene of scenes) await runScene(scene);
  console.log('\nall checks passed');
} finally {
  await mcp.close();
}
