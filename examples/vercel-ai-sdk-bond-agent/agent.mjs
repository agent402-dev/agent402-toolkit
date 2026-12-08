import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateText, jsonSchema, stepCountIs, tool } from 'ai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Connection, PublicKey } from '@solana/web3.js';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';

const [configFile, buyerAddress] = process.argv.slice(2);
assert(
  configFile && buyerAddress,
  'Pass the MCP config path and the demo buyer public address printed by demo.ts --serve',
);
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
const modelName = process.env.MODEL ?? 'qwen3-4b-instruct';
const model = createOpenAICompatible({
  name: 'local',
  baseURL: localHttp(process.env.MODEL_URL ?? 'http://127.0.0.1:8789/v1').href,
})(modelName);
const client = new Client({ name: 'vercel-ai-sdk-bond-agent', version: '1.0.0' });
const transport = new StdioClientTransport({
  command,
  args,
  cwd: root,
  env: { ...env, X402_BOND_CONFIRM_ABOVE_USD: '3' },
});

async function runScene(input, schemas) {
  const missing = input === 'no-deliver';
  const sequence = ['quote', 'start', ...(missing ? [] : ['result', 'accept']), 'settle'];
  const before = await balance();
  let previous = before,
    completed = 0,
    deal;
  let busy = false;
  console.log('\nJob input:', input, '| buyer before:', usdc(before), 'USDC');
  const tools = {};
  for (const action of sequence) {
    const name = 'bond_v2_' + action;
    const spec = schemas.find((x) => x.name === name);
    assert(spec, 'Missing MCP tool ' + name);
    const schema = structuredClone(spec.inputSchema);
    if (schema.properties.url)
      schema.properties.url = {
        type: 'string',
        enum: [seller],
        description: 'Seller base URL exactly as shown.',
      };
    if (schema.properties.input) schema.properties.input = { type: 'string', enum: [input] };
    tools[name] = tool({
      description: {
        quote: 'Read and check the job terms. Call first.',
        start: 'Open the quoted job. Returns its deal address.',
        result: 'Fetch the work and verify the committed on-chain hash for this deal.',
        accept: 'Accept the verified work and pay the balance of the price on this fork.',
        settle: 'Settle the defaulted or accepted deal, claim its balances and close it.',
      }[action],
      inputSchema: jsonSchema(schema),
      execute: async (args) => {
        console.log('Model call:', name, JSON.stringify(args));
        if (
          busy ||
          sequence[completed] !== action ||
          ('url' in args && args.url !== seller) ||
          ('deal' in args && args.deal !== deal) ||
          ('input' in args && args.input !== input)
        ) {
          return {
            error: 'Use the next action with the exact seller URL, input, and opened deal.',
            next: sequence[completed],
            seller,
            input,
            deal,
          };
        }
        busy = true;
        const response = await client.callTool({ name, arguments: args });
        const output = JSON.parse(response.content[0].text);
        console.log('MCP:', JSON.stringify(output));
        assert(!response.isError, name + ' failed: ' + response.content[0].text);
        assert.equal(
          output.result,
          { quote: 'ok', start: 'opened', result: 'verified', accept: 'accepted', settle: 'done' }[action],
        );
        if (action === 'start') deal = new PublicKey(output.deal).toBase58();
        if (action === 'result') assert.equal(output.work, input.toUpperCase());
        const current = await balance();
        const delta = current - previous;
        console.log('Buyer:', usdc(current), 'USDC | change:', usdc(delta));
        if (action === 'start') {
          assert.equal(delta, -200000n);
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
        if (action === 'settle') {
          if (missing) assert.equal(delta, 700000n);
          assert.equal(current - before, missing ? 500000n : -2500000n);
          assert.equal(await rpc.getAccountInfo(new PublicKey(deal)), null, 'Deal must be closed');
        }
        completed++;
        previous = current;
        busy = false;
        return {
          result: output.result,
          deal,
          work: output.work,
          buyerUSDC: usdc(current),
          changeUSDC: usdc(delta),
          netUSDC: usdc(current - before),
          next: sequence[completed] ?? 'report balances',
        };
      },
    });
  }
  await generateText({
    model,
    tools,
    temperature: 0,
    maxRetries: 0,
    maxOutputTokens: 450,
    stopWhen: stepCountIs(12),
    prepareStep: () => ({ toolChoice: completed < sequence.length ? 'required' : 'none' }),
    system:
      'You are the buyer on a local test fork. Make one tool call at a time and wait for its actual result. The url argument is always the exact seller base URL, without any suffix. Copy the deal address exactly from the start result. After settlement stop calling tools and report the observed buyer balances and net USDC.',
    prompt: `Seller ${seller}. Request the exact input "${input}". Quote before opening. ${
      missing
        ? 'Open the job with bond_v2_start even though the input requests non-delivery. This exercises the seller default. The harness advances the fork clock after open. Settle after open.'
        : 'Verify the delivered result against the chain using the result tool before accepting it, then settle.'
    } Starting buyer balance: ${usdc(before)} USDC.`,
    onStepFinish: ({ text, content }) => {
      for (const part of content) if (part.type === 'tool-error') throw part.error;
      if (text) console.log('Model:', text);
    },
  });
  assert.equal(completed, sequence.length, 'Model did not complete the required tool calls');
  console.log('Verified buyer net:', usdc(previous - before), 'USDC. Deal closed.');
}

try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  console.log('Vercel AI SDK 6.0.100 | model', modelName, '| local RPC', rpc.rpcEndpoint);
  await runScene('no-deliver', tools);
  await runScene('hello bond', tools);
} finally {
  await client.close();
}
